# HN Parallax

A Chrome extension (Manifest V3) that helps you understand a Hacker News story from two angles: what the linked article actually says, and what the Hacker News thread makes of it. It is not a TL;DR.

On Hacker News, a `| generate` link appears right after the comment count on story listings and story pages. Clicking it opens a narrow, readable page styled like Hacker News. That page:

1. Loads the story metadata and comments from the Hacker News Algolia API.
2. Fetches and extracts the linked article (Readability, with a metadata/body fallback). Ask HN and other self-posts use their HN text.
3. Sends the article text and a breadth-first sample of comments to the AI provider you configured.
4. Streams back a Markdown analysis with exactly two sections:
   - `## What the article is about`
   - `## What Hacker News thinks`
5. Caches successful results locally for 14 days per story, provider, model, and language.

You can change the output language per story, generate in another language without losing the first, and stop a generation while it streams.

## Install

Requires Node.js 20+ (developed on Node 26) and Google Chrome or another Chromium browser.

```sh
npm install
npm run build
```

Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the `dist/` folder. Click the extension icon (or use its Options) to configure it.

### Configure a provider

- **OpenAI-compatible** (default): works with OpenAI, OpenRouter, Groq, Together, Ollama, LM Studio, and similar APIs. Set the base URL including the version path (for example `https://api.openai.com/v1`, or `http://localhost:11434/v1` for Ollama). Local servers do not need an API key.
- **Anthropic**: uses the Messages API with streaming.
- **Google Gemini**: uses `streamGenerateContent`.

You can type a model name or click **Load models** to fetch the list from the provider. The API key is stored with `chrome.storage.local` and is read only by the extension's background service worker when it calls the provider. It is never exposed to Hacker News content scripts.

## Privacy and permissions

- `storage`: saves provider settings, language preference, and cached digests.
- `<all_urls>`: lets the extension page fetch the article you asked it to explain. On Hacker News, the content script only adds the `generate` link.
- The article text and public Hacker News comments are sent to the provider you choose, using your key. Nothing is sent anywhere else; there is no telemetry.
- Generated digests live only in the browser and can be cleared from the options page.

HN Parallax is not affiliated with Y Combinator or Hacker News.

## Development

```sh
npm run typecheck   # strict TypeScript
npm test            # Vitest unit tests
npm run build       # copy static files and bundle to dist/
npm run watch       # rebuild on change; reload the unpacked extension afterwards
npm run check       # typecheck + tests + build
```

### Layout

- `src/background.ts`: service worker; model listing, opening the digest page, and the streaming `generate` port.
- `src/content/index.ts`: injects the `generate` link after comment links on Hacker News.
- `src/digest/`: the HN-style digest page (`index.ts` UI/state, `generate.ts` article + prompt pipeline, `stream.ts` port client).
- `src/options.*`: provider and model settings, cache management.
- `src/lib/`: pure logic and API clients (`story.ts`, `article.ts`, `fetch-article.ts`, `providers.ts`, `prompt.ts`, `comments.ts`, `sse.ts`, `cache.ts`, `settings.ts`, `protocol.ts`).
- `tests/`: Vitest coverage for the pure modules.

### Notes

- The extension renders model output with `marked` and sanitizes it with DOMPurify; links open in a new tab with `noopener noreferrer`.
- Article text and comments are wrapped as untrusted data in the prompt.
- PDFs are not supported; pages that cannot be fetched still produce an answer based on the story metadata and comments, and the prompt tells the model the article was unavailable.

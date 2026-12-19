# HN Parallax

A Chrome extension (Manifest V3) that explains a Hacker News story from two angles: what the linked article says, and what the Hacker News thread makes of it.

On Hacker News, a `| generate` link appears after the comment count on story rows and item pages. Clicking it opens a Hacker News-styled page that immediately:

1. Loads story metadata and comments from the Hacker News Algolia API.
2. Fetches and extracts the linked article (Readability with a DOM/text fallback; Ask HN and self-posts use their HN text).
3. Runs two parallel model calls with automatic retries for transient provider errors:
   - **What the article is about**: explains the article from its text alone.
   - **What Hacker News thinks**: synthesizes the comment thread using the article text as context.
4. Streams each section independently, with per-section `retry` and `stop` controls.
5. Caches completed results locally for 14 days per story, provider, model, and language, and lists them in settings so they can be reopened.

If an article cannot be fetched (for example HTTP 403, a paywall, or a PDF), the article call is skipped and its section shows the reason with `retry` and `Open article` links. The discussion synthesis still runs without inventing article contents.

## Install

Requires Node.js 20+ and Chrome (or another Chromium browser).

```sh
npm install
npm run build
```

Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/`. Click the extension icon to open settings.

### Providers

- **OpenAI-compatible** (default): OpenAI, OpenRouter, Groq, Together, Ollama, LM Studio, and similar APIs. Include the version path in the base URL (e.g. `https://api.openai.com/v1` or `http://localhost:11434/v1`). Local servers do not need an API key.
- **Anthropic**: Messages API with streaming.
- **Google Gemini**: `streamGenerateContent` with SSE.

API keys are stored in `chrome.storage.local` and read only by the background service worker.

## Development

```sh
npm run typecheck
npm test
npm run build
npm run watch
npm run check
```

## Release

`package.json` is the only place to change the version. The build stamps it into `dist/manifest.json`.

```sh
npm run package
```

This runs typecheck, tests, build, and writes `release/hn-parallax-<version>.zip` with `manifest.json` at the root and no source maps. Upload that zip in the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole). See [docs/chrome-web-store.md](docs/chrome-web-store.md) for the store listing copy, privacy tab answers, and the per-release checklist. The privacy policy is [PRIVACY.md](PRIVACY.md).

## Privacy and permissions

- `storage`: provider settings, language preference, and cached digests.
- `http://*/*` and `https://*/*`: fetches the linked article you open, calls the Hacker News Algolia API, and calls the AI provider endpoint you configure. On Hacker News, the content script only adds the `generate` link.
- No telemetry. Not affiliated with Y Combinator or Hacker News.

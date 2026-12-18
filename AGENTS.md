# Agent notes

Commands: `npm run check` (typecheck, Vitest, build). Load `dist/` as an unpacked extension; rebuild before browser verification.

Layout:

- `src/background.ts`: service worker. Handles `list-models` / `open-digest` runtime messages and the `generate` port.
- `src/content/index.ts`: content script on `https://news.ycombinator.com/*`. Appends ` | generate` after comment links in `td.subtext` and opens `digest.html?id=<story>`.
- `src/digest/`: extension page. `index.ts` owns the UI state machine, two parallel section streams, and cache; `generate.ts` fetches/extracts the article and builds the two prompts; `stream.ts` streams one request over a port. The article stream is skipped when no article text is available, and each section finalizes independently.
- `src/options.*`: settings UI; talks to the background for `list-models`.
- `src/lib/`: shared logic and tests in `tests/`. Keep new pure logic here and cover it with Vitest.
- `src/digest.html`, `src/digest.css`: HN-like narrow digest page (`digest.html` is copied verbatim; CSS is linked, not bundled).

Conventions:

- Strict TypeScript, `verbatimModuleSyntax`; no runtime framework.
- Never read or send the API key from the content script. Only the background worker calls providers; model output goes through `renderMarkdown` (marked + DOMPurify).
- Treat article text, titles, and comments as untrusted prompt data.
- Keep manifest permissions minimal (`storage`, `<all_urls>` for article fetch, content script only on Hacker News).
- The content script must keep working with current HN markup (`tr.athing.submission`, `td.subtext .subline`, comments link `item?id=...`); job posts without a comments link are skipped.
- Caching key: story id + provider + model + language (lowercased), 14-day TTL in `chrome.storage.local`. Cached records use the `digest:v2:` prefix and store `{ article, articleNotice, discussion }`; older `digest:v1:` entries are ignored and cleared with the cache.

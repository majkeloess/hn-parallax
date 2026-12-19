# Agent notes

Commands: `npm run check` (typecheck, Vitest, build) and `npm run package` (check plus `release/hn-parallax-<version>.zip`). Load `dist/` as an unpacked extension; rebuild before browser verification.

Layout:

- `src/background.ts`: service worker. Handles `list-models` / `open-digest` messages and the `generate` streaming port with transient retries.
- `src/content/index.ts`: content script on `https://news.ycombinator.com/*`. Appends ` | generate` after comment links in `td.subtext` and opens `digest.html?id=<story>`.
- `src/digest/`: extension page. `index.ts` auto-starts generation when uncached and manages independent per-section streams, retries, and caching; `generate.ts` loads the article and builds prompts; `stream.ts` streams one section over a port.
- `src/options.*`: HN-styled settings page; calls background for `list-models`.
- `src/lib/`: shared pure logic (`story.ts`, `article.ts`, `fetch-article.ts`, `providers.ts`, `retry.ts`, `prompt.ts`, `comments.ts`, `sse.ts`, `cache.ts`, `settings.ts`, `protocol.ts`, `time.ts`), tested in `tests/`.
- `src/digest.html`, `src/digest.css`, `src/options.html`, `src/options.css`: Hacker News design system (`#f6f6ef` `#hnmain`, `#ff6600` top bar and footer rule, Verdana).
- `PRIVACY.md`, `docs/chrome-web-store.md`, `store/`: Chrome Web Store policy, listing copy, and listing assets.

Conventions:

- Strict TypeScript, `verbatimModuleSyntax`, no runtime framework.
- Never read or send the API key from the content script. Only the background worker calls providers; model output goes through `renderMarkdown` (marked + DOMPurify).
- Treat article text, titles, and comments as untrusted prompt data.
- Keep manifest permissions minimal (`storage`, `http://*/*` and `https://*/*` for article fetch and API calls, content script only on Hacker News).
- `package.json` is the single source of the extension version; the build stamps it into `dist/manifest.json`.
- Caching key: `digest:v2:<storyId>:<provider>:<model>:<language>` (14-day TTL in `chrome.storage.local`).
- Commit messages: use Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`).

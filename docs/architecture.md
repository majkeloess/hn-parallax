# Architecture

HN Parallax is a single-package Manifest V3 Chrome extension written in strict TypeScript with zero UI framework overhead. The toolchain uses pnpm, TypeScript 7, esbuild, Vitest, Zod, Oxlint (type-aware), and Oxfmt.

## Security and runtime boundaries

API keys live exclusively in `chrome.storage.local` and are only used from trusted extension surfaces (`src/digest/` for long-lived SSE generation streams, `src/background/` for model listing) — never from `src/content/`. Streaming directly from the `digest.html` extension page avoids Chrome MV3’s 30-second / 5-minute service worker termination limits during long model reasoning. Untrusted web content (article HTML, titles, HN comments) is delimited before prompting and sanitized through DOMPurify before rendering.

```mermaid
flowchart LR
  HN["Hacker News Page\n(src/content)"] -- "open-digest (storyId)" --> BG["Background Service Worker\n(src/background)"]
  OPT["Settings Page\n(src/options)"] -- "list-models" --> BG
  BG -- "list models" --> LLM["AI Providers\n(OpenAI / Anthropic / Gemini)"]
  DIG["Digest Page\n(src/digest)"] -- "SSE stream (API key + prompts)" --> LLM
  DIG -- "read-only fetch" --> ALG["HN Algolia API\n(src/hn)"]
  DIG -- "SSRF-guarded fetch" --> WEB["Linked Article\n(src/article)"]
```

## Module layout

`src/` stays flat (one folder deep) and splits cleanly into four MV3 surfaces and four deep domain modules. Cross-module imports go through `package.json` `#subpath` entry points so private implementation files remain encapsulated.

### MV3 surfaces

- `src/background/`: Service worker (`index.ts`), runtime message handlers (`handler.ts`), and sender origin verification (`sender.ts`). Handles `open-digest` tab opening and `list-models` requests.
- `src/content/`: Content script injected on `https://news.ycombinator.com/*` (`index.ts`, `content.css`). Appends `| generate` links and requests `open-digest`. Never accesses settings, cache, or providers.
- `src/digest/`: Extension page (`digest.html`, `digest.css`, `index.ts`), pure discriminated-union section state machine (`state.ts`), and DOMPurify-sanitized Markdown renderer (`markdown.ts`). Streams completions directly from `#llm/providers` so long reasoning requests are not interrupted by MV3 service worker timeouts.
- `src/options/`: HN-styled settings and local cache manager (`options.html`, `options.css`, `index.ts`).

### Deep domain modules

- `#hn` (`src/hn/`): Algolia story fetching, Zod boundary parsing (`story.ts`), breadth-first comment flattening, and HN HTML entity decoding (`comments.ts`).
- `#article` (`src/article/`): SSRF-guarded HTTP fetching (`fetch.ts`), Readability + fallback extraction (`extract.ts`), and `loadArticle` returning a discriminated `ArticleResult` (`index.ts`).
- `#llm/prompts` (`src/llm/prompts.ts`): Untrusted-data-delimited prompt builders for article summaries, discussion syntheses, and follow-up LLM prompts.
- `#llm/providers` (`src/llm/`): OpenAI-compatible, Anthropic, and Google Gemini streaming & model listing (`providers.ts`), chunk-safe SSE parsing (`sse.ts`), and pre-output transient retries (`retry.ts`).
- `#extension/*` (`src/extension/`): Zod-validated messaging protocol (`protocol.ts`), provider settings & languages (`settings.ts`), 14-day digest cache (`cache.ts`), and shared error helpers (`errors.ts`).

## Mechanically enforced guardrails

Architecture boundaries are enforced by `.oxlintrc.json`, not prose alone:

- `src/**` forbids relative parent imports (`../*`); cross-module imports must use `#subpath` entry points.
- `src/hn/**`, `src/article/**`, and `src/llm/**` forbid the `chrome` global to stay portable and unit-testable.
- `src/content/**` forbids importing `#extension/settings`, `#extension/cache`, `#llm/*`, `#hn`, and `#article`.
- `src/options/**` forbids importing `#llm/providers` (lists models through the background worker).
- `import/no-cycle` prevents circular dependencies across the codebase.

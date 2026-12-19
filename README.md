# HN Parallax

[![Verify](https://github.com/majkeloess/hn-parallax/actions/workflows/verify.yml/badge.svg)](https://github.com/majkeloess/hn-parallax/actions/workflows/verify.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-orange.svg)](LICENSE)

HN Parallax is a lightweight Manifest V3 Chrome extension that adds a `generate` link to Hacker News stories. Clicking it opens a native Hacker News-styled digest in your chosen language with two streamed sections: **What the article is about** and **What Hacker News thinks**.

![HN Parallax digest view](store/screenshots/02-digest.png)

## Highlights

- **Bring your own provider**: works with OpenAI-compatible APIs (OpenAI, OpenRouter, Groq, Together, Ollama, LM Studio), Anthropic, and Google Gemini.
- **Two independent streams**: article summary and comment-thread synthesis stream in parallel with per-section stop, retry, and automatic pre-output retry on transient failures.
- **Follow-up prompt export**: one-click `copy for llm` bundles story metadata, URL, and both summaries into a clean prompt for deeper chat.
- **Local-first and private**: API keys and 14-day cached digests stay in `chrome.storage.local`; zero telemetry, zero backend servers.
- **Hardened MV3 architecture**: SSRF-guarded article fetching, prompt-delimiter escaping, DOMPurify HTML sanitization, Zod boundary validation, and mechanically enforced lint boundaries.

## Architecture

```mermaid
flowchart LR
  HN["Hacker News Page\n(src/content)"] -- "open-digest" --> BG["Background Worker\n(src/background)"]
  OPT["Settings Page\n(src/options)"] -- "list-models" --> BG
  DIG["Digest Page\n(src/digest)"] <-- "generate port" --> BG
  BG -- "API key + prompts" --> LLM["AI Providers\n(src/llm)"]
  DIG --> ALG["HN Algolia API\n(src/hn)"]
  DIG --> WEB["SSRF-Guarded Article Fetch\n(src/article)"]
```

See [docs/architecture.md](docs/architecture.md) for the module map, `#subpath` encapsulation, and security model.

## Install

Requires Node.js 22+ and [pnpm](https://pnpm.io/) (or load a packaged release from Chrome Web Store / GitHub Releases).

```sh
pnpm install
pnpm run build
```

Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/`. Click the extension icon to configure your provider and model.

## Supported providers

| Provider              | Notes                                                                                                                                                                                                           |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OpenAI-compatible** | OpenAI, OpenRouter, Groq, Together, Ollama, LM Studio, etc. Include the API version in the base URL (e.g. `https://api.openai.com/v1` or `http://localhost:11434/v1`). Local servers do not require an API key. |
| **Anthropic**         | Uses the Anthropic Messages API.                                                                                                                                                                                |
| **Google Gemini**     | Uses the Google Gemini API.                                                                                                                                                                                     |

## Development

| Command              | What it does                                                  |
| -------------------- | ------------------------------------------------------------- |
| `pnpm run build`     | Bundles `dist/` with esbuild and copies extension assets.     |
| `pnpm run watch`     | Rebuilds `dist/` on TypeScript, HTML, and CSS changes.        |
| `pnpm run format`    | Formats files with Oxfmt.                                     |
| `pnpm run lint`      | Runs type-aware Oxlint and module boundary checks.            |
| `pnpm run typecheck` | Checks strict TypeScript with `tsc --noEmit`.                 |
| `pnpm run test`      | Runs the Vitest suite.                                        |
| `pnpm run verify`    | Runs format check, lint, typecheck, tests, and build.         |
| `pnpm run package`   | Runs `verify` and writes `release/hn-parallax-<version>.zip`. |

## Release

Bump `version` in `package.json` (`scripts/build.mjs` stamps it into `dist/manifest.json`), then run:

```sh
pnpm run package
```

Pushing a `v*` tag triggers [`.github/workflows/release.yml`](.github/workflows/release.yml) to verify, package, and attach the Chrome Web Store zip to a GitHub Release. See [docs/chrome-web-store.md](docs/chrome-web-store.md) for the store listing checklist and [PRIVACY.md](PRIVACY.md) for the privacy policy.

## Privacy and permissions

- `storage`: Stores provider settings, language preference, and cached digests locally.
- `http://*/*` and `https://*/*`: Fetches the linked article you open (blocking private/loopback networks), queries the HN Algolia API, and calls your configured AI provider. On Hacker News, the content script only appends the `generate` link.

No telemetry is collected. Not affiliated with Y Combinator or Hacker News.

## License

[MIT](LICENSE)

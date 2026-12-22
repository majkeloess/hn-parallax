# Agent instructions

HN Parallax is a Manifest V3 Chrome extension that opens an HN-style digest explaining what a Hacker News article says and what the discussion thinks.

## Before changing code

1. Read [docs/architecture.md](docs/architecture.md) for the module map, `#subpath` entry points, and MV3 trust boundaries.
2. Read [docs/engineering-conventions.md](docs/engineering-conventions.md) and [docs/typescript-conventions.md](docs/typescript-conventions.md).
3. Inspect the affected module and its tests in `test/` before editing.

## Commands

- `pnpm run verify`: format check, type-aware Oxlint, TypeScript typecheck, Vitest suite, and production build.
- `pnpm run format`: format the repo with Oxfmt.
- `pnpm run watch`: rebuild `dist/` on TS, HTML, and CSS changes.
- `pnpm run package`: run `verify` and build `release/hn-parallax-<version>.zip`.

Load `dist/` as an unpacked extension in `chrome://extensions`; rebuild before manual browser verification.

## Non-negotiable invariants

- Keep `src/` flat (one folder deep) and never re-introduce a `src/lib/` or central `types.ts` dumping ground.
- Import across modules only via `package.json` `#subpath` entry points (enforced by `.oxlintrc.json`).
- Never read or send API keys from `src/content/`; only trusted extension surfaces (`src/digest/` for streaming, `src/background/` for model listing) call AI providers.
- Parse external data (Algolia JSON, provider payloads, `chrome.storage.local`, runtime/port messages) with Zod at the boundary.
- Sanitize all rendered model Markdown with DOMPurify and treat article text, titles, and comments as untrusted prompt data.
- `package.json` is the single source of the extension version; `scripts/build.mjs` stamps it into `dist/manifest.json`.
- Caching key format: `digest:v2:<storyId>:<provider>:<model>:<language>` (14-day TTL in `chrome.storage.local`).
- Use Conventional Commits (`feat:`, `fix:`, `perf:`, `refactor:`, `docs:`, `test:`, `chore:`, `ci:`). `cliff.toml` (`git-cliff`) turns commit subjects directly into GitHub Release notes, so keep subjects clear and use `chore(release): v<version>` for version bumps (skipped in notes).
- Squash merge pull requests to keep one commit per PR on `main`, matching repo history (`<type>: <subject> (#<pr>)`).

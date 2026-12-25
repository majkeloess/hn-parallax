# Contributing to HN Parallax

Thanks for your interest in contributing! HN Parallax is a lightweight Manifest V3 Chrome extension with strict TypeScript, zero UI framework overhead, and mechanically enforced security boundaries.

## Prerequisites

- **Node.js 22+** (see `volta` / `engines` in [package.json](package.json))
- **pnpm 12+** (`corepack enable` or [pnpm.io](https://pnpm.io/))
- A Chromium-based browser for manual extension testing

## Local setup

```sh
pnpm install
pnpm run build
```

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the generated `dist/` directory.
3. Run `pnpm run watch` while developing (rebuilds TypeScript, HTML, and CSS changes automatically), then click the reload icon on the extension card in `chrome://extensions`.

## Codebase & conventions

Before opening a pull request, read:

- [docs/architecture.md](docs/architecture.md) — module map, `#subpath` entry points, and MV3 trust boundaries.
- [docs/engineering-conventions.md](docs/engineering-conventions.md) — deep modules, security invariants, and behavior testing.
- [docs/typescript-conventions.md](docs/typescript-conventions.md) — strict TypeScript, Zod boundary parsing, and discriminated unions.

Key rules enforced automatically by `.oxlintrc.json`:

- Keep `src/` flat (one folder deep); import across modules via `#subpath` entry points (`#hn`, `#article`, `#llm/prompts`, `#llm/providers`, `#extension/*`).
- Never access settings, cache, or AI providers from `src/content/`; only trusted extension surfaces (`src/digest/` and `src/background/`) call AI providers.
- Parse untrusted external payloads with Zod at module boundaries and sanitize rendered model Markdown with DOMPurify.

## Verification

Run the full check suite before submitting a PR:

```sh
pnpm run verify
```

This runs `format:check` (Oxfmt), `lint` (type-aware Oxlint), `typecheck` (`tsc --noEmit`), `test` (Vitest), and `build` (esbuild). Use `pnpm run format` to auto-format changes.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

- `feat(scope): ...` — user-facing feature
- `fix(scope): ...` — bug fix
- `perf(scope): ...` — performance improvement
- `refactor(scope): ...` — internal restructure with no behavior change
- `docs(scope): ...` — documentation updates
- `test: ...` — test additions or updates
- `chore:` / `ci:` — tooling and workflow maintenance

Keep commit subjects clear and concise: [`cliff.toml`](cliff.toml) (`git-cliff`) turns commit subjects directly into GitHub Release notes.

## Cutting a release (maintainers)

Releases are cut from `main` with an explicit version-bump commit and matching Git tag:

```sh
pnpm version patch --no-git-tag-version   # or minor / major
git add package.json
git commit -m "chore(release): v<version>"
git push origin main
git tag v<version>
git push origin v<version>
```

- `package.json` is the single source of truth; `scripts/build.mjs` stamps the version into `dist/manifest.json`.
- `chore(release): v<version>` is automatically skipped in generated release notes.
- Pushing `v<version>` triggers [`.github/workflows/release.yml`](.github/workflows/release.yml), which verifies the tag matches `package.json`, runs `pnpm run package`, generates release notes with `git-cliff`, publishes the GitHub Release with `hn-parallax-<version>.zip`, and uploads + submits the zip to the Chrome Web Store via `scripts/publish-store.mjs`.
- See [docs/chrome-web-store.md](docs/chrome-web-store.md) for the one-time Chrome Web Store API setup and store listing reference.

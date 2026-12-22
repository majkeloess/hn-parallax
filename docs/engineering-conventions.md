# Engineering conventions

These conventions guide module design, boundary safety, and verification across HN Parallax.
[Architecture](architecture.md) defines the module map and MV3 trust boundaries, and [TypeScript conventions](typescript-conventions.md) defines type and validation rules.

## Prevent technical debt

Existing debt is a constraint to handle, not a pattern to repeat. Prioritize a maintainable, verified change over code volume.

- Fix root causes within the owning module instead of copying workarounds across callers.
- Remove obsolete paths and dead code in the same change once callers are migrated.
- Use fallbacks for genuine domain states (such as an HN self-post when an article URL is unreachable), not to hide broken assumptions.
- When a recurring mistake can be prevented by a type, Zod schema, lint rule, or behavior test, enforce it there rather than add another prose instruction.

### Keep comments for facts the code cannot express

Prefer clear names, types, and control flow over explanatory comments. Keep a comment only for a non-obvious constraint, external API quirk, security invariant, or trade-off that the code cannot express. Avoid routine narration, section banners, and commented-out code.

## Design deep modules

A deep module hides substantial behavior behind a small, clear public interface.

- Group code by domain responsibility (`hn`, `article`, `llm`, `extension`) or MV3 surface (`background`, `content`, `digest`, `options`), never in a catch-all `lib/` or `types.ts` folder.
- Keep `src/` flat (one directory level deep) and co-locate HTML/CSS with the MV3 surface that owns it.
- Expose deliberate `#subpath` entry points in `package.json`; keep internal helpers private to their folder.
- Add an abstraction only when it removes complexity from callers or isolates a real boundary. A pass-through wrapper does not justify a new file.
- Separate pure state transitions (e.g., `src/digest/state.ts`) from DOM or Chrome API wiring so complex orchestration stays unit-testable.

## Preserve MV3 security invariants

- Never read, store, or transmit API keys from the content script.
- Only trusted extension surfaces (`src/digest/` for streaming, `src/background/` for model listing) call AI providers directly.
- Treat article HTML, titles, URLs, and Hacker News comments as untrusted input: validate URLs against SSRF/private networks, escape prompt delimiters, and sanitize all rendered model Markdown with DOMPurify.
- Keep `public/manifest.json` permissions minimal (`storage`, `http://*/*`, `https://*/*`, content script only on `https://news.ycombinator.com/*`).

## Use selective TDD and behavior tests

- Write behavior tests at public module interfaces and state boundaries (`test/`).
- Assert on returned domain values, discriminated-union states, and externally visible side effects rather than private helpers.
- Replace external dependencies (fetch, Chrome runtime/storage) at deliberate boundaries instead of mocking internal module structure.
- Always run `pnpm run verify` (`format:check`, `lint`, `typecheck`, `test`, `build`) before considering a change complete.

## Sources

Adapted from Matt Pocock's engineering and agentic codebase guidance:

- [How to make codebases AI agents love](https://www.aihero.dev/how-to-make-codebases-ai-agents-love)
- [A complete guide to AGENTS.md](https://www.aihero.dev/a-complete-guide-to-agents-md)
- [AGENTS.md format](https://agents.md/)

# TypeScript conventions

These conventions apply across `src/` and `test/`. [Engineering conventions](engineering-conventions.md) covers module design and verification.

## Use strict compiler and lint checks

`tsconfig.json` enables `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, and `verbatimModuleSyntax`.
`.oxlintrc.json` runs type-aware Oxlint rules (`no-explicit-any`, `no-unsafe-*`, `no-unsafe-type-assertion`, `no-floating-promises`, `no-misused-promises`, `no-non-null-assertion`, `import/no-cycle`).

- Never suppress compiler or lint diagnostics with `any`, `!`, or unchecked `as` casts.
- For DOM element lookups, narrow at runtime with `instanceof` (`byId('settings', HTMLFormElement)`) rather than casting.
- Run a real typecheck (`pnpm run typecheck`) alongside bundling; esbuild strips types without checking them.

## Parse external data at the boundary with Zod

Treat Algolia API JSON, AI provider responses, `chrome.storage.local` records, and `chrome.runtime` / port messages as `unknown` until validated.

- Validate untrusted inputs with Zod schemas at module boundaries before internal logic touches them.
- Derive TypeScript types from the authoritative Zod schema (`z.infer<typeof schema>`) when a schema owns the shape.
- Keep boundary parsing in one place per external source so internal functions can rely on validated domain types.

## Model states that can actually occur

- Use discriminated unions for mutually exclusive outcomes (`ArticleResult`, `SectionState`, `RuntimeResponse`, `PortServerMessage`, `RuntimeRequest`).
- Avoid structs with independent booleans or parallel nullable fields that allow contradictory states.
- Switch exhaustively over closed unions with a `never` check so adding a variant forces a compile-time decision.

## Make public types readable

- Prefer `type` for domain data and unions; use `interface` only when declaration merging or object extension is needed.
- Declare explicit parameter and return types on module-level exported functions so callers can read the contract without inspecting the implementation.
- Use `import type` for type-only imports.
- Import across modules only through `package.json` `#subpath` entry points (`#hn`, `#article`, `#llm/prompts`, `#llm/providers`, `#extension/*`).

## Sources

- [Matt Pocock on type versus interface](https://www.totaltypescript.com/type-vs-interface-which-should-you-use)
- [Matt Pocock on declaring return types](https://www.totaltypescript.com/should-you-declare-return-types)
- [TypeScript `noUncheckedIndexedAccess`](https://www.typescriptlang.org/tsconfig/noUncheckedIndexedAccess.html)
- [TypeScript `exactOptionalPropertyTypes`](https://www.typescriptlang.org/tsconfig/exactOptionalPropertyTypes.html)

# Adopt TypeScript and Vitest Browser Mode for the Protected Web Client

The hand-written Protected Web Client in `apps/web` is strict TypeScript, and its browser tests run in Vitest Browser Mode on the installed Google Chrome Stable, with no Chromium fallback and no skip when Chrome is missing, because acceptance requires the real Google Chrome Stable channel. A test reaches a privileged browser operation only through a fixed, typed Browser Command, and not through a hand-written Chrome launcher or DevTools harness, because a broad command would move the old unsafe harness behind a new name.

## Considered options

- A partial migration with `allowJs`. Rejected, because it makes mixed-language debt a permanent boundary.
- A separate `vite preview` server for the exact-dist tests. Rejected, because the test orchestrator and the exact-dist application then have different origins.

## Consequences

- A generated TypeScript declaration can change the derived TypeScript artifact digest and the fixture-corpus digest. This deterministic digest drift is permitted when the generated runtime exports, the HTTP and DTO meaning, the generated-client revision, and `web_client_contract_revision` do not change.
- An external or persisted value enters Web Client code as `unknown`, and a validation seam narrows it before use. A generated declaration of the expected DTO does not replace that runtime validation.
- Browser isolation is per test file, so a scenario with persistent browser state has its own file and a deterministic setup and cleanup of the database, cookies, session storage, and IndexedDB.

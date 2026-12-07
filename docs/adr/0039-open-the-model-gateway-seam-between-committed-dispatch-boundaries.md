# Open the Model Gateway Seam Between Committed Dispatch Boundaries

Before Stage 4, the fake model path ran inside the serializable transactions of the PostgreSQL adapter, where a real HTTP request cannot occur, because ADR 0005 requires a committed Context Assembly Manifest before a disclosure and ADR 0007 permits external I/O only in the Worker. One Model Gateway module in `storyos-application` owns the dispatch sequence of each model destination request (Create, Retrieve, and Abort): it commits a dispatch claim before the exchange and keeps no transaction open during it, and it reaches each model destination through a Model Provider Adapter behind one seam with a `prepare` operation and an `exchange` operation, so that the real route and the Contract-Faithful Fake Destination use the same sequence that Stage 3 proved. The adapter resolves the credential in `prepare`, so a missing credential is a refusal before the dispatch claim and not an Outbound Disclosure Event with an unknown outcome.

## Considered options

- An HTTP client in `storyos-adapter-postgres`. Rejected, because a persistence crate would own external I/O and credentials next to the serializable transaction code.
- A separate real-model phase sequence. Rejected, because the Stage 3 proof would not apply to the real path.
- One adapter operation with no preparation step. Rejected, because a missing credential would appear after the dispatch claim.

## Consequences

- The in-process Worker of the Server uses only the fake adapter, and never in place of another adapter, so the Server process holds no Provider credential and the real route needs the separate Worker binary.
- A new Contract Fault Point uses the injected observer of the Model Gateway, and not an environment variable in an adapter crate.

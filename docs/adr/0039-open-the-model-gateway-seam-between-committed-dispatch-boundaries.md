# Open the Model Gateway Seam Between Committed Dispatch Boundaries

The fake model path ran inside the serializable transactions of the PostgreSQL adapter, where a real HTTP request cannot occur. One Model Gateway module in `storyos-application` now owns the dispatch of each model request. It commits a dispatch claim before the exchange and keeps no transaction open during it. It reaches each model destination through one Model Provider Adapter seam, so the real route and the fake destination use the same sequence. The adapter resolves the credential in `prepare`, before the claim, so a missing credential is a refusal and not a disclosure with an unknown outcome.

## Considered options

- An HTTP client in `storyos-adapter-postgres`. Rejected, because a persistence crate would own external I/O and credentials.
- A separate sequence for the real model. Rejected, because the tests of the fake path would not prove it.

## Consequences

- The in-process Worker of the Server uses only the fake adapter, so the Server process holds no Provider credential.

# Own Release 1 Storage Activation Outside the Runtime

A maintenance owner, the `storyos-storage` binary of the release package, activates the storage before any Server or Worker traffic and persists the ledger and the activation record; the Server and the Worker only read that proof, refuse to start or claim work without it, and never run DDL. The `storyos_runtime` role has no migration authority, and DDL at listener bind would hide a missing production owner, so the runtime proof is the ledger fact that the maintenance owner wrote, and not a sidecar file or a schema version.

## Considered options

- Adoption of a non-empty database that has a schema or roles but no accepted ledger. Rejected: activation requires a new installation.
- The SQL files as a loose directory beside the Server. Rejected, because a transferred package has no Git tree, and a second SQL list can drift from the checksums.

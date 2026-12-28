# Generate the Contract Artifacts From One Operation Table

A Route Catalog kept by hand repeated the facts of the Operation Registry, and each operation family had its own copy of one OpenAPI, JSON Schema, and TypeScript template. `OPERATION_TABLE` in `storyos-contracts` now has one row for each public operation, and one writer derives each generated artifact from it. So a change of an operation edits one row, and each artifact states the served contract.

## Considered options

- A Route Catalog kept by hand and checked against the registry. Rejected: each route change edits two files.
- Planned operations in the Route Catalog with a marker. Rejected: a client must not expect an operation that the Server does not serve.
- Schema patches as `schemars` attributes. Rejected: their output is not proved identical to the patched output.

## Consequences

- A refactor of the generator must give the same bytes. The check does not show a difference, because it compares only the present source with its present output.
- The Route Catalog has only facts that the program uses. Its Event schemas stay, because the identity of the storage activation takes the digest of this file.
- The writer emits no file that has no reader.

# Generate the Contract Artifacts From One Operation Table

A hand-kept Route Catalog repeated the facts of the Operation Registry and listed planned operations as served, and the hand-written artifacts modules of the operation families were near copies of one template of OpenAPI, JSON Schema, and TypeScript text. The Operation Registry is one table, `OPERATION_TABLE` in `storyos-contracts`, with one row for each public operation in the declared order, and one writer derives the OpenAPI document, the JSON Schema files, the TypeScript client and declarations, the Route Catalog, and the golden-wire fixtures from it. Thus a change of the contract facts of an operation edits one row, and each generated artifact states the served contract.

## Considered options

- Keep the Route Catalog as a reviewed hand-kept input, and check it against the registry. Rejected: each route change edits two files, and the registry produces the served OpenAPI document and client, so it is the served contract.
- Keep the planned operations in the generated Route Catalog with a planned marker. Rejected: the protocol document holds the plan, and a client must not expect an operation that the Server does not serve.
- One artifacts module of `fn` values for each operation family. Rejected: the modules were near copies of one template, and each wrote by hand the OpenAPI text that its registry entry already held.
- Schema patches as `schemars` attributes on the Rust types. Rejected: the attribute output of schemars is not proved byte-identical to the patched output.

## Consequences

- A refactor of the generator keeps each file under `generated/` byte-identical.
- A hand field of a row does not repeat a fact that the registered operation holds, and a row does not repeat a patch that the shared schema helpers apply to each schema.
- The Route Catalog has only the name, the method, the path, and the response schema of each operation, and the schemas of each Event kind. The Events stay because the identity of the storage activation takes the digest of this file, so a changed Event schema gives a new identity. The owners, the preconditions, the error profiles, and the capability coverage are deleted: a person wrote each one by hand, and no program compared them with the Server.
- The writer emits no file that has no reader. For example, it emits no request schema file for a GET or stream operation.

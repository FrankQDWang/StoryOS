# Derive Release 1 Contract Artifacts From One Operation Registry

On 2026-10-04 the author accepted this decision. One Operation Registry in `storyos-contracts` lists the public operations, and the generator produces each contract artifact from it. The registry is the operation table `OPERATION_TABLE` of [ADR 0081](0081-generate-the-contract-artifacts-from-one-operation-table.md). The Rust generator stays the only owner of the checked-in artifacts.

## Context

At `main` `6c69595c`, `release1_artifacts.rs` and `release1_fixture_corpus.rs` referred to the per-operation artifacts modules more than 500 times through hand-written lists. A new operation needed one line in six or seven lists. Each list had a different order, so each generated artifact had a different operation order, and no source owned that order.

## Decision

- The registry order is the declared order of the registry ([ADR 0074](0074-generate-the-route-catalog-from-the-operation-registry.md)).
- Every generated artifact follows the registry order. The OpenAPI generator puts the method blocks that share one path under one path key, at the position of the first block. The TypeScript declaration file puts the shared domain types that no single operation owns first, and joins the type fragments with one blank line.
- An operation that the reviewed contract graph does not contain declares this explicitly in its registry entry.
- The change from the earlier orders changed the order of entries in the aggregate artifacts and the derived artifact digests once. The two protocol-profile golden fixtures changed only in their derived digest values. It did not change any schema file, any other fixture file, the set of entries in any artifact, `CONTRACT_REVISION`, the generated-client revision, or the Web Client contract revision. [ADR 0015](0015-adopt-typescript-and-vitest-browser-mode-for-the-protected-web-client.md) permits this deterministic digest drift. After that change, a refactor of the generator keeps `generated/` byte-identical.

## Considered options

- Frozen order tables that keep the earlier orders, with new operations at the end, were rejected. They keep accidental history as permanent data for every later reader.
- An order rank for each artifact in each registry entry was rejected. Each new operation would have to choose many ranks.

## Consequences

- A change of the registry order changes the generated order and the derived digests.

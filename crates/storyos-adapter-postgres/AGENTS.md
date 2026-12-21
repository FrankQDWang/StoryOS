# storyos-adapter-postgres

This file adds the subtree rules for the `storyos_runtime` store. The root `AGENTS.md` still applies.

## Connection reuse

`PostgresProjectReader` owns one `ConnectionPool` (`connection_pool.rs`). Every request and Worker claim checks out a `PooledClient`, and a settled client returns to the pool on drop. ADR 0031 records the decision.

- Each connection is a `statement_cache::Client` with its prepared statements. A second run of one statement text on one connection sends no prepare step, and the statements end with their connection. Name `statement_cache::Client`, `Transaction`, and `GenericClient`, and not the `tokio_postgres` types, so that each statement uses the cache. The cache keeps at most `STATEMENT_CAPACITY` statements for each connection and closes the statement of the oldest use first, so a statement text that the code builds from data cannot grow it.
- Get a runtime connection only through `connect()` or `connect_challenge()`. `connection_pool.rs` owns the one connect path of production code: `connection_pool::open` for a pool connection, and `connection_pool::listener` for the listener connection. It connects with verified TLS when the URL says `sslmode=require` ([ADR 0104](../../docs/adr/0104-run-the-personal-instance-of-the-author-on-the-hosted-topology-with-a-proxy-password-the-model-key-on-the-server-and-a-frozen-baseline.md)). Do not connect with `tokio_postgres::connect`, `Config::connect`, `NoTls`, or `VerifiedTls` outside `connection_pool.rs`. The startup gate in `storage_activation_proof.rs` and the Storage Activation in `storage_activation.rs` also call `connection_pool::open`. They run before a pool exists or outside it. The listener connection (`listener_connection.rs`) has the same TLS rule. It is not a connection of the pool, and it runs only `LISTEN` and the liveness statement.
- Run `BEGIN`, `START TRANSACTION`, `COMMIT`, `END`, `ROLLBACK`, and `ABORT` only through `batch_execute` on a `PooledClient`. That method records the transaction state; a `BEGIN` through `execute`, `query`, or `simple_query` is not recorded, so the pool can hand an open transaction to the next request.
- `Client::transaction()` stays valid on a `PooledClient`, because its guard rolls back on drop before the pooled client returns ([ADR 0031](../../docs/adr/0031-reuse-runtime-connections-with-statement-tracked-transaction-state.md)).
- A helper that runs transaction control takes `client: &PooledClient`. A helper that takes `&statement_cache::Client` or `impl GenericClient` does not run transaction control. It runs inside a transaction that its caller owns, or it runs one autocommit read such as the Storage Activation proof read.
- Pass `&*client` when a `PooledClient` goes to a helper that takes `impl GenericClient`.
- Set scope only with transaction-local `set_config(..., true)`. Session-level state would survive a settled transaction and reach the next checkout.
- `storage_activation.rs` is the maintenance owner. It runs on its own admin connection that never enters the pool, so these rules do not apply to it.
- `python3 scripts/verify-transaction-control-receivers.py` checks these rules from the source text, also the names of the driver types. It does not read `execute` or `query` calls with a non-literal statement. `make check-fast` runs the check.

## Decisions

A rule that decides product behaviour is a function of `storyos-core` or `storyos-application`. Examples are the item that a request sends, the form of that item, and the next state of an AgentRun. This crate gives the stored facts to the function and stores its result. A ticket that changes an AgentRun phase first moves the decisions of that phase out of this crate.

## Run one PostgreSQL test locally

The `#[ignore]` tests in this crate and the `node-postgresql` Vitest project read `STORYOS_TEST_DATABASE_URL`, `STORYOS_TEST_ADMIN_DATABASE_URL`, and `STORYOS_TEST_POSTGRES_CONTAINER`. `make check` sets them. For one test, use the command-owned database:

```sh
make release-package  # needs a clean worktree
scripts/dev-postgres.sh run cargo test -p storyos-adapter-postgres --lib -- --ignored connection_pool
scripts/dev-postgres.sh run cargo test -p storyos-adapter-postgres --test project_scope -- --ignored
scripts/dev-postgres.sh run pnpm --dir apps/web exec vitest run --project node-postgresql test/node-postgresql/update-project-http.integration.test.ts
```

Each `run` uses a new fixture and removes its database when the child exits. Run `verify-project-scope.sh` through `make check-full` only. It owns the input oracles and the file order.

## Test IDs

The tests share one database, so two tests must not make the same ID. `python3 scripts/verify-store-test-leads.py` reads the hex values of each test as the ID suffixes that it claims, and fails when two tests claim one suffix. Its message gives free Fixture leads. The check refuses a lead that a test computes from a count, such as a range or an added index: name each lead in a list, or use `lead_prefix`, `lead_suffix`, or `block_suffix` of `src/shared_tests/test_leads.rs`. `make check-fast` runs the check.

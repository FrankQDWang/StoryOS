# Squash the Migrations Into One Baseline and Derive the Storage Identity

The PostgreSQL adapter replayed 103 migration files that dropped and added the same constraints and functions many times, and the storage identity came from a hand-kept catalog with hand-refreshed digests that no tool checked. While no database held data, one baseline file replaced the 103 files, and the build script derives the storage identity from the files of the migrations directory. Thus the migrations directory is the one source of the schema and of its identity.

## Considered options

- Lookup tables with foreign keys for the closed lists. Rejected: a foreign key trigger is off under `session_replication_role = replica`, which tests use to write damaged rows, and a foreign key to a table under row-level security failed validation once during activation.
- PostgreSQL enum types for the closed lists. Rejected: a value cannot be removed without a type rebuild, and command kinds are removed.
- Remove the database-side shape constraints. Rejected: they are defense in depth, and tests drop and restore them by name.
- A generated catalog of the activated schema under `generated/`. Removed: each migration changed it as a copy, and only a test of the copy read it.

## Consequences

- A test asks the activated database for each table that does not keep the rows of a Project apart, and it compares them with a named list.
- The closed lists that grow when an operation, an event, a Receipt result, a run state, or a model role is added are PostgreSQL domains over `text`. A domain keeps CHECK semantics, so a damaged row written under `session_replication_role = replica` still gets a refusal. Each other closed list stays a plain CHECK constraint, also a state list that two or more columns carry.
- `tokio-postgres` does not bind a Rust string to a domain, so a statement parameter that a domain column receives directly has a `::text` cast.

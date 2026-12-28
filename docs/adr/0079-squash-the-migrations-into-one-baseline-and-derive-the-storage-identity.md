# Squash the Migrations Into One Baseline and Derive the Storage Identity

The adapter replayed 103 migration files that changed the same constraints many times, and a person kept the storage identity by hand. While no database held data, one baseline file replaced them, and the build script derives the storage identity from the migrations directory. So that directory is the one source of the schema and of its identity.

The closed lists that grow with an operation, an event, a Receipt result, a Run state, or a model role are PostgreSQL domains over `text`. A domain refuses a wrong value also under `session_replication_role = replica`, which tests use to write damaged rows. Each other closed list is a CHECK constraint.

## Considered options

- Lookup tables with foreign keys. Rejected: a foreign key is off under `session_replication_role = replica`, and one to a table with row-level security failed its validation.
- PostgreSQL enum types. Rejected: a value cannot be removed without a rebuild of the type.
- No shape constraints in the database. Rejected: they are defense in depth.

# Adopt a PostgreSQL Service and Project Isolation Boundary

StoryOS is one deployment-independent service on PostgreSQL, so that a local instance for one author and a later cloud instance for many Users run the same logical service. Each project-scoped operation, record, reference, index, cache, and disclosure binds one trusted `ProjectScope { owner_user_id, project_id }`, and a missing, caller-asserted, or mismatched scope fails closed. Ownership, isolation keys, and retrieval and cache namespaces are expensive and unsafe to add after real novel data exists, so this boundary comes first, and accounts, teams, and collaboration wait for their own contract.

## Considered options

- A directory with one SQLite database for each Project. Rejected, because it leads to storage, index, cache, and recovery designs for one local process and one User.
- A process-global current User. Rejected, because cross-project retrieval and cache mixing become possible when the service hosts more Users.
- Separate `UserId` and `AuthorId` identities. Rejected, because one Project has one owning User, and a pen name is project content, not an authorization identity.

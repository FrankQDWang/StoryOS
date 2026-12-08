# Give the Connection Pool a Maximum, and Let a Store Operation Wait for a Connection

The connection pool of ADR 0031 opened a new connection when it had no idle one, with no maximum, so on the personal instance the session pooler (15 client connections for the runtime role) refused the next connection, and some reads of a burst of Proposal reads got `503 project_store_unavailable`. Each pool has a maximum (`STORYOS_DATABASE_MAX_CONNECTIONS`, default 8) that counts each of its connections in use, idle, or in its open, and when the maximum of connections is in use, a checkout waits, in the order of arrival, for a free connection, with no time limit. The pooler limit is a fact of the provider plan and a `503` with a client retry keeps the cause, and the author does not want a time limit because it is a tuned number, while a request that the client leaves drops its future and so ends its wait.

## Considered options

- One shared pool for the Server and its in-process Worker. Not decided: ADR 0031 deferred it, and the personal instance runs no in-process Worker.

## Consequences

- With a maximum and a wait, a path that holds one pooled connection while it takes a second one from the same pool can wait forever. No path of the product may do this.
- The maximum applies to each pool, so a Server with the in-process Worker has two pools and can have two times the maximum. A deployment that runs it on a pooler with a small limit sets `STORYOS_DATABASE_MAX_CONNECTIONS`.

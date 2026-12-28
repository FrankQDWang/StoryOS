# Give the Connection Pool a Maximum, and Let a Store Operation Wait for a Connection

The first connection pool had no maximum, so a burst of reads opened more than the 15 connections that the session pooler gives, and some reads got `503 project_store_unavailable`. Each pool now has a maximum (`STORYOS_DATABASE_MAX_CONNECTIONS`), and at the maximum a store operation waits for a connection in the order of arrival, with no time limit, because the author wants no tuned number. A connection returns to the pool only when `PooledClient::batch_execute` recorded no open transaction on it, because the driver does not tell the transaction state.

## Considered options

- A larger limit of the pooler. Rejected: the limit is a fact of the provider plan.
- A `503` with a retry of the client. Rejected: the cause stays, and each client must repeat the retry.
- A pool crate, for example `deadpool-postgres`. Rejected: each one needs the transaction state from each call site.
- A `ROLLBACK` at each return. Rejected: it hides which code left a transaction open.
- One pool for the Server and its in-process Worker. Deferred, so such a Server can have two times the maximum.

## Consequences

- No path of the product may hold one pooled connection while it takes a second one, because it can then wait forever.
- An external pooler in transaction mode needs a new review of the session state that stays after a transaction.

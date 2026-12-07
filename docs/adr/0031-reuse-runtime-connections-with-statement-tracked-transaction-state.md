# Reuse Runtime Connections With Statement-Tracked Transaction State

`PostgresProjectReader` owns one process-local connection pool, and a connection goes back to the pool only when `PooledClient::batch_execute` recorded no open transaction on it, because `tokio_postgres::Client` does not expose the transaction status that PostgreSQL reports. Before this decision each protected request opened two new connections and the Worker opened two more at each poll, and under the verify load the Server sometimes answered `project_store_unavailable`.

## Considered options

- A pool crate such as `deadpool-postgres` or `bb8`. Rejected, because each needs a recycle hook or a typed transaction guard at each call site to know the transaction state, and a new dependency needs its own review.
- A `ROLLBACK` at each return of a connection. Rejected, because PostgreSQL logs a warning for each `ROLLBACK` outside a transaction, and the reset hides which site left a transaction open.
- One pool for the Server and its in-process Worker. Deferred.

## Consequences

- An external pooler in transaction mode needs a new review of the session state that stays after a settled transaction.

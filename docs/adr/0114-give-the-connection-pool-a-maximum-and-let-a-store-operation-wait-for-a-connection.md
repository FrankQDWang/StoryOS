---
status: accepted
---

# Give the Connection Pool a Maximum, and Let a Store Operation Wait for a Connection

The author approved the fix of [A Suggestion Shows With No Accept and No Reject Control When the Server Opens More Database Connections Than the Pooler Allows](https://github.com/FrankQDWang/StoryOS/issues/2102) on 2026-12-06 in conversation. [Give the Connection Pool a Maximum, and Let a Store Operation Wait for a Connection](https://github.com/FrankQDWang/StoryOS/issues/2104) implements it. This ADR changes one sentence of [ADR 0031](0031-reuse-runtime-connections-with-statement-tracked-transaction-state.md), in its section "Consequences":

> The idle set holds at most eight connections per pool and has no idle lifetime and no liveness probe.

The new sentence: "A pool holds at most its maximum of connections, in use and idle (this ADR), and it has no idle lifetime and no liveness probe." Each other part of ADR 0031 stays.

## Context

Before this ADR, `ConnectionPool::checkout` took an idle connection, or else it opened a new connection. The pool had no maximum, and it did not wait for a connection. It kept at most 8 idle connections.

The session pooler of the database project of the personal instance ([ADR 0104](0104-run-the-personal-instance-of-the-author-on-the-hosted-topology-with-a-proxy-password-the-model-key-on-the-server-and-a-frozen-baseline.md) section 5) allows 15 client connections for one role and one database. This is the pool size of the pooler, and the vendor sets it for the compute size of the project. In the quiet state, the Server held 9 connections (8 idle and its listener connection of [ADR 0112](0112-wake-the-worker-and-the-server-with-a-database-notification-and-push-the-run-read-to-the-page.md) section 3), and the Worker held 2 or 3. Thus the Server could open 3 more. The open of the next connection failed, and that request got `503 project_store_unavailable`.

The measurement of issue 2102 on 2026-12-06, with N reads of one Proposal at the same time on the personal instance:

| N | 2 | 4 | 6 | 8 | 10 | 12 | 14 | 16 | 20 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Answers `200` | 2 | 4 | 6 | 8 | 10 | 11 | 11 | 13 | 11 |
| Answers `503` | 0 | 0 | 0 | 0 | 0 | 1 | 3 | 3 | 9 |

The editor sent 22 Proposal reads in 0.6 s at each page load of a Chapter with 11 Proposals. When one of them got `503`, a suggestion showed with no Accept and no Reject control.

## Decision

### 1. One number

The maximum of a pool counts each connection of the pool: in use, idle, and in its open. The pool keeps a returned connection idle, as before, and the idle connection keeps its place. The separate limit of 8 idle connections goes away, because the maximum is that limit also.

| Case of a checkout | Result |
| --- | --- |
| An idle connection is in the pool | The checkout takes it. |
| No idle connection, and fewer connections than the maximum | The checkout opens a connection. |
| No idle connection, and the pool has its maximum | The checkout waits. It opens no connection, and it does not fail. It gets a connection, or the place of a connection, when one comes free. The waiting checkouts get them in their order. |
| The open of a connection fails | The checkout returns the existing database error (`503` for a request). The place of that connection is free again at once. |
| The caller of a waiting checkout goes away (the request future is dropped) | The checkout takes no connection, and no place is lost. |
| A connection does not come back to the pool (it is in a transaction at its drop, or it is closed) | The pool closes the connection: it stops the task that drives the connection, and the socket closes, also while a statement waits for its answer. Then its place is free. No checkout opens a connection in that place before the close. This is the same for a closed connection, because its socket can stay open until its task ends, and for a drop on a thread with no Tokio runtime. The maximum counts the open sockets of the pool. What the database does with the session after the socket closes is not a part of the pool. |

### 2. The setting

`STORYOS_DATABASE_MAX_CONNECTIONS` is an optional number of the Server and of the Worker binary, in the typed settings of [ADR 0050](0050-load-server-and-worker-settings-through-one-typed-settings-layer.md). The value is a number from 1 to 65,535, and the default is 8. `MaxConnections` of `storyos-adapter-postgres` is its one place in the code, and its type holds only a value of that range. The value `0`, a value above 65,535, and a value that is not a number refuse the start, and the error names the variable.

### 3. One pool, one maximum

The maximum applies to each pool. A Server with the in-process Worker (`STORYOS_WORKER` not `0`) has two pools, so that process can have two times the maximum. The listener connection and the short connection of the start gate (the Storage Activation proof before the start) are not in a pool.

### 4. The personal instance

`install.sh` writes the value 8 into `server.env` and the value 4 into `worker.env`. The Server of the instance runs with `STORYOS_WORKER=0`, so it has one pool. With one listener connection for each process, the sum is 14 of the 15 connections that the session pooler allows for the runtime role. The two values are constants of the deployment scripts, and `instance.env` gets no new input. The one-time commands of the Worker binary (`--rebuild-passage-index` and `--listen`) use a pool with the maximum of `worker.env`. The start gate of each process opens one more connection for a short time before the pool and the listener connection exist.

### 5. No time limit for the wait

A wait has no time limit. A request that the client leaves drops its future, and that ends its wait (row 5 of the table). A time limit is a tuned number, and the author does not want one. A wait shows as the time of the request span ([ADR 0047](0047-write-server-and-worker-diagnostic-projections-as-json-lines-to-stderr.md)), and the diagnostic lines get no new field.

### 6. No path holds two

With a maximum and a wait, a path that holds one pooled connection while it takes a second one can stop forever: each connection is then held by a caller that waits for a second. No path of the product does this. Two paths did it before this ADR, and now they release their first connection before they take the second:

- `resolve_apply_author_edit_outcome`, the outcome query of an Author Edit, before the replay of a settled Admission and before the settlement of an open Admission.
- `mark_each_passage_index_work`, the mark of `storyos-worker --rebuild-passage-index`, before the mark of each Project.

The proof that no other path does it is the diagnosis of issue 2104: a run of the store tests and the HTTP tests with the maximum 1, in which a path that holds two connections stops. A test with the maximum 1 for each of the two paths keeps them so.

## Considered options

- **A larger limit of the pooler.** Rejected. The limit of the plan is a fact of the provider, and a pool with no maximum fails at each limit.
- **A `503` with a retry of the client.** Rejected. The cause stays, and each client must repeat the retry.
- **A time limit of the wait.** Rejected by item 5.
- **One shared pool for the Server and its in-process Worker.** Not decided here. ADR 0031 deferred it, and the instance runs no in-process Worker.

## Consequences

- At most 14 connections of the runtime role are open on the personal instance when no one-time command of the Worker binary runs. The operations document gives the budget and the steps before a one-time command.
- A burst of requests above the maximum waits for a connection and does not fail. The order of the waiting checkouts is their order of arrival.
- A Server with the in-process Worker and the default maximum can have 2 × 8 pooled connections. A deployment that runs it on a pooler with a small limit sets `STORYOS_DATABASE_MAX_CONNECTIONS`.

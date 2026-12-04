---
status: accepted
---

# Wake the Worker and the Server With a Database Notification, and Push the Run Read to the Page

The author decided the direction on 2026-12-04 in conversation, after a measurement on the personal instance and a review of the options. The author refused a shorter poll interval: the product has no users yet, so the cause must go, and no tuned number stays in its place. The coordinator decided the numbers of this ADR, and the author approves them with this ADR. This ADR replaces section 3 of [ADR 0109](0109-show-the-text-that-the-model-writes-in-the-assistant-panel-while-a-run-works.md) and the idle wait of the Worker of [Make the Idle Worker Wait Longer Between Its Questions to the Database, to a Limit of 1 Second](https://github.com/FrankQDWang/StoryOS/issues/2063). It adds one form to the writer of [ADR 0081](0081-generate-the-contract-artifacts-from-one-operation-table.md) (section 5). It does not change [ADR 0022](0022-prefer-widely-validated-hosted-infrastructure.md).

## Context

Each process of StoryOS learns of a change only when it asks at a fixed time. Three places ask:

| Who waits for what | How it learns today | Interval |
| --- | --- | --- |
| The Worker waits for work | It asks the database for each kind of work | 50 ms, doubled to a limit of 1 second while idle |
| The page waits for the progress of a Run | It reads the Run from the Server | 500 ms after each read (ADR 0109 section 3) |
| The editor waits for a new Proposal | Each Run read reports each Proposal of the Run again | With each Run read |

Measured on the personal instance on 2026-12-04 (package `0db3aed48a09`):

- **Start of a Run.** From the answer of the Run start request to the start of the Worker work: median 0.89 s, maximum 1.33 s (14 Runs). Before the longer idle wait: median 0.25 s, maximum 0.47 s (7 Runs).
- **Idle traffic.** One idle turn of the Worker sends 19 statements in series and receives approximately 2.2 KB. The database project sent 5.63 GB in a billing cycle with a quota of 5 GB, also on days with no use. A shorter idle wait and less traffic are opposite goals while the Worker polls.
- **Progress of a Run.** A Run of 19 s got 15 Run reads of approximately 0.55 s each. The answer shows in one step, and the composer opens again approximately 1.1 s after the answer.
- **Proposal reads.** [Start No Read of the Open Suggestions When a Run Read Has Nothing New for the Editor](https://github.com/FrankQDWang/StoryOS/issues/2072) owns the third row of the table. That fix is necessary with and without this ADR.

The Worker already commits the progress of a Model Attempt at 64 events or 500 ms ([ADR 0054](0054-stream-the-agent-plan-response-and-commit-events-at-64-or-500-ms.md), [ADR 0058](0058-commit-model-stream-events-in-a-read-committed-transaction.md)). The facts are in the database in time. The other processes learn of them late.

A probe on 2026-12-04 (the rehearsal machine, the trial database project, PostgreSQL 17.12, the session pooler, the admin role): a `pg_notify` on one pooler connection arrives at a `LISTEN` on another pooler connection, also after 300 s with no statement on the listening connection. The pooler gives one backend connection to a later client, so a listening client must keep its own connection. The probe did not prove a `LISTEN` with the runtime role, an idle time of hours, and a delivery time below 0.25 s. Section 7 gives these to the first ticket.

## Decision

### 1. Facts and hints

- A row in PostgreSQL is the fact. A Wake Notification is a hint that a fact changed. It carries no fact.
- A process takes no decision from a Wake Notification. It reads the rows, as today.
- A Wake Notification of a committed write that is lost, late, or repeated changes only the time at which a process reads the rows. No work and no Run state depends on it.
- PostgreSQL stays the only store and the only path between the Server and the Worker ([Server/Worker Separation Boundary](../glossary/deployment-and-recovery.md)). StoryOS adds no broker, no queue service, and no direct connection between the two processes.

### 2. The Wake Notification

A Wake Notification is a PostgreSQL notification (`pg_notify`) on one of two channels:

| Channel | Meaning | Payload | Listener |
| --- | --- | --- | --- |
| `storyos_work` | Work for the Worker can be there | Empty | The Worker |
| `storyos_run` | The Run read of one Run of the author can give a new answer | The Run digest | The Server |

- **Same transaction.** The transaction that writes the change sends the Wake Notification. PostgreSQL delivers it at the commit, and it delivers nothing for a transaction that rolls back.
- **`storyos_work`.** Each transaction that makes a row claimable for the Worker at once sends it: a Run start, a Steering Input for a paused Run, a cancellation of a Run with a Model Attempt in flight, an export request, and each other write that the specification lists. The rule is the same for a write of the Server and for a write of the Worker, so that a second Worker needs no change. A write that makes work due at a later time sends none: the turn of section 4 finds it.
- **`storyos_run`.** Each transaction that changes a row that the Run read of a Run that works reads sends it: the progress of a Model Attempt, a settled RunStep, the settlement of the Run, and a command of the author on the Run. A write for a Subrun sends it for the Run of the author that owns the Subrun.
- **The Run digest.** The payload of `storyos_run` is the SHA-256 digest of the Run ID of the Run of the author, as lowercase hexadecimal text. A payload has no Project ID, no Run ID, no text of the author, no model output, and no state value. A database role that listens thus learns no identifier and cannot find a Run from a payload ([trust boundaries](../foundation/storyos-service-client-external-trust-boundaries-threat-model.md): no existence oracle across a Project Scope). The Server compares the digest with the digests of the Runs that it watches.
- **One place for each kind of write.** The specification names, for each kind of write, the one place that sends the Wake Notification. A test lists each kind of work that the Worker claims and each write that changes the Run read, and it fails when one has no Wake Notification.
- **A commit that fails.** PostgreSQL refuses the commit of a transaction that sends a notification while its notification queue is full. Such a commit is a failed write as each other failed commit: no row changes, a command gets the problem of a store that is not available, and the Worker handles it as a failed store call. Section 3 keeps the queue empty and reports its use.

### 3. The listener connection

- The Worker and the Server each keep one listener connection to the database. It has the connection parameters of the process. It is not a connection of the connection pool ([ADR 0031](0031-reuse-runtime-connections-with-statement-tracked-transaction-state.md)), no command or query uses it, and it opens no transaction. Thus it does not hold back the notification queue.
- **One database session.** The listener connection must keep one database session for its life: a direct connection to PostgreSQL (the local setup) or a session pooler (the hosted setup). A pooler in transaction mode does not keep a `LISTEN`.
- **Order at the start.** The process sends `LISTEN` and waits for the answer of the database that the command completed. Only then it reads the rows. A write that commits after that answer gives a Wake Notification, and a write that committed before it is in the read.
- **Loss.** When the listener connection fails, the process opens a new one, completes `LISTEN` as at the start, and then reads the rows again. It tries each 1 second until the connection is there.
- **Liveness.** The process sends one statement on the listener connection each 30 seconds. The statement reads the use of the notification queue (`pg_notification_queue_usage`). A failure is a loss.
- The process records each loss, each new connection, and a queue use above 0.1 as a diagnostic line ([ADR 0047](0047-write-server-and-worker-diagnostic-projections-as-json-lines-to-stderr.md)).

### 4. The Worker

- After a turn that did work, the next turn starts at once, as today.
- After a turn that did no work, the Worker waits for the first of these: a Wake Notification on `storyos_work`, or 30 seconds. Then it does one turn.
- The 30 seconds are not only a recovery. Some work becomes due with time and with no write: a Run or an export whose lease expired, a row of the Memory work schedule whose due time came, and index work after its quiet time. The turn after 30 seconds finds this work and each work whose Wake Notification was lost.
- Thus work that becomes due with time starts at most 30 seconds after its due time. Today the limit is 1 second. For a Run or an export of a Worker that failed, the default lease is 30 seconds, so the next claim comes at most 60 seconds after the last renewal of the lease.
- The idle wait of 50 ms that doubles to 1 second goes away.
- The order of the claims in one turn does not change ([ADR 0094](0094-deliver-stage-7-with-one-project-instruction-and-agent-memory-as-typed-entries.md) section 5, [ADR 0095](0095-give-the-agent-the-whole-manuscript-through-host-tools-and-add-a-hybrid-search-with-pgvector-and-a-volcengine-embedding-model.md) section 4).
- More than one Worker can listen. Each Worker wakes, and the claim in the database decides which Worker gets the work, as today.

### 5. The Run Watch

The Run Watch is the Run read in a form that stays open. The Server sends the answer of the Run read again each time the Run changes.

- **Route.** `GET /api/v1/projects/{project_id}/agent-runs/{run_id}/watch` gives a response of the type `text/event-stream`. It admits a Run of the author, as the Run read.
- **Admission before each event.** The Server does the admission of the Run read at the open and again before each event: the Client Session Binding, the Host, the Origin, and the Project Scope of the request that opened the watch. When the admission fails, the Server ends the response and sends no event.
- **Events.** Each event has the JSON body of the Run read of that Run (`GetAgentRunResponse`), with the Run Preview while the Run works. No other event type exists. One comment line before each event gives the send time of the Server in UTC with milliseconds, for a measurement of the path.
- **Order at the start.** The Server registers the watch for the Run first. Then it reads the Run and sends the first event.
- **A change.** When a Wake Notification on `storyos_run` has the digest of the Run, the Server reads the Run and sends one event. One read runs at a time for one watch. Wake Notifications that arrive during a read give one more read after it, and not one read each.
- **A quiet watch.** When 15 seconds pass with no event of a watch, the Server reads the Run and sends one event. Thus the page gets the state of the Run at most 15 seconds late when a Wake Notification was lost, also while each connection stays open. This event is also the sign of life of the response. No other heartbeat exists.
- **The end.** When a read gives a Run that works no more, the Server sends that event and ends the response.
- **Loss of the listener.** After a new listener connection, the Server reads each watched Run again and sends one event to each watch.
- **Not the Project Activity Stream.** The Run Watch is a query answer that the Server pushes. It has no position, no cursor, and no replay, and it is no stream of facts. The Project Activity Stream stays the one canonical replay stream ([ADR 0009](0009-require-snapshot-resync-at-replay-generation-boundaries.md)). The Run Preview stays a display only (ADR 0109 section 4).
- **The Operation Registry.** The writer of ADR 0081 gets a fifth form, the watch form. It is the query form with the event-stream media: each event is the response body of the query operation that the row names. It adds no Snapshot query parameter and no Last-Event-ID header. The stream form and the contract of the Project Activity Stream do not change.

### 6. The page

- While a Run of the author that the page shows works, the page keeps one Run Watch for it. It sends no Run read on a timer.
- Each event goes through the path of a Run read answer. The page has one path for a pushed answer and for a read answer.
- **A Subrun in the drawer.** The read of a Subrun stays its own read (`GetSubrunResponse`), and the Run Watch does not carry it. While the drawer shows a Subrun that works, each event of the Run Watch of the Run of the author that owns it starts one read of that Subrun, one read at a time. The drawer sends no Subrun read on a timer.
- **Loss.** When the Run Watch ends before the Run settled, or gives no byte for 40 seconds, the page closes it and reads the Run one time with the Run read. When that read gives a Run that works, the page opens the Run Watch again. When it gives a Run that works no more, the page opens none. The wait before the next try is 1 second, doubled to a limit of 8 seconds, and an event sets it back to 1 second.
- A Run that settled is read with the Run read, as today.

### 7. Proof

The first ticket of the specification proves on the rehearsal machine, with the runtime role and the session pooler: a `LISTEN` of the runtime role gets a Wake Notification, the listener connection gets one after 8 hours with only its liveness statements, and the time from the commit to the arrival.

The route of section 5 adds to the Server and changes nothing for the page. Before the page change of section 6, the personal instance gets a package with that route, and a probe in Google Chrome keeps one Run Watch open through the reverse proxy and the proxy of the author for 10 minutes, with Runs in that time. For each event, the probe compares the arrival time in the browser with the send time of its comment line, after it measured the difference of the two clocks with plain requests. The work on section 6 stops, and the decision comes back to the author, when one event arrives more than 1 second after its send time, or when two events that the Server sent more than 1 second apart arrive together.

After the delivery, a measurement on the personal instance gives, before and after: the time from the Run start answer to the start of the Worker work, the time from a progress commit to its show on the page, the requests of the page for one Run, and the traffic of the database project for one day with no use.

## Considered options

- **A shorter idle wait for some minutes after work.** Rejected by the author. It keeps the poll, and its two numbers trade the wait against the traffic.
- **A local channel between the Server and the Worker** (a socket on the host). Rejected. It works only while the two processes are on one host, and it is a second path beside the database.
- **A database trigger on each table for the Wake Notification.** Not decided here. The specification selects, for each kind of write, a statement in the store function or a trigger, by the number of write paths.
- **The Project ID and the Run ID as the payload of `storyos_run`.** Rejected. Each database role that can connect can listen, and the identifiers show which Runs exist outside its Project Scope.
- **An empty payload on `storyos_run`.** Rejected. The Server then reads each watched Run for each write of each Run.
- **A heartbeat comment for a quiet watch.** Rejected. With a lost Wake Notification, the heartbeat keeps the response alive while the page shows an old state of the Run.
- **A Run Watch of a Subrun.** Rejected. The Run read does not admit a Subrun, and the drawer needs the Subrun read. The events of the Run of the author already say when a Subrun changed.
- **WebSocket.** Rejected. The page sends nothing on this path. Each command of the author stays an HTTP request.
- **A long poll of the Run read.** Rejected as the first selection. It passes each proxy, but each change costs one more request through the proxy of the author. It is the selection to examine again when the probe of section 7 fails.
- **The Project Activity Stream as a response that stays open.** Rejected for now. The Run Preview is not an activity event, and an open tail changes the replay contract of ADR 0009 and [ADR 0027](0027-separate-authority-history-floor-from-replay-floor.md). The Run Watch does not prevent it later.
- **The realtime product of the database vendor.** Rejected by ADR 0022. `LISTEN` and `NOTIFY` are a part of PostgreSQL.

## Consequences

- An idle Worker sends the statements of one turn each 30 seconds, and not each second. The estimate is approximately one thirtieth of the idle traffic of today. This is an estimate until the measurement of section 7.
- A Run starts when its Wake Notification arrives. Work that becomes due with time starts at most 30 seconds after its due time.
- One wait stays: while the one Worker does a step of a background Run, a new Run of the author waits for the end of that step, as today. This ADR does not change it.
- The page sends one request for the progress of a Run, and not one request each second. The answer and the settlement show when the Server sends them.
- A watch with no change costs one Run read of the Server each 15 seconds.
- The Server keeps the watches in its memory. A restart of the Server ends each watch, and the page opens it again.
- On a network path that holds back a streamed response, the page gets no byte. Its silence limit is 40 seconds, and then the one Run read of section 6 gives the state of the Run. The probe of section 7 proves the path of the personal instance. StoryOS has no second transport for such a path.
- A role that can connect to the database can listen to the two channels. It learns that work can be there and the digest of a Run that changed, and no identifier.
- The Glossary gets the terms Wake Notification and Run Watch.
- The read of the Run each 500 ms, the read of a Subrun each 2,000 ms, their tests, and the idle wait constants of the Worker go away with the tickets of the specification.

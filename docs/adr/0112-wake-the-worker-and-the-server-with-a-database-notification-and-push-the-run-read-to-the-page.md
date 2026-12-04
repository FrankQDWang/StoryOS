---
status: accepted
---

# Wake the Worker and the Server With a Database Notification, and Push the Run Read to the Page

The author decided the direction on 2026-12-04 in conversation, after a measurement on the personal instance and a review of the options. The author refused a shorter poll interval: the product has no users yet, so the cause must go, and no tuned number stays in its place. The coordinator decided the numbers of this ADR, and the author approves them with this ADR. This ADR replaces section 3 of [ADR 0109](0109-show-the-text-that-the-model-writes-in-the-assistant-panel-while-a-run-works.md) and the idle wait of the Worker of [Make the Idle Worker Wait Longer Between Its Questions to the Database, to a Limit of 1 Second](https://github.com/FrankQDWang/StoryOS/issues/2063). It does not change [ADR 0022](0022-prefer-widely-validated-hosted-infrastructure.md).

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

A probe on 2026-12-04 (the rehearsal machine, the trial database project, PostgreSQL 17.12, the session pooler): a `pg_notify` on one pooler connection arrives at a `LISTEN` on another pooler connection, also after 300 s with no statement on the listening connection. The pooler gives one backend connection to a later client, so a listening client must keep its own connection.

## Decision

### 1. Facts and hints

- A row in PostgreSQL is the fact. A Wake Notification is a hint that a fact changed. It carries no fact.
- A process takes no decision from a Wake Notification. It reads the rows, as today.
- A Wake Notification that is lost, late, or repeated changes only the time at which a process reads the rows. No work and no Run state depends on it.
- PostgreSQL stays the only store and the only path between the Server and the Worker ([Server/Worker Separation Boundary](../glossary/deployment-and-recovery.md)). StoryOS adds no broker, no queue service, and no direct connection between the two processes.

### 2. The Wake Notification

A Wake Notification is a PostgreSQL notification (`pg_notify`) on one of two channels:

| Channel | Meaning | Payload | Listener |
| --- | --- | --- | --- |
| `storyos_work` | Work for the Worker can be there | Empty | The Worker |
| `storyos_run` | The Run read of one Run can give a new answer | The Project ID and the Run ID | The Server |

- **Same transaction.** The transaction that writes the change sends the Wake Notification. PostgreSQL delivers it at the commit, and it delivers nothing for a transaction that rolls back.
- **`storyos_work`.** Each transaction that makes a row claimable for the Worker at once sends it: a Run start, a steering input for a paused Run, a cancellation of a Run with a Model Attempt in flight, an export request, and each other write that the specification lists. A write that makes work due at a later time sends none: the turn of section 4 finds it. The rule is the same for a write of the Server and for a write of the Worker, so that a second Worker needs no change.
- **`storyos_run`.** Each transaction that changes a row that the Run read of a Run that works reads sends it: the progress of a Model Attempt, a settled RunStep, the settlement of the Run, and a command of the author on the Run.
- **One place for each kind of write.** The specification names, for each kind of write, the one place that sends the Wake Notification. A test lists each kind of work that the Worker claims and each write that changes the Run read, and it fails when one has no Wake Notification.
- **No content.** A payload has identifiers only. It has no text of the author, no model output, and no state value.

### 3. The listener connection

- The Worker and the Server each keep one listener connection to the database. It has the connection parameters of the process. It is not a connection of the connection pool ([ADR 0031](0031-reuse-runtime-connections-with-statement-tracked-transaction-state.md)), and no command or query uses it.
- **Order at the start.** The process sends `LISTEN` first, and then it reads the rows. A change between the two steps thus gives a Wake Notification.
- **Loss.** When the listener connection fails, the process opens a new one, sends `LISTEN`, and then reads the rows again as at the start. It tries each 1 second until the connection is there.
- **Liveness.** The process sends one empty statement on the listener connection each 30 seconds. A failure is a loss.
- The process records each loss and each new connection as a diagnostic line ([ADR 0047](0047-write-server-and-worker-diagnostic-projections-as-json-lines-to-stderr.md)).

### 4. The Worker

- After a turn that did work, the next turn starts at once, as today.
- After a turn that did no work, the Worker waits for the first of these: a Wake Notification on `storyos_work`, or 30 seconds. Then it does one turn.
- The 30 seconds are not only a recovery. Some work becomes due with time and with no write: a Run or an export whose lease expired, a row of the Memory work schedule whose due time came, and index work after its quiet time. The turn after 30 seconds finds this work and each work whose Wake Notification was lost. The shortest due interval of today is 60 seconds (the intent pass).
- The idle wait of 50 ms that doubles to 1 second goes away.
- The order of the claims in one turn does not change ([ADR 0094](0094-deliver-stage-7-with-one-project-instruction-and-agent-memory-as-typed-entries.md) section 5, [ADR 0095](0095-give-the-agent-the-whole-manuscript-through-host-tools-and-add-a-hybrid-search-with-pgvector-and-a-volcengine-embedding-model.md) section 4).
- More than one Worker can listen. Each Worker wakes, and the claim in the database decides which Worker gets the work, as today.

### 5. The Run Watch

The Run Watch is the Run read in a form that stays open. The Server sends the answer of the Run read again each time the Run changes.

- **Route.** `GET /api/v1/projects/{project_id}/agent-runs/{run_id}/watch` gives a response of the type `text/event-stream`. The admission is the admission of the Run read.
- **Events.** Each event has the JSON body of the Run read of that Run (`GetAgentRunResponse`), with the Run Preview while the Run works. No other event type exists.
- **Order at the start.** The Server registers the watch for the Run first. Then it reads the Run and sends the first event.
- **A change.** When a Wake Notification on `storyos_run` names the Run, the Server reads the Run and sends one event. One read runs at a time for one watch. Wake Notifications that arrive during a read give one more read after it, and not one read each.
- **The end.** When a read gives a Run that works no more, the Server sends that event and ends the response.
- **Heartbeat.** The Server sends a comment line each 15 seconds while no event goes out.
- **Loss of the listener.** After a new listener connection, the Server reads each watched Run again and sends one event to each watch.
- **Not the Project Activity Stream.** The Run Watch is a query answer that the Server pushes. It has no position, no cursor, and no replay, and it is no stream of facts. The Project Activity Stream stays the one canonical replay stream ([ADR 0009](0009-require-snapshot-resync-at-replay-generation-boundaries.md)). The Run Preview stays a display only (ADR 0109 section 4).

### 6. The page

- While a Run or a Subrun that the page shows works, the page keeps one Run Watch for it. It sends no Run read on a timer.
- Each event goes through the path of a Run read answer. The page has one path for a pushed answer and for a read answer.
- **Loss.** When the Run Watch ends before the Run settled, or gives no byte for 40 seconds, the page closes it, reads the Run one time with the Run read, and opens the Run Watch again. The wait before the next try is 1 second, doubled to a limit of 8 seconds, and an event sets it back to 1 second.
- A Run that settled is read with the Run read, as today.

### 7. Proof on the personal instance

The route of section 5 adds to the Server and changes nothing for the page. Before the page change of section 6, the personal instance gets a package with that route, and a probe in Google Chrome keeps one Run Watch open through the reverse proxy and the proxy of the author for 10 minutes, with Runs in that time. It records the arrival time of each event and of each heartbeat. When events arrive late or in groups, the work on section 6 stops, and the decision comes back to the author.

After the delivery, a measurement on the personal instance gives, before and after: the time from the Run start answer to the start of the Worker work, the time from a progress commit to its show on the page, the requests of the page for one Run, and the traffic of the database project for one day with no use.

## Considered options

- **A shorter idle wait for some minutes after work.** Rejected by the author. It keeps the poll, and its two numbers trade the wait against the traffic.
- **A local channel between the Server and the Worker** (a socket on the host). Rejected. It works only while the two processes are on one host, and it is a second path beside the database.
- **A database trigger on each table for the Wake Notification.** Not decided here. The specification selects, for each kind of write, a statement in the store function or a trigger, by the number of write paths.
- **WebSocket.** Rejected. The page sends nothing on this path. Each command of the author stays an HTTP request.
- **A long poll of the Run read.** Rejected as the first selection. It passes each proxy, but each change costs one more request through the proxy of the author. It is the selection to examine again when the probe of section 7 fails.
- **The Project Activity Stream as a response that stays open.** Rejected for now. The Run Preview is not an activity event, and an open tail changes the replay contract of ADR 0009 and [ADR 0027](0027-separate-authority-history-floor-from-replay-floor.md). The Run Watch does not prevent it later.
- **The realtime product of the database vendor.** Rejected by ADR 0022. `LISTEN` and `NOTIFY` are a part of PostgreSQL.

## Consequences

- An idle Worker sends the statements of one turn each 30 seconds, and not each second. The estimate is approximately one thirtieth of the idle traffic of today. This is an estimate until the measurement of section 7.
- A Run starts when its Wake Notification arrives. Work that becomes due with time can start as much as 30 seconds late.
- One wait stays: while the one Worker does a step of a background Run, a new Run of the author waits for the end of that step, as today. This ADR does not change it.
- The page sends one request for the progress of a Run, and not one request each second. The answer and the settlement show when the Server sends them.
- The Server keeps the watches in its memory. A restart of the Server ends each watch, and the page opens it again.
- A network path that holds back a streamed response shows the progress of a Run only at each new try of the page (at most each 40 seconds). The probe of section 7 proves the path of the personal instance. StoryOS has no second transport for such a path.
- The session pooler of the database is a requirement: a pooler in transaction mode does not keep a `LISTEN`. ADR 0031 records that the topology has no pooler in transaction mode.
- A role that can connect to the database can listen to the two channels. The payloads have identifiers only.
- The Glossary gets the terms Wake Notification and Run Watch.
- The read of the Run each 500 ms, its tests, and the idle wait constants of the Worker go away with the tickets of the specification.

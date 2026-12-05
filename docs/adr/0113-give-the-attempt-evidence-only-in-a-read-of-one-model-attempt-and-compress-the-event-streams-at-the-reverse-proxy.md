---
status: accepted
---

# Give the Attempt Evidence Only in a Read of One Model Attempt, and Compress the Event Streams at the Reverse Proxy

The probe of section 7 of [ADR 0112](0112-wake-the-worker-and-the-server-with-a-database-notification-and-push-the-run-read-to-the-page.md) met two of its stop conditions on 2026-12-05. The author decided the direction on that day in conversation: the cause must go, and no tuned number stays in its place. The coordinator decided the details of this ADR, and the author approves them with this ADR. This ADR changes two items of section 5 of ADR 0112: the content of an event, and the order at the start. It changes the rule of [SP1-04: Compress the Responses at the Proxy of the Personal Instance](https://github.com/FrankQDWang/StoryOS/issues/1878) for the event streams. Each other part of ADR 0112 stays.

## Context

The probe of section 7 of ADR 0112 ran on the personal instance on 2026-12-05, with the package of `main` at `a72af6e8a9ee` ([Install the Run Watch on the Personal Instance and Run the Probe of the Path](https://github.com/FrankQDWang/StoryOS/issues/2080) has the full record). It kept the Run Watch of 5 Runs in Google Chrome, through the reverse proxy and the proxy of the author.

| Run | Kind | Events | Largest delay of an event | Events more than 1 s late | Bytes of the response |
| --- | --- | --- | --- | --- | --- |
| 1 | question | 6 | 0.22 to 0.43 s | 0 | 223 kB |
| 2 | question | 6 | 0.28 to 0.48 s | 0 | 230 kB |
| 3 | question | 8 | 0.33 to 0.54 s | 0 | 325 kB |
| 4 | question | 8 | 1.40 to 1.60 s | 2 | 332 kB |
| 5 | change | 28 | 3.10 to 3.30 s | 14 | 1,220 kB |

No event was lost, and no response ended early. Two stop conditions occurred in Runs 4 and 5: an event arrived more than 1 second after its send time, and a response ended more than 1 second after the send time of its last event.

The proxies hold back nothing. The delay comes from the size of the events:

- **Each event is the full answer of the Run read**, 37 to 46 kB after the first event of a Run. While the model writes, the Server sends an event each 0.3 to 0.5 s, which is 80 to 150 kB each second. The path to the browser carried 40 to 80 kB each second, so the events waited one behind the other.
- **The page does not read most of each event.** 30 kB of a 40 kB answer is the field `evidence`: the content that StoryOS sent to the model in the Model Attempt. It grows with the request to the model. The author sees the results of a Run and not its internals ([ADR 0040](0040-show-assistance-results-not-run-internals-to-the-author.md)), and the Web client reads no `evidence`.
- **The database sends the evidence for each read.** The Run read takes the evidence from the row of the Model Attempt. Each Run read of the page and each examination of a Run Watch gets it from the database again. The database project is above its traffic quota.
- **The reverse proxy does not compress an event stream.** Its `encode` block has no `text/event-stream`, so that an event does not wait in the proxy (issue 1878). The same answer as a Run read is 15 to 17 kB on the wire, because the proxy compresses JSON.

A probe on 2026-12-05 examined the compression of an event stream: Caddy v2.11.9 in a container (the version of the personal instance), an `encode` block with `text/event-stream`, and a stub in place of the Server. The stub sent 20 events, one each 0.3 s. Each event was the event before it with approximately 500 new bytes, as the events of a Run Watch while the model writes. The client recorded the arrival time and the bytes on the wire of each event.

| Size of an event | Encoding | Largest delay of an event | Bytes on the wire of each event after the first | Bytes on the wire of the 20 events |
| --- | --- | --- | --- | --- |
| 8 to 18 kB | none | 6 ms | 8,181 to 17,826 | 254,621 |
| 8 to 18 kB | gzip | 12 ms | 399 to 487 | 12,494 |
| 8 to 18 kB | zstd | 21 ms | 345 to 396 | 11,191 |
| 38 to 48 kB | none | 2 ms | 38,234 to 47,889 | 855,940 |
| 38 to 48 kB | gzip | 5 ms | 18,343 to 22,893 | 410,733 |
| 38 to 48 kB | zstd | 5 ms | 333 to 995 | 31,290 |

- The proxy sends each event at once, also when it compresses the stream.
- The compression of a response keeps the bytes that it sent before. An event that is the event before it with a small change thus costs some hundred bytes on the wire.
- gzip keeps the last 32 kB. An event larger than 32 kB gets no such saving with gzip: gzip then makes each event smaller by itself only, to approximately one half in the probe.

## Decision

### 1. The Attempt evidence is only in the answer of a read of one Model Attempt

The Run read has two forms today. With no `model_attempt_id`, it is the Run read: the page sends it, and each event of a Run Watch has its answer. With a `model_attempt_id`, it is the read of one Model Attempt of the Run.

- **The field.** The answer of the read of one Model Attempt has the field `evidence`, as today. The answer of the Run read has no field `evidence`. Thus an event of a Run Watch has none.
- **The schema identifier.** The schema of the answer requires the field today, so its removal is a breaking change of a payload schema ([Versioned Command, Query, Artifact, and Event Protocol](../foundation/versioned-command-query-artifact-event-protocol.md), section 14.1). The answer gets the new schema identifier `storyos.query.agent-run.response.v3`, in place of `storyos.query.agent-run.response.v2`. In the new schema, `evidence` is a field that only the answer of the read of one Model Attempt has. The two forms of the read and each event of a Run Watch give the new identifier. The request schema does not change. An answer of this read is not a stored fact, so no stored record needs a projection. The Web client and the Server change in one release, as the same-release rule of that protocol requires. The ticket adds the row of this change to the table of the contract changes of that protocol.
- **The statement.** The statement of the Run read does not take the evidence from the database. Only the statement of the read of one Model Attempt takes it.
- **The record stays.** StoryOS records the evidence of each Model Attempt as before ([ADR 0033](0033-use-volcengine-responses-for-the-first-real-model-path.md), ADR 0040). This ADR changes no row, no retention rule, and no migration.
- **A reader of the evidence.** A test or a tool that needs the evidence of the active Model Attempt takes the Model Attempt ID from the answer of the Run read, and it sends the read of that Model Attempt.
- **No other field changes.** Each other field of the answer stays in the two forms.

### 2. The open of a Run Watch reads the Run one time

Today the open reads the Run for the refusal, and the first event reads it again. The first event thus comes 0.28 to 0.34 s after the response headers on the personal instance.

- The Server does the admission, then it registers the watch, then it reads the Run one time.
- When that read refuses the request, the Server releases the registration and gives the answer of the refusal, as today.
- The answer of that read is the first event. The Server sends no second read for it.
- **The admission before the first event stays.** Immediately before the Server sends the first event, it does the admission of the request again, as before each event (ADR 0112 section 5): the Client Session Binding, the Host, the Origin, and the Project Scope. This admission sends no statement to the database. When it fails, the Server ends the response and sends no event.
- The order of ADR 0112 stays: the registration comes before the read, so a write that commits after the read gives a Wake Notification to the watch.

### 3. The reverse proxy compresses the event streams

- The `encode` block of the Caddyfile of the personal instance matches also `text/event-stream`. This applies to the Run Watch and to the Project Activity Stream.
- **Each event leaves the proxy when the Server sends it.** `make verify-personal-instance` proves it through the proxy of its container. A stub sends one event, waits, and sends a second event. The check asks for a compression in its request, and it proves that the response has that `Content-Encoding`. It decodes the complete first event before the stub sends the second. A response with no compression fails the check.
- The Server gets no compression layer. A deployment with no reverse proxy sends plain events.
- A running instance gets the new Caddyfile by the step of `docs/operations/hosted-personal-instance.md`, as for issue 1878.

### 4. Proof

The probe of section 7 of ADR 0112 runs again on the personal instance, after the package with sections 1 to 3 is in use: 10 Runs or more (questions and changes), the same measurements, and the same three stop conditions. It records also the bytes on the wire of each response. The work on section 6 of ADR 0112 merges only after this probe passes. When a stop condition occurs again, the decision comes back to the author.

## Considered options

- **An event that has only the change.** Rejected. The page must then join the parts in order, and the Run Watch gets a position and a rule for a lost part. ADR 0112 gives the Run Watch no position and no replay. The compression of the stream gives the same saving on the wire, and the event stays the answer of the Run read.
- **A second, smaller answer for the page.** Rejected. Two answers of one read must stay equal in each field that they share. The read of one Model Attempt exists already, and it is the place of the evidence.
- **A new route for the evidence.** Rejected. The read of one Model Attempt gives it today.
- **A minimum time between two events.** Rejected by the rule of the author: it is a tuned number, and the cause stays.
- **Only the compression, with the evidence in each event.** Rejected. The database still sends the evidence to the Server for each read, the page still gets content that it does not read, and gzip gives no saving between two events for an event larger than 32 kB.
- **Only the smaller answer, with no compression.** Rejected. An event has the full text that the model wrote until then, so a long answer makes large events again.
- **The compression in the Server.** Rejected. The reverse proxy compresses each other response already, and the probe shows that it holds back no event.
- **The answer with no field `context`.** Not decided here. The field has approximately 7 kB. With the compression it costs bytes only in the first event of a response.

## Consequences

- An event of a Run Watch gets smaller by the size of the evidence, which was 30 kB of 40 kB in the probe. With the compression, an event after the first of a response costs an estimated 1 kB or less on the wire. This is an estimate until the probe of section 4.
- The answer of the Run read of the page gets smaller by the same size, also in the recovery of section 6 of ADR 0112.
- The database sends the evidence to the Server only for a read of one Model Attempt. The Web client sends no such read.
- A client that took `evidence` from the Run read must send the read of the Model Attempt. The Web client is the one client, and it reads no evidence. The tests that read the evidence change.
- The answer of the Run read has a new schema identifier. A reader that validates the schema of before refuses the new answer, so the generated client, the schemas, the fixtures, and the golden wire records change with the Server.
- The first event of a Run Watch comes with one Run read, and not with two.
- The proxy keeps the state of one compression for each open event stream. For one author this is one or two streams.
- A client that asks for gzip only gets the saving between events only while an event is smaller than 32 kB. Google Chrome asks also for zstd, and the proxy prefers zstd.
- The proxy already compresses the JSON answer of the Run read, which has the same content as an event. The compression of the event stream thus adds no new kind of content to the compression.
- The check of issue 1878 that the proxy does not compress the Project Activity Stream goes away. The check that an event arrives before the end of the stream stays, in the form of section 3.

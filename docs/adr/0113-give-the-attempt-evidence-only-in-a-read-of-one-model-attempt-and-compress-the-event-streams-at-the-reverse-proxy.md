# Give the Attempt Evidence Only in a Read of One Model Attempt, and Compress the Event Streams at the Reverse Proxy

The probe of the Run Watch on the personal instance on 2026-12-05 found events more than 1 second late, because each event was the full answer of the Run read (37 to 46 kB, of which about 30 kB was the Attempt evidence that the page does not read), and the reverse proxy did not compress an event stream. The answer of the Run read (`storyos.query.agent-run.response.v3`), and thus each event of a Run Watch, has no field `evidence`, which only the read of one Model Attempt gives, the open of a Run Watch reads the Run one time for its first event, and Caddy also compresses `text/event-stream`. The cause must go with no tuned number, and a probe showed that Caddy sends each compressed event at once and that zstd keeps the bytes of the earlier events, so an event that changes a little from the one before costs some hundred bytes on the wire.

## Considered options

- An event that has only the change. Rejected: the page must then join the parts in order, and the Run Watch would need a position and a rule for a lost part, which ADR 0112 does not give it.
- A second, smaller answer of the Run read for the page. Rejected: two answers of one read must stay equal in each field that they share, and the read of one Model Attempt already exists.
- A minimum time between two events. Rejected: it is a tuned number, and the cause stays.
- Only the compression, with the evidence in each event. Rejected: the database still sends the evidence to the Server for each read, and gzip gives no saving between two events for an event larger than 32 kB.
- The compression in the Server. Rejected: the reverse proxy compresses the other text responses already, and the probe showed that it holds back no event.
- The answer of the Run read with no field `context`. Not decided: with the compression, the field (about 7 kB) costs bytes only in the first event of a response.

## Consequences

- gzip keeps only the last 32 kB, so a client that asks only for gzip gets the saving between two events only while an event is smaller than 32 kB. Google Chrome also asks for zstd, and Caddy prefers zstd.
- A deployment with no reverse proxy sends the event streams with no compression.

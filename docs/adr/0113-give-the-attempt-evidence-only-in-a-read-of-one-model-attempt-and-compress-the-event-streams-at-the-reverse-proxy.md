# Give the Attempt Evidence Only in a Read of One Model Attempt, and Compress the Event Streams at the Reverse Proxy

On the personal instance, events of the Run Watch came more than 1 second late, because each event was the full Run read (37 to 46 kB, of which about 30 kB was evidence that the page does not read), and the proxy did not compress an event stream. Now only the read of one Model Attempt gives the evidence, and Caddy also compresses `text/event-stream`. With zstd, an event that changes a little costs some hundred bytes.

## Considered options

- An event with only the change. Rejected: the page must then join the parts in order, with a rule for a lost part.
- A second, smaller Run read for the page. Rejected: two answers of one read must stay equal.
- A minimum time between two events. Rejected: it is a tuned number, and the cause stays.
- Only the compression. Rejected: the database still sends the evidence for each read, and gzip saves nothing between two events above 32 kB.
- The compression in the Server. Rejected: the proxy compresses the other responses already.

## Consequences

- A deployment with no reverse proxy sends the event streams with no compression.

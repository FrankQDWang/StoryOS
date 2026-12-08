# Wake the Worker and the Server With a Database Notification, and Push the Run Read to the Page

Each process of StoryOS learned of a change only when it asked at a fixed time, so on the personal instance an idle Worker started a Run up to 1.33 s late, its idle questions used the traffic quota of the database project, and the page read the Run again 500 ms after each read. A transaction that makes work claimable at once, or that changes a row of the Run read, sends a Wake Notification (`pg_notify` with no payload on `storyos_work` or `storyos_run`) at its commit, and each process waits for it on one listener connection outside the connection pool, an idle Worker for at most 30 seconds. While a Run of the author that the page shows works, the page keeps one Run Watch, an event stream of the Run read, in place of a periodic Run read, and it reads the Run again to recover a Run Watch that ended or went silent, because the author refused a shorter interval: the cause must go, and no tuned number stays in its place.

## Considered options

- A shorter idle wait for some minutes after work. Rejected by the author: it keeps the poll, and its two numbers trade the wait against the traffic.
- A local channel between the Server and the Worker, for example a socket on the host. Rejected: it works only while the two processes are on one host, and it is a second path beside the database.
- A payload that names the Run (its identifiers, a digest of the Run ID, or a secret value in the Run row). Rejected: each database role that can connect can listen, so a value that names a Run lets a listener see which Runs exist or recognize a Run, which is against the Project Scope rule of no existence oracle.
- A heartbeat comment for a quiet watch. Rejected: with a lost Wake Notification, the heartbeat keeps the response alive while the page shows an old state of the Run, so a quiet watch sends a new read of the Run.
- WebSocket. Rejected: the page sends nothing on this path, and each command of the author stays an HTTP request.
- A long poll of the Run read. Not selected: each change costs one more request through the proxy of the author. It is the option to examine again when a network path holds back a streamed response.
- The realtime product of the database vendor. Rejected by ADR 0022: `LISTEN` and `NOTIFY` are a part of PostgreSQL.

## Consequences

- A row stays the fact, and a Wake Notification is only a hint: a lost or late one changes only the time at which a process reads the rows. PostgreSQL stays the only path between the Server and the Worker.
- A role that can connect to the database can listen to the two channels, and it learns only that some work or some Run of the deployment changed. A deployment with many Runs that work at one time needs a routing value, and a later ADR must then answer the Project Scope rule.
- An idle Worker finds work that becomes due with time and with no write, for example an expired lease or a due Memory work row, at most 30 seconds after its last turn.

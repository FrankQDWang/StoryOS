# Wake the Worker and the Server With a Database Notification, and Push the Run Read to the Page

Each process learned of a change only when it asked at a fixed time. An idle Worker started a Run up to 1.33 s late, and its questions used the traffic quota. Now a transaction that makes work claimable or changes a Run sends a Wake Notification (`pg_notify`) at its commit, and each process waits for it on one listener connection. While a Run works, the page keeps one event stream of the Run read, the Run Watch. The author refused a shorter interval, because it is a tuned number and the cause stays.

## Considered options

- A local channel between the Server and the Worker. Rejected: it works only on one host.
- A payload that names the Run. Rejected: each role that can connect can listen, so it shows which Runs exist, against the Project Scope rule.
- A long poll. Not selected: each change costs one more request.
- WebSocket. Rejected: the page sends nothing on this path.
- A heartbeat for a quiet watch. Rejected: after a lost notification it keeps an old state on the page.

## Consequences

- A row stays the fact, and a notification is only a hint: a lost one changes only the time of a read.
- A deployment with many Runs at one time needs a routing value, and a later ADR must then answer the Project Scope rule.

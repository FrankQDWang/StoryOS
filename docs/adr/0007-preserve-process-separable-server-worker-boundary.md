# Preserve a Process-Separable Server and Worker Boundary

StoryOS keeps the Server and the Worker independently startable and deployable in one modular monolith: the Server owns the public HTTP transport and request admission, Core owns authoritative transitions, and the Worker performs only durably claimed asynchronous or external work. Background work in the HTTP process with no durable claim would leave request lifetime, restart, lease, fence, and OutcomeUnknown recovery without a durable process boundary, and a mandatory multi-service deployment would add configuration with no authority boundary. The Server may run a Worker in its own process for local use, and that convenience is not a recovery or authority shortcut.

## Consequences

- The Server and the Worker share one PostgreSQL authority. No broker, Worker database, or internal HTTP API becomes a source of truth.

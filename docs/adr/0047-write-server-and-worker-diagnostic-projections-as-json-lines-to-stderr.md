# Write Server and Worker Diagnostic Projections as JSON Lines to Stderr

The Server and the Worker kept no record of a failure, and many domain types hold author text in their `Debug` form, which the default argument capture of `#[tracing::instrument]` records. Each of the two binaries, the Server and the Worker, uses `tracing` with one formatter that writes JSON lines to stderr and no exporter, spans go only on the boundary functions, and each field value is a literal or a `DiagnosticField` value, and a static guard refuses each other value and each `?` or `%` capture, so no field records a type that holds author text. An exporter to a collector, also on a loopback address, is a Telemetry Disclosure that needs its own ADR, and a single author does not need it now.

## Considered options

- A sanitized error message beside the reason code. Rejected, because no test can prove a sanitizer safe.
- An open field set that review alone controls. Rejected, because review cannot prove that a new field holds no author text.

## Consequences

- The stdout of the Server holds only the `STORYOS_SERVER_URL=` startup line that tests and scripts read. Only the one-off Worker commands write their result to stdout.
- No diagnostic field records `owner_user_id`, an idempotency key, a nonce, a Credential Reference, or a full digest. The MCP `session_tag` holds only the first 8 hex digits of the SHA-256 of the session identifier.
- A Rust test installs a subscriber only to assert diagnostic lines: a credential canary test, or a test of an event outside a span. The subscriber writes to memory and not to the test output.

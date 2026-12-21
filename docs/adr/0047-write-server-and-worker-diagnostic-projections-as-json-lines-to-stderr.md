# Write Server and Worker Diagnostic Projections as JSON Lines to Stderr

The Server and the Worker kept no record of a failure, and many domain types hold author text in their `Debug` form, which the default argument capture of `#[tracing::instrument]` records. The Server and the Worker write their diagnostics with `tracing` as JSON lines to stderr, with spans only on the boundary functions and with each field value a literal or a `DiagnosticField` value that a static guard checks, so no field records author text. An exporter to a collector, also on a loopback address, is a Telemetry Disclosure that needs its own ADR, and a single author does not need it now.

## Considered options

- A sanitized error message beside the reason code. Rejected, because no test can prove a sanitizer safe.
- An open field set that review alone controls. Rejected, because review cannot prove that a new field holds no author text.

## Consequences

- The stdout of the Server holds only the `STORYOS_SERVER_URL=` startup line that tests and scripts read. Only the one-off Worker commands write their result to stdout.
- No span records `owner_user_id`, a digest, an idempotency key, a nonce, a Credential Reference, or a credential value. The one exception is the digest of a public input schema of a research server ([ADR 0141](0141-quarantine-a-research-registration-only-when-storyos-cannot-call-its-tools.md)). The MCP event field `session_tag` never holds the `Mcp-Session-Id`.
- Rust tests install no subscriber, with two exceptions. A credential canary test of an adapter crate or of the Worker binary installs a subscriber that writes to memory. A test of an event outside a span installs a subscriber that writes to memory as the default of that test only.

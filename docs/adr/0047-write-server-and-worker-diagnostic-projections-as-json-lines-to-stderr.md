# Write Server and Worker Diagnostic Projections as JSON Lines to Stderr

The Server and the Worker kept no record of a failure, and the `Debug` form of many domain types holds author text, which the default capture of `#[tracing::instrument]` records. The two processes now write their diagnostics as JSON lines to stderr, with spans only on the boundary functions. Each field value is a literal or a `DiagnosticField` value that a static guard checks, so no field records author text. An exporter to a collector, also on the same machine, is a Telemetry Disclosure that needs its own ADR, and one author does not need it now.

## Considered options

- A sanitized error message beside the reason code. Rejected, because no test can prove a sanitizer safe.
- An open field set that review alone controls. Rejected, because review cannot prove that a new field holds no author text.

## Consequences

- The stdout of the Server holds only the `STORYOS_SERVER_URL=` line of its start, which tests and scripts read.
- No span records `owner_user_id`, a digest, an idempotency key, a nonce, a Credential Reference, or a credential. The one exception is the digest of a public input schema of a research server ([ADR 0141](0141-quarantine-a-research-registration-only-when-storyos-cannot-call-its-tools.md)). The field `session_tag` never holds the `Mcp-Session-Id`.

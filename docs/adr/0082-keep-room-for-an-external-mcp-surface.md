# Keep Room for an External MCP Surface

The author wants StoryOS to run later as a ChatGPT plugin, and then as a connector of other MCP hosts, with a bounded set of its public operations. The author decided to record this intent and four constraints that keep it possible, and not to design the surface now, because the design needs a trust decision that changes ADR 0013.

## Consequences

Each design keeps these constraints, or it records the exception in its ADR:

- One public operation is one unit of exposure, so the surface can map one operation to one MCP tool. No design adds an operation that executes other operations by name, because the vendor review refuses it.
- The Core sees a User, not a connector. No design puts a host identity, a connector identity, or a plugin installation into Core, into Authoritative State, or into a Receipt.
- Each public response is one closed Rust type in the contracts crate, so the surface can leave out the internal fields of a Receipt, the command identities, and the times that the operation does not need. No design makes a response depend on the Web Client session.
- An external caller changes Authoritative State only through the existing admission and Proposal paths. No design binds a public command to the Web Client more than ADR 0013 does.

The author decides when the design starts. Its ADR decides the trust boundary, the OAuth binding, and the exposed operations.

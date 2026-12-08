# Keep Room for an External MCP Surface

The author wants StoryOS to run later as a ChatGPT plugin, and then as a connector of other MCP hosts, so a bounded set of its public operations will become an External MCP Surface of the StoryOS Server, and not a fork of the Web Client, a Tool Registration, or an MCP App. The author decided to record this intent and four constraints that keep it possible, and not to design the surface now, because the design needs a trust decision that changes ADR 0013. A premise that no ADR records is not a contract, and without these constraints a design could close the surface by accident, for example with a response shape that only the Web Client can read.

## Consequences

Until a design ADR decides otherwise, each design keeps these constraints. A design that breaks one of them is a defect, or it records the exception in its ADR.

- One public operation is one unit of exposure. The Operation Registry row stays the source of the request schema, the response schema, and the route of an operation. The surface will map one public operation to one MCP tool, and the one writer of ADR 0081 will emit its MCP artifact. No design adds a generic operation that executes other operations by name, because the vendor review refuses a generic executor tool.
- The Core sees a User, not a connector. The Server maps the identity that an external host authenticates to the existing User and Project Scope at its boundary. No design puts a host identity, a connector identity, or a plugin installation into Core, into Authoritative State, or into a Receipt.
- A public response stays projectable. Each public response type stays one closed Rust type in the contracts crate. The surface will read a projection of it that drops the Receipt internals, the command identifiers, and the timestamps that the operation does not need. No design moves a public response field out of the contracts crate or makes a response depend on the Web Client session.
- An external caller changes Authoritative State only through the existing admission and Proposal paths. The design ADR decides which commands the surface exposes, and under which admission profile. No design binds a public command to the Web Client more than ADR 0013 already binds it.

The author decides when the design starts. The design ADR verifies the vendor requirements again, because the vendor changes them. It decides the trust boundary of an external caller, the OAuth binding to a User, the exposed operation set, the projection rules, the MCP artifact of the generator, the UI resources, and the vendor review obligations.

# Execute the Research Tool in StoryOS and Perform No Provider-hosted Operation

A model Provider can run a web search or a remote MCP server inside its own service, but then the Host sees only the result and its citations, and the author never asked for a Provider-side search. A research tool is a StoryOS ToolCall that the Host validates against the pinned Tool Exposure and that the Tool Gateway dispatches to the registered service, and a StoryOS request to a model Provider carries no Provider-side tool type and no other field that lets the Provider run a tool. Only this path lets the Host admit, see, and record each call, and the service stays a deployment choice, because the ToolSpec, the Tool Gateway, the ToolCall record, the Source Snapshot, and the Context re-entry do not name it.

## Considered options

- Keep the Provider-hosted track as a second path. Rejected, because it doubled the design (two admission shapes, two Approval targets, two recovery rules) for calls that the Host cannot see or record.
- Keep a `Hosted` stream item role as a defensive catch-all. Rejected, because a field named for a withdrawn concept misleads a reader. A native item of a type that the request did not ask for gives the response no valid Agent Decision, and its native type stays as evidence.

## Consequences

- Each research service has one Tool Registration and one adapter crate. A later service is a new Registration and a new adapter crate under a new ADR.
- The Tool Approval of ADR 0034 stays a contract for a later Stage that adds an effect outside the Project grant.

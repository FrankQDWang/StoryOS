# Execute the Research Tool in StoryOS and Perform No Provider-hosted Operation

A model Provider can run a web search or a remote MCP server inside its own service, but then the Host sees only the result, and the author never asked for it. So StoryOS executes each research tool itself: the Host validates the ToolCall, and the Tool Gateway dispatches it to the registered service. A request to a model Provider carries no field that lets the Provider run a tool. Only this path lets the Host admit, see, and record each call.

## Considered options

- Tools of the Provider as a second path. Rejected, because it doubled the design (admission, Approval, recovery) for calls that the Host cannot see.
- A `Hosted` stream item role as a defensive catch-all. Rejected, because a field for a withdrawn concept misleads a reader.

## Consequences

- Each research service has one Tool Registration and one adapter crate, and a later service needs a new ADR.
- The Tool Approval of ADR 0034 stays a contract for a later Stage that adds an effect outside the Project grant.

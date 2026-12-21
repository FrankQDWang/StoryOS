# Use Exa as the First MCP Research Destination

StoryOS needed one MCP research tool, and the Volcengine Doubao web search MCP server runs only as a local `stdio` Python process, which needs a second transport, a Python runtime in the Worker image, and a process supervisor. The remote Exa MCP server, over the MCP Streamable HTTP transport with the key of the deployment operator, is the one MCP research destination, and its Tool Registration pins the server URL, the protocol revision, and the contracts of only `web_search_exa` and `web_fetch_exa`, so each other tool of the server stays uncallable. [ADR 0141](0141-quarantine-a-research-registration-only-when-storyos-cannot-call-its-tools.md) gives which change of an input schema is Tool Contract Drift. Its MCP client is one adapter crate that only the Worker composes, and a later service, a second server, or a wider operation set needs a new ADR.

## Considered options

- Exa without a key. Rejected, because the keyless mode gives no account boundary, no spend boundary, and no stable identity for the Processing Destination Identity.
- An approval of the author for each search or each page read, as a Destination Disclosure Approval or a Tool Approval. Rejected, because the author would approve each query of each Run, and the model, not the author, knows which page its answer needs. The configuration of the operator is the consent (ADR 0090), and the panel shows each search and each page read after the fact.

## Consequences

- The operator spends from the Exa account for each search and each page read. Each live request of an executor needs the author's planned count on the ticket.

# Use Exa as the First MCP Research Destination

StoryOS needed one MCP research tool. The Volcengine web search MCP server runs only as a local `stdio` Python process, which needs a second transport and a Python runtime beside the Worker. So the remote Exa MCP server, with the key of the deployment operator, is the one research destination. Its Tool Registration pins the server URL, the protocol revision, and only the tools `web_search_exa` and `web_fetch_exa`. A second server or a wider set of tools needs a new ADR.

## Considered options

- Exa without a key. Rejected, because it gives no account boundary, no spend boundary, and no stable identity.
- An approval of the author for each search or each page read. Rejected, because the author would approve each query of each Run. The configuration of the operator is the consent (ADR 0090), and the panel shows each search and each page read after the fact.

## Consequences

- The operator pays for each search and each page read, so each live request of an executor needs a planned count of the author on the ticket.

# Send the Earlier Turns of a Project Conversation From the Host Records When a Request Has No Prior Response

The model got the earlier turns of a Project Conversation only from the Provider conversation that `previous_response_id` continues (ADR 0053), so a request with a full input and no prior response, for example after the 72 hours of a stored response or after a release with a new Model Registration, did not tell the model what the author and the assistant said before. Before a compaction of its Run is installed, a decision request of a Run of the author with a full input and no prior response now also sends the earlier turns of the Conversation from the Host records, with each final answer as Data-only Context, within a token limit that leaves most of the context window to the current request. The Host records already hold each turn, so no table is new, and a Provider that keeps no conversation on its server needs the same earlier turns in each request.

## Considered options

- Send the Host-held turns in each request of the Agent Plan route, and remove the prior response. Refused: the route works, the prior response keeps each request small, and the recovery of ADR 0088 needs the stored response.
- Send the Tool calls and the Tool results of the earlier turns. Refused: they are large, and a result of the manuscript or of Agent Memory can be out of date, so the model reads the current state with its Tools.
- A summary of the older turns. Refused: a summary request continues a prior response (ADR 0093), and this request has none.
- A new ordered item table for each Conversation. Refused for now: the existing records give these turns, and an item table has a reader only when a Provider needs the steps inside a turn.

## Consequences

- A later Run continues only from the last response of the latest completed Run, also when a successor (ADR 0088) gave it. When that response has no binding, the request has no prior response.
- A Provider that keeps no conversation on its server also needs each step inside one turn with Tool calls, with its private data in the exact form that it returned (for example a `thinking` block with its `signature` in the Anthropic Messages API). The Host keeps no such data. The author first selects such a Provider (ADR 0096), a probe of its route follows, and then the form of that Host record and the adapter of that Provider are decided together.

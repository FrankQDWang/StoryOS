# Send the Earlier Turns of a Project Conversation From the Host Records When a Request Has No Prior Response

The model got the earlier turns of a Conversation only from the Provider, through the prior response (ADR 0053). With no prior response, for example after 72 hours or after a new Model Registration, the model did not know what the author and the assistant said before. Now such a request sends the earlier turns from the Host records, within a token limit.

## Considered options

- Always send the turns from the Host records. Refused: the prior response keeps each request small, and the recovery of ADR 0088 needs it.
- Send the Tool calls and the Tool results of the earlier turns. Refused: they are large and can be out of date, so the model reads the current state with its Tools.
- A summary of the older turns. Refused: a summary request continues a prior response, and this request has none.

## Consequences

- A Provider that keeps no conversation on its server also needs each step inside one turn, with its private data in the exact form that it returned. The Host keeps no such data. The author first selects such a Provider, and then the record and the adapter are decided together.

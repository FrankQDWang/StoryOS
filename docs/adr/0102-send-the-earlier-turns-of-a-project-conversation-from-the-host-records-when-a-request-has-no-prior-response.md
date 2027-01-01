# Send the Earlier Turns of a Project Conversation From the Host Records When a Request Has No Prior Response

The model got the earlier turns of a Conversation only from the Provider, through the prior response (ADR 0053). With no prior response, for example after 72 hours, the model did not know them. Now such a request sends them from the Host records, within a token limit.

A request sends each turn that its prior response does not have. After a turn with no answer, for example a stopped one, it continues the response of the latest completed Run and sends that turn: the messages of the author, the text that the end cut ([ADR 0176](0176-keep-each-text-for-the-author-at-its-place.md)), and one Host sentence. A turn that the Provider refused with HTTP 400 does not go, because it can get the same refusal.

## Considered options

- Always send the turns from the Host records. Refused: the prior response keeps each request small, and the recovery of ADR 0088 needs it.
- Send the Tool calls and the Tool results of the earlier turns. Refused: they are large and can be out of date, and the model has its Tools.
- A summary of the older turns. Refused: a summary request needs a prior response.

## Consequences

- A Provider that keeps no conversation on its server also needs each step inside one turn, with its private data in the exact form that it returned. The Host keeps no such data, so such a Provider needs its own decision.

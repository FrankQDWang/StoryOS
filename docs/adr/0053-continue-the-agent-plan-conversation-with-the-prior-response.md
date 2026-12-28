# Continue the Agent Plan Conversation With the Prior Response

Each AgentRun sent its full input with no prior reference, so the model did not get the earlier turns of the Conversation. On the Agent Plan route, a request now names the prior response of the same Project Conversation, and it sends the Host instructions again, because the route does not carry them forward. A Model Registration names its exact wire mapping, so a changed mapping gets a new mapping revision and a new Registration.

## Considered options

- A transcript of the Host in each request. Rejected for this route, because the chain at the destination is the normal path of ADR 0033.
- For a new turn, an input that omits an unchanged Working Target. Rejected, because the Host does not know what the destination keeps.
- The explicit cache of the route. Deferred, because it conflicts with the instructions that each request sends.

## Consequences

- The route does not tell an expired reference from another missing one. The binding then becomes unusable, and the same Run sends the full input.

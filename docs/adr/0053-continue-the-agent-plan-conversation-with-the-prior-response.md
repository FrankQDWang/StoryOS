# Continue the Agent Plan Conversation With the Prior Response

Each AgentRun sent the full current input with no prior reference, so the model did not get the earlier turns of the Conversation. On the Agent Plan route, a request can send the `previous_response_id` of an eligible prior Model Continuation Binding of the same Project Conversation and boundary, and it sends the Host instructions again, because instructions do not carry forward. A Model Registration names its exact wire mapping and the capabilities that the mapping uses, so a changed mapping gets a new mapping revision and a new Registration.

## Considered options

- A Host-held transcript that each request sends in full. Rejected for this route, because the destination chain is the normal path of ADR 0033 and the Host keeps the full record.
- For a new turn, an incremental input that omits an unchanged Working Target. Rejected, because the Host does not know what the destination keeps, and the target must stay correct after a cache miss or an expired chain.
- Explicit cache. Deferred, because it conflicts with the instructions that each request sends.

## Consequences

- Before the aggregate pull request of a specification merges into `main`, its tickets can change its new mapping in place, because no release and no database of `main` holds a record that pinned it.
- The route answers a prior reference that it does not have with `InvalidParameter.PreviousResponseNotFound`, which does not tell an expired reference from another missing reference. For an ordinary continuation, the binding then becomes unusable, and the same Run can send the full current input when that input passes the input check.

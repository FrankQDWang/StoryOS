# Deliver a Smaller Stage 9 With a Plan List of a Run and a Subrun of One Level That the Parent Waits For

The earlier Stage 9 contract had plans, nested Subruns, Advisory joins, a mailbox, follow-up tasks, the interrupt of a child, proactive triggers, and a model policy, which are abilities of an agent that ADR 0096 does not compete on. Stage 9 delivers the plan list of a Run of the author (the Host Tool `update_plan`, with no approval), which the panel shows only while the Run works (ADR 0149), a Subrun of one level that the parent Run waits for (the Host Tool `start_subrun`), and the limit of RunSteps in the instruction text of each Run kind with more than 2 RunSteps. A Subrun has a new context and only reading Tools and `finish`, and while the parent Run can continue, the final answer of the Subrun, or a fixed sentence when it has no usable answer, is the result of the call, because the assistant needs that result for its next step in most work.

## Considered options

- Deliver the Stage 9 of the earlier contract. Refused by the author: nested children, a mailbox, triggers, and a model policy are abilities of a general agent.
- A plan table with revisions, PlanSteps with identities, and a layered timeline. Refused: the ToolCall record already holds each version of the list, and the author asked for one list in the panel.
- The assistant waits for an approval of the plan. Refused: the author refused an approval prompt for the research Tools before (ADR 0083), and a Steering Input can change the direction at each RunStep.
- The child gets the complete Project Conversation. Refused: the copy makes each request of the child large, and two of the three coding agents of the survey of 2026-11-23 give a child a new context.
- An asynchronous Subrun. Refused for this stage: it needs concurrent Runs in the Worker, a rule for the end of the wait of the parent, and the insertion of a late result.
- The parent Run gives its claim back, and the Worker selects the Subrun. Not chosen: no status of a Run fits, because the Worker never claims a `waiting` Run again and claims a `queued` Run at once.
- A sentence with the RunSteps that are left in each request. Refused: a text that changes in each request changes the instruction text, and one request with a different instruction text got no cached input on this route (the record of 2026-10-13). Only the requests of the last 4 RunSteps of such a Run give the RunSteps that are left.

## Consequences

- A later ADR that adds an asynchronous Subrun keeps the Tool surface of `start_subrun`.
- Each part that Stage 9 withdrew needs a later ADR: a Subrun of a Subrun, an Advisory join, the Subrun Messages, Follow-up, Mailbox with its Backpressure and Seal, and Interrupt, the Proactive Trigger, the budget reservation, the Resource Hold, and the Safety Hold of a Subrun, and the model policy, which the ADR that selects the first new Model Provider decides.

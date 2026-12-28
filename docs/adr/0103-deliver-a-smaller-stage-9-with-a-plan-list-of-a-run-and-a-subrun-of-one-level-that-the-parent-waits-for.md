# Deliver a Smaller Stage 9 With a Plan List of a Run and a Subrun of One Level That the Parent Waits For

The earlier Stage 9 had nested Subruns, a mailbox, follow-up tasks, triggers, and a model policy, which are abilities of a general agent that ADR 0096 does not compete on. Stage 9 delivers a plan list of a Run of the author (`update_plan`) and a Subrun of one level that the parent Run waits for (`start_subrun`). A Subrun has a new context and only reading Tools. Its final answer is the result of the call, because the assistant mostly needs it for its next step.

## Considered options

- The earlier Stage 9. Refused by the author. Each part that Stage 9 withdrew needs a later ADR.
- An approval of the plan. Refused: the author refused an approval prompt for the research Tools too (ADR 0083), and a Steering Input can change the direction.
- The complete Project Conversation for the child. Refused: it makes each request of the child large.
- An asynchronous Subrun. Refused for this Stage: it needs concurrent Runs in the Worker and a rule for a late result.
- The count of the RunSteps that are left in each request. Refused: a text that changes in each request loses the cached input, so only the last requests of a Run give it.

## Consequences

- A later asynchronous Subrun keeps the Tool surface of `start_subrun`.

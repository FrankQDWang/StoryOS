# Deliver a Smaller Stage 9 With a Plan List of a Run and a Subrun of One Level That the Parent Waits For

The earlier Stage 9 had abilities of a general agent, and StoryOS does not compete on them (ADR 0096). Stage 9 delivers a plan list of a Run of the author (`update_plan`) and a Subrun of one level that the parent Run waits for (`start_subrun`). A Subrun has a new context and only reading Tools. Its final answer is the result of the call, because the assistant mostly needs it for its next step.

## Considered options

- An approval of the plan. Refused: the author wants no approval prompt (ADR 0083).
- The complete Project Conversation for the child. Refused: each request is then large.
- An asynchronous Subrun. Refused for this Stage: it needs concurrent Runs in the Worker and a rule for a late result.
- The count of the RunSteps that are left in each request. Refused: a text that changes loses the cached input, so only the last requests give it.

## Consequences

- The author refused the other parts of the earlier Stage 9, and each one needs a later ADR: a Subrun of a Subrun, an Advisory join, the Subrun Messages with their Follow-up, Mailbox, and Interrupt, the Proactive Trigger, the budget reservation, the Resource Hold and the Safety Hold of a Subrun, and the model policy.
- A later asynchronous Subrun keeps the Tool surface of `start_subrun`.

# Remove the Three Proposal Recovery Commands That No Client Sends

No client sent `replanProposal`, `reopenWithdrawnProposal`, or `reopenRejectedOperations`, and an Acceptance on an earlier base applies (ADR 0064), so a Proposal does not need a Replan. The author decided on 2026-11-20 to remove the three commands with their Author Undo, and the Compensation of an author Withdrawal now writes the closure `open`. Each change of the Proposal state, the Author Undo, or the command sequence had to keep the three commands and their tests, and a later need is a new ADR.

## Considered options

- Keep a walk from the head to the Withdrawals that keep it withdrawn as a defense in the Undo of an author Withdrawal. Rejected: no path reaches it, and no test can prove it. When no recorded Compensation explains a head that is not the withdrawn Revision, the Undo refuses (ADR 0067).

## Consequences

- A Proposal with a Proposal Recovery Conflict condition has no path back to Acceptance in the current editor, which offers no new Accept and no candidate edit for it and only retries an Acceptance that it already sent. The Server still takes a candidate edit, which writes a new current Revision, and Acceptance reads the conditions of that new Revision.
- A later reopen command must build again the command, the walk from the head to the Withdrawals that keep it withdrawn, and the kept closure in the Undo of an author Withdrawal. It must also have a test of this chain: author Withdrawal, reopen, Undo of the reopen, and Undo of the author Withdrawal.

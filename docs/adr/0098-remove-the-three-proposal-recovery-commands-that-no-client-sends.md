# Remove the Three Proposal Recovery Commands That No Client Sends

No client sent `replanProposal`, `reopenWithdrawnProposal`, or `reopenRejectedOperations`, and an Acceptance on an earlier base applies (ADR 0064), so a Proposal needs no Replan. The author decided on 2026-11-20 to remove the three commands with their Author Undo, because each change of the Proposal state had to keep them. A later need is a new ADR.

## Consequences

- A Proposal with a Proposal Recovery Conflict has no way back to Acceptance in the current editor.
- A later reopen command must build again the walk from the head to the Withdrawals that keep the Proposal withdrawn. It must have a test of this chain: author Withdrawal, reopen, Undo of the reopen, and Undo of the author Withdrawal.

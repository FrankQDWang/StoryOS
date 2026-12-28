# Settle Every Project Command Through One Sequence Skeleton

Each project command wrote its own copy of the transaction start, the idempotency key, the replay, the Receipt, and the commit, so a fix had to go into many places. One skeleton in `command_sequence` of the PostgreSQL adapter now owns these steps, and most commands supply only a small `ProjectCommand` adapter. [CODING_STANDARDS.md](../../CODING_STANDARDS.md#project-commands) names the others. Author Undo selects the compensation or the Barrier through one exhaustive match, so a new Forward command kind does not compile until it declares its Author Undo Disposition.

The step order stays in the adapter and not behind an application port, because it has one implementation. This is a known difference from the rule of ADR 0007 that Core owns authoritative transitions.

## Considered options

- Plain functions with no trait. Rejected by the author: one trait keeps one settlement order.
- A Barrier for `updateProject`. Rejected: one rename then stops Author Undo of all earlier prose edits.
- A Compensation that restores the prior Project title. Rejected: Author Undo in the editor then changes the Project title.

## Consequences

- Author Undo is for the manuscript and the Proposals. A command on a setting of the Project, on Agent Memory, or on the Project itself writes no Author Action, and Author Undo goes past it.
- A new project command with a record set that no settlement profile fits needs a decision.

# Settle Every Project Command Through One Sequence Skeleton

Entry points of the project commands copied the transaction start, the use of the idempotency key, the exact-retry branch, the commit, and the span records, and the `ProjectCommand` trait had parts with one value or no user. One skeleton function of `command_sequence` owns the transaction steps of the settle step of `ProjectCommand` and the admit step of the two exports, so a fix to these steps is in one place ([ADR 0163](0163-save-text-in-one-transaction-with-no-command-challenge.md) gives the transaction of the Author Edit), and the author kept the `ProjectCommand` trait with one settlement order and its settlement profiles. Author Undo selects the compensation adapter or the Barrier of a Forward command kind through one exhaustive match (`ForwardCommand::disposition`), so a new Forward command kind does not compile until it declares its Author Undo Disposition.

## Considered options

- Rewrite the commands into plain functions without the trait. Rejected by the author: one trait keeps one settlement order.
- A skeleton that also answers the replay branches through a trait of each entry point. Rejected: the replay of each entry point is different, and the trait implementations were longer than the branches.
- A Barrier for `updateProject`. Rejected: one rename then stops Author Undo of all earlier prose edits.
- A Compensation that restores the prior Project title. Rejected: Author Undo in the editor then changes the Project title.

## Consequences

- Author Undo reverses the manuscript and Proposal work of the editor, and a Project setting is not part of that work. Thus `createProject`, `updateProject`, `updateProjectAssistance`, `updateProjectInstruction`, `deleteMemoryEntry`, and `updateMemoryEntry` write no Author Action and are outside Author Undo Order, and Author Undo after a Project rename compensates the latest earlier Forward action and does not change the Project title.
- The trait keeps only the parts that more than one command needs. A step of one command is in the code of that command when the step order stays the same, and a hook stays when its step runs between two sequence steps that the command does not own.
- A new project command with a record set that no settlement profile fits needs a decision.

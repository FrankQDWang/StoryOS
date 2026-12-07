# Specify the Manuscript Revision and Proposal State Machine

StoryOS orders authority changes, author actions, and Proposal streams in separate Project-local sequences, and not by UUIDv7 or wall time, because the locality of an identity is not a causal clock. Authoritative and Proposal objects have linear Revision histories with exact expected Heads, one atomic Core Transition writes the records, Heads, Receipts, and events of a command, and `applyAuthorEdit` is the one entry that classifies ownership, so the client never selects an authoritative route. This makes each author command, Proposal decision, and Author Undo exactly retryable, and Author Undo compensates newest-first with no generic durable redo.

## Considered options

- One mutable Proposal status. Rejected, because generation, validation, author resolution, closure, and retention change independently.
- Each unit of one Author Edit as a separate Core command. Rejected, because a later unit could fail after an earlier unit committed, and partial Receipts and authority would stay.
- A missing response as proof that a command did not commit. Rejected, because a retry after a crash could then make a second Author Action.

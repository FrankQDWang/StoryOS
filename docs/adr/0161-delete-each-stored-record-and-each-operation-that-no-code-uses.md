# Delete Each Stored Record and Each Operation That No Code Uses

On 2026-12-26 StoryOS had tables that no product code read and operations that no client sent, and each change of the store had to keep them. The author decided to delete them, and a later need is a new ADR. Only the author withdraws a Proposal now. This replaces ADR 0027 (an Authority History Floor) and ADR 0069 (a Withdrawal by the producer).

## Considered options

- Delete `embedding_attempts` also, because no code reads it. Rejected: it is the record of which text left StoryOS for a model destination.
- Delete `updateProjectAssistance` and the Project Export Archive also, because the page does not send them. Rejected: the recovery drill needs the archive, and the operation is the only maker of a state that the Run gates read.

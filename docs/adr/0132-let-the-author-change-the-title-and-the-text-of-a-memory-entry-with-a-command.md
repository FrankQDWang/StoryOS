# Let the Author Change the Title and the Text of a Memory Entry With a Command

The author could correct a Memory Entry only in a Conversation, and the memory page edits an entry in place. The command `updateMemoryEntry` changes the title and the text with the rules of `write_memory`. The new version has the origin `author_request`, so background work can only flag it.

## Considered options

- A Forward Author Action with a Barrier. Rejected: Memory is outside Author Undo, and a Barrier would stop the Undo of the manuscript.
- A change of the description by the author. Rejected: the page has no field for it. The Host makes it from the start of a changed text, because a stale one misleads the Memory Index.
- An edit of a character entry. Rejected: the page shows its two parts as one text (ADR 0101), so a change cannot tell which part the author changed.

## Consequences

- No command brings a deleted entry back. So the settings card holds a delete until it hides, and 撤销 works only until then.

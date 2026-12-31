# Let the Author Change the Title and the Text of a Memory Entry With a Command

The author could correct a Memory Entry only in a Conversation, and the memory page edits an entry in place. The command `updateMemoryEntry` changes the title and the text with the rules of `write_memory`. The new version has the origin `author_request`, so background work can only flag it.

An edit of a character entry keeps the class of its part (ADR 0101) and its Character Intent. The text of the author is the fixed start of the part, and the Host puts new facts of the pass after it. A new name is the name of both parts, in one command.

## Considered options

- A Forward Author Action with a Barrier. Rejected: Memory is outside Author Undo, and a Barrier would stop the Undo of the manuscript.
- A change of the description by the author. Rejected: the page has no field for it. The Host makes it from the start of a changed text.
- An edited character part becomes a part of the author. Rejected: a character then has two such parts, and no intent.
- A lock of the edited part. Rejected: one corrected sentence would stop the file of the character.

## Consequences

- The two texts share the 4000 characters of a part.
- No command brings a deleted entry back. So the settings card holds a delete until it hides, and 撤销 works only until then.

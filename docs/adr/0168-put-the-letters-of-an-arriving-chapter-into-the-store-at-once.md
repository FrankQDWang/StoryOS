# Put the Letters of an Arriving Chapter into the Store at Once

The author types at once after the choice of a Chapter, but its Editor Session needs some seconds. The page kept these letters in memory, because a row of the store had no Chapter of its own. A crash lost them. Since [ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md) a row has its Chapter and its whole text.

The page shows an Arriving Chapter from its copy in memory: a new Chapter, a clicked one, or the one that ⌘Z opens. Its letters go into the owner of the unsaved text at once, and the open sends them. After a failed open, they stay, and the open goes again.

## Considered options

- Keep the hand-over and the notice. Rejected: a second place for unsaved text.
- Take input with a suggestion open or not known. Rejected for now: a letter in the paragraph of a candidate goes into 本地恢复内容.
- End the input when a Run event comes. Rejected: the Server refuses only the paragraph of a candidate.
- A base for each Chapter of an Editor Session on the Server. Rejected for now: a schema change.

## Consequences

- Letters on an old copy go on the later text of the Server, as in each other save ([ADR 0107](0107-let-each-editor-session-of-a-project-write-and-remove-the-project-writer-lock.md)).
- After a load, the letters wait for the open of their Chapter.
- The page takes no letter while a suggestion is open or not known, or with no copy.

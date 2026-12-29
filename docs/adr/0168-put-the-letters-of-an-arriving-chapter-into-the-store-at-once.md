# Put the Letters of an Arriving Chapter into the Store at Once

The author types at once after the choice of a Chapter, but its Editor Session needs some seconds. The page kept these letters in memory. A crash lost them, and a failed switch put them into a notice. A row of the store has its Chapter and its whole text since [ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md), so that reason is gone.

The page shows an Arriving Chapter from its copy in memory: a new Chapter, a clicked one, or the one that ⌘Z opens. Its letters go into the owner of the unsaved text from the first one, and the open sends them. After a failed open, they stay, and the open goes again.

## Considered options

- Keep the hand-over and the notice. Rejected: a second way and a second place for unsaved text.
- Take input before the page knows that no suggestion is open. Rejected for now: a letter in a paragraph with a candidate goes into 本地恢复内容.
- End the input when a Run event comes. Rejected: the Server refuses only the paragraph of a candidate.
- A base for each Chapter of an Editor Session on the Server. Rejected for now: a schema change.

## Consequences

- Letters on an old copy win over a later text of the same paragraph, as in each other save.
- The page takes no letter while a suggestion is open or not known, or with no copy.

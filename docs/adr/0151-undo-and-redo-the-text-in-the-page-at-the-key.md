# Undo and Redo the Text in the Page at the Key

⌘Z waited for the Server, and one press could take back the text of a full save. On 2026-12-23 the author decided that an undo shows at the press and that a redo exists, as in an ordinary editor (#2577). So the page keeps the undo and redo steps of each Chapter in memory, until a reload. It sends the result as an Author Edit that names what it takes back ([ADR 0150](0150-let-a-save-name-the-author-actions-that-it-takes-back.md)).

Only the Server can take back an Acceptance, a Rejection, or a command of the tree. These acts are in one order with the steps. The page has the text and the card from before its own Acceptance or Rejection, so it shows them at the press, and the author types on.

## Considered options

- A full run of typing as one step. Replaced by an end at each pause (#2595), because one ⌘Z took a full paragraph back.
- The history of ProseMirror. Rejected: a Chapter switch ends it, and it takes text of the Agent back as text of the author.
- A redo that the Server keeps. Rejected: no ordinary editor does this.
- A redo of an Acceptance. Rejected: it is a second way to press 接受.

## Consequences

- Author Undo never takes back a save that an undo or a redo made, because it can put text back that the author took away.

# Let a Save Name the Author Actions That It Takes Back

The page saves its own undo as an Author Edit, so a letter and its undo were two open Author Actions, and the next Author Undo put the letter back. A save can now name the earliest Author Action that it takes back. The Server makes the save the Compensation of each open action from there on, when all of them are edits of the same text and the new text is the text from before them. Else the save is an ordinary edit.

## Considered options

- Author Undo names an earlier action. Rejected: after a reload no page knows which one, and the Undo goes past a Barrier.
- The Server compares each save with the earlier texts. Rejected: a Backspace is then an undo, and after a reload ⌘Z does not give the letter back.
- One Compensation for each action that goes back. Rejected: 40 saves need 40 Author Actions.
- Compare the Proposal Head of a candidate too. Rejected: the Agent can revise the candidate between the letter and its undo, and the saved text is still correct.
- The two Revision IDs in the Receipt. Rejected: the Receipt already binds the Revision, and a new payload needs a migration.

## Consequences

- A redo of the page is an ordinary edit.
- A Compensation with no change of the text still writes a Revision, because an earlier Author Undo needs the chain.

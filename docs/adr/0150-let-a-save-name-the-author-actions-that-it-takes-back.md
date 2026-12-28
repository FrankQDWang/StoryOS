# Let a Save Name the Author Actions That It Takes Back

The page saves the result of its own undo as an Author Edit, so a letter and its undo were two open Author Actions, and the next Author Undo put the letter back. A save can now name the earliest Author Action that it takes back. The Server makes the save the Compensation of each open action from there on, when all of them are edits of the same text and the new text is the text from before them. Else the save is an ordinary edit. The text is a Chapter or one candidate.

## Considered options

- Author Undo names an earlier action than the latest open one. Rejected: after a reload no page knows which one, and the Undo then goes past a Barrier.
- The Server compares each save with the earlier texts, with no name. Rejected: a Backspace is then an undo, and after a reload ⌘Z does not give the letter back.
- One Compensation for each action that goes back. Rejected: a run of 40 saves needs 40 Author Actions.
- Refuse a save whose name is not correct. Rejected: the text of the author is correct in each case.
- One save for a range with edits of the Chapter and of a candidate. Rejected: one save has one text.

## Consequences

- A redo of the page is an ordinary edit. Author Undo keeps no durable redo.

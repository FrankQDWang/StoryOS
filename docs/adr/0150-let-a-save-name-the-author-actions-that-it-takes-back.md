# Let a Save Name the Author Actions That It Takes Back

The undo of the page (#2577) saves its result as an Author Edit, so a letter and its undo were two open Author Actions, and the next Author Undo put the letter back in place of taking back the action before it. An Author Edit can now give `compensated_source_sequence`, the earliest Author Action that its undo steps take back. The Server makes the save the Compensation of that action when each open Author Action from there on is an applied Author Edit of this Chapter and the new Blocks are those from before the named action; else the save is an ordinary Forward edit. One Compensation of a save takes back each open action from its source on, so no Author Action from the source of a Compensation to the Compensation is open. That is also true for each Compensation of an Author Undo, which takes back the latest open action. The Author Undo Frontier is thus a walk from the last action to the first open one, which goes from a Compensation to the action before its source.

## Considered Options

- Let Author Undo name an earlier action than the Frontier. Rejected: after a reload no page knows which action to name, the undo of an Acceptance below an edit and its undo needs a comparison of content that ADR 0067 rejected, and Author Undo then goes past a Barrier.
- Let the Server compare each save with the earlier texts, with no name in the save. Rejected: a Backspace that takes a letter away is then an undo, and after a reload ⌘Z does not give the letter back.
- Write one Compensation for each action that the save takes back. Rejected: a run of 40 saves needs 40 Author Actions, and one Receipt has one Author Action.
- Refuse a save that names an action that it does not take back. Rejected: the text of the author is correct in each case, and only the order of a later Author Undo changes.

## Consequences

- There is no migration. The range is true for each stored Compensation, because each command that writes an Author Action is Serializable and updates the counters of the Project, so it saw each action with a lower sequence.
- A redo of the page is an ordinary Forward edit, and the next undo of the page names it. Author Undo keeps no durable redo.
- A save that undoes a part of an earlier save gives a text that the Server never had, so it is a Forward edit. The save that undoes the rest takes both back.
- Another action between the edit and its undo (a Rejection, a structure change, a switch of the Chapter, or an edit of another Chapter) makes the save a Forward edit. The page then does not offer an Author Undo that puts the text back (#2577).
- A candidate edit with this field stays a Forward action: its Proposal Head has its own proof (ADR 0068).
- Two commands at the same time can fail one of them with a serialization failure, as before. The outcome Query or the exact retry settles it, with the same rule.

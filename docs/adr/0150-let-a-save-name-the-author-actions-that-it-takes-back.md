# Let a Save Name the Author Actions That It Takes Back

The undo of the page (#2577) saves its result as an Author Edit, so a letter and its undo were two open Author Actions, and the next Author Undo put the letter back in place of taking back the action before it. An Author Edit can now give `compensated_source_sequence`, the earliest Author Action that its undo steps take back. The Server makes the save the Compensation of that action when each open Author Action from there on is an applied Author Edit of this Chapter and the new Blocks are those from before the named action; else the save is an ordinary Forward edit. This also holds for a save whose Blocks are those of the Chapter Head, as after a letter and its Backspace: with a name that it takes back, it writes a Compensation and its Revision; else it has no effect. One Compensation of a save takes back each open action from its source on, so no Author Action from the source of a Compensation to the Compensation is open. That is also true for each Compensation of an Author Undo, which takes back the latest open action. The Author Undo Frontier is thus a walk from the last action to the first open one, which goes from a Compensation to the action before its source.

## Considered Options

- Let Author Undo name an earlier action than the Frontier. Rejected: after a reload no page knows which action to name, the undo of an Acceptance below an edit and its undo needs a comparison of content that ADR 0067 rejected, and Author Undo then goes past a Barrier.
- Let the Server compare each save with the earlier texts, with no name in the save. Rejected: a Backspace that takes a letter away is then an undo, and after a reload ⌘Z does not give the letter back.
- Write one Compensation for each action that the save takes back. Rejected: a run of 40 saves needs 40 Author Actions, and one Receipt has one Author Action.
- Give the Compensation of a save with no change no Revision and no Commit. Rejected: the lineage of ADR 0067 then stops at the Chapter Head, so an Author Undo of an edit before the range gets `wrong_target_head`.
- Refuse a save that names an action that it does not take back. Rejected: the text of the author is correct in each case, and only the order of a later Author Undo changes.

## Consequences

- There is no migration. The range is true for each stored Compensation, because each command that writes an Author Action is Serializable and updates the counters of the Project, so it saw each action with a lower sequence.
- A redo of the page is an ordinary Forward edit, and the next undo of the page names it. Author Undo keeps no durable redo.
- A save that undoes a part of an earlier save mostly gives a text that the Server never had. It then names no action and is a Forward edit, and the save that undoes the rest takes both back. When the text of the part is an earlier text of the Server, the save takes back each action after that text.
- Another action between the edit and its undo (a Rejection, a structure change, or an edit of another Chapter) makes the save a Forward edit. A switch of the Chapter does not ([ADR 0152](0152-leave-a-chapter-switch-out-of-the-undo-order.md)). The page then does not offer an Author Undo that puts the text back (#2577).
- The Server does not check the Chapter Head on its own: each move of a Chapter Head writes an Author Action, so when each open action from the named one on is an edit of the Chapter, the Head came from them.
- The answer has no new field. The save is the Compensation when its own Author Action Sequence is not the Author Undo Frontier that the answer or the read of the Editor Session after it gives.
- A save of a candidate has the same rule for its own text ([ADR 0154](0154-let-a-save-of-a-candidate-take-back-what-it-names.md)).
- Two commands at the same time can fail one of them with a serialization failure, as before. The outcome Query or the exact retry settles it, with the same rule.

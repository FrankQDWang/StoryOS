# Let a Save of a Candidate Take Back What It Names

[ADR 0150](0150-let-a-save-name-the-author-actions-that-it-takes-back.md) made the save of an undo a Compensation only in the text of a Chapter. A letter in a candidate and its undo stayed two open Author Actions. So the next ⌘Z did not reach a rename from before them, and after a reload it put the letter back (#2586). A save of a candidate now has the same rule. It is the Compensation of the action that it names when each open Author Action from there on is an applied Author Edit of the same Operation of the same Proposal, and the new text is the text of that Operation from before the named action. Else it is an ordinary Forward edit, and it is not refused. With such a name, a save with no change writes a Revision of the Proposal too.

The Receipt of the save stays `proposal_revised` with an empty payload, so there is no migration. The lineage walk of the Proposal Head ([ADR 0068](0068-prove-the-target-of-a-proposal-author-undo-through-the-compensation-lineage-of-the-proposal-head.md)) finds the Revision of such a save in the Receipt itself. From there it goes to the Revision before the named action, as for an Author Undo. Without that step, the Author Undo of an earlier edit of the candidate would be a Barrier.

The page keeps the open saves of each candidate as it keeps those of the Chapter. Before an Author Undo, one save with no change goes out for each text that has a letter and its deletion, the latest first.

## Considered Options

- Compare the Head of the Proposal too. Rejected: the Agent can revise a candidate between the letter and its undo with no Author Action (ADR 0071). The save changes one Operation, and its text is then the text from before the letter, so the Compensation says what is true. The walk to an action before the letter then stops: it goes through such a save only when the actions from its source to the save made each Revision between. So no Author Undo replaces a text of the Agent.
- Take back a range with the text of the Chapter and of a candidate in it. Rejected: one save has one text. When the deletions of two texts cross each other, their actions stay open, and the page goes on to the next step.
- Put the two Revision IDs into the payload of the Receipt, as an Author Undo does. Rejected: the shape of a `proposal_revised` Receipt then needs a migration, and the Receipt already binds the Revision.

## Consequences

- This replaces the consequence of ADR 0150 that a candidate edit with a name stays a Forward action.
- When the undo of an Acceptance gives a new Proposal, a letter from before the Acceptance is in the earlier Proposal. A save of the new one does not take it back.
- After an Author Undo that changes the text of a candidate, the caret goes to the end of the change, and it comes into view.

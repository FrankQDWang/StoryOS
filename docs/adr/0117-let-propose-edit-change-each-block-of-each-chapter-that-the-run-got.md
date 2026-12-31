# Let propose_edit Change Each Block of Each Chapter That the Run Got

`propose_edit` could change only a Block of the Current Chapter or one that the message referred to, so the model could not change a paragraph that it read in another Chapter. Now a call can change each Block of each Chapter that the Run got. [ADR 0173](0173-let-a-run-follow-the-text-that-the-author-changes.md) gives its base. For a Block of another Chapter, the refusal tells the model to read that Chapter first.

A Block with an open candidate was closed. The author decided that a new version takes the place of the candidate in its Proposal, also with no reference (#2641). The request and `read_chapter` give the model each open candidate. The Host refuses the change when the text is not the text that the model read, because the author changed it. A Block of a Reversal Proposal stays closed.

## Considered options

- Compare the Proposal Revision of the candidate and not its text. Rejected: a change of another candidate of the Proposal also makes a Revision.
- Open each Block of the Project on the Chapter Head. Rejected: the model then changes text that it did not read.
- Read the shown Chapters from the result text of the ToolCall. Rejected: that text is for the model, and a change of its form changes what the Host opens. So the Host stores the shown Revisions on the Model Attempt.

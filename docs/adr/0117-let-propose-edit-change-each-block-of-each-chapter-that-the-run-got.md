# Let propose_edit Change Each Block of Each Chapter That the Run Got

`propose_edit` could change only a Block of the Current Chapter or one that the message referred to. The author adds a Selection Reference to give context and not to limit the change, so the model could not change a paragraph that it read in another Chapter. Now a call can change each Block of each Chapter that the Run got, with the last Revision that the Run got as its base. For a Block of another Chapter, the refusal tells the model to read that Chapter first. A Block that another Proposal holds stays closed.

## Considered options

- Open each Block of the Project on the Chapter Head. Rejected: the model then changes text that it did not read.
- Read the shown Chapters from the result text of the ToolCall. Rejected: that text is for the model, and a change of its form changes what the Host opens. So the Host stores the shown Revisions on the Model Attempt.

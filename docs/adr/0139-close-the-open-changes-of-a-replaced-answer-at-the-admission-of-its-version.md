# Close the Open Changes of a Replaced Answer at the Admission of Its Version

重新生成 replaces an answer. An open change of a replaced answer would keep its paragraphs reserved, so the new answer could not propose for them. The author decided that a replaced answer keeps no open change. So the admission of a version closes each open Block Proposal of each other version of the turn, in its transaction. The coordinator decided that it closes in each Conversation that shows the turn, also in a branch, because a Proposal is one fact of the Project.

An answer can also change a suggestion of an earlier answer. The same admission puts back the text that the suggestion had before the first version of the turn, and a Block that joined it ([ADR 0071](0071-let-the-agent-grow-a-block-proposal-over-adjacent-chapter-blocks.md)) goes out. Else the new answer takes the text of the replaced one for finished work and only tells about it. What the author edited or decided after the change stays.

The closure is `superseded`, and it is no Author Action, because the author decided nothing about the candidate. No later Author Undo brings such a candidate back. An Undo of an Acceptance then takes only the text back.

## Considered options

- A Withdrawal in place of the closure. Rejected: it keeps the paragraphs reserved, and Author Undo can open it again.

## Consequences

- A Reversal Proposal of a replaced answer stays open, because it is a decision that waits for the author.

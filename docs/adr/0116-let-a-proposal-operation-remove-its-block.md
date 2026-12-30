# Let a Proposal Operation Remove Its Block

A Proposal could change only the text of a Block, so the assistant could not remove a paragraph: on the real model, 0 of 5 Runs did such a request ([#1980](https://github.com/FrankQDWang/StoryOS/issues/1980)). In each Run the model gave an empty `candidate_text` to the Block that had to go. So that form now opens a Removal Operation, and its Acceptance removes the Block from the Chapter.

After a later change of the Chapter, Author Undo of such an Acceptance is unavailable, because a Reversal Proposal changes the text of Blocks and cannot add one.

## Considered options

- A parameter `remove` in `propose_edit`. Rejected: the model gives the empty text with no instruction, and a second form for one fact is one more rule.
- One decision for a complete Proposal that has a removal. Rejected: the author can want the removal without the other changes.
- A Reversal Proposal that adds the Block again. Rejected: it needs an insert Operation.

## Consequences

- An edit of the author does not change the kind of the Operation. So a candidate that the author empties stays a replacement, and its Acceptance keeps the Block. A new version of the model with the empty text makes a Removal Operation, and a new version of a Removal Operation makes a replacement.

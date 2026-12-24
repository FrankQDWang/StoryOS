# Accept a Proposal on an Earlier Base by Replacing Its Target Text

Acceptance needed the Proposal base to be the Chapter Head, so an author edit after the Proposal opened gave a conflict, and the author needed a separate Replan step or lost the candidate work. An Acceptance no longer requires the Proposal base to be the Chapter Head: the candidate text of a replacement Operation replaces the current text of its target Block on the Chapter Head (a removal Operation removes its target Block, [ADR 0116](0116-let-a-proposal-operation-remove-its-block.md)), and an Author Undo that compensates the Acceptance restores the replaced author text. For a Proposal on an earlier base with no Proposal Recovery Conflict, the author wants only three actions (accept, reject, and edit the candidate text), and a full replacement gives the candidate that the author saw. The note that the text changed shows only when the present text of the target Block is not its text in the base Revision (#2565): the read of a Proposal gives that text for each Operation. An edit of another paragraph shows no note.

## Considered options

- Merge the changed author text and the candidate. Rejected, because no exact merge rule exists for prose, and the author then gets text that the author did not see.
- Ask for a confirmation at Acceptance. Rejected by the author, because Acceptance stays one action, and a short note tells what it replaces.
- Write the candidate Block again when the author deleted it. Rejected, because an Acceptance must not write again a paragraph that the author removed.
- Apply a Proposal with a Proposal Recovery Conflict condition. Rejected, because the state of such a Proposal is not known.

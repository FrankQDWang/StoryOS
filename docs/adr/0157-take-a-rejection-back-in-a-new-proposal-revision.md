# Take a Rejection Back in a New Proposal Revision

A Rejection was a Barrier of Author Undo, so ⌘Z after 拒绝 showed 无法继续撤销：更早的操作不能撤销。, and no act before the 拒绝 could go back through the Server. The one recorded reason was that no handler existed. In an ordinary editor the refusal of a suggestion is one undo step (#2563), so Author Undo now compensates a Rejection. It appends a Proposal Revision that copies the head and its Validation Receipt, and it opens the Operations of that one Rejection again.

## Rules

1. The Compensation has no Authoritative Commit, and it changes no text of the Chapter. The new Revision keeps the validation and the candidate of the head, and the base that the Proposal had at the Rejection. Each later act is undone at that time, so the Chapter has the text of the Rejection again, and that base is exact. The base of the head is not: after a letter in the free paragraph and the Undo of a later Acceptance, it has the letter. So 接受 works on the card as it did before the Rejection, and the card says that the text changed only when it said so before.
2. All Operations of one Rejection open again, or none. None opens when a later version of the answer is admitted, but a Reversal Proposal can open, because [ADR 0139](0139-close-the-open-changes-of-a-replaced-answer-at-the-admission-of-its-version.md) does not close it. None opens when an open Operation reserves one of the paragraphs.
3. When none opens, the Compensation writes only its Author Action, and the Undo Receipt payload is empty. The answer is `compensated` with no `proposal_revision_id`, no Authoritative Commit, and the Activity position 0. The page then does the same press again, so that press takes the act before ([ADR 0153](0153-show-the-undo-of-an-acceptance-at-the-key.md)). That second request sends the Author Undo Frontier of the first answer, so the press takes no act of another tab back. When a save with no change of the same press moved the Frontier, the request uses the Frontier of the answer to that save. When a command of the tree came after the first request, the press does not go on, and it ends with the sentence (ADR 0152, rule 7). The Rejection is taken back, and it does not stop the acts before it.
4. In the lineage walk of the Proposal head ([ADR 0068](0068-prove-the-target-of-a-proposal-author-undo-through-the-compensation-lineage-of-the-proposal-head.md)), the step from the new Revision goes to its parent, and not to the rejected Revision. The Agent can write a Revision after the Rejection, and the Undo of an earlier candidate edit must not replace its text.
5. The acts before the Rejection go back as without it. The Undo of an earlier Acceptance opens its Proposal again, and not a new one, when only Undos of a Rejection came after the accepted Revision. The Undo of a letter in a candidate whose Operation stays rejected changes nothing, and its answer has the form of rule 3. Its Undo Receipt payload names the Revision of the letter and its parent, at the Activity position 0, so the lineage walk goes on to the acts before the letter. In the page, the steps of the letters in a candidate with no card go back through the Server too, as after a reload. When the Server takes another action back first, for example one of another tab, these steps leave, and the press goes on to the step before.
6. The Undo of a Withdrawal appends the same copy, so 接受 works on each card that ⌘Z gives back. A copy changes no candidate, so a selection reference to a part of the candidate keeps its range ([ADR 0085](0085-reenter-each-settled-tool-result-through-context-assembly.md)).
7. A decision has no redo ([ADR 0153](0153-show-the-undo-of-an-acceptance-at-the-key.md)). The author presses 拒绝 again.

## What the Barrier Protected

| The Barrier stopped | What stops it now |
| --- | --- |
| A second open candidate for one paragraph | The check of the open Operations, and the unique index `proposal_operations_one_unresolved_block` |
| The return of a candidate of a replaced answer | The check of the versions of the turn |
| The Undo of a candidate edit over a later text of the Agent | Rule 4 |
| The Undo of a candidate edit whose Operation stays rejected | Rule 5: it changes nothing |

## Considered Options

- **The Chapter Head of the time of the Undo as the base.** Rejected: a card of a Proposal from before a change of the text then does not say so any more after 拒绝 and ⌘Z.
- **Open the Operations again with no new Revision.** Rejected: the Undo Receipt payload cannot tell an exact retry if the card came back, and the page hides a decided Operation by its Revision, so a read from before the Undo looks the same as one after it.
- **The earlier form of the Undo of a Withdrawal.** Rejected: its Revision had the validation `pending` and no Validation Receipt, and an Acceptance refuses that Revision. Rule 6 replaces it.
- **A copy of the head at the Undo of a letter in a rejected candidate.** Rejected: the head moves, so the card of another part of the Proposal in the page names an old Revision.
- **Keep the Barrier when the card cannot come back.** Rejected: the 拒绝 then stops each act before it, and the author can do nothing about the cause.

## Consequences

- The Author Undo Frontier names the Chapter of a Rejection. ⌘Z in another Chapter thus names that Chapter ([ADR 0152](0152-leave-a-chapter-switch-out-of-the-undo-order.md)).
- A condition of the earlier Revision does not go to the new one, as at an edit of a candidate. The next Acceptance classifies again.
- A Rejection from before this decision can go back too: its stored records are sufficient, and there is no migration.

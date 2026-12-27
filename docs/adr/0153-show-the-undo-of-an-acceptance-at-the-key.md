# Show the Undo of an Acceptance at the Key

On 2026-12-23 the author decided that there is no wait between ⌘Z and its effect, as in an ordinary editor (#2577). ⌘Z after 接受 waited for about six requests, a letter in that time could end the undo with no sign, and a press before the answer of 接受 was lost. The page has the text from before the Acceptance and the candidate, so it now shows them at the press. After a review on 2026-12-24, the editor takes no input until the answer, and a press during 接受 waits for its result. The requests, the Server, and the contracts do not change.

## Rules

1. At the applied answer of 接受, the page keeps the Blocks before and after the Acceptance and its cards, in the history of the Chapter (`apps/web/src/undone-decision.ts`). A reload ends this record. A 重新生成 of the answer ends it too, because the Author Undo then gives no card back. The record of a Reversal Proposal stays, because no 重新生成 closes that Proposal ([ADR 0139](0139-close-the-open-changes-of-a-replaced-answer-at-the-admission-of-its-version.md)).
2. ⌘Z shows the earlier Blocks and the cards in the same frame, with the caret at the change, when the page knows the result: it has the record, the accepted text is on the page, and the Acceptance is the Author Undo Frontier, or the page can take back each save after it. Else ⌘Z waits as before. 正在撤销… does not show for an undo that already shows.
3. The buttons of a card that came back are in their place, but disabled, until the page can take a decision on it.
4. When the answer gives the text that shows, nothing in the editor changes: the page takes only the new base.
5. From the press to the answer, the editor takes no input, as during 接受 ([ADR 0123](0123-show-an-action-of-the-author-at-the-click.md)). At the answer it takes input again, with the caret at the end of the change. The card stays until a read of the page gives its Proposal, also after a failed read, and its paragraph takes no input.
6. When the Server does not apply the undo, or the page does not know its answer, the accepted text shows again with the sentence or the state of today. An undo with no answer goes again until it has one ([ADR 0160](0160-send-a-save-in-one-request.md)), and rule 5 holds until then.
7. A press of ⌘Z from the click on 接受 to the time when the page shows its result and takes input waits, by rule 5 of [ADR 0152](0152-leave-a-chapter-switch-out-of-the-undo-order.md). The page then does it as in rule 2. When the Acceptance does not apply, or it gets no answer, the waiting presses end, and no Author Undo goes.
8. A command of the tree, a Chapter switch, an export, a message, and a 重新生成 wait for the answer of the undo. A Chapter switch, a command of the tree, and a message also wait for an undo that does not show at the key ([ADR 0160](0160-send-a-save-in-one-request.md)).
9. At a decision and at an Author Undo that goes through the Server, each other card of the Chapter stays at its place, as it was at the click or at the press: its note, and each of its buttons. 接受, 拒绝, and 撤回 are disabled from then until the page can take a decision (#2604). 复制 stays as it was. The page keeps these cards over each end of the decision until a read of the list gives the candidates. In 需要处理 with a read-only editor they have no 接受, 拒绝, or 撤回. After a failed read, the return to the tab, the return of the network, and the next save start the read again.
10. An Acceptance has no redo. After its undo the card is back, and 接受 does it again.
11. The same rules hold for ⌘Z of 拒绝 (#2563): the record has the cards of the click and no Blocks, because a Rejection changes no text. The text and the caret stay, and the card comes into the view. A read from before the Undo has the Operation as rejected, so it takes no card away that ⌘Z gave back. 拒绝 starts no read of the Editor Session, so the page takes the Rejection as the latest action when the Frontier that it read is an earlier one, or when it read none. When the Server gives no card back, the card goes away again, and the same press goes on to the act before ([ADR 0157](0157-take-a-rejection-back-in-a-new-proposal-revision.md)).
12. A later press of ⌘Z shows its result at the press too, while the Server still takes the change of an earlier one back (#2659). The page shows the result of each press that it knows, on top of the results of the presses before it: a decision with its record, and a step in the text. The Server gets them one after the other, in the order of the presses, and what waits for the undo waits for the last one, with its save. A step goes at the answer before it, and an Author Undo goes after the reads of the one before it. The rules 3, 5, 6, and 8 then hold until the answer of the last press that shows. When one press fails, it and each later one go back on the page in one frame, with one sentence. A ⇧⌘Z takes the last press that shows away.
13. These presses wait as before, and so does each press after them: a step in the text of a candidate, because it needs the Revision that the Undo before it makes, a command of the tree, a change with no record, a change with a later action in another Chapter, and a change in a paragraph with another open card.
14. Only the page has the text of these presses. A save, the Local Edit Journal, the recovery list, the copy of a Chapter, and the opening of a later Revision use the text without them (`apps/web/src/editor-session-writing.ts`).

## Considered Options

- Input during the wait, which the page keeps in memory until the answer. Rejected: the page shows a text that the Server does not have, and each other part of the page must know of it. Letters were lost, or went into another paragraph.
- The earlier text at a press before the answer of 接受. Rejected for the same reason: an export or a message took the accepted text while the page showed the earlier one.
- ⇧⌘Z of an Acceptance. Rejected: it is a second way to press 接受, and it needs one owner of two wished states.

## Consequences

- An Author Undo of a command of the tree, of a Withdrawal, and of a change from before the load waits as before.
- When another open candidate has one of the Blocks, the Server gives no card back. The page then shows only the text.
- A press that shows and did not go out ends with the page. After a reload its decision or its text is there again, and ⌘Z takes it back.

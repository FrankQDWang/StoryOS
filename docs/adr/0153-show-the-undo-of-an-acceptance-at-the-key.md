# Show the Undo of an Acceptance at the Key

On 2026-12-23 the author decided that there is no wait between ⌘Z and its effect, as in an ordinary editor (#2577). The page has the text from before an Acceptance and the candidate, so it shows them at the press.

## Rules

1. At the applied answer of 接受, the page keeps the Blocks before and after the Acceptance and its cards, in the history of the Chapter (`apps/web/src/undone-decision.ts`). A 拒绝 keeps only its cards. A reload ends this record. A 重新生成 of the answer ends it too, because the Author Undo then gives no card back. The record of a Reversal Proposal stays, because no 重新生成 closes that Proposal ([ADR 0139](0139-close-the-open-changes-of-a-replaced-answer-at-the-admission-of-its-version.md)).
2. ⌘Z takes back the latest act that the page shows, also a decision with no answer yet (`apps/web/src/use-author-undo.ts`). For a decision with a record, or with no answer, the earlier Blocks and the cards show in the same frame, with the caret at the change and the change in the view. A paragraph that a removal took away shows again with its card.
3. The editor takes letters during the wait. Only the paragraphs of the change are closed, as during a 接受. The caret stays at the change until the author goes to another paragraph: an input there is refused with the sentence of the card, also in a paragraph that comes back. The answer of the last Undo sets the caret at that place, and the view does not move. A letter from after the press goes to the Server after the Undo, and it stays when the Undo fails.
4. For another act the page shows 正在撤销… until the end. When the page does not know the text of the result, for example for an act from before the load, the page takes no input and no decision until then. The Undo of a command of the tree changes no text, so the author types on.
5. A card that came back has its buttons in their place, but disabled, until a read gives the Revision that the Undo made. While the page takes decisions, each other card keeps its buttons, and a decision on it waits in the queue. No candidate takes a letter during the wait, because the Undo changes the open Proposals, and the card then tells it. The Undo of a command of the tree closes no candidate.
6. When the answer gives the text that shows, nothing in the editor changes. When the Undo does not apply, the page goes back in one frame, with the sentence.
7. When the decision before it does not apply, the Undo of it ends, and the page already shows that state.
8. When the Server gives no card back, the card goes away again, and the same press goes on to the act before, but only when no act came after the press ([ADR 0157](0157-take-a-rejection-back-in-a-new-proposal-revision.md)).
9. At the press, a step of the text goes from the list of ⌘Z to the one of ⇧⌘Z, or back, with the place of its input. A decision and a command of the tree end the redo at their press. A step in the text of a candidate needs the Revision that an Undo or a decision before it makes, so it then waits as an entry of the queue. It has its place among the texts from the press.
10. An Acceptance has no redo. After its Undo the card is back, and 接受 does it again.
11. Only the page has the text of a press that waits. A save, the stored unsaved text, the recovery list, and the copy of a Chapter use the text without it.

## Considered Options

- No input from the press to the answer. Rejected: a slow answer then stops the author, and an ordinary editor never does this.
- A list of presses that wait beside the queue. Rejected: the page then has two orders, and each pair of acts needs a rule of its own.
- ⇧⌘Z of an Acceptance. Rejected: it is a second way to press 接受, and it needs one owner of two wished states.

## Consequences

- When another open candidate has one of the Blocks, the Server gives no card back. The page then shows only the text.
- A press that shows and did not go out ends with the page. After a reload its decision or its text is there again, and ⌘Z takes it back.

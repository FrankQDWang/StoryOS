# Show the Undo of an Acceptance at the Key

On 2026-12-23 the author decided that there is no wait between ⌘Z and its effect, as in an ordinary editor (#2577). ⌘Z after 接受 waited for about six requests, a letter in that time could end the undo with no sign, and a press before the answer of 接受 was lost. The page has the text from before the Acceptance and the candidate, so it now shows them at the press. The requests, the Server, and the contracts do not change.

## Rules

1. At the applied answer of 接受, the page keeps the Blocks before and after the Acceptance and its cards, in the history of the Chapter (`apps/web/src/undone-acceptance.ts`). A reload ends this record. A 重新生成 of the answer ends it too, because the Author Undo then gives no card back.
2. ⌘Z shows the earlier Blocks and the cards in the same frame, with the caret at the change, when the page knows the result: it has the record, the accepted text is on the page, and the Acceptance is the Author Undo Frontier, or the page can take back each save after it. Else ⌘Z waits as before. 正在撤销… does not show for an undo that already shows.
3. The buttons of a card that came back are in their place, but disabled, until the page can take a decision on it.
4. When the answer gives the text that shows, nothing in the editor changes: the page takes only the new base.
5. The author goes on to type in each paragraph with no candidate. The page keeps this input in memory, and saves it after the answer. A letter and its ⌘Z take effect at the key. The candidate text of another card takes no input in this time, with the sentence of a text that is not saved. A second act of the Server waits.
6. When the Server does not apply the undo, the accepted text shows again with the input of the wait and the sentence of a failed undo. When the result is not known, the input of the wait has no base, so it shows in the notice for text that is not saved.
7. ⌘Z between the click on 接受 and the end of its reopen shows the earlier text and the cards at the press. The editor stays read-only in this time ([ADR 0123](0123-show-an-action-of-the-author-at-the-click.md)). The Author Undo goes after the applied answer. When the Acceptance is not applied, or its result is not known, the wish to undo ends, and no Author Undo goes.
8. A Chapter switch, an export, and a message wait for the undo and for the input of the wait, as for a save.
9. An Acceptance has no redo. After its undo the card is back, and 接受 does it again.

## Considered Options

- A read-only editor until the answer. Rejected: a letter directly after ⌘Z is lost.
- The input of the wait in the Local Edit Journal. Rejected: the Journal has no base for it before the answer. A reload in this time loses it, as it loses Arrival Input ([ADR 0105](0105-let-the-author-type-in-a-selected-chapter-before-the-chapter-switch-settles-and-hold-that-input-in-the-tab.md)).
- ⇧⌘Z of an Acceptance. Rejected: it is a second way to press 接受, and it needs one owner of two wished states.

## Consequences

- An Author Undo of a command of the tree, of a Withdrawal, and of a change from before the load waits as before.
- When another open candidate has one of the Blocks, the Server gives no card back. The page then shows only the text.

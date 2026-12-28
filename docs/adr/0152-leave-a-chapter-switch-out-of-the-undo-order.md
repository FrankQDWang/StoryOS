# Leave a Chapter Switch Out of the Undo Order

On 2026-12-23 the author decided that ⌘Z does not take a switch of the Chapter back, as in an ordinary editor, where a look at another place is no edit (#2577). A switch was a Forward Author Action, so after a look at another Chapter and back, ⌘Z moved the page between Chapters before it reached the text. A switch keeps its Author Action Sequence, its Receipt, and its Snapshot, but it is never an open action: the walk to the Author Undo Frontier passes over it.

## Rules

1. The rule holds for each stored switch too. There is no migration. A stored Compensation of a switch stays readable, so an exact retry gives the same records. The Author Undo Frontier in its answer is by the present rule.
2. The Editor Session names the Chapter of the action at the Author Undo Frontier. A command of the tree has none. A Barrier, for example an Author Undo that needed a Reversal Proposal, has none too, because it stops the undo in each Chapter: ⌘Z then does what it does at a Barrier in the Chapter of the page. An action that the page knows to have no way back is the same. The exception is a redo of the page in another Chapter: ⌘Z in that Chapter takes it back, so the page names that Chapter. When the action is in another Chapter than the one of the page, and the page has no later text step to take back, ⌘Z changes nothing and shows 无法撤销：最近的修改在《章名》里，请先到那一章撤销。 The page sends no Author Undo and does not go to that Chapter. An act of the list of the page stays on the list, and each earlier text step stays too. The next act of the author ends the sentence.
3. The Undo of a new Chapter opens the Chapter from before it, but only when the Current Chapter is still the new one. The Undo of the removal of a Chapter gives it back to the tree. It opens that Chapter only when the Current Chapter is still the one that the removal opened. The Undo of each other command of the tree keeps the Current Chapter.
4. After an Author Undo that changed the text or the first line of a paragraph of the manuscript, the caret goes to the end of the change. After one that changed only a candidate (issue 2586) or the tree, the caret and the selection stay.
5. No press of ⌘Z or ⇧⌘Z is lost. The page decides at the press what it takes back: the latest act that it shows ([ADR 0153](0153-show-the-undo-of-an-acceptance-at-the-key.md)). A step of the text moves at once, and each other act becomes an entry of the queue of the page ([ADR 0164](0164-one-queue-for-the-acts-of-the-author.md), rule 16). A ⇧⌘Z takes the last entry away when its request did not go out and no act came after it. A held key only moves steps of the text.
6. While the page opens a Chapter, it cannot know what a press takes back. It then counts the presses, and a ⇧⌘Z counts back. The next editor does them, for the Chapter that it shows. Such a press is for what was before it, so each input and each command after it ends it with a sentence. A read-only tab counts no press.
7. An entry sends only the act that it names. When the latest open act of the Server is another one, no request goes. An entry that takes nothing back ends with a sentence that shows until the next act of the author: 这次没有撤销，请稍后再试。, the reason of the Server, or the sentence of rule 2. Each later press that waits ends with it when no act came between them, because the Server takes back only its latest act. An entry for an act that did not apply ends with no sentence of its own. A stopped editor, for example in 需要处理, takes no press, and it shows only its own reason. New input and a later command of the tree end no press: both happen, in the order of the author.

## Considered Options

- Open the other Chapter and take its action back with one press. Rejected: the text of a place that the author does not see changes.
- Go to the other Chapter at the first press and take the action back at the second. Rejected: ⌘Z then moves the page again, which this decision ends.
- Skip the action of the other Chapter and take back an earlier one of this Chapter. Rejected: the Author Undo Order has no skip, and a command of the tree can need the text of the other Chapter.
- Change nothing and show nothing. Rejected: the author cannot see why the key does not work.

## Consequences

- This replaces the sentence of [ADR 0026](0026-keep-current-chapter-outside-authoritative-state.md) that a switch is a Forward action, and the part of [ADR 0030](0030-restore-prior-identities-for-structure-compensation.md) on the Compensation of a Current Chapter change.
- A save that takes back an edit from before a switch is now a Compensation ([ADR 0150](0150-let-a-save-name-the-author-actions-that-it-takes-back.md)).
- The walk reads each switch after the latest open action. With 1000 of them it takes about 3 ms on a local database.
- With two tabs in different Chapters, the Undo of a command of the tree in one tab can open the Current Chapter that the other tab selected.

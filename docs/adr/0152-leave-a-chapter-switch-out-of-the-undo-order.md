# Leave a Chapter Switch Out of the Undo Order

On 2026-12-23 the author decided that ⌘Z does not take a switch of the Chapter back, as in an ordinary editor, where a look at another place is no edit (#2577). A switch was a Forward Author Action, so after a look at another Chapter and back, ⌘Z moved the page between Chapters before it reached the text. A switch keeps its Author Action Sequence, its Receipt, and its Snapshot, but it is never an open action: the walk to the Author Undo Frontier passes over it.

## Rules

1. The rule holds for each stored switch too. There is no migration. A stored Compensation of a switch stays readable, so an exact retry gives the same records. The Author Undo Frontier in its answer is by the present rule.
2. The Editor Session names the Chapter of the action at the Author Undo Frontier. A command of the tree has none. A Barrier, for example an Author Undo that needed a Reversal Proposal, has none too, because it stops the undo in each Chapter: ⌘Z then does what it does at a Barrier in the Chapter of the page. An action that the page knows to have no way back is the same. The exception is a redo of the page in another Chapter: ⌘Z in that Chapter takes it back, so the page names that Chapter. When the action is in another Chapter than the one of the page, and the page has no later text step to take back, ⌘Z changes nothing and shows 无法撤销：最近的修改在《章名》里，请先到那一章撤销。 The page sends no Author Undo and does not go to that Chapter. An act of the list of the page stays on the list, and each earlier text step stays too. The next act of the author ends the sentence.
3. The Undo of a new Chapter opens the Chapter from before it, but only when the Current Chapter is still the new one. The Undo of the removal of a Chapter gives it back to the tree. It opens that Chapter only when the Current Chapter is still the one that the removal opened. The Undo of each other command of the tree keeps the Current Chapter.
4. After an Author Undo that changed the text or the first line of a paragraph of the manuscript, the caret goes to the end of the change. After one that changed only a candidate (issue 2586) or the tree, the caret and the selection stay.
5. A press of ⌘Z during an Author Undo or while 接受 or 拒绝 runs waits, and the page does it when the result shows. A held key does not wait, and neither does ⇧⌘Z, which takes one waiting press away. New input, a command of the tree, a decision, a change of the shown Chapter, and an Author Undo that fails, changes nothing, or shows a sentence take each waiting press away. A press that passes over an act and takes a text step back is done, and the waiting presses go on.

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

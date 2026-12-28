# Store the Unsaved Text as the Whole Text

The Local Edit Journal stored each input of the author as a record, with groups, payload chains, fences, and a bound of 2,400 items. The page then had to build the text from these records, and each fault of a save had its own path in five large modules. The page now stores the text itself: one row has the text before the change and the text after it (`apps/web/src/text-record.ts`). One owner for the whole page has the rows in its memory, sends them, and shows them (`apps/web/src/unsaved-texts.ts`). This is a part of the clean-up that the author decided on 2026-12-26. It replaces the bound of the input, the working set of the Journal, and the records that follow a group.

## Rules

1. **One row is one save.** The row `unsaved_text:<sequence>` in the store `metadata` has the idempotency key, the Chapter or the candidate, the whole text before, and the whole text after. More input changes the last row of its text. A text that is again as before leaves its row.
2. **The page finds the units of the request from the two texts** (`text-difference.ts`), directly before the first send. It writes the request into the row, and then it sends it. The row takes no more input then.
3. **The same request goes again with the same key**, also after a load, until the Server gives an end. The pauses are those of [ADR 0159](0159-let-a-save-with-no-answer-wait-while-the-author-types-on.md).
4. **The page closes the key before the text goes to another place** ([ADR 0159](0159-let-a-save-with-no-answer-wait-while-the-author-types-on.md)). While the Server gives no proof, the text stays in its row, and the page shows 保存中 or 需要处理 and never 已保存.
5. **Each end of a save gives the text one place**, in one transaction: the row leaves because the Server has the text, or the text goes again on the text of the Server, or it goes into 本地恢复内容. The last two follow [ADR 0158](0158-put-text-that-a-tab-cannot-save-into-the-recovery-list-and-go-on.md), [ADR 0136](0136-let-one-author-edit-have-2000-primitives-and-refuse-a-larger-edit-in-the-editor.md), and [ADR 0158](0158-put-text-that-a-tab-cannot-save-into-the-recovery-list-and-go-on.md). When the Server refuses the request itself with no Receipt, the text stays with 需要处理 until the next load. A text from before that load goes into the list when its next send gets such a refusal (400, 409, 413, or 422), also when it is its first send, because the Chapter has no other way out. An expired login (401) keeps the text, because the next login saves it.
6. **A text has no Editor Session.** A new Editor Session takes the rows as they are, and the text of a candidate goes on after a load. The Server decides if it fits.
7. **The rows have one page.** The row `unsaved_text_owner` names it, and each write compares it in its transaction. The page that takes the edit writes the name. The earlier page then changes no row, and it puts only the letters that no write took into 本地恢复内容.
8. **When the browser takes no write**, the page keeps the text in memory, shows 需要处理, and asks before the tab closes. The editor takes input. The next input and the return to the tab write again, and the saves go on.
9. **A row that the page cannot read stays in the store.** The page shows 无法读取本地恢复内容 above the rows of the list, and the editor takes input.
10. **At the first load after the upgrade, the unsaved text of the earlier records goes into 本地恢复内容** with the line 未能保存 (`earlier-text.ts`), for a store of version 5 or 6. The page sends none of it. The earlier records stay in the store. For a text that this page cannot read, it shows 无法读取本地恢复内容 as in rule 9, and the other texts move.

A decision (接受, 拒绝, 撤回) has no record in the browser ([ADR 0123](0123-show-an-action-of-the-author-at-the-click.md)). The page does not read the records of decisions that an earlier page stored.

## Considered Options

- Keep the records of each input and only divide the modules. Rejected: the records are the reason for the collection, the boundary, the bound, and the checks of each shape.
- Send the unsaved text of the earlier records. Rejected: it needs the earlier modules one more time, for one load of one author.
- A second store. Rejected: one transaction moves a text from its row into 本地恢复内容, and it needs one store.

## Consequences

- One ⌘Z after a load takes back one save, as before.
- A candidate whose save gets a closed key gives a row in 本地恢复内容, also when no one changed the candidate.
- A cut and a paste of more than one paragraph in one pause are one change of the text. The request can then write a part of a joined paragraph again. The text on the Server is the text of the page.
- An earlier page cannot read the rows. After a return to it, the text waits in the store for the next upgrade.

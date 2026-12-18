# Hold a Delete of a Memory Entry Until the Settings Card Closes or Its Section Changes

ADR 0101 made the settings card a place to read: no control edited a Memory Entry. The memory page of the UI standards (#2371) changes this for 记忆 and 人物. ADR 0132 gives 编辑, the change of the title and the text of an entry with a command. This ADR gives 删除 with 撤销. The approved sample of the page deletes with no question, because the author can take the delete back. A delete is not a change of the manuscript, but a deleted entry stays deleted (ADR 0132), so the author must be able to take back a delete before it goes to the Server.

## Rules

- 删除 asks nothing. The entry leaves the list at the click, the next entry shows (else the entry before it), and the focus is on the row of the selected entry, or on 撤销 when the list is empty. The page sends no request.
- The held deletes are one list for the card, in the order of the presses. The list does not depend on the read of the entries: a read that fails or gives a newer version keeps it. The foot of the list shows 已删除。 or 已删除 N 条。 with 撤销 in the section of the presses. Each 撤销 takes back the last held delete: its entry shows again in its place, with the focus and the landing mark on its row. 已恢复。 shows when no delete is held, until the next 删除, a change of the section, or a close.
- A close of the card (each way), a change of the section, and a source link send each held delete one time. A delete goes with the version that the page showed at its press, so a newer version on the Server gives the present `changed` sentence. The list is empty after the send, so 撤销 never meets a sent delete. 留下 of the question of a change sends nothing; 离开 drops the change and sends the held deletes.
- A held delete is no command that waits. After the send, the present rules of a command of the card apply (ADR 0123): the card stays mounted after a close while a delete waits, a source link waits, a message that starts a Run waits and goes back after a failure, and a failure shows the card again at the section of the failure with the failed entry and its sentence. Each other delete keeps its own result.
- A Project switch from the Project menu waits for the commands of the card as a message does. Its row keeps the look of the active row, and the menu stays open. A second click takes the place of the first. A failure drops the switch, and the card shows again.
- A reload or a close of the tab before the send deletes nothing, and the browser does not ask: the author sees each held entry again at the next open.
- 人物 has 删除 with the same rules and no 编辑. The intent of an author character entry leaves the file at the press, and the send ends it, as before.

## Considered options

- 确认删除 for each delete. Rejected: the sample has no question, and 撤销 lets the author correct a wrong press.
- A send at the press with an undo command after it. Rejected: Memory has no command that brings back a deleted entry, and a delete that the Server applied stays applied (ADR 0132).
- A held delete that blocks a message from the composer. Rejected: the card is a modal dialog, so the composer is not reachable while deletes are held, and the close sends them.
- A prompt of the browser at a reload with held deletes. Rejected: the author did not ask for it, and a reload that deletes nothing loses nothing.

## Consequences

- ADR 0101 is changed for 记忆 and 人物: the settings card has 编辑 (ADR 0132) and 删除 with 撤销. The other rules of ADR 0101 stay.
- The wire of `deleteMemoryEntry` does not change. Only the time of the send changes.

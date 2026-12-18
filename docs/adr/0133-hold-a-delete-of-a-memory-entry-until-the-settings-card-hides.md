# Hold a Delete of a Memory Entry Until the Settings Card Hides

The approved sample of the memory page (#2371) has 删除 with no question and 撤销, but a delete that the Server applied stays applied, and Memory has no command that brings back a deleted entry (ADR 0132). So 删除 in 记忆 and 人物 holds the delete in the page, and 撤销 takes it back while it is held. The one moment that sends the held deletes is the hide of the card, because the author then sees nothing more to take back, and one moment gives one rule for the foot of each section.

## Considered options

- 确认删除 for each delete. Rejected: the sample has no question, and 撤销 lets the author correct a wrong press.
- A send at the press with an undo command after it. Rejected: Memory has no command that brings back a deleted entry.
- A send also at a change of the section. Rejected by the cross review of part B: the foot of the other section then showed deletes that went already, and 撤销 had two meanings.
- A prompt of the browser at a reload with held deletes. Rejected: the author did not ask for it, and a reload that deletes nothing loses nothing.

## Consequences

- The card hides at a close (each way), and at a source link that the workspace opens. A change of the section, 留下 of the question of a change, and a source link that the workspace refuses send nothing, and 撤销 stays. 离开 of the question of a close or of a source link drops the change, and the hide sends; 离开 at the choice of another entry or section does not hide the card and sends nothing.
- A held delete is no command that waits. After the hide it is one: the rules of ADR 0123 apply, so a message, a source link with a page load, and a Project switch wait for it. A failure of the Server or of the network, and a send that throws, show the card again at the section of the failure, with the failed entry and its sentence. A `404 resource_unavailable` of the delete itself is no failure: the entry is not on the Server, so the page shows no sentence and reads the list again.
- A held delete goes with the version that the page showed at its press, so a newer version on the Server gives the present `changed` sentence. A read that succeeds and does not have a held entry ends its hold.
- A reload or a close of the tab before the hide deletes nothing. The wire of `deleteMemoryEntry` does not change.

# Catch Up When an Open Candidate Stops a Chapter Edit

A tab can send an edit of a paragraph before it reads the open candidate of that paragraph, for example when the candidate reads get no answer or another tab opened the candidate (ADR 0125). The Server then settles the group `conflicted` with `proposal_head_present`, and the tab went to 需要处理 with no way back (#2359). Now such a group starts the catch-up of ADR 0107, as `stale_authoritative_head` does, in a live tab and at a load. Only a group with open work of the Chapter of the Session starts it: a group of another Chapter, a group that the removal of its Chapter closed, and a group that the author retained for manual re-entry do not.

The catch-up compares the text that the tab shows, with the input that the writing controller holds, with the base of the Session:

- When the tab has the Blocks of its base (the same IDs, kinds, and order), each Block that a stopped group names keeps the Server text, and each other Block with changed text goes again on the current Chapter in the new Editor Session.
- When the tab made, removed, moved, or retyped a Block, no text goes again, and the tab shows the Server text.

The text that the tab showed and that does not go again goes to 本地恢复内容 with the line 正文修改 · 这段有待处理的建议，未写入正文, and the author can copy it: one row for each stopped Block whose text the tab changed in the first case, and one row for each run of adjacent Blocks that are new or have other text in the second case. The rows go in the transaction that ends the copy, so a stop before it keeps the stored Session, and the next load does the same again. A recovery row of earlier work at the prefix of the partition does not stop this catch-up. Decision work keeps the stored Session, as before.

A Proposal that is not a Block edit, for example a Reversal Proposal, is a head of each Author Edit of its Chapter on the Server. The list of the open candidates of the page names each Block of the Chapter for such a Proposal, so the input rule of ADR 0125 refuses the input with the sentence on its card. A tab that did not read it gets this catch-up.

## Considered Options

- **Send the whole text again.** The Server refuses it again for the same Block, so the tab gets no way back.
- **Keep the Blocks that the stopped group and each later edit of them name, and send the rest again.** A later join or split of such a Block with another Block, also one that the controller holds in memory, then sends text two times or loses it, and a kept Block can go back at another place.
- **Keep the text of the stopped Blocks in the editor and send nothing.** The text then waits in a Block that takes no input (ADR 0125), and the author cannot tell what was saved.

## Consequences

- 2026-12-25 (ADR 0158): no conflict and no refusal keeps 需要处理 now. The next four items tell the state before it.
- `ownership_changed` keeps 需要处理: the present Server does not give it for a Chapter edit, because each Chapter edit expects no Proposal head.
- The refused effects `unsupported_intent_shape` and `invalid_selection` keep 需要处理: they show a defect of the client, and a catch-up cannot correct it. `target_mismatch` keeps it only until the next open (2026-12-24).
- 2026-12-24 (#2606): the Server gives `target_mismatch` also for a save to a Chapter that another tab deleted, and it applies no decision there. The tab then reads the tree one time at each save that the Server refuses or answers with a conflict, except the conflict of an earlier base that starts the catch-up. With no such Chapter in it, the tab opens the Project again and keeps the text in 本地恢复内容 with 所在章节已被删除, also when no Chapter is left. With the Chapter, or with no answer, 需要处理 stays, and the next open puts the text of a `target_mismatch` into 本地恢复内容 and takes input again.
- A candidate group with a conflict keeps its recovery, as before.
- After a change of the Blocks, text of the tab that the Server has already stored can also show in a row. No text is lost.
- A known limit: after the Server stops an edit of a paragraph, while the page does not know the candidate, a cut from that paragraph and a paste into another paragraph before the catch-up, with no new or removed Block, put the part of the cut text that the saved paragraph has on the Server two times. The stopped paragraph gets its saved text, and the other paragraph goes again with the pasted text. A letter that the author typed and then cut is on the Server one time. No text is lost.
- A row keys on the stored partition, the group, and the first Block of its row, outside the keys of the work of a partition, so it closes no work and keeps no Session.

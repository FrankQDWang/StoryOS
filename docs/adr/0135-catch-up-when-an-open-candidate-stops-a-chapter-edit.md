# Catch Up When an Open Candidate Stops a Chapter Edit

A tab can send an edit of a paragraph before it reads the open candidate of that paragraph, for example when the candidate reads get no answer or another tab opened the candidate (ADR 0125). The Server then settles the group `conflicted` with `proposal_head_present`, and the tab went to 需要处理 with no way back (#2359). Now such a group starts the catch-up of ADR 0107, as `stale_authoritative_head` does, in a live tab and at a load. Each Block that the group names keeps the Server text, and so does each Block of a later record that names one of these Blocks. The Blocks come from the edit, not from the candidate reads. The text that the tab showed for each run of adjacent such Blocks goes to 本地恢复内容 with the line 正文修改 · 这段有待处理的建议，未写入正文, and the author can copy it. All other input goes again on the current Chapter in the new Editor Session. The rows go in the transaction that ends the copy, so a stop before it keeps the stored Session, and the next load does the same again.

`ownership_changed` gets the same path. The Server gives it to a Chapter edit only when the ownership of the Chapter changed. When the tab sends the same text again, the Server can give the same answer again, so its Blocks also keep the Server text. Then the text that goes again names no Block that stopped it, and each catch-up ends.

## Considered Options

- **Send the whole text again.** The Server refuses it again for the same Block, so the tab gets no way back.
- **Keep the text of the stopped Blocks in the editor and send nothing.** The text then waits in a Block that takes no input (ADR 0125), and the author cannot tell what was saved.

## Consequences

- The refused effects (`unsupported_intent_shape`, `invalid_selection`, `target_mismatch`) keep 需要处理: they show a defect of the client, and a catch-up cannot correct it.
- A candidate group with a conflict keeps its recovery, as before.
- A row keys on the stored partition, the group, and the first Block of its run, outside the keys of the work of a partition, so it closes no work and keeps no Session.

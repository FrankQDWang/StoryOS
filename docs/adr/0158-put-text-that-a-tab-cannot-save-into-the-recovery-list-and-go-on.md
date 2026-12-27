# Put Text That a Tab Cannot Save Into the Recovery List and Go On

After a conflict or a refusal that no catch-up could correct, a tab stopped at 需要处理. Its text showed in a read-only editor, or in no place at all after a load, and the page gave no way out. The author decided on 2026-12-25 that such text goes to 本地恢复内容 with the line 正文修改 · 未能保存 or 候选修改 · 未能保存, and that the page goes on at the text of the Server. The text is then at one place, the author can copy it, and the next letter is saved.

## Rules

1. When the Server gives a Receipt with a conflict or a refusal for a save, or its key is closed, the tab opens the Project again at once, as for `stale_authoritative_head` (ADR 0107). A load does the same for such a save.
   The editor takes no key from the answer to the end of the open. A command of the tree that runs, or an open IME composition, ends first.
2. Text of the Chapter goes again when it can: after `stale_authoritative_head`, outside the paragraphs that an open candidate stopped (ADR 0135), and after a closed key (`challenge_expired_unconsumed`): its text goes in a new Author Edit, because the Server proved that the first request cannot apply (see below).
3. Other text of the Chapter goes to the list as one row with the whole text of the Chapter that the tab showed: after another conflict or a refusal, and when the text does not fit in one Author Edit or in the Chapter (ADR 0136). That row also has the paragraphs that an open candidate stopped, so they have no row of their own.
4. Input in a candidate goes to the list, one row for each candidate, after a conflict, a refusal, or a closed key, and when the candidate has other text now. When a second browser set another Chapter current, the load opens that Chapter, and the input goes to the list too (rule 9 of ADR 0166).
5. A request or a write that fails during the open changes nothing of the stored Session, and no text that the page can save goes into a row. The page is read-only for that load.
6. Each part of the text that the tab showed goes to one place: a new Author Edit, or one row. The reason of a row is a fact of the Server: 所在章节已被删除 only when the manuscript tree does not have the Chapter, and 未能保存 in each other case. The refusal `target_mismatch` is no proof of a delete, because the Server also gives it for other targets (`manuscript_payload.rs` of `storyos-core`, `author_edit.rs` of `storyos-adapter-postgres`).
7. A save or a decision with no known result waits for its answer and does not change.

## Why a Save With No Admission Cannot Apply Later

The save and the close write the same row of the idempotency key, and the second one waits for the end of the first one (ADR 0163). So the outcome `challenge_expired_unconsumed` says that the key is closed and has no Receipt, and each later save of the key is refused.

## What the Stop Protected

| Protection | What gives it now |
|---|---|
| The client does not send a closed request again. | The text gets a new key in the transaction that ends the row of the closed one ([ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md)). |
| Text of another tab is not replaced. | The text in the list does not go to the Server. Text that goes again goes block by block on the current Chapter (ADR 0107). |
| No text of the author is lost. | One transaction moves a text from its row into the list, so a stop has it at one of the two places. |

## Consequences

- The writing controller no longer reads the manuscript tree after a refusal. The open reads it, and a Chapter that another tab deleted keeps its line 所在章节已被删除 (#2606).
- `invalid_selection`, `unsupported_intent_shape`, and `ownership_changed` show a defect of the client. A defect that repeats gives one row for each refused save, and no longer a stop.
- 需要处理 stays for a refusal with no Receipt until the next load ([ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md)), for a store that takes no write, and for a decision with no known result.

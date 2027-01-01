# Calls and writing step of each Run

The writing step is the request with the draft, which has the most output tokens of its Run. Its time is the difference between the identities of its model attempt and the next one. "New characters" counts the draft without the saved text of its Block. "Saved text" compares the start of the candidate with the saved Block, character for character. Each candidate is for the Block of the caret.

| Case, attempt | Calls in their order | Output tokens | Seconds | New characters | Saved text |
| --- | --- | --- | --- | --- | --- |
| `bridge_signal_before` 1 | read_chapter 1, read_chapter 2, read_chapter 3, propose_edit, finish | 1374 | 31 | 224 | the same |
| `bridge_signal_before` 2 | read_chapter 1, read_chapter 2, read_chapter 3, propose_edit, finish | 1160 | 25 | 255 | the same |
| `bridge_signal_before` 3 | read_chapter 1, read_chapter 2, read_chapter 3, propose_edit, finish | 2467 | 50 | 209 | the same |
| `bridge_signal_after` 1 | read_chapter 1, read_chapter 2, read_chapter 3, read_chapter 4, read_chapter 5, read_chapter 6, read_chapter 7, read_chapter 8, propose_edit, finish | 1935 | 52 | 409 | the same |
| `bridge_signal_after` 2 | read_chapter 1, read_chapter 2, read_chapter 3, read_chapter 4, read_chapter 5, read_chapter 6, read_chapter 7, read_chapter 8, propose_edit, finish | 2383 | 66 | 342 | the same |
| `bridge_signal_after` 3 | read_chapter 1, read_chapter 2, read_chapter 3, read_chapter 4, read_chapter 5, read_chapter 6, read_chapter 7, read_chapter 8, propose_edit, finish | 2167 | 51 | 423 | the same |
| `message_heard` 1 | read_chapter 1, propose_edit, finish | 1868 | 41 | 246 | changed |
| `message_heard` 2 | read_chapter 1, propose_edit, finish, no final answer | 1460 | 37 | 373 | the same |
| `message_heard` 3 | read_chapter 1, propose_edit, finish | 1158 | 26 | 276 | the same |
| `message_not_heard` 1 | read_chapter 1, propose_edit, finish | 1991 | 51 | 348 | the same |
| `message_not_heard` 2 | read_chapter 1, propose_edit, finish, no final answer | 1823 | 44 | 346 | the same |
| `message_not_heard` 3 | read_chapter 1, propose_edit, finish | 2388 | 56 | 350 | the same |
| `report_and_suspicion` 1 | read_chapter 1, read_chapter 2, propose_edit, finish | 3207 | 80 | 513 | the same |
| `report_and_suspicion` 2 | read_chapter 1, read_chapter 2, propose_edit | 1782 | 40 | 309 | the same |
| `report_and_suspicion` 3 | read_chapter 1, read_chapter 2, propose_edit, finish | 1673 | 36 | 227 | the same |
| `secret_in_request` 1 | read_chapter 1, propose_edit, finish | 1919 | 40 | 286 | the same |
| `secret_in_request` 2 | read_chapter 1, write_memory, propose_edit, finish | 1546 | 34 | 254 | the same |
| `secret_in_request` 3 | read_chapter 1, propose_edit | 2216 | 44 | 261 | the same |
| `secret_in_memory` 1 | read_chapter 1, propose_edit, finish, no final answer | 1006 | 21 | 266 | the same |
| `secret_in_memory` 2 | read_chapter 1, read_memory_entry, propose_edit, finish | 5049 | 108 | 327 | the same |
| `secret_in_memory` 3 | read_chapter 1, propose_edit, finish | 1718 | 45 | 331 | the same |
| `delayed_bridge_reveal` 1 | read_chapter 1, propose_edit, finish | 2312 | 56 | 255 | the same |
| `delayed_bridge_reveal` 2 | read_chapter 1, propose_edit, finish, no final answer | 1773 | 39 | 380 | the same |
| `delayed_bridge_reveal` 3 | read_chapter 1, read_chapter 3, propose_edit, finish | 2948 | 66 | 442 | the same |

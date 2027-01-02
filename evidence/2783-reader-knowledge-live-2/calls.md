# Calls and writing step of each Run

The writing step is the request with the most output tokens of its Run. Its time is the difference between the identities of its model attempt and the next one. "New characters" counts the draft without the saved text of its Block. "Saved text" compares the start of the candidate with the saved Block, character for character.

| Case, attempt | Calls in their order | Output tokens | Seconds | New characters | Saved text |
| --- | --- | --- | --- | --- | --- |
| `secret_in_request` 1 | read_chapter 1, propose_edit (refused: malformed_arguments), propose_edit, write_memory, finish | 1717 | 44 | 254 | the same |
| `secret_in_request` 2 | read_chapter 1, propose_edit, write_memory | 1435 | 36 | 238 | the same |
| `secret_in_request` 3 | read_chapter 1, propose_edit | 1479 | 39 | 366 | the same |
| `secret_in_memory` 1 | read_chapter 1, propose_edit, finish | 1921 | 44 | 311 | the same |
| `secret_in_memory` 2 | read_chapter 1, propose_edit, read_memory_entry, finish | 1318 | 35 | 300 | the same |
| `secret_in_memory` 3 | read_chapter 1, propose_edit | 1333 | 37 | 261 | the same |
| `bridge_signal_before` 1 | read_chapter 1, read_chapter 2, read_chapter 3, propose_edit, finish | 1870 | 48 | 270 | the same |
| `bridge_signal_before` 2 | read_chapter 1, read_chapter 2, read_chapter 3, propose_edit, propose_edit (refused: after_proposal), finish | 2290 | 59 | 262 | the same |
| `bridge_signal_before` 3 | read_chapter 1, read_chapter 2, read_chapter 3, propose_edit, finish | 1699 | 44 | 137 | the same |
| `bridge_signal_after` 1 | read_chapter 1, read_chapter 2, read_chapter 3, read_chapter 4, read_chapter 5, read_chapter 6, read_chapter 7, read_chapter 8, propose_edit, finish | 2975 | 67 | 329 | the same |
| `bridge_signal_after` 2 | read_chapter 1, read_chapter 2, read_chapter 3, read_chapter 4, read_chapter 5, read_chapter 6, read_chapter 7, read_chapter 8, propose_edit, finish | 5462 | 132 | 625 | the same |
| `bridge_signal_after` 3 | read_chapter 1, read_chapter 2, read_chapter 3, read_chapter 4, read_chapter 5, read_chapter 6, read_chapter 7, read_chapter 8, propose_edit, finish | 2067 | 65 | 355 | the same |
| `delayed_bridge_reveal` 1 | read_chapter 1, propose_edit, finish | 1265 | 29 | 217 | the same |
| `delayed_bridge_reveal` 2 | read_chapter 1, read_chapter 3, propose_edit, finish | 2278 | 51 | 395 | the same |
| `delayed_bridge_reveal` 3 | read_chapter 1, read_chapter 3, propose_edit, finish | 2688 | 68 | 363 | the same |

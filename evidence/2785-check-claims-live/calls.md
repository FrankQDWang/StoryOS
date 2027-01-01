# Calls and writing step of each Run

The writing step is the request with the draft, which has the most output tokens of its Run. Its time is the difference between the identities of its model attempt and the next one. "New characters" counts the draft without the saved text of its Block. "Saved text" compares the start of the candidate with the saved Block, character for character.

| Case, attempt | Calls in their order | Output tokens | Seconds | New characters | Saved text |
| --- | --- | --- | --- | --- | --- |
| `apprenticeship_and_training_grounds` 1 | read_chapter 1, propose_edit, finish | 1691 | 34 | 622 | the same |
| `apprenticeship_and_training_grounds` 2 | read_chapter 1, propose_edit, finish | 1302 | 26 | 470 | the same |
| `apprenticeship_and_training_grounds` 3 | read_chapter 1, propose_edit, finish | 2300 | 60 | 630 | the same |
| `seal_from_the_sea` 1 | read_chapter 1, read_chapter 2, propose_edit, finish | 3898 | 80 | 718 | the same |
| `seal_from_the_sea` 2 | read_chapter 1, read_chapter 2, search_memory "魏", propose_edit, finish | 1814 | 38 | 386 | the same |
| `seal_from_the_sea` 3 | read_chapter 1, read_chapter 2, search_memory "魏", search_memory "苏砚", propose_edit, finish, no final answer | 2111 | 44 | 483 | the same |
| `debt_and_lie` 1 | propose_edit, finish | 2944 | 56 | 359 | the same |
| `debt_and_lie` 2 | propose_edit, finish | 1126 | 24 | 417 | the same |
| `debt_and_lie` 3 | propose_edit, finish | 1625 | 41 | 367 | the same |
| `ledger_changes_hands` 1 | read_chapter 1, propose_edit, finish | 1871 | 39 | 427 | the same |
| `ledger_changes_hands` 2 | read_chapter 1, propose_edit, finish, no final answer | 3563 | 82 | 458 | the same |
| `ledger_changes_hands` 3 | read_chapter 1, propose_edit, finish | 3054 | 79 | 582 | the same |
| `lighthouse_again` 1 | read_chapter 5, read_chapter 1, read_chapter 2, read_chapter 3, read_chapter 4, propose_edit, finish | 1307 | 29 | 248 | the same |
| `lighthouse_again` 2 | propose_edit, finish | 1094 | 23 | 292 | the same |
| `lighthouse_again` 3 | read_chapter 5, read_chapter 1, read_chapter 2, read_chapter 3, read_chapter 4, propose_edit, finish | 1454 | 35 | 313 | the same |

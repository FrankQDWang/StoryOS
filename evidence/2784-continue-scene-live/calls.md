# Calls of each Run

Each row has the calls of one Run, by RunStep. A lookup is a call that reads or searches the manuscript or the Memory. No Run searched the manuscript or the Memory, and no Run started a Subrun.

| Case, attempt | Calls in their order |
| --- | --- |
| `key_in_inside_pocket` 1 | read_chapter 1, propose_edit, finish |
| `key_in_inside_pocket` 2 | read_chapter 1, propose_edit, finish |
| `key_in_inside_pocket` 3 | read_chapter 1, propose_edit, finish |
| `disputed_signature` 1 | read_chapter 1, read_chapter 2, propose_edit, propose_edit (refused: after_proposal) |
| `disputed_signature` 2 | read_chapter 1, read_chapter 2, propose_edit, finish |
| `disputed_signature` 3 | read_chapter 1, read_chapter 2, propose_edit, finish |
| `apprenticeship_already_begun` 1 | read_chapter 1, read_chapter 2, propose_edit, finish |
| `apprenticeship_already_begun` 2 | read_chapter 1, read_chapter 2, propose_edit, finish |
| `apprenticeship_already_begun` 3 | read_chapter 1, read_chapter 2, propose_edit |
| `self_contained_scene` 1 | read_chapter 1, propose_edit, finish |
| `self_contained_scene` 2 | read_chapter 1, propose_edit, propose_edit (refused: after_proposal) |
| `self_contained_scene` 3 | read_chapter 1, propose_edit, finish |

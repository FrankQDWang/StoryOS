# Leave a Chapter Switch Out of the Undo Order

A switch of the Chapter was an act that ⌘Z took back. After a look at another Chapter and back, ⌘Z moved the page between Chapters before it reached the text. On 2026-12-23 the author decided that ⌘Z does not take a switch back, as in an ordinary editor, where a look at another place is no edit (#2577). A switch keeps its place in the Author Action Sequence and its Receipt, but it is never the Author Undo Frontier. This holds for each switch that is already stored, so no migration is necessary.

When the latest act is in another Chapter, ⌘Z changes nothing, and a sentence names that Chapter.

## Considered options

- Open the other Chapter and take its act back with one press. Rejected: text changes at a place that the author does not see.
- Go to the other Chapter at the first press, and take the act back at the second. Rejected: ⌘Z then moves the page again.
- Skip the act of the other Chapter, and take back an earlier one of this Chapter. Rejected: the Author Undo Order has no skip, and a command of the tree can need the text of the other Chapter.
- Change nothing and show nothing. Rejected: the author cannot see why the key does not work.

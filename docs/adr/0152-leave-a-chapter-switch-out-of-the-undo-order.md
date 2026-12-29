# Leave a Chapter Switch Out of the Undo Order

⌘Z took back a switch of the Chapter. After a look at another Chapter, it moved the page before it reached the text. On 2026-12-23 the author decided that ⌘Z does not take a switch back, because a look at another place is no edit in an ordinary editor (#2577). A switch keeps its place in the Author Action Sequence and its Receipt, but it is never the Author Undo Frontier. This includes each stored switch, with no migration.

When the latest act is in another Chapter, ⌘Z changes nothing, and a sentence names that Chapter. An Author Undo sends only the act that its press named. When the latest open act of the Server is another one, no request goes, because the author did not choose that act.

## Considered options

- Open the other Chapter and take its act back with one press. Rejected: text changes at a place that the author does not see.
- Go there at the first press, and take the act back at the second. Rejected: ⌘Z then moves the page again.
- Skip the act of the other Chapter, and take back an earlier one of this Chapter. Rejected: the Author Undo Order has no skip, and a command of the tree can need the text of the other Chapter.
- Change nothing and show nothing. Rejected: the author cannot see why the key does not work.

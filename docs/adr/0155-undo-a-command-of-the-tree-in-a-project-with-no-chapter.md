# Undo a Command of the Tree in a Project With No Chapter

The author deleted the only Chapter of a Project, and ⌘Z could not bring it back (#2589), because Author Undo needed an Editor Session, and an Editor Session needs a Chapter. Now, only in a Project with no Current Chapter, an Author Undo can come with no Editor Session and no expected Revision, and it takes back only a command of the manuscript tree. The tree read gives the Author Undo Frontier of such a Project.

The two fields protect the text of a Chapter and the base of an editor. Such a Project has neither, and the exact Frontier protects the Undo of a tree command. Each other Project must send the two fields, because a page with an editor could then leave them out.

## Considered options

- Keep the ID of the last Editor Session in the page. Rejected: another browser does not have it, and a Project that never had a Chapter has none.
- A new command for the tree only. Rejected: it is a second Undo for the same act.
- The Frontier in each tree read. Rejected: a page with an editor has it from its Editor Session, so there would be two sources.

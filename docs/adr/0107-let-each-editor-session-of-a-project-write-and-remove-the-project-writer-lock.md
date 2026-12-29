# Let Each Editor Session of a Project Write, and Remove the Project Writer Lock

The Project writer lock of the Server made each other tab read-only until the author clicked `接管写作`, and the author lost input in a new tab that was read-only with no reason on the screen. The Revision compare of each Author Edit already prevents an overwrite of later text. So the Server has no writer lock, and each Editor Session of the owner writes. A tab on an earlier Revision catches up: it puts its unsaved text on the current Chapter block by block and sends it again, so a block that the two tabs changed has the two changes. When the two rewrote the same words, the other text goes in after it as a paragraph.

Since 2026-12-26 one tab of a browser edits a Project ([ADR 0166](0166-let-one-tab-edit-a-project.md)). The catch-up stays for a lost answer and for a second browser.

## Considered options

- Take over the lock when a Project opens, or at the first input. Rejected: the author did not ask for a lock, and two open tabs take it from each other.
- A real-time merge as in Google Docs. Rejected: one author does not need it, and the save, the Proposal, the Acceptance, and the Author Undo must change for it.

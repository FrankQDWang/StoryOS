# Let Each Tab of a Project Write, and Remove the Project Writer Lock

[ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md) gives the form of the unsaved text of a tab. The catch-up of this record puts it on the text of the Server.

The Project writer lock made each other tab read-only until the author clicked `接管写作`, and on the personal instance the author lost input in a new tab that was read-only with no reason on the screen. The Revision compare of each Author Edit already prevents an overwrite of later text, so each Editor Session of the owner of a Project writes, and the writer lock, its takeover command, and the writer generation go. A tab whose Author Edit gets `stale_authoritative_head` reads the current Chapter, puts its unsent input on it block by block, and sends it again, so the later edit of a block wins and no typed text is lost with no sign.

On 2026-12-26 the author decided that one tab of a browser edits a Project and that each other tab is read-only with a button ([ADR 0166](0166-let-one-tab-edit-a-project.md)). The Server keeps no writer lock, and the catch-up stays for a lost answer and for a second browser.

## Considered options

- Take over the writer when a Project opens, the first decision of ADR 0106, which this ADR removed. Dropped: the author did not ask for a lock and refused a read-only tab and a takeover, and an earlier tab still shows a read-only state and a button.
- Take over the writer at the first input or click in a tab. Not selected: it keeps the lock and its states, and two open tabs take the writer from each other.
- A real-time merge as in Google Docs (operational transformation or a CRDT). Not selected: one author does not need it, and each of the save, Proposal, Acceptance, and Author Undo models must change for it.

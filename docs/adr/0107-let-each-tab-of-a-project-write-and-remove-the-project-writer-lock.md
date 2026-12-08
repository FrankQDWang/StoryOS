# Let Each Tab of a Project Write, and Remove the Project Writer Lock

The Project writer lock made each other tab read-only until the author clicked `接管写作`, and on the personal instance the author lost input in a new tab that was read-only with no reason on the screen. The Revision compare of each Author Edit already prevents an overwrite of later text, so each Editor Session of the owner of a Project writes, and the writer lock, its takeover command, and the writer generation go. A tab whose Author Edit gets `stale_authoritative_head` reads the current Chapter, puts its unsent input on it block by block, and sends it again, so the later edit of a block wins and no typed text is lost with no sign.

## Considered options

- Take over the writer when a Project opens, the first decision of ADR 0106, which this ADR removed. Dropped: the author did not ask for a lock and refused a read-only tab and a takeover, and an earlier tab still shows a read-only state and a button.
- Take over the writer at the first input or click in a tab. Not selected: it keeps the lock and its states, and two open tabs take the writer from each other.
- A real-time merge as in Google Docs (operational transformation or a CRDT). Not selected: one author does not need it, and each of the save, Proposal, Acceptance, and Author Undo models must change for it.

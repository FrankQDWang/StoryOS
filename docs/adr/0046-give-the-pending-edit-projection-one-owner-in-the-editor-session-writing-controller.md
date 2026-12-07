# Give the Pending Edit Projection One Owner in the Editor Session Writing Controller

Three defects had one cause: more than one module installed the Pending Edit Projection, and an older read wrote the editor content over newer author input. One Editor Session writing controller, outside React, is the only owner that installs a projection and changes the editor text from it, it starts an Author Undo only after the queued Author Edits flush, and it does not install a read that started before the newest captured input. While an edit of a Proposal candidate is in progress, the controller can keep later input of that candidate in memory and journal it against the new Proposal Revision when the earlier edit settles as `proposal_revised`, because a lock of the candidate lost keystrokes.

## Considered options

- A Journal record with a relative Proposal target. Rejected, because it changes the IndexedDB record format.
- A Server that accepts an edit against the earlier Proposal Revision of the same Editor Session. Rejected, because it changes the Author Edit contract.

## Consequences

- When the earlier edit settles with another result, the Journal refuses appends, so the input in memory stays in the editor and is not submitted. A reload then loses it, as a crash does. The loss is at most the input of one candidate round trip.

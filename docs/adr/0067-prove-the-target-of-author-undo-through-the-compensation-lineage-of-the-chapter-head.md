# Prove the Target of Author Undo Through the Compensation Lineage of the Chapter Head

A Compensation writes a new Authoritative Revision with the content of the Revision that it restores, so a prose Undo that required the Chapter Head to be the resulting Revision of the Author Undo Frontier gave `conflicted` with `wrong_target_head` at the second Undo in a row. Author Undo of a Direct Author Action or an Acceptance now walks from the Chapter Head through the recorded Compensations to its Head Lineage Revision, and it compensates the Frontier only when that Revision is the resulting Revision of the Frontier. The walk uses only the recorded Authoritative Commits and Author Actions, so a chain of edits can be undone step by step, and a Head that the records cannot explain does not prove a target.

## Considered options

- Compare the payload digest and the Blocks of the current Head with the resulting Revision. Rejected, because this is an inference from content, and it accepts a Head from any source.
- Move the Chapter Head back to the old Revision. Rejected, because it needs a migration and a change to the `AuthoritativeRevision` profile and its constraints, and a Compensation must not reactivate an old Revision identity.

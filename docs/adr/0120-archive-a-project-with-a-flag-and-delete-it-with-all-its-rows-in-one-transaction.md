# Archive a Project with a Flag and Delete It with All Its Rows in One Transaction

The author wants to hide test Projects and restore them later, and to delete a Project with all its records ([#2225](https://github.com/FrankQDWang/StoryOS/issues/2225)). An archive sets the flag `projects.archived`, which only the Project list reads. A delete is one transaction in which the owner function `storyos.delete_project()` removes each row of the Project Scope. One author with a few Projects needs no Tombstone and no kept evidence, so this replaces ADR 0011, which required them. It also replaces ADR 0078, which removed an earlier archive command.

## Considered options

- An archived Project refuses edits and Runs. Rejected: each command then needs a refusal that the author did not ask for.
- `lifecycle_state` as the flag. Rejected: the Recovery Visibility Proof refuses each Project that is not `active`.
- A mark, and a later delete by the Worker. Rejected: a second state and a refusal on each read, for work that one transaction can do.
- DELETE for the runtime role, or `ON DELETE CASCADE`. Rejected: each runtime query could then delete history.

## Consequences

- `deleteProject` writes no Receipt, because the delete removes the rows of the Receipts too.
- The delete time grows faster than the Project, because 78 foreign keys have no index: 26.6 s for 355,605 rows. Add the indexes before a Project comes near the limit of 120 s of the hosted database.

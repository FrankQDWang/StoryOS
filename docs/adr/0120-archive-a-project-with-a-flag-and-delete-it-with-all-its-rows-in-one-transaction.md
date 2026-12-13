# Archive a Project with a Flag and Delete It with All Its Rows in One Transaction

The author wants to hide test Projects from the home page and restore them later, and to delete a Project with all its records permanently ([#2225](https://github.com/FrankQDWang/StoryOS/issues/2225)). An archive sets the flag `projects.archived` through `updateProject`, and only the Project list reads it, so an archived Project still opens by its address and its Runs continue. A delete is one transaction in which the owner function `storyos.delete_project()` removes each row of the Project Scope, child rows first, because one author with a few Projects needs no Deletion Settlement, Tombstone, or kept evidence.

## Considered options

- Keep ADR 0078. It removed the earlier one-way `archiveProject` command, because the author did not need to hide a Project then. Replaced: the author now needs to hide a Project, and this ADR replaces ADR 0078.
- Keep ADR 0011. It required a Project Deletion Request and a Project Deletion Settlement that keep a Tombstone and deletion evidence, and it rejected the removal of the Project rows at once. Replaced: this ADR replaces ADR 0011, for the reason in the paragraph above.
- Set `lifecycle_state` to `archived`. Rejected: the Recovery Visibility Proof refuses each Project that is not `active`, so the change must replace that function.
- An archived Project refuses edits and Runs. Rejected: each command then needs a refusal that the author did not ask for, and a restore makes the Project usable again in one step.
- Mark the Project deleted and let the Worker remove its rows later. Rejected: a second state, a removal claim, and a refusal on each read, for Projects that one transaction can delete.
- Give the runtime role DELETE on each Project table, or add `ON DELETE CASCADE` to each foreign key. Rejected: each runtime query could then delete history, and a foreign key on a table with row level security fails its validation when a migration adds it again.

## Consequences

- The home page shows the archived Projects in a collapsed section with a restore control.
- An archive and a restore are outside Author Undo, as each `updateProject` is ([ADR 0076](0076-settle-every-project-command-through-one-sequence-skeleton.md)).
- `lifecycle_state` stays `active` for each Project, because the Recovery Visibility Proof reads it.
- `deleteProject` settles through no command sequence (an exception to ADR 0076) and writes no Receipt, because the delete removes the admission and Receipt rows of the Project. A retry after a lost response gets the status 404.
- Only `storyos.delete_project()` can delete an Undo Acceptance Receipt, and the runtime role can only call that function. The function deletes only the Project of the Project Scope settings of its transaction.
- A Worker that holds work of the deleted Project finds its row gone at its next fenced read and stops.
- The delete time grows faster than the size of the Project. The cause is 78 foreign keys with no index that starts with their columns. On synthetic Projects, the delete took 0.80 s for 27,945 rows, 7.2 s for 177,805 rows, and 26.6 s for 355,605 rows. The smallest time limit on the delete path is the `statement_timeout` of 120 s of the hosted database. When a Project nears that limit, add an index for each of those foreign keys.
- The Web reads a 404 for a delete as done. The tab that deletes removes the Local Edit Journal and the storage keys of the Project. A home-page load removes the Journal of each Project of the author that two list reads do not name, because another browser can delete a Project. Each other open tab of the Project shows 此项目已删除, closes its Journal, and stores no copy of the Project again. A tab of this browser learns of the delete from the tab that deletes, and a tab of another browser learns of it when it comes back to the front.
- The daily dump of the personal instance keeps a deleted Project for at most 14 days, and a restore of an earlier dump brings it back.

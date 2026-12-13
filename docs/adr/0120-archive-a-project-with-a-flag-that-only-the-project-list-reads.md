# Archive a Project with a Flag That Only the Project List Reads

On 2026-12-12 the author decided ([#2225](https://github.com/FrankQDWang/StoryOS/issues/2225)) how to archive a Project. An archived Project is not in the Project list of the home page, so that test Projects do not fill the list. It keeps its records, and the author can restore it. An archive sets the column `projects.archived` through `updateProject`, and only the home page reads it. The home page shows the archived Projects in a collapsed section with a restore control. An archived Project still opens by its address, and its Runs continue. This replaces ADR 0078. ADR 0078 removed the earlier one-way `archiveProject` command, because the author did not need to hide a Project then.

## Considered options

- Set `lifecycle_state` to `archived`. Rejected: the Recovery Visibility Proof refuses each Project that is not `active`, so the change must replace that function.
- An archived Project refuses edits and Runs. Rejected: each command then needs a refusal that the author did not ask for, and a restore makes the Project usable again in one step.

## Consequences

- An archive and a restore are outside Author Undo, as each `updateProject` is ([ADR 0076](0076-settle-every-project-command-through-one-sequence-skeleton.md)).
- `lifecycle_state` stays `active` for each Project, because the Recovery Visibility Proof reads it.

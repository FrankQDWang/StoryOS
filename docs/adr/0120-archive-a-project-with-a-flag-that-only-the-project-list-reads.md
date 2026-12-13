# Archive a Project with a Flag That Only the Project List Reads

The author wants to hide test Projects from the home page, keep their records, and restore them later ([#2225](https://github.com/FrankQDWang/StoryOS/issues/2225)). An archive sets the flag `projects.archived` through `updateProject`, and only the Project list reads it. Thus an archived Project still opens by its address, its Runs continue, and no other read or command changes.

## Considered options

- Keep ADR 0078. It removed the earlier one-way `archiveProject` command, because the author did not need to hide a Project then. Replaced: the author now needs to hide a Project, and this ADR replaces ADR 0078.
- Set `lifecycle_state` to `archived`. Rejected: the Recovery Visibility Proof refuses each Project that is not `active`, so the change must replace that function.
- An archived Project refuses edits and Runs. Rejected: each command then needs a refusal that the author did not ask for, and a restore makes the Project usable again in one step.

## Consequences

- The home page shows the archived Projects in a collapsed section with a restore control.
- An archive and a restore are outside Author Undo, as each `updateProject` is ([ADR 0076](0076-settle-every-project-command-through-one-sequence-skeleton.md)).
- `lifecycle_state` stays `active` for each Project, because the Recovery Visibility Proof reads it.

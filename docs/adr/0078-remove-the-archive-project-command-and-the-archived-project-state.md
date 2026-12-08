# Remove the Archive Project Command and the Archived Project State

The `archiveProject` command set a Project to a one-way `archived` lifecycle state, and the Web Client had no archive control, but a single author with few Projects has little need to hide a Project, and a one-way control that the author can press by mistake has more risk than value. Release 1 has no `archiveProject` command and has one Project lifecycle state, `active`. The Project Export Archive with its Project Restore, and the human-readable export, are a different feature with the same word, and they stay.

## Considered options

- Add an archive control in the library and an unarchive command. Rejected by the author: a single author has little need to hide Projects, and it is a new command and a contract change.
- Remove the command and keep the archived state and each reader check. Rejected: no command or row can make the state, so each check is unreachable code with no test.
- Keep the archived refusal of the exports and their contracts. Rejected by the author: a public refusal that no author can get is surface with no use.
- Drop the `lifecycle_state` column. Rejected: the recovery visibility proof reads it, so a drop must change that function for no product effect.

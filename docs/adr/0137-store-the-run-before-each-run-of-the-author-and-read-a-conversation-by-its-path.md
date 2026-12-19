# Store the Run Before Each Run of the Author, and Read a Conversation by Its Path

重新生成 makes a second version of a turn, and a branch starts a new Project Conversation after a Run of another one (#2401). So the Runs of a Project are a tree, and the turns of a Run are not "the Runs of its Conversation in the order of admission". Each author Run now stores the Run before it in `predecessor_run_id` (the column was in the baseline, and no code wrote it), and a version stores the first version of its turn in the new nullable column `version_of_run_id` (migration `0016`), also for a version of a version. A Run that is not an author Run has the two columns null.

The Run before a Run is `predecessor_run_id` when it has a value. If not, it is none when `version_of_run_id` has a value (a version of a first turn). If not, it is the Run of the same Conversation with the greatest `run_id` below it that also has the two columns null. The path that ends at a Run is that Run and each Run before it, in order, and it can go through more than one Conversation. The path through a Run is the path that ends at it, and then, again and again, the newest Run of the read Conversation whose Run before it is the last one. One set of SQL fragments in `agent_run_path.rs` gives these rules, and each reader below uses them.

A row of today has the two columns null, so its Run before it is the Run of its Conversation that was admitted last before it, and each Conversation of today reads as its line of today. A stored Run before a Run names a Run that existed at its insert, and a Run with the two columns null names only such a Run with a smaller `run_id`, so no path has a cycle, also in a test whose Run identities are not in the order of admission. No migration copies or rewrites a row: the third rule gives the meaning of the old rows, so a row of today and a restored dump of the database of today need no change, and the migration has no long update of `agent_runs`. `project_conversations` gets no foreign key to `agent_runs`, so the order of `delete_project()` stays. The new foreign key of `version_of_run_id` takes the form of migration `0011`: Row Level Security is not forced during the statement, so the constraint is validated at once and enforces each new row.

## Writers

| Writer | `predecessor_run_id` | `version_of_run_id` |
| --- | --- | --- |
| The admission of a message in an existing Conversation (#2402) | the newest author Run of the Conversation, of each status, under the lock of the Project | null |
| The admission of the first message of a new Conversation that is not a branch (#2402) | null | null |
| 重新生成 of a turn T (#2403) | the Run before T | `T.version_of_run_id`, or T when it is null |
| A message after a Run that the author names (#2403) | the named Run | null |
| The first message of a branch at a Run R of another Conversation (#2405) | R | null |
| A Run that is not an author Run | null | null |

A new Run in a Conversation that has a Run never has the two columns null. The command sequence holds the lock of the Project during the admission, so no Run of the Conversation is admitted between the read of the newest Run and the insert.

## Readers

| Reader | Part of the path | Reason |
| --- | --- | --- |
| The earlier turns of a request (ADR 0102) | the whole path before the Run, completed Runs | the model gets the turns of the path of its Run, also the turns of the original before a branch point |
| The messages of a compaction (ADR 0093) | the whole path before the Run, completed Runs | the summary is in the place of the same turns that the request sends |
| The Skills that carry forward (ADR 0089) | at the admission, the path that ends at the Run that the new Run comes after | a Skill that a turn on the path selected stays selected, and a Skill of another version does not |
| The prior response (ADR 0053) | the nearest completed Run before the Run on the path, only of the same Conversation | a response of another Conversation is never continued (`continuation_input.rs`) |
| The rebuild after an expired reference (ADR 0088) | the newest decision Model Attempt of a Run before the Run on the path, only of the same Conversation | the rebuild has the same boundary as the prior response; the earlier turns that it sends come from the stored Context Assembly, which has the whole path |
| The Conversation read (ADR 0115) | the path through the named Run, or through the newest Run of the Conversation | the panel shows one line of the tree |
| The history list | the first Run of the Conversation and the Run before it | a branch shows the Conversation and the Run that it branched at |
| The Memory work after an answer | the completed Runs of the Conversation on the path that ends at its newest Run, after the last read Run | each turn of the line that the author sees is read one time |

The Memory work reads a Run only when its `run_id` is greater than the last Run that a capture read. When the author goes back to an older version after a capture, that version is not read again, and a version that was never on the newest path before a capture is not read after it.

## Considered Options

- **Copy the Runs of the original into a branch.** Two rows then have the same turn, and the Memory work, the export, and the delete must know which row is the copy.
- **Write the Run before each row of today in the migration.** The meaning of a row of today is already clear from its order, and a long update of `agent_runs` holds the table for each Project.
- **A foreign key with `NOT VALID`.** It also enforces each new row, but the catalog then has a constraint that was never validated.

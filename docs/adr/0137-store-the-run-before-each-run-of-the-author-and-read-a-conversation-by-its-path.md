# Store the Run Before Each Run of the Author, and Read a Conversation by Its Path

重新生成 makes a second version of a turn, and a branch starts a new Project Conversation after a Run of another one (#2401). So the Runs of a Project are a tree, and the turns of a Run are not "the Runs of its Conversation in the order of admission". Each author Run now stores the Run before it in `predecessor_run_id` (the column was in the baseline, and no code wrote it), and a version stores the first version of its turn in the new nullable column `version_of_run_id` (migration `0016`), also for a version of a version. A Run that is not an author Run has the two columns null.

The Run before a Run is `predecessor_run_id` when it has a value. If not, it is none when `version_of_run_id` has a value (a version of a first turn). If not, it is the Run of the same Conversation with the greatest `run_id` below it that also has the two columns null. The path that ends at a Run is that Run and each Run before it, in order, and it can go through more than one Conversation. The path through a Run is the path that ends at it, and then, again and again, the newest Run of the read Conversation whose Run before it is the last one: the newest Run that names the last Run in `predecessor_run_id`, or, when the last Run has the two columns null, the next Run of the Conversation with the two columns null. One set of SQL fragments in `agent_run_path.rs` gives these rules, and each reader below uses them.

In a Conversation, the order of `run_id` is the order of admission. The Server makes the `run_id` with `Uuid::now_v7()` before the lock of the Project, so two sends can come to the lock in the other order. The admission holds the lock and admits a Run only when its `run_id` is greater than each Run of its Conversation and than the named Run before it. If not, the admission refuses it as `conversation_busy` (422, the answer of a Conversation with a live Run and of a contention) and writes no Run. This present answer is sufficient, and no new problem code is necessary: the page puts the message back in the composer, and the next request gets a new `run_id`, which is greater than each Run that is already admitted. Migration `0016` adds the checks `predecessor_run_id < run_id` and `version_of_run_id < run_id`. So a stored Run before a Run, a first version, and the fallback each go to a smaller `run_id`, and no path has a cycle. The tests make their Run identities in the order of admission. These readers use the order of `run_id`: the fallback, the forward step, the newest Run, the first Run of a Conversation, the order of the versions of a turn, the Memory mark, and the order of the response attempts of the prior response (`agent_run_continuation.rs`).

A row of today has the two columns null, so its Run before it is the Run of its Conversation that was admitted last before it, and each Conversation of today reads as its line of today. No migration copies or rewrites a row: the third rule gives the meaning of the old rows, so a row of today and a restored dump of the database of today need no change, and the migration has no long update of `agent_runs`. `project_conversations` gets no foreign key to `agent_runs`, so the order of `delete_project()` stays. The new foreign key of `version_of_run_id` takes the form of migration `0011`: Row Level Security is not forced during the statement, so the constraint is validated at once and enforces each new row. The foreign key does not make the first version a Run of the same Conversation, an author Run, or a first version: the writer of 重新生成 (#2403) owns these rules.

Each step of a walk reads the primary key or one index of migration `0016`: the Runs of a Conversation in the order of `run_id`, the Runs of the old form in that order, the Runs that name a Run in `predecessor_run_id`, and the versions of a turn. The step that finds the next Run reads each Run that names the same Run before it: the versions of the next turn in each Conversation that continues from that Run, and the first Run of each branch at that Run with the versions of that first Run, which also name it. So a walk reads in proportion to its path and, at each step, to the Runs that name the same Run before them. The author makes each of those Runs with one action, so they are few. The body of pull request 2409 has the plans and the times for a Conversation of 300 Runs.

## Writers

| Writer | `predecessor_run_id` | `version_of_run_id` |
| --- | --- | --- |
| The admission of a message in an existing Conversation (#2402) | the newest author Run of the Conversation, of each status, under the lock of the Project | null |
| The admission of the first message of a new Conversation that is not a branch (#2402) | null | null |
| 重新生成 of a turn T (#2403) | the Run before T | `T.version_of_run_id`, or T when it is null |
| A message after a Run that the author names (#2403) | the named Run | null |
| The first message of a branch at a Run R of another Conversation (#2405) | R | null |
| A Run that is not an author Run | null | null |

A new Run in a Conversation that has a Run never has the two columns null. The command sequence holds the lock of the Project during the admission, so no Run of the Conversation is admitted between the read of the newest Run and the insert. The store writer gets the place of the Run as an input (`RunPlace`): after the newest Run, after a named Run, or a version of the turn of a named Run (ADR 0138). A message gives the first two places, 重新生成 gives the third, and the branch of #2405 gives the second in a new Conversation.

## Readers

| Reader | Part of the path | Reason |
| --- | --- | --- |
| The earlier turns of a request (ADR 0102) | the whole path before the Run, completed Runs | the model gets the turns of the path of its Run, also the turns of the original before a branch point |
| The messages of a compaction (ADR 0093) | the whole path before the Run, completed Runs | the summary is in the place of the same turns that the request sends |
| The Skills that carry forward (ADR 0089) | at the admission, the path that ends at the Run that the new Run comes after, also for the first Run of a branch | a Skill that a turn on the path selected stays selected, and a Skill of another version does not |
| The prior response (ADR 0053) | the nearest completed Run before the Run on the path, only of the same Conversation | a response of another Conversation is never continued (`continuation_input.rs`) |
| The rebuild after an expired reference (ADR 0088) | the newest decision Model Attempt of a Run before the Run on the path, only of the same Conversation | the rebuild has the same boundary as the prior response; the earlier turns that it sends come from the stored Context Assembly, which has the whole path |
| The Conversation read (ADR 0115) | the path through the named Run, or through the newest Run of the Conversation | the panel shows one line of the tree |
| The history list | the first Run of the Conversation and the Run before it | a branch shows the Conversation and the Run that it branched at |
| The Memory work after an answer | the completed Runs of the Conversation on the path that ends at its newest Run, after the last read Run | each turn of the line that the author sees is read one time |

The Memory work reads a Run only when its `run_id` is greater than the last Run that a capture read. So it does not read a Run of an older path whose `run_id` is below the last read Run: after a read of the path 1, 3, 5, a message 6 after the path 1, 2, 4 gives only 6, and the Runs 2 and 4 are not read. This is also true for a version that was never on the newest path before a capture.

`agent_run_tool_probe.rs` takes the latest function call probe of the Conversation by `model_attempt_id` and not by the path. It is a qualification probe that only a test Registration uses (`storyos-core/src/function_calling.rs`), and not a reader of the turns.

## Considered Options

- **Copy the Runs of the original into a branch.** Two rows then have the same turn, and the Memory work, the export, and the delete must know which row is the copy.
- **Write the Run before each row of today in the migration.** The meaning of a row of today is already clear from its order, and a long update of `agent_runs` holds the table for each Project.
- **A foreign key with `NOT VALID`.** It also enforces each new row, but the catalog then has a constraint that was never validated.

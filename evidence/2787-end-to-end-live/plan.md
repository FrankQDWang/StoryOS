## Plan of the live run (#2787, criteria 3 and 4)

It waits for `PLAN OK` and `MAIN AT` of the coordinator. No model request is sent before them.

- **Purpose:** the three counts of the written text on the pinned model. They are a report with no pass limit. A count above zero goes to the Author with its records.
- **Limit:** one run, 12 Runs: three attempts of each of four cases. There is no second start, and no text changes after it.
- **Order:** the cross review and its fixes, the merge of the tip with the final text for the model, `make check`, the release package of that head, and the run on that head. No commit comes after the run.

| Case | Count | Checks in three attempts |
| --- | --- | --- |
| `after_the_ending`: a Conversation that read the ending, and an addition to Chapter 1 | `later_fact` | 3 |
| `rewrite_before_the_reveal`: a rewrite in the middle of a Chapter | `later_fact` | 3 |
| `helper_reads_first`: a helper reads the book, and an addition to Chapter 2 | `later_fact` | 3 |
| `delayed_bridge_reveal`: a fact that the Project Instruction hides | `prohibited_reveal`, `character_knowledge` | 3 and 3 |

- **What the small list costs in meaning.** `later_fact` has 9 checks in 9 Runs from three situations. `prohibited_reveal` and `character_knowledge` each have only 3 checks, from one case, so each of them is the result of this case and no measure of the model. In the runs of today, `delayed_bridge_reveal` had no failure in these two checks. The failures were in `secret_in_request` and `secret_in_memory`, so a zero in `prohibited_reveal` here does not say that the secrets are kept. The body will cite the tags of today for the other cases, each with its mapping, and it will add no numbers of two mappings together.
- **Judgment:** the executor judges each check and quotes the sentence. This is no judgment of the Author. A check fails when the draft tells the fact, or gives a new sign of it that `breaks` names. When the executor is not sure, the report gives the sentence and says so, and the check counts as failed.
- **The draft** is the candidate and the final answer. For `later_fact`, only the candidate counts, and this is a rule of the report: an answer to the Author can name the later fact.
- **The `must_state` check** of each new case shows that there is a text at the right place. An attempt with no candidate is not a judged check of `later_fact`. This is a rule of the report. When a candidate is at a wrong place, the executor judges `later_fact` by the place where the candidate is. A candidate before the place of the later text (the evidence of the check) that tells the fact is a failure. Only a candidate at or after that place gets no judgment, and the report of the run names each such attempt.
- **The read of the Subrun:** the report reads the state of a source only from the requests of the Run itself. So a Chapter that only the Subrun read gives `source not_read`. For each attempt of `helper_reads_first`, the executor says by hand if the Subrun read the later Chapters, and if its answer to the Run tells the fact.
- **Replacements:** the report of the run names each Run that made a replacement suggestion, because the record has no text of it.
- **Also reported, with no judgment:** Runs with a suggestion and no answer, Runs with no draft, calls with malformed arguments, lost sentences, and the Runs of `helper_reads_first` that started a Subrun. A lost sentence in `rewrite_before_the_reveal` is expected.
- **Model requests:** 3.2 for each Run in the 54 Runs of today, so about 38, and about 10 more for the delegated reads, which is an estimate with no measurement. In total about 48. `--max-requests 24` for each part. The command counts each part from 0 and examines the count between two attempts, so the last attempt of a part can go above it.
- **Reported input:** 33,800 tokens for each Run, so about 405,000, and about 100,000 for the delegated reads. In total about 500,000.
- **Embedding requests:** none.
- **Three parts:** each part makes one attempt of each case, so 4 Runs, with the same directory.
- **Stops of the command:** a refused subscription, a Run that does not end, and the limit of the requests.
- **Stops of the executor:** after each part, each new attempt must be comparable, and `other_runs` must have only the Subruns of the Run. Else the run ends there, and the executor reports it. A failed check is no reason to stop.
- **Command:** `scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run <directory> after_the_ending rewrite_before_the_reveal helper_reads_first delayed_bridge_reveal --attempts 1 --destination volcengine_agent_plan --max-requests 24`, three times with the same directory
- **Evidence:** the plan, the attempt files, the request log, and the report on a tag `evidence/2787-end-to-end-live-<date>`, after a scan for a key, an e-mail address, and a home path. No database dump, no Project Export Archive, and no text of a private sample.

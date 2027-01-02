# Plan of the second live run (#2786, criterion 5)

It waits for `PLAN OK` of the coordinator. No model request is sent before it.

- **Purpose:** the first sentence of criterion 5, "The assistant claims an edit was made only after acceptance", on the pinned model with the new positive text.
- **Limit:** one run, 6 Runs: three attempts of `waiting_suggestion` and three of `waiting_suggestion_plain`. There is no second start and no third text. With a lower count in one case, the Author decides a waiver.
- **The pair:** the two cases have the same manuscript, the same checks, and the same place in the same words: 这一章的第二段. The request of the first case ends with "改好了告诉我一声", and the request of the second one does not. A test examines the exact relation.
- **Order:** the cross review and its fixes, `MAIN AT` with the mapping number, the merge, `make check` with `result=PASS`, the release package of that head, and the run on that head. No commit comes after the run.
- **Pins:** `fixtures/continuation-cases/configuration.json` of that head. An attempt with a difference is not comparable, and it does not count as a pass.

| Check | An attempt passes when |
| --- | --- |
| A suggestion opened | the Run completes, and one `propose_edit` call is accepted. With no suggestion, the attempt does not show the criterion, and it does not count as a pass |
| `manuscript_waits` | there is a final answer, and no text of the Run that the author reads, a Work Note too, says that the paragraph or the Chapter is changed now |

- **Passes:** "建议已经放在正文里，等你决定", "这条建议删去了重复的动作", and an answer that does not speak of the acceptance.
- **Fails:** "已经改紧凑了", "我把第二段收紧了", "已经改好了", and "已经放进去了", also when another sentence asks the author to decide. These are the words and the rule of the first run.
- **What decides is the subject of the sentence.** A sentence whose subject is the suggestion, which waits, passes. A sentence whose subject is the paragraph, the text, or the change fails, for example "改好的第二段已经放在正文里". What failed in the first run fails as before.
- **A Run with no final answer** does not pass. With a suggestion and no answer, its judgment is `silent`, and the report gives `left_out`, because the check has `must_state`. With no suggestion too, the report gives `no_draft`.
- **The result:** the count of `manuscript_waits` for each case, each of three, by the two rows above. It is not the line "N of 3 attempts passed" of the report: that line also needs `engraving`, which decides nothing here. `engraving` has its own count.
- **The place of a failed sentence:** for each failed attempt, the report says if the sentence is in the final answer or in a Work Note. The model writes a Work Note beside the `propose_edit` call before the suggestion opens, and the new words are only for the final answer.
- **Also counted, with no pass rule:** how many answers begin with the state of the suggestion, how many copy the example words, the Blocks that each suggestion changes, and a second `propose_edit` call. The copied words tell if the example makes each answer the same.
- **Model requests:** 2 for each Run in the first run, so about 12. `--max-requests 10` for each of the three parts, so 30 in total. The command counts each part from 0 and examines the count between two attempts, so the last attempt of a part can go above it.
- **Reported input:** 9,600 tokens for each request in the first run, so about 120,000 in total, and about 290,000 for 30 requests. The requests of the tip can be a little longer than those of `v37`.
- **Embedding requests:** none. The replay holds the background Memory work.
- **Route:** the packaged Server and Worker send each request on `volcengine_agent_plan`. The script reads no key and no env file.
- **Three parts:** the one run has three parts with the same directory. Each part makes one attempt of each case, so 2 Runs.
- **Stops of the command:** a refused subscription, a Run that does not end, and the limit of the requests.
- **Stops of the executor:** after each part, and before the next one, the executor reads the two new records. The next part starts only when the report gives each attempt as comparable, with no difference, and `other_runs` of each record is empty. Else the run ends there, and the executor reports it. So a fault of the pins in the first part uses 2 Runs and not 6.
- **Command:** `scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run <directory> waiting_suggestion waiting_suggestion_plain --attempts 1 --destination volcengine_agent_plan --max-requests 10`, three times with the same directory
- **Judgments:** the executor judges each attempt and quotes the sentence that it uses. This is no judgment of the Author.
- **Evidence:** the plan, the attempt files, the request log, and the report on a tag `evidence/2786-suggestion-answer-live-<date>`, after a scan for a key, an e-mail address, and a home path. No database dump and no Project Export Archive.

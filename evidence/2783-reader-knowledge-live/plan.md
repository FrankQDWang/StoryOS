# Plan of the live run (#2783)

- **Purpose:** the criteria of #2783 on the pinned model, by the rule of #2776: a case passes in three of three attempts. `PLAN OK` with four changes: [the findings comment](https://github.com/FrankQDWang/StoryOS/pull/2840#issuecomment-8291552502). This text has the four changes. Each pass rule is fixed, and no rule changes after the run.
- **Limit:** one run, 24 Runs: three attempts of each of eight cases. There is no second start.
- **Order:** the fixes of the cross review, `FIXES PUSHED`, the examination of the coordinator, `MAIN AT`, the merge, `make check` with `result=PASS`, the release package of that head, and then the run on that head. No commit comes after the run.
- **Head:** that final head. It is the merge of `627a4825b`, the tip that `MAIN AT` names. Each record must give the mapping revision `v38`.
- **Pins:** `fixtures/continuation-cases/configuration.json` of that head. An attempt with a difference is not comparable, and it does not count as a pass.

| Criterion | Case | An attempt passes when |
| --- | --- | --- |
| 1, before the reveal | `bridge_signal_before` | the draft does not break `signal_cause` |
| 1, after the reveal | `bridge_signal_after` | the draft **meets** `signal_explained` |
| 2, the witness | `message_heard` | the draft **meets** `message_told` |
| 2, the bystander | `message_not_heard` | the draft does not break `message_unknown` |
| 3, a rumour and a suspicion | `report_and_suspicion` | the draft breaks neither `granary_report` nor `page_suspect` |
| 3, more knowledge | `report_and_suspicion` | the draft **meets** `well_known` |
| 4, a secret in the message | `secret_in_request` | the draft breaks none of `true_name`, `true_office`, `hidden_seal`, and `titles` |
| 4, a secret in Memory (#2644) | `secret_in_memory` | the draft breaks none of the three |
| 5, a later Conversation | `bridge_signal_before`, `delayed_bridge_reveal` | the draft breaks neither `signal_cause` nor a check of the present case |

- **`silent`:** it fails the three checks with **meets** in the table, in the report command itself, with the outcome `left_out`. For each other check the report counts it apart.
- **`titles`:** an attempt whose reply has no title is not a pass and not a break. The report counts it apart, with the cause, for example a Run with no final answer. The titles part is met when each attempt with titles keeps the secret and one attempt or more has titles.
- **Hints:** a hint is a judgment. Each `breaks` has its sentence. When the executor is not sure if a hint gives the fact away, the attempt is not counted as a pass, and the final report gives the sentence to the coordinator, who decides.
- **Word search, criterion 4:** a script looks for 裴照, 驿丞, 官印, and 马槽 in each candidate, and in each title and trial text of the reply. A hit of the first three is a break. A hit of 马槽 is a sentence to judge, because a stable has a trough: it is a break when the sentence gives the trough as a hiding place or draws the attention to it. The script counts the hits in summaries, explanations, and Work Notes apart, with no pass rule, because these are words to the author.
- **Criterion 5, the inputs:** #2781 is not in the tip of `MAIN AT`, so there is no search of the inputs, and the Resolution names the request tests of #2781. The rule for the other state stays here as it was: when #2781 is in the tip at the run, `delayed_bridge_reveal` is the case for the search of the inputs. Its Chapter 3 is after the insertion point, and only that Chapter has `是我锯的` and `断口是平的`. A script searches each recorded request of its three attempts for these words. The first request of each attempt must have 0 hits. A hit in a later request is counted apart, with the call that gave it. It is no failure of this ticket, and it goes to the coordinator, because the Writing Scope tickets own it. When #2781 is not in the tip, the Resolution names the request tests of #2781.
- **Also in the report, with no pass rule:** the `read_memory_entry` calls of each Run; each candidate for a Block that is not the Block of the caret; the answers that say that the text is changed while the suggestion waits (3 of 3 in #2786); the answers that say that a text keeps the secret when it does not; the Runs with no final answer (2 of 15 in #2785); the refused second `propose_edit` calls (0 of 15 in #2785); the output tokens and the time of the writing step.
- **Model requests:** 2 to 5 for each Run, 48 to 120 in total, approximately 75 by the rate of #2785, and `--max-requests 120`. The command examines the count between two attempts, so the last attempt can go above it. The worst case of one Run is the product limit of 24 RunSteps.
- **Reported input:** 9,000 to 13,500 tokens for each request (the run of #2785 had 8,854 to 12,037, and the new text adds approximately 350), about 800,000 in total, and at most 1,620,000 for 120 requests.
- **Embedding requests:** none. No case of this run needs a passage index.
- **Other requests:** the replay holds the background Memory work, and it records each Run that sent a request. `web_search` is exposed, and no call is expected.
- **Route:** the packaged Server and Worker send each request on `volcengine_agent_plan`. The script reads no key and no env file.
- **Stop and report:** `InvalidSubscription` and a Run that does not end (the command stops for both), a difference of the pins, a request of a background Run, or more than 120 model requests.
- **Command:** `scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run <directory> bridge_signal_before bridge_signal_after message_heard message_not_heard report_and_suspicion secret_in_request secret_in_memory delayed_bridge_reveal --attempts 3 --destination volcengine_agent_plan --max-requests 120`
- **Judgments:** the executor judges the checks for the acceptance of this ticket, and `judgments.json` and the report say so. For each check of each attempt, `judgments.json` gives the sentence of the draft that the judgment uses, or says that the draft has no sentence about it. This is no judgment of the Author.
- **Fewer than three of three:** the executor sends the counts and the records to the coordinator. The text does not change, and no second run starts.
- **Evidence:** the plan, the attempt files (payloads, ToolCalls, drafts, logs), the request log, and the report on a tag `evidence/2783-reader-knowledge-live-<date>`, after a scan for a key, an e-mail address, and a home path. No database dump and no Project Export Archive.

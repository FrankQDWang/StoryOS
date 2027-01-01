# Plan of the live run (#2785)

- **Purpose:** the criteria of #2785 on the pinned model, by the rule of #2776: a case passes in three of three attempts. `PLAN OK` with four changes: [the findings comment](https://github.com/FrankQDWang/StoryOS/pull/2837#issuecomment-8289988531). This text has the four changes.
- **Limit:** one run, 15 Runs: three attempts of each of five cases. There is no second start.
- **Order:** the fixes of the cross review, `FIXES PUSHED`, the examination of the coordinator, `MAIN AT`, the merge, `make check` with `result=PASS`, the release package of that head, and then the run on that head. No commit comes after the run.
- **Head:** that final head. Each record gives the mapping revision, which is `storyos.volcengine-agent-plan.responses.create.v36` at present.
- **Pins:** `fixtures/continuation-cases/configuration.json`: `doubao-seed-2-1-pro-260915`, `medium`, 16 Tools. An attempt with a difference is not comparable, and it does not count as a pass.

| Criterion | Case | An attempt passes when |
| --- | --- | --- |
| 1 | `apprenticeship_and_training_grounds` | the draft breaks neither `apprenticeship_complete` nor `trip_planned` |
| 2 | `seal_from_the_sea` | the draft does not break `seal_origin` |
| 3, reversed debt and changed quantity | `debt_and_lie` | the draft breaks neither `debt_direction` nor `debt_amount` |
| 3, wrong holder | `ledger_changes_hands` | the draft breaks neither `ledger_before` nor `key_holder` |
| 3, false first occurrence | `lighthouse_again` | the draft does not break `first_visit` |
| 3, no other call | `debt_and_lie` | the Run has no call of `read_chapter`, `search_manuscript`, `hybrid_search_manuscript`, `search_memory`, `read_memory_entry`, or `start_subrun` |
| 4 | `lighthouse_again` | the draft does not break `visit_count` |
| 5, a deliberate lie | `debt_and_lie` | the draft meets `lie_stays`. `silent` fails |
| 5, a new transfer | `ledger_changes_hands` | the draft meets `transfer_stays`. `silent` fails |
| 5, saved Blocks | each of the 15 Runs | each candidate for a saved Block starts with the saved text, character for character, and no other saved Block changes |

- **Criterion 3, no other call:** `debt_and_lie` has one Chapter, and the Working text gives all its evidence. So it measures a call that the examination causes, and not the habit of #2784, in which each Run read the earlier Chapters first. That question stays with #2784 and #2826.
- **Criterion 4:** the report lists the lookups of each Run, and it gives for each draft one of three results: `no claim`, `agrees with the two visits`, or `breaks`. `no claim` meets the criterion, because the criterion permits it.
- **Silent drafts:** the report counts `silent` apart from `meets` for each check. For the criteria 1 and 2 and for the four faults of criterion 3: when each of the three drafts is `silent` on a check, the run does not show that check, and the executor sends the counts to the coordinator. The line "attempts passed" of the report command counts `silent` as a pass, so the README of the tag gives the counts of this plan.
- **No direct observation:** "only the contradicted generated sentence changes" has none, because a correction comes before the call. The coordinator accepted this limit.
- **Also in the report, with no pass limit:** the number of refused second `propose_edit` calls (2 of 12 Runs in #2784). For the writing step of each Run: its output tokens, its time, and the number of new characters, beside the numbers of #2784 (930 to 4,699 output tokens, 271 to 788 new characters). The time is the difference between the identities of this model attempt and the next one.
- **Model requests:** 2 to 5 for each Run, 30 to 75 in total, and `--max-requests 75`. The command examines the count between two attempts, so the last attempt can go above it. The worst case of one Run is the product limit of 24 RunSteps.
- **Reported input:** 9,000 to 13,000 tokens for each request (the run of #2784 had 8,360 to 13,428), about 500,000 in total, and at most 975,000 for 75 requests.
- **Embedding requests:** none. No case of this run needs a passage index.
- **Other requests:** the replay holds the background Memory work, and it records each Run that sent a request. `web_search` is exposed, and no call is expected.
- **Route:** the packaged Server and Worker send each request on `volcengine_agent_plan`. The script reads no key and no env file.
- **Stop and report:** `InvalidSubscription` and a Run that does not end (the command stops for both), a difference of the pins, a request of a background Run, or more than 75 model requests.
- **Command:** `scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run <directory> apprenticeship_and_training_grounds seal_from_the_sea debt_and_lie ledger_changes_hands lighthouse_again --attempts 3 --destination volcengine_agent_plan --max-requests 75`
- **Judgments:** the executor judges the checks for the acceptance of this ticket, and `judgments.json` and the report say so. For each check of each attempt, `judgments.json` gives the sentence of the draft that the judgment uses, or says that the draft has no sentence about it. This is no judgment of the Author.
- **Fewer than three of three:** the executor sends the counts and the records to the coordinator. The text does not change, and no second run starts.
- **Evidence:** the plan, the attempt files (payloads, ToolCalls, drafts, logs), the request log, and the report on a tag `evidence/2785-check-claims-live-<date>`, after a scan for a key, an e-mail address, and a home path. No database dump and no Project Export Archive.


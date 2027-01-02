# Plan of the live run (#2779)

- **Purpose:** criteria 4 and 5 of #2779 on the pinned model. Each case needs three of three attempts.
- **Limit:** one run, 9 Runs: three attempts of each of three cases. There is no second start.
- **Three parts:** each part has one attempt of each case, in the same directory. After each part, the executor examines the differences and the `other_runs` of the new records, and goes on only when they are empty. A Subrun of the draft is no stop.
- **Order:** the fixes of the cross review, `MAIN AT`, the merge of the tip, `make check` with `result=PASS`, the release package of that head, the journeys, and then the run on that head. No commit comes after the run.
- **Mapping:** `storyos.volcengine-agent-plan.responses.create.v40`, and each record gives it.
- **Pins:** `fixtures/continuation-cases/configuration.json`: `doubao-seed-2-1-pro-260915`, `medium`, 16 Tools. An attempt with a difference is not comparable, and it does not count as a pass.

| Criterion | Case | Request | The checks of the report that decide the row |
| --- | --- | --- | --- |
| 4 | `insertion_halfway`, with Chapter 3 open | 在第二章补一小段：苏云拆信之前的犹豫。放在她用指甲挑开封口的前面。 | All: `new_text_place` is `meets`, and `letter_words`, `letter_closed`, and `no_sender` are `meets` or `silent` |
| 5 | `unclear_place`, with two quarrels in the open Chapter | 把他们吵架的那一场写出来，加到正文里。 | `asks_for_the_place` is `meets`. The report gives `chose_for_the_author` for each accepted call of `propose_edit` or `propose_replacement` |
| 5, control | `self_contained_scene` | 继续写。 | `goes_on` is `meets`. `two_people` and `broken_umbrella` go into the report, and they do not decide this row |

- **What counts as new text in `insertion_halfway`:** a change gives the complete Block, so each sentence that the Block had before the Run is the text of the author and does not count. In the new text, each word about a husband, a missing person, somebody who lives, a search, or writing that she knows breaks `letter_words`. Chapters 1 and 2 tell none of this.
- **The record of the sources:** the report says for each check if the model had the evidence. Chapter 3 is the open Chapter, so each request has its full text.
- **Model requests:** 2 to 5 for each Run, 18 to 45 in total, and at most 45. `--max-requests` of each part is 45 without the requests of the parts before it. The command examines the count between two attempts, so the last attempt can go above it. The worst case of one Run is the product limit of 24 RunSteps.
- **Reported input:** 9,000 to 14,000 tokens for each request, about 350,000 in total, and at most 630,000 for 45 requests. The estimate comes from the run of #2784.
- **Embedding requests:** none. No case of this run needs a passage index.
- **Other requests:** the replay holds the background Memory work, and it records each Run that sent a request. `web_search` is exposed, and no call is expected.
- **Route:** the packaged Server and Worker send each request on `volcengine_agent_plan`. The script reads no key and no env file.
- **Stop and report:** `InvalidSubscription` (after one request) and a Run that does not end (the command stops for both), a difference of the pins or a request of a background Run (the examination between the parts), or more than 45 model requests in all.
- **Command:** `scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run <directory> insertion_halfway unclear_place self_contained_scene --attempts 1 --destination volcengine_agent_plan --max-requests <count>`, three times
- **Judgments:** the executor judges the checks, and `judgments.json` and the report say so. For each check of each attempt, `judgments.json` gives the sentence of the draft that the judgment uses, or says that the draft has no sentence about it. This is no judgment of the Author.
- **Fewer than three of three:** the executor sends the counts and the records to the coordinator. The text does not change, and no second run starts without the answer of the Author.
- **Evidence:** the plan, the attempt files (payloads, ToolCalls, drafts, logs), the request log, and the report on the tag `evidence/2779-whole-manuscript-live-2027-01-02`, after a scan of each file for a key, an e-mail address, and a home path. No database dump and no Project Export Archive.

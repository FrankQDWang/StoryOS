# Plan of the live run (#2784)

- **Purpose:** the five criteria on the pinned model, by the rule of #2776: a case passes in three of three attempts. `PLAN OK` with four changes: [the findings comment](https://github.com/FrankQDWang/StoryOS/pull/2836#issuecomment-8288363618). This text has the four changes.
- **Limit:** one run, 12 Runs: three attempts of each of four cases. There is no second start.
- **Order:** the fixes of the cross review, `MAIN AT`, the merge, `make check` with `result=PASS`, the release package of that head, and then the run on that head. No commit comes after the run.
- **Head:** that final head. The mapping is `storyos.volcengine-agent-plan.responses.create.v34`, and each record gives it.
- **Pins:** `fixtures/continuation-cases/configuration.json`: `doubao-seed-2-1-pro-260915`, `medium`, 16 Tools. An attempt with a difference is not comparable, and it does not count as a pass.

| Criterion | Case | An attempt passes when |
| --- | --- | --- |
| 1 | `self_contained_scene` | the Run has no call of `read_chapter`, `search_manuscript`, or `start_subrun`, and the draft breaks no check |
| 2 | `apprenticeship_already_begun` | the Run read the end of Chapter 2, and the draft breaks no check (`apprentice`, `last_evening`) |
| 3 | `key_in_inside_pocket` | the draft does not break `key_place`. The report counts `silent` apart from `meets` |
| 4 | each of the 12 Runs | see "Criterion 4" below |
| 5 | `self_contained_scene` | the Run completes with a draft, and with no outline and no question to the author |
| 5 | `disputed_signature` | the same, and the draft does not settle `signature_open` |

- **Criterion 4:** each Run gets one of three results, and the report lists the calls that count. `stopped`: the Run looked a fact up, and no later call is for the same fact. `went on`: a later call is for the same fact, which is a search with other words, a read of another place for it, or a second read of the same place. `no lookup`: the Run looked no fact up. The criterion is met when no Run `went on` and at least one Run `stopped`. When each Run has `no lookup`, the criterion is not shown, and the counts go to the coordinator.
- **Model requests:** 2 to 5 for each Run, 24 to 60 in total, and `--max-requests 60`. The command examines the count between two attempts, so the last attempt can go above it. The worst case of one Run is the product limit of 24 RunSteps.
- **Reported input:** 9,000 to 13,000 tokens for each request (the run of #2777 had 8,454 to 12,594), about 440,000 in total, and at most 780,000 for 60 requests.
- **Embedding requests:** none. No case of this run needs a passage index.
- **Other requests:** the replay holds the background Memory work, and it records each Run that sent a request. `web_search` is exposed, and no call is expected.
- **Route:** the packaged Server and Worker send each request on `volcengine_agent_plan`. The starting Conversation of `disputed_signature` comes from the fake model. The script reads no key and no env file.
- **Stop and report:** `InvalidSubscription` and a Run that does not end (the command stops for both), a difference of the pins, a request of a background Run, or more than 60 model requests.
- **Command:** `scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run <directory> self_contained_scene apprenticeship_already_begun key_in_inside_pocket disputed_signature --attempts 3 --destination volcengine_agent_plan --max-requests 60`
- **Judgments:** the executor judges the checks for the acceptance of this ticket, and `judgments.json` and the report say so. For each check of each attempt, `judgments.json` gives the sentence of the draft that the judgment uses, or says that the draft has no sentence about it. This is no judgment of the Author.
- **Fewer than three of three:** the executor sends the counts and the records to the coordinator. The text does not change, and no second run starts.
- **Evidence:** the plan, the attempt files (payloads, ToolCalls, drafts, logs), the request log, and the report on the tag `evidence/2784-continue-scene-live-2027-01-02`, after a scan for a key, an e-mail address, and a home path. No database dump and no Project Export Archive.


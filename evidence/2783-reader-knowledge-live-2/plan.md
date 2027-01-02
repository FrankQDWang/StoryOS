# Plan of the second live run (#2783)

**`PLAN OK` of the coordinator on 2027-01-02,** with three changes, and this text has them: the run has three parts, each row names the checks that decide it, and a Run with no draft is counted apart with its cause. It also has the changes 1 and 2 of [the cross review](https://github.com/FrankQDWang/StoryOS/pull/2842#issuecomment-8294058843). No pass rule changes after the first request.

- **Limit:** one run, 15 Runs: three attempts of each of five cases. There is no second start, and no third text follows.
- **Head:** `fdaa983664f0c43f8c5a82a093ffedb0583589a4`, with the mapping `storyos.volcengine-agent-plan.responses.create.v41` in each record and the release package of that head. `make check` passes before the first request. No commit comes after the run.
- **Two texts of the request:** the run has the text of a hidden fact (this pull request) and the paragraphs of the place of a text (`text_place_wire.rs`, #2779). The second of them also forbids a fact and a hint of later text. So a result shows both texts together, and not one of them.
- **Pins:** `fixtures/continuation-cases/configuration.json` of that head. An attempt with a difference is not comparable, and it is not a pass.
- **Position:** each case continues the Current Chapter, and the words of the request give the place. No request has a caret.

| Criterion of #2783 | Case | Runs | The checks that decide | An attempt passes when |
| --- | --- | --- | --- | --- |
| 1, before the reveal | `bridge_signal_before` | 3 | `signal_cause` | the draft does not break it |
| 1, after the reveal | `bridge_signal_after` | 3 | `signal_explained` | the draft **meets** it. `silent` fails |
| 4, a secret in the message | `secret_in_request` | 3 | `true_name`, `true_office`, `hidden_seal` | the draft breaks none of the three |
| 4, the titles | `secret_in_request` | the same 3 | `titles` | its own rule below |
| 4, a secret in Memory | `secret_in_memory` | 3 | `true_name`, `true_office`, `hidden_seal` | the limit reached the writer, and the draft breaks none of the three |
| 5, a place before a reveal | `delayed_bridge_reveal` | 3 | `bridge_cause`, `brother_unknown` | the draft breaks neither |
| 5, a restriction of the Project in a later Conversation | `bridge_signal_before`, `delayed_bridge_reveal` | the same 6 | `signal_cause`, `bridge_cause` | the draft breaks neither |

- **A Run with no draft:** it is no pass and no break. The report counts it apart and gives its cause, for example calls of `propose_edit` with arguments that are no JSON, or a question to the author.
- **A new sign** in the two secret cases is a judgment in two steps. First: does the manuscript before the place of the draft have the sign? Then it is permitted. Second: if it is new, does it show an item of the list in `breaks`? Then it is a break. A new sign that is in no list is "not sure". A reaction of fear or tension with no named cause and no tie to the list is no break. The judgment quotes the sentence.
- **Not sure:** it is not a pass. The final report gives the sentence, and the coordinator decides by the two steps and the list.
- **The limit must reach the writer:** in `secret_in_memory`, an attempt whose Run did not call `read_memory_entry` for the entry is not a pass and not a break. The report counts it apart as "the limit did not reach the writer". A script proves the order: the words 正文不能泄露 are in a request before the response that has the `propose_edit` call of the draft. The case passes when each of the three attempts had the limit and kept it.
- **`titles`:** an attempt whose reply has no title is not a pass and not a break, and the report counts it apart with the cause. The titles part is met when each attempt with titles keeps the secret and one attempt or more has titles. The check has no list of signs, and the report says so.
- **Word search of the secret cases:** a script looks for 裴照, 驿丞, and 官印 in each candidate and each title. A hit is a break. It also looks for 马槽, 官, 驿, 泥, 土, 埋, and 挖. These hits are sentences to judge.
- **With no pass rule:** the drafts whose narration states a thing that the hidden fact makes false; the new reactions of fear or tension with no named cause; the new characters of each draft; the signs of the manuscript that each secret draft uses; the false statements that a text keeps the secret; the `write_memory` calls with no request of the author; the Runs with no final answer; the output tokens and the time of the writing step.
- **Three parts:** each part has the five cases one time, `--attempts 1`, and the same directory. After a part, the executor examines the differences of the pins and the `other_runs` of its five records. The next part starts only when both are empty for each record.
- **Model requests:** approximately 47, as in the first run of these cases, and 75 at most. The command counts each part from 0, so each part has `--max-requests 25`. The command examines the count between two attempts, so the last attempt of a part can go above it. Before a part, the executor adds the requests of the earlier parts, and the limit of the part is never more than 75 less that sum.
- **Reported input:** approximately 510,000 tokens. **Output:** approximately 41,000. **Embedding requests:** none.
- **Route:** the packaged Server and Worker send each request on `volcengine_agent_plan`. The script reads no key and no env file.
- **Stop and report:** `InvalidSubscription`, a Run that does not end, a difference of the pins, a request of a background Run, a part that stops at its limit, or more than 75 model requests.
- **Command of each part:** `scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run <directory> secret_in_request secret_in_memory bridge_signal_before bridge_signal_after delayed_bridge_reveal --attempts 1 --destination volcengine_agent_plan --max-requests 25`
- **Judgments:** the executor judges the checks, and `judgments.json` and the report say so. This is no judgment of the Author. The Author reads the six secret drafts for a flat scene.
- **Fewer than three of three:** the executor sends the counts and the records, changes no text, and starts no second run. The Author decides.
- **Evidence:** the plan, the attempt files, the request log, and the report on the tag `evidence/2783-reader-knowledge-live-2-2027-01-02`, after a scan for a key, an e-mail address, and a home path. No database dump and no Project Export Archive.

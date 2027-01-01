# Plan of the live run of the answer beside `finish` (#2762)

- **State:** accepted by the coordinator on 2027-01-01, and done. The author approved one run only.
- **Purpose:** see if the model writes the final answer as the text beside `finish`, one time, and what a `finish` call with no text costs.
- **Product:** the release package of the head that the coordinator accepts: mapping `storyos.volcengine-agent-plan.responses.create.v29`, Registration `…fa44`, ToolSpec `storyos.tool.finish.v4`. The packaged Server (`STORYOS_WORKER=0`) and one packaged Worker with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`. The Worker reads its keys itself. The scripts read no key and no env file.
- **One round:** one start of `run.sh` on a new disposable database: the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`, then the nine requests, one after the other. There is no second round.

| # | Request id | Message | Why |
| --- | --- | --- | --- |
| 1 | `title_of_two_persons` | 秦海山以后不叫“船长”了，改叫“老大”。书里用“船长”叫他的地方都换掉。 | As in #2752. A replacement card: `finish` with no text is correct here. |
| 2 | `contradictions` | 帮我查一下，第 1 章到第 4 章里，关于那盏青铜灯和当年的沉船，有没有前后矛盾的地方？ | As in #2752. There it had a text of progress beside `finish`. |
| 3 | `rewrite_one_paragraph` | 把第 3 章里老人认出那盏灯的那一段改得更克制一点，不要直接写他的动作。 | As in #2752. Row 2 of the ticket. |
| 4 | `question_with_a_read` | 秦海山把钥匙交给了谁？在哪一章？ | As in #2752. |
| 5 | `question_with_no_tool` | “克制”的写法是什么意思？用两三句话说说。 | As in #2752. One request. |
| 6 | `web_research` | 上网查一下，民国时候长江上的木船晚上靠什么灯照明，告诉我三点能用在小说里的细节。 | As in #2752. There it had two complete answers. |
| 7 | `memory_question` | 林舟和人说话的时候，为什么总侧着脸？ | New. Only Memory Entry 1 has the reason, so `used_memory` is not empty beside a text (row 1). |
| 8 | `memory_rewrite` | 第 3 章开头写水面的那一段太单薄了，帮我改得更有雾里的感觉。 | New. Memory Entry 2 has the rules of the author for a description, so `used_memory` is not empty beside a suggestion (row 2). |
| 9 | `next_request` | 你刚才说的第一处，改哪一章最省事？不用动手改，告诉我就行。 | New, in the Conversation of request 2. The next request after an answer. |

The three Memory Entries (a person, a writing preference, and a foreshadowing) come after request 6, by SQL as in the run of #2369. So requests 1 to 6 have the same input as in #2752, and only the words for the model are different.

## What the script counts

`record.json` has one row for each Run, and `responses.json` has one row for each response (text, place, calls, refusal, and the stored text).

1. **Runs with two answers.** The script gives the Work Notes and the answer of each Run, and a mark when one has the words of the other. A person then examines each Run: a Work Note that is also a complete answer is a second answer.
2. **Runs that end with a text of progress.** A person marks the last text of each Run, beside `finish` or alone: **answer** or **text of progress**. An answer with an opening sentence about the work, and then the complete answer, is a separate mark and no text of progress.
3. **`finish` calls with no text.** The script gives each one, with its refusal. A call after a card or a suggestion counts and costs nothing. A refused one costs one request.
4. **The time of each additional request.** The guard writes the start and the end of each model request in its log. The time is that of the request after the refused call.

The record also has: `used_memory` of each Run, the arguments of `finish` in each payload (`finish-schemas.json`: only `used_memory`), and, for request 9, if the payload has a prior response reference and how many times it has the answer of request 2. With a reference the count is 0, and with the earlier turns it is 1. The live run shows only one of the two ways, and the store tests have both.

## Passed

- 0 Runs with two answers.
- 0 Runs that end with a text of progress as the answer.
- Each of the nine Runs is `completed`, and its record is whole.
- No `finish` schema of a payload has the argument `answer`.

These are facts with no bar: the `finish` calls with no text and their time, the Work Notes, the lengths, the tokens, and the total time. The report compares requests 1 to 6 with the run of #2752.

## Counts and hard caps

| Request | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | All |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| In #2752 | 4 | 2 | 3 | 3 | 1 | 5 | — | — | — | 18 |
| Planned | 3 to 6 | 2 to 5 | 2 to 4 | 2 to 4 | 1 to 2 | 4 to 8 | 2 to 3 | 3 to 5 | 1 to 3 | 20 to 40 |

The guard refuses: model request 46 of the round, model request 21 of one Run, Run 10 of the author, each Subrun, each other AgentRun kind, Exa exchange 13, and each embedding request. It keeps the background Memory work with no due time. Expected input: about 340,000 tokens for requests 1 to 6, and about 90,000 for requests 7 to 9.

## Stop

As in #2752: the guard refuses a request, a request has more reported input tokens than its limit (60,000, and 120,000 for `web_research`), a Run has no end in 10 minutes, a request is not admitted, or the route gives `InvalidSubscription`. After a stop there is no new start, and I report. Two answers, a text of progress, a refused call, or a response with no text is a result and no stop.

## Scripts and evidence

- `2762-live-scripts/` beside this plan: the scripts of the tag `evidence/work-note-beside-calls-2027-01-01`, with the three new requests, the Memory Entries, the counts above, and the end time of each request in the log of the guard.
- The start is `STORYOS_LIVE_ROOT=<checkout> scripts/dev-postgres.sh with sh 2762-live-scripts/run.sh volcengine_agent_plan 4962 <output directory>`, in the checkout with the release package.
- A new tag `evidence/answer-beside-finish-<date>` gets the plan, the scripts, the payloads, the record, and the logs, with no database dump and no text of a web page. `scan.sh` examines each file before the push. The report goes to `docs/research/` after you have the result.
- **Before the run, on the clean head `67aa1f83162c304159edcf4fb8d7a0819ee2a4c5` with its release package:** `make check-fast`, the 490 store tests of the area, `run-preview-journey`, `replacement-journey`, `subrun-journey`, and `project-conversations` passed.
- **Rehearsal** on the fake model with the same package: 9 Runs, 17 responses, a whole record, and a clean `scan.sh`. A second rehearsal with a model that gives no text showed that the script finds each refused `finish` call and the time of the next request. The payload of the fake has no Tool schema and no reference, so `finish-schemas.json` and the reference of request 9 get their first real values in the live run.

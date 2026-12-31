# Plan of the live run of the Work Note (#2752)

- **State:** accepted by the coordinator on 2027-01-01, and not started. The author approved one run only. It starts after the full check of the coordinator passed on the head, and at its word.
- **Purpose:** see if the text that the model writes beside its calls is a good Work Note, and if a Run ends with a text of progress as its answer. One RunStep with such a text and no call ends the Run (ADR 0111), so that number is the risk of this change.
- **Product:** the release package of the head that the coordinator names, with no change: mapping `storyos.volcengine-agent-plan.responses.create.v27`, Registration `…fa42`. The packaged Server (`STORYOS_WORKER=0`) and one packaged Worker with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan` and the research destination on. The Worker reads its keys itself. The scripts read no key and no env file.
- **One round:** one start of `run.sh` on a new disposable database: the seven Chapters of the tracked fixture `crates/storyos-core/src/replacement_manuscript.json`, then the six requests, one after the other, each in a new Conversation with the first Chapter open. There is no second round.

| # | Request id | Message | Why |
| --- | --- | --- | --- |
| 1 | `title_of_two_persons` | 秦海山以后不叫“船长”了，改叫“老大”。书里用“船长”叫他的地方都换掉。 | A rename of a title that two persons have. It needs a search, reads, and one card. |
| 2 | `contradictions` | 帮我查一下，第 1 章到第 4 章里，关于那盏青铜灯和当年的沉船，有没有前后矛盾的地方？ | A check with reads of more than one Chapter, and news between them. |
| 3 | `rewrite_one_paragraph` | 把第 3 章里老人认出那盏灯的那一段改得更克制一点，不要直接写他的动作。 | A read, then one suggestion for one paragraph. |
| 4 | `question_with_a_read` | 秦海山把钥匙交给了谁？在哪一章？ | A question that needs only a search or a read. |
| 5 | `question_with_no_tool` | “克制”的写法是什么意思？用两三句话说说。 | It needs no Tool. The answer can come as `finish` or as a text with no call. |
| 6 | `web_research` | 上网查一下，民国时候长江上的木船晚上靠什么灯照明，告诉我三点能用在小说里的细节。 | A web search and reads of pages, the longest work. |

## What the script records for each response

From `storyos.model_attempts` (the items) and `storyos.tool_calls` (the calls and `work_note`), before the dump:

- a text or none, and its length in characters;
- its place: before the calls, after a call, beside `finish`, or alone (no call);
- the stored `work_note`, and whether it is the same text;
- the count of the messages of one response (the script joins their texts as the product does, with a blank line between two);
- the names of the calls, the state, and the refusal of each.

These counts are separate in the record. For the first two, the first call decides between a Work Note and none:

- each text beside `finish` as the first call (StoryOS shows it in no place), with its words;
- each response in which `finish` is not the only call, with the order of its calls;
- each text with a Markdown mark (`**`, a list, a heading, or a back quote), because a Work Note shows the mark. It is only a count, and it needs no request.

A person (the executor) then marks each Work Note as one of three: **start** (the first note of the Run), **news** (what the model found, decided, or changed), or **only says the call** (nothing that the step line does not say). A note with an internal name (a function name, an ID, a word such as `Block`) is a separate mark.

The answer of each Run is in the record in full, with the way that it ended: `finish`, a text with no call, or the last RunStep. A person marks each answer that came from a text with no call as **answer** or **text of progress**.

## Passed

- **0 Runs end with a text of progress as the answer.** This is the bar of the ticket.
- Each of the six Runs is `completed`, and its record is whole.
- No request payload has a property `note` in a Tool schema.

These numbers are facts for the record, with no bar: the responses with a call and no text, the notes of each kind, the two-message responses, the texts after a call, the texts beside `finish`, the responses in which `finish` is not the only call, the lengths, the time, and the tokens. The report compares them with the notes of the second live run of #2744 (argument `note`, tag `evidence/replacement-suggestion-2-2026-12-31`).

## Counts and hard caps

| Request | Planned model requests |
| --- | --- |
| 1 | 3 to 6 |
| 2 | 3 to 6 |
| 3 | 2 to 4 |
| 4 | 2 to 3 |
| 5 | 1 |
| 6 | 4 to 8 |
| All | 15 to 28 |

- The guard (`request-guard.sql` of the tag) refuses: model request 41 of the round, model request 21 of one Run, Run 7 of the author, each Subrun, each other AgentRun kind, Exa exchange 13, and each embedding request. It keeps the background Memory work with no due time.
- `run.sh` sets `author_cap=6`, `exa_cap=12`, `model_cap=40`, `subrun_cap=0`.

## Stop

The guard refuses a request, a request has more reported input tokens than its limit (60,000 for the requests 1 to 5, and 120,000 for `web_research`, because earlier web research had requests of 54,420 and 62,360 tokens), a Run has no end in 10 minutes, a request of the author is not admitted, or the route gives `InvalidSubscription`. After a stop there is no new start: I report to the coordinator. The approval of the author is for one run only, so a Run that ends with a text of progress is also the result of this run, and there is no second start. A text of progress as an answer, a refused call, or a response with no text is a result, and it is no stop of the script.

## Scripts and evidence

- The scripts of the tag `evidence/replacement-suggestion-2-2026-12-31`, with these changes only: the six requests and their caps, the research destination on, the record of each response, and no Web case (it needs no live model, and the browser tests have the frames). They read no Project other than the one that they make.
- They are in the folder `notes-live-scripts/` beside this plan. The start is `STORYOS_LIVE_ROOT=<checkout> scripts/dev-postgres.sh with sh notes-live-scripts/run.sh volcengine_agent_plan 4932 <output directory>`, in the checkout with the release package.
- The rehearsal on the fake destination passed on `9bd6ad8d` on 2027-01-01, with no live request: 6 Runs, 12 responses, a whole record (`responses.json`, `counts.json`, and 12 wire files), the stored note equal to the text in each response that has one, also with two messages in one response, no property `note` in a payload, and a clean `scan.sh`.
- A new tag `evidence/work-note-beside-calls-<date>` gets this plan, the scripts, the guard, the wire payloads, the record, and the Server and Worker logs, with no database dump. `scan.sh` examines each file for a key, an e-mail address, and a home path before the push. The report goes to `docs/research/`.

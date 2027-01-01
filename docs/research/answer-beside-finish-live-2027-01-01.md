# Live Run of the Answer Beside `finish` (2027-01-01)

This report gives the result of the one live run of [#2762](https://github.com/FrankQDWang/StoryOS/issues/2762): the text of the response that ends a Run of the author is the final answer ([ADR 0174](../adr/0174-take-the-final-answer-from-the-text-of-the-response-that-ends-the-run.md)). The raw evidence is on the Git tag `evidence/answer-beside-finish-2027-01-01`: the plan, the scripts and the request guard, each wire payload, the Model Attempts, the ToolCalls, the Runs, the judgments, and the logs.

**The run passed.** The bars were 0 Runs with two answers and 0 Runs that end with a text of progress as the answer. The two counts are 0 of 9.

## Run

- **Product:** the release package of `67aa1f83162c304159edcf4fb8d7a0819ee2a4c5`, with the mapping `storyos.volcengine-agent-plan.responses.create.v29`, the Model Registration `…fa44`, and the ToolSpec `storyos.tool.finish.v4`.
- **Sample:** the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`. Three Memory Entries came by SQL after request 6, so requests 1 to 6 ran with no Memory Entry.
- **Requests:** 26 model requests of 9 Runs (cap 45), 4 Exa exchanges (cap 12), 447,805 reported input tokens and 19,570 output tokens. The sum of the times of the Runs is 7 min 12 s. The largest request has 51,328 input tokens. No cap and no stop took effect.
- In each of the 26 payloads, `finish` has only the argument `used_memory`.
- The run had no page. The browser tests of the ticket have the frames of the page.

| # | Request | End of the Run | Requests | Time | Tokens in / out |
| --- | --- | --- | --- | --- | --- |
| 1 | Change the title 船长 of only one person | `finish` with no text, after one replacement card | 4 | 145.0 s | 62,053 / 7,328 |
| 2 | Find contradictions in four Chapters | a text with no call | 3 | 94.0 s | 38,910 / 4,286 |
| 3 | Write one paragraph with more restraint | `finish` with no text, after one suggestion | 3 | 27.8 s | 30,925 / 1,020 |
| 4 | Who got the key, and in which Chapter | a text with no call | 3 | 14.1 s | 33,432 / 600 |
| 5 | What restraint is as a way to write | a text beside `finish` | 1 | 7.5 s | 9,186 / 271 |
| 6 | Three facts from the web | a text beside `finish`, after a research result | 5 | 87.0 s | 192,130 / 3,762 |
| 7 | Why 林舟 turns her face (Memory) | a text beside `finish` | 2 | 11.6 s | 19,974 / 455 |
| 8 | Write the water with more fog (Memory) | `finish` with no text, after one suggestion | 4 | 27.6 s | 44,621 / 1,163 |
| 9 | Which Chapter to change, in the Conversation of request 2 | a text with no call | 1 | 17.2 s | 16,574 / 685 |

## The last text of each Run

The judgment is by hand. Six Runs have a last text, and each one is the complete answer.

| # | First characters | Judgment | Starts with a sentence about the work |
| --- | --- | --- | --- |
| 2 | # 核对结果：青铜灯与沉船（第 1–4 章） | answer | no |
| 4 | 秦海山把钥匙交给了**周岚**——他一手带出来的大副。 | answer | no |
| 5 | “克制”就是情绪不写满、意思不说透 | answer | no |
| 6 | 查到了。民国时长江（尤其川江）木船基本不夜航 | answer | yes, only 查到了。 |
| 7 | 答案在林舟的人物设定里：她小时候左耳进过水 | answer | no |
| 9 | 最省事的是改**第 1 章**，只动林舟那句回答： | answer | no |

- No Work Note of a Run is a second answer. The longest two, of 88 and 75 characters, are beside `propose_edit`, and these Runs have no answer text.
- In #2752, requests 2 and 6 had a text beside `finish` and then an answer in the argument. Here, each of the two has one answer.

## `finish` with no text

Three calls have no text (Runs 1, 3, and 8). Each comes after an accepted card or suggestion, so each one counted. StoryOS refused no `finish` call, so no additional request came from this rule.

| # | After | Time of the request with `finish` |
| --- | --- | --- |
| 1 | `propose_replacement` | 2.2 s |
| 3 | `propose_edit` | 2.1 s |
| 8 | `propose_edit` | 2.3 s |

In #2752, Runs 1 and 3 also had a separate request with only `finish`.

**Finding:** the instructions ask for one or two sentences after an accepted `propose_edit` call. The model wrote none, in 2 of 2 Runs. In #2752, request 3 had such a sentence in the argument `answer`. Two Runs give no rate.

**Decision of the coordinator, 2027-01-01:** the words stay, and there is no second run. The page still shows the result line, each changed place, and the `explanation` of each change, outside the folded work.

**Correction from the finding:** for a request that sends the earlier turns, such a turn said "StoryOS received no answer from you for this turn." After the run, the turn has the `summary` of its last accepted suggestion or research result. This changes only the content of a section that the mapping `v29` has, and no payload of this run has that section. So the run stays valid.

## Used Memory Entries

| # | Entry | Stored use |
| --- | --- | --- |
| 7 | 林舟 | sentence 2: 她左耳小时候进过水，听力不好，别人说话时她总侧过右脸。 |
| 8 | 写景的习惯 | the entry with no sentence, because the model gave its three sentences as one (ADR 0131) |

Three Runs ended with a text and no call, so they gave no `used_memory` list (ADR 0111). For requests 1 to 6 it was 2 Runs here and 1 Run in #2752. None of the three read a Memory Entry, so no mark was lost.

## The next request of a Conversation

Request 9 has the prior response reference, and its new input has the answer of request 2 zero times. Its answer is about the first point of that answer, so the model had it. The store tests have the other way, with the earlier turns in the request.

## Comparison with #2752

Requests 1 to 6 are the same as in the [run of #2752](work-note-beside-calls-live-2027-01-01.md): 19 requests and 375 s here, and 18 requests and 277 s there. The words of this change are not the only difference: the mapping `v28` ([#2755](https://github.com/FrankQDWang/StoryOS/issues/2755)) came between the two runs. So the numbers give no single cause. Request 1 has 80 s of the difference, and one request of 111.9 s wrote its replacement card.

## Other facts

- **Refused call:** the first `submit_research` call of request 6 was not JSON (`malformed_arguments`), as in #2752. The next response made a correct call. It cost one request of 19.7 s.
- **Exa:** the log has the known warning `mcp input schema change` of `web_fetch_exa` ([ADR 0141](../adr/0141-quarantine-a-research-registration-only-when-storyos-cannot-call-its-tools.md)). No request called that Tool.

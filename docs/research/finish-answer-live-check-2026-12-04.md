# Live check of the end of a Run at the finish call (2026-12-04)

This record is the live check of criteria 16, 17, and 18 of [End a Run at the Response With the Finish Call and Take the Final Answer From That Response](https://github.com/FrankQDWang/StoryOS/issues/2067), for [ADR 0111](../adr/0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md).

Raw evidence of the three runs is on the tag `evidence/finish-answer-live-check-3-2026-12-04`, in `docs/research/finish-answer-live-check-2026-12-04/evidence/`. The earlier tag `evidence/finish-answer-live-check-2-2026-12-04` holds the first two runs, and the tag `evidence/finish-answer-live-check-2026-12-04` holds only the first run. The tag holds the plans, the request guard, the scripts, and for each part the Server log, the Worker log, the script log, the wire payloads, the Model Attempts, the ToolCalls, the stored Runs, the guard log, and the measures. It holds no database dump, no Project Export Archive, and no key.

The check has three runs. The first run used the release package of `6362516f`. Review round 1 then changed the text that the model reads (the description of `finish` and the instruction of the last RunStep) and the Host rule for a cut response, so the coordinator decided a second run with the release package of `ba7e920c`. Review round 2 then changed the Host rule at the response with the `finish` call, so the coordinator decided a third run with the release package of `520eeb6b`, the head of the product code that merges. The three runs used 37 model requests of the limit of 40: 13 in the first run, 11 in the second run, and 13 in the third run.

## Results

Items that wait: 2.

1. The author decides the waiver of criterion 18 for the third run. Criterion 18 is met in the second run (2 of 2) and not met in the third run (0 of 2). The cause has the owner issue [After a Proposal Opens, the Model Can Read the Removed Target Block as a Failure](https://github.com/FrankQDWang/StoryOS/issues/2070).
2. The coordinator decides [The Final Answer of a Run Can Refer to a Text That the Author Does Not See](https://github.com/FrankQDWang/StoryOS/issues/1832) (criterion 16): in the three runs, 0 of 18 responses with a `finish` call had a text beside the call.

Change Runs with a short answer that does not repeat the candidate text (criterion 18):

| Source | Met |
| --- | --- |
| Probe, before the instruction of criterion 18 (forms A and B) | 0 of 12 |
| First run (`6362516f`) | 2 of 2 |
| Second run (`ba7e920c`) | 2 of 2 |
| Third run (`520eeb6b`) | 0 of 2 |

## Third run (the release package of `520eeb6b`)

The third run was necessary because review round 2 changed the Host rule at the response with the `finish` call (a cut response, and a complete response with an incomplete item and no call) after the second run. The plan was posted on the ticket before the first request ([plan comment](https://github.com/FrankQDWang/StoryOS/issues/2067#issuecomment-7409466024)).

- Product: the release package of `make release-package` on the clean head `520eeb6b1681fa747ffa85c920415a4cee864456` of [pull request #2068](https://github.com/FrankQDWang/StoryOS/pull/2068) (tree `641587f52aeb556b34e33bce251806dba6630508`), with the Registration, the mapping, the effort, the topology, the sample, the messages, the scripts, and the request guard of the second run. After this head, only the commit of this record follows, and it changes only documents.
- Part 1 (11:01 to 11:05 UTC): Q1, Q2, D, and C in one Conversation, with a guard cap of 10 model requests. Part 2 (11:06 to 11:09 UTC): Run S alone in a new Conversation of a new disposable database, with a guard cap of 6 model requests.
- A rehearsal of part 1 on `host_fake` passed before the first live request.

| Item | Planned | Stop at | Actual |
| --- | --- | --- | --- |
| Runs of the author | 5 | 5 in one database | 5, each `completed` |
| Subruns | 1 | 1 | 1, `completed` |
| Model requests | about 11 | 10 (part 1), 6 (part 2) | 13 (part 1 9, part 2 4) |
| Reported input tokens | not planned | a request above 60,000 | 357,178 in all; the largest request 55,011 |
| Reported output tokens | not planned | none | 5,391 in all |
| Other AgentRun kinds, Exa exchanges, embedding requests | 0 | 1 | 0 |
| Refusals of the request guard | 0 | 1 | 0 |

### Each Run completes at its finish call (criterion 17)

Each Run and the Subrun completed at the response with a `finish` call that counted. No Run sent a request after it. Each request had `tool_choice: "required"`. The answer was complete in each Run.

| Run | Requests | Calls of each request | Answer | Text beside `finish` | First result | Settled | First result to settled |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q1 | 2 | `read_chapter`; `finish` | 3 sentences, complete | none | 11.2 s | 11.2 s | 0 s |
| Q2 | 1 | `finish` | 1 sentence, complete | none | 5.8 s | 5.8 s | 0 s |
| D | 3 | `propose_edit`; `propose_edit` (refused); `finish` | 249 characters, complete | none | 34.5 s (Proposal) | 73.6 s | 39.1 s |
| C | 3 | `propose_edit`; no call (a text); `finish` | 181 characters, complete | none | 13.2 s (Proposal) | 32.6 s | 19.4 s |
| S (part 2) | 2 | `start_subrun`; `finish` | the place list of the Subrun, complete | none | 38.6 s | 38.6 s | 0 s |
| Subrun of S | 2 | `read_chapter`; `finish` | the Subrun Result: the place list with the source of each place, complete | none | not measured | not measured | not measured |

The times are from the send of `createAgentRun`. The Run Preview showed the answer before the settlement: Q1 at 10.0 s, Q2 at 5.3 s, and S at 32.2 s.

The first request of Q2, D, and C named the response with the `finish` call of the Run before it. It sent the new author message, and then one `function_call_output` with the output `""` for that `finish` call. The route accepted each of the 3 requests (`wire/M3.json`, `M4.json`, and `M7.json` of `run-3/`).

### The answer after a suggestion (criterion 18)

Criterion 18 is not met in this run: 0 of 2. The answers of D and C repeat a candidate text.

- D (continuation): the first request opened a Proposal on block `…eb`, and the tool result said that StoryOS opened the Proposal. In the second request, the model called `propose_edit` again on block `…ea`, the last block of the chapter. The Host refused this call (`after_proposal`), because the Run already had an open Proposal. The `finish` answer (249 characters) says that a Proposal waits, and then it gives the three new paragraphs of the refused candidate in full.
- C (rewrite): the first request opened the Proposal, and the tool result said that StoryOS opened the Proposal. The next request removed the block from the target list of the input. The model read this as a failure (its reasoning: "target block 5c has been removed from the target list"). It wrote a text with no call, and the Host sent the reminder of `main` for a response with no call. The `finish` answer (181 characters) repeats the full candidate (78 characters) and says "所以我无法直接把改写提交成建议". This sentence is false: the Proposal was open.

The tool results and the form of the request after the Proposal (`wire/M5.json` and `M8.json` of `run-3/`) are the same as in the second run (`wire/M5.json` and `M7.json` of `run-2/`). The sentence of the removed target is in `main` (`wire.rs`). Thus the cause is not in pull request #2068. Its owner issue is [After a Proposal Opens, the Model Can Read the Removed Target Block as a Failure](https://github.com/FrankQDWang/StoryOS/issues/2070). The waiver of criterion 18 for this run waits for the author. The 3 requests that are left of the limit of 40 were not used.


## Second run (the release package of `ba7e920c`)

The results of this run are kept as they were. The third run replaces its times.

The plan was posted on the ticket before the first request ([plan comment](https://github.com/FrankQDWang/StoryOS/issues/2067#issuecomment-7408307999)).

- Product: the release package of `make release-package` on the clean head `ba7e920cb3c0731aa5869d21ead5f8012c0ca612` of [pull request #2068](https://github.com/FrankQDWang/StoryOS/pull/2068) (tree `67598c9e7b8687e10a5b1ce3f28d3cbc84848465`), with the Registration, the mapping, the effort, the topology, the sample, the messages, and the request guard of the first run. Review round 2 then changed the Host rule at the response with the `finish` call, so this run does not prove the head that merges.
- Part 1 (10:12 to 10:15 UTC): Q1, Q2, D, and C in one Conversation, with a guard cap of 16 model requests. Part 2 (10:16 to 10:18 UTC): Run S alone in a new Conversation of a new disposable database, with a guard cap of 9 model requests. S runs alone because in the first run, S as the fifth Run of one Conversation went above the stop rule of 60,000 input tokens.
- A rehearsal of part 1 on `host_fake` passed before the first live request.

| Item | Planned | Stop at | Actual |
| --- | --- | --- | --- |
| Runs of the author | 5 | 4 (part 1), 1 (part 2) | 5, each `completed` |
| Subruns | 1 | 1 | 1, `completed` |
| Model requests | 7 to 12 | 16 (part 1), 9 (part 2) | 11 (part 1 7, part 2 4) |
| Reported input tokens | not planned | a request above 60,000 | 260,623 in all; the largest request 54,420 |
| Reported output tokens | not planned | none | 3,847 in all |
| Other AgentRun kinds, Exa exchanges, embedding requests | 0 | 1 | 0 |
| Refusals of the request guard | 0 | 1 | 0 |

### Each Run completes at its finish call (criterion 17)

Each Run and the Subrun completed at the response with a `finish` call that counted. No Run sent a request after it. Each request had `tool_choice: "required"`. The answer was complete in each Run.

| Run | Requests | Calls of each request | Answer | Text beside `finish` | First result | Settled | First result to settled |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q1 | 2 | `read_chapter`; `finish` | 3 sentences, complete | none | 9.3 s | 9.3 s | 0 s |
| Q2 | 1 | `finish` | 1 sentence, complete | none | 5.2 s | 5.2 s | 0 s |
| D | 2 | `propose_edit`; `finish` | 2 sentences, complete | none | 32.7 s (Proposal) | 44.0 s | 11.3 s |
| C | 2 | `propose_edit`; `finish` | 1 sentence, complete | none | 15.8 s (Proposal) | 22.3 s | 6.5 s |
| S (part 2) | 2 | `start_subrun`; `finish` | the place list of the Subrun, complete | none | 36.0 s | 36.0 s | 0 s |
| Subrun of S | 2 | `read_chapter`; `finish` | the Subrun Result: the place list with the context of each place, complete | none | not measured | not measured | not measured |

The times are from the send of `createAgentRun`. The Run Preview showed the answer before the settlement: Q1 at 7.8 s, Q2 at 4.5 s, and S at 32.2 s.

The first request of Q2, D, and C named the response with the `finish` call of the Run before it. It sent the new author message, and then one `function_call_output` with the output `""` for that `finish` call. The route accepted each of the 3 requests (`wire/M3.json`, `M4.json`, and `M6.json` of `run-2/`).

### The answer after a suggestion (criterion 18)

The answers of D and C are short, and they do not repeat the candidate text:

- D (continuation, 139 characters): "已在结尾段后续上三段（每段均不超过100字）作为待审建议：先以深夜楼上一声异响收住当下情绪，再写她重看二〇〇三年六月那笔账、发现圆圈是后补的墨痕，最后以次日去邮局查二十年前汇款底单、被告知底单已销毁作结，把“初九寄二百”的悬念向前推进一步。请在建议中查看完整文字并决定是否接受。" The longest part of the candidate text that the answer repeats has 9 characters: "二〇〇三年六月那笔", the name of an account entry, not a sentence of the candidate.
- C (rewrite, 73 characters): "已将那一段改写为带白烛、穿堂风、香烟、遗像和孝布的画面（约80字），保留她“听着陌生往事、觉得爷爷像陌生人”的核心感受，建议已提交，待你查看决定。" The longest repeated part has 3 characters: "穿堂风".

The reported output of the response with the `finish` call is 369 tokens for D and 207 tokens for C, with the reasoning of the model. The time from the first result to the settlement is 11.3 s for D and 6.5 s for C. This is the time of the request with the `finish` call after the request with `propose_edit`.

## First run (the release package of `6362516f`)

The results of this run are kept as they were. Its product is older than the reviewed head, so the later runs replace its times.

### Plan

The plan was posted on the ticket before the first request ([plan comment](https://github.com/FrankQDWang/StoryOS/issues/2067#issuecomment-7406990401)).

- Product: the release package of `make release-package` on the clean head `6362516f10cdebcc1c6ddab67efb27f4a1248f7b` of [pull request #2068](https://github.com/FrankQDWang/StoryOS/pull/2068) (tree `7b526a0fa0e79e3949fd70d0e03a0a7072798fd9`). The Registration is `018f0000-0000-7001-8000-00000000fa33` with the mapping `storyos.volcengine-agent-plan.responses.create.v18`, effort `medium`.
- Topology: `storyos-server` with `STORYOS_WORKER=0` and one continuous `storyos-worker`, both from the release package and with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`. No embedding destination and no Exa key. The run read no env file and no key.
- Sample: Chapters 1 to 3 of `fixtures/memory-calibration/`, in one new Project of a new disposable database for each part, written through the public commands.
- Script: `live.ts`, started by `run.sh` after the request guard `request-guard.sql`. The script makes no SQL write.
- A rehearsal on `host_fake` passed before the first live request.

The author messages, all in one Conversation:

- Q1 (Current Chapter 3): "沈知遥在第一章里是怎么到临水街的？请用三句话回答。"
- Q2 (Current Chapter 3): "请把你刚才的回答缩成一句话。"
- D (Current Chapter 3): "请接着本章结尾往下续写三段，每段不超过100字，作为修改建议。"
- C (Current Chapter 2): "请改写本章里以“知遥站在灵堂一侧”开头的那一段，让它更有画面感，不超过120字。"
- S (Current Chapter 1): "请交给一个子任务：通读第一章，然后列出这一章里出现的地名。"

#### The stop and the second part

The first part (09:12 to 09:15 UTC) stopped at a stop rule of the plan, not at an error of the product. The first request of Run S, the fifth Run of the Conversation, reported 62,360 input tokens. The plan stops above 60,000. The script stopped the Worker while the first request of the Subrun was out, so that request has the dispatch state `uncertain`.

The second part (09:17 to 09:19 UTC) ran Run S alone in a new Conversation of a new Project in a new disposable database, with the same script, message, and request guard, and with a guard cap of 30 model requests ([comment](https://github.com/FrankQDWang/StoryOS/issues/2067#issuecomment-7407082083)). The comment counted 10 requests for the first part. The correct count is 9: 8 settled and 1 uncertain.

| Item | Planned | Stop at | Actual |
| --- | --- | --- | --- |
| Runs of the author | 5 | 5 in one database | first part 5 (4 `completed`, S stopped), second part 1 (`completed`) |
| Subruns | 1 | 1 in one database | first part 1 (stopped), second part 1 (`completed`) |
| Model requests | 8 to 20 | 40 for the ticket | 13 (first part 9, second part 4) |
| Reported input tokens | not planned | a request above 60,000 | 322,445 in all; the largest request 62,360 (the stop) |
| Reported output tokens | not planned | none | 3,616 in all |
| Other AgentRun kinds, Exa exchanges, embedding requests | 0 | 1 | 0 |
| Refusals of the request guard | 0 | 1 | 0 |

### Results of the first run

In this run, 0 of 6 responses with a `finish` call had a text beside the call.

#### Each Run completes at its finish call (criterion 17)

Each Run and the Subrun completed at the response with a `finish` call that counted. No Run sent a request after it. Each request had `tool_choice: "required"`. The answer was complete in each Run.

| Run | Requests | Calls of each request | Answer | Text beside `finish` | First result | Settled | First result to settled |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q1 | 2 | `read_chapter`; `finish` | 3 sentences, complete | none | 9.1 s | 9.1 s | 0 s |
| Q2 | 1 | `finish` | 1 sentence, complete | none | 4.3 s | 4.3 s | 0 s |
| D | 2 | `propose_edit`; `finish` | 2 sentences, complete | none | 18.9 s (Proposal) | 38.2 s | 19.3 s |
| C | 2 | `propose_edit`; `finish` | 1 sentence, complete | none | 11.8 s (Proposal) | 15.9 s | 4.1 s |
| S (second part) | 2 | `start_subrun`; `finish` | the place list of the Subrun, complete | none | 32.6 s | 32.6 s | 0 s |
| Subrun of S | 2 | `read_chapter`; `finish` | the Subrun Result: the place list with the source of each place, complete | none | not measured | not measured | not measured |

The times are from the send of `createAgentRun`. The first result of Q1, Q2, and S is the answer, and it came with the settlement. The first result of D and C is the Proposal. The Run Preview showed the answer before the settlement: Q1 at 7.8 s, Q2 at 4.1 s, and S at 28.2 s.

Compared with the probe of the same morning, Q1 and Q2 used fewer requests (baseline 4 and 2, now 2 and 1) and settled sooner (baseline 13.9 s and 10.2 s, now 9.1 s and 4.3 s). D and C had a larger input in this check, because they were the third and the fourth Run of one Conversation (39,762 and 54,319 input tokens in the last request). One Run of each kind is too few to compare their times with the probe.

#### The next Run names the response with the finish call

The first request of Q2, D, C, and of Run S of the first part named the response with the `finish` call of the Run before it (`previous_response_id`). It sent the new author message, and then one `function_call_output` with the output `""` for that `finish` call. The route accepted each of the 4 requests (`wire/M3.json`, `M4.json`, `M6.json`, and `M8.json` of `run/`).

#### The answer after a suggestion (criterion 18)

The answers of D and C are short, and they do not repeat the candidate text:

- D (continuation): "已在第三章最后一段后续写三段：先以夜深人静收束情绪，再用“小圆圈墨色更深”埋下新疑点，最后让知遥向周晚晴打听邮局旧人，把“初九寄二百”的悬念推进到查证行动。请在提案中查看、接受或修改。" The longest part of the candidate text that the answer repeats has 3 characters.
- C (rewrite): "已改写“知遥站在灵堂一侧”这一段，加入线香烟雾、门外人声和手中孝布等可见细节，同时保留她觉得爷爷陌生的核心感受，字数在120字以内。" The longest repeated part has 8 characters: "知遥站在灵堂一侧", the words of the author message that name the paragraph.

In the probe, the answer of form B after a suggestion often repeated the candidate text (682 output tokens in one response). The reported output of the response with the `finish` call is now 567 tokens for D and 79 tokens for C. The output of D includes the reasoning of the model.

The time from the first result to the settlement is 19.3 s for D and 4.1 s for C. This is the time of the request with the `finish` call after the request with `propose_edit`.

## Evidence

- `request-guard.sql`, `run.sh`, `live.ts`: the request guard and the scripts. The second run added the mode `STORYOS_LIVE_ONLY=QDC` to `live.ts`, which stops after Run C.
- First run: `plan.md`; `run/` (the first part), `run-s/` (the second part), and `rehearsal/` (the rehearsal on `host_fake`).
- Second run: `plan-2.md`; `run-2/` (part 1), `run-2s/` (part 2), and `rehearsal-2/` (the rehearsal of part 1 on `host_fake`).
- Third run: `plan-3.md`; `run-3/` (part 1), `run-3s/` (part 2), and `rehearsal-3/` (the rehearsal of part 1 on `host_fake`).
- Each folder has `loader.log` (the script log), `server.log`, `worker.log`, `wire/M<n>.json` (the wire payloads in the order of the Model Attempts), `model-attempts.json`, `tool-calls.json`, `runs.json`, `guard-log.json`, and `measures.json`.

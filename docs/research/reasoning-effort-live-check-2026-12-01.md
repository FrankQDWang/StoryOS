# Live check of the Reasoning Effort on the Agent Plan route (2026-12-01)

This record is the live check of [ME-06: Run the Live Check of the Reasoning Effort on the Agent Plan Route](https://github.com/FrankQDWang/StoryOS/issues/2035) and of [ADR 0110](../adr/0110-let-the-author-choose-the-reasoning-effort-of-the-model-in-the-composer-and-give-the-composer-a-new-layout.md) section 6.

Raw evidence is on the tag `evidence/me-06-reasoning-effort-live-2026-12-01` at the commit `5fd2f689a32e988c0a3b93b41ccafd122b8ffe0e`, in `docs/research/reasoning-effort-live-check-2026-12-01/evidence/`. The tag holds the plan, the request guard, the scripts, and for each scenario the Server log, the Worker log, the wire payloads, the ToolCalls, the stored Runs, and the measures. It holds no database dump and no Project Export Archive.

## Plan

The plan was posted on the ticket before the first request ([plan comment](https://github.com/FrankQDWang/StoryOS/issues/2035#issuecomment-7315281479)).

- Product: the release package of `make release-package` on the clean commit `d586863946f16537af8f31519db4aa8f22aaeaea` of the integration branch `model-effort` (tree `13acee51387ebd77e4fd1701a3b91164f2dd2346`). It has ME-01 (#2029) and ME-02 (#2031). The Registration is `018f0000-0000-7001-8000-00000000fa31` with the mapping `v17`.
- Topology: `storyos-server` with `STORYOS_WORKER=0` and one continuous `storyos-worker`, both from the release package and with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`. No embedding destination and no Exa key. The run read no env file and no key.
- Sample: Chapters 1 to 3 of `fixtures/memory-calibration/`, in one new Project of a new disposable database for each scenario, written through the public commands.
- Script: `live.ts`, started by `run.sh` after the request guard `request-guard.sql`. The only SQL write of the script is a statement that makes one row of the Memory work schedule due now. The run sent one such statement, for the Chapter capture (`run/mixed/due.sql`).
- Two rehearsals on `host_fake` passed before the first live request (the scenarios `medium` and `mixed`).
- The five scenarios ran one after the other, from 15:04 to 15:20 UTC.

The author messages:

- Rewrite (the scenarios `minimal`, `low`, `medium`, and `high`; Current Chapter 2): "请改写本章里以“知遥站在灵堂一侧”开头的那一段，让它更有画面感，不超过120字。" This is Run C of the [trial of 2026-12-01](https://github.com/FrankQDWang/StoryOS/tree/evidence/thinking-effort-trial-2026-12-01/docs/research/thinking-effort-trial-2026-12-01/evidence).
- Conversation 1 (`medium`; Current Chapter 3; new Conversation): "沈知遥在第一章里是怎么到临水街的？请用三句话回答。"
- Conversation 2 (`minimal`; the same Conversation): "请把你刚才的回答缩成一句话。"
- Conversation 3 (`high`; the same Conversation): "在你的回答里，她到临水街的那天是什么天气？只用一句话回答。"
- Subrun (no value in the request; Current Chapter 1; new Conversation): "请交给一个子任务：从第一章到第三章逐章通读，每一步只读一章，然后列出每一章里出现的地名。"

| Item | Planned | Stop at | Actual |
| --- | --- | --- | --- |
| AgentRuns of the author | 8 | 4 in one database | 8, each `completed` |
| Subruns | 1 | 2 in one database | 1, `completed` |
| Background Runs | 3 | capture 4, consolidation pass 2, intent pass 3 | 3: one capture, one consolidation pass, one intent pass, each `completed` |
| Model requests | 35 to 55 | 70 in one database | 32 |
| Reported input tokens | at most 1,500,000 | a request above 60,000 | 483,818 in all; the largest request 31,952 |
| Reported output tokens | not planned | none | 14,556 in all |
| Exa exchanges, embedding requests | 0 | 1 | 0 |
| Refusals of the request guard | 0 | 1 | 0 |

The run had fewer requests than the plan, because the Subrun of three Chapters needed 5 requests and each background Run needed 1.

## Results

### The four values with one request

One Run of the author for each value. The times are from the send of the command to the first Run preview, to the first result (the suggestion card), and to the settlement.

| Value | First preview | First result | Settlement | Requests | Output tokens | ToolCalls |
| --- | --- | --- | --- | --- | --- | --- |
| `minimal` | 6.7 s | 9.8 s | 17.2 s | 4 | 401 | `load_skill`, `propose_edit`, `finish` |
| `low` | 11.2 s | 13.2 s | 21.6 s | 3 | 679 | `propose_edit`, `finish` |
| `medium` | 16.9 s | 18.9 s | 24.2 s | 3 | 796 | `propose_edit`, `finish` |
| `high` | 42.8 s | 44.9 s | 59.1 s | 3 | 2,713 | `propose_edit`, `finish` |

The same request in the trial of 2026-12-01: no field (the default `high` of the model) 50.9 s to the first result and 65.8 s to the settlement; `low` 16.8 s and 26.3 s; `minimal` 8.3 s and 16.8 s.

Each of the 13 requests of these four Runs has `"reasoning": {"effort": "<value>"}` with the value of its Run in the wire payload, also the closing request with `tool_choice: "none"`. The stored AgentRun has the same value.

### Three values in one Project Conversation

| Run | Value | First preview | First result | Settlement | Requests | Output tokens | Continues the prior response |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Conversation 1 | `medium` | 13.9 s | 14.9 s | 14.9 s | 4 | 395 | no (first Run) |
| Conversation 2 | `minimal` | none seen | 6.6 s | 6.6 s | 2 | 63 | yes, from the Run with `medium` |
| Conversation 3 | `high` | none seen | 9.4 s | 9.4 s | 2 | 96 | yes, from the Run with `minimal` |

The result of each of these Runs is its final answer. The script reads the Run each second, and the first read with the result is also the first read with the status `completed`. So the first result and the settlement have the same time.

The first request of Conversation 2 and of Conversation 3 has `previous_response_id` and the new value. The route accepted each one. Each answer agrees with the earlier answer of the Conversation.

### A response with text and no function call

The second request of Conversation 1 (`medium`, `tool_choice: "required"`, after a settled `read_chapter`) got a response with text and no function call (144 output tokens, no Agent Decision). The input of the third request is the Host sentence of ADR 0110 section 5 and nothing else:

> Your last response had no function call, and the author does not see its text: call a Tool, or call finish and then write the final answer.

The model then called `finish`, and the Run settled `completed` with its final answer. Before ME-01, this sequence made the next request empty, and the Run ended `refused` (#2029). This is 1 of the 32 requests of the run.

### The default value and a Subrun

The request of the Subrun Run has no `reasoning_effort`. Admission recorded `medium`. The model called `start_subrun` in its first request. The Subrun got `medium` from its parent.

| Run | Value | Requests | Output tokens | Times from the send of the command of the parent |
| --- | --- | --- | --- | --- |
| Parent Run of the author | `medium` (default) | 3 | 1,167 | first preview 98.4 s; first result 109.1 s; settlement 109.1 s (the same read) |
| Subrun | `medium` (from the parent) | 5 | 4,450 | AgentRun made at 12.0 s; first read with the state `working` at 12.6 s; first result (the Subrun Result) and settlement at 93.2 s, the first read with the state `completed` |

The first result of the Subrun is its Subrun Result, the final answer of the Subrun. The state `completed` means that the Subrun has this final answer (ADR 0103), and the author can read it. So the Subrun Result was available at the first read with the state `completed`: 93.2 s after the send of the command of the parent, and about 81 s after the AgentRun of the Subrun was made. The first result and the settlement of the Subrun are the same read. The time of its AgentRun is from the log of the request guard, and the other times are from the reads of the script each second.

The Subrun read the three Chapters with one `read_chapter` call in each of three requests and then called `finish`. Its last two requests have 1,867 and 1,626 output tokens.

### One background Run of each kind

Each background Run has the default `medium` of its Registration, and its one request has the field.

| Kind | Value | Requests | Output tokens | ToolCall | Outcome | AgentRun made (UTC) | Outcome first read (UTC) | Interval |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Memory capture (Chapter 1) | `medium` | 1 | 1,416 | `record_memory_observations` | `observations_recorded` | 15:18:36.3 | 15:19:12.8 | 36.5 s |
| Memory consolidation | `medium` | 1 | 1,819 | `apply_memory_operations` | `applied` | 15:19:11.0 | 15:19:49.3 | 38.3 s |
| Intent pass | `medium` | 1 | 561 | `record_character_intent` | `recorded` | 15:19:47.8 | 15:20:04.8 | 17.0 s |

A background Run gives no result to the author, so it has no first result. The table gives two events for each Run: the insert of its AgentRun (the log of the request guard), and the first read of the script that found its outcome. The script reads each 5 s, and it started the wait for a pass only after it found the outcome of the step before it. So each interval is an upper limit of the time of the Run, and it is at most 5 s too long. The statement of `due.sql` made the capture due at 15:18:36.3. The AgentRun of the consolidation pass was made 34.7 s after the AgentRun of the capture, and the AgentRun of the intent pass 36.8 s after the AgentRun of the consolidation pass; the rules of the Worker start each one after the settlement of the step before it.

## Findings

1. **The route accepted each `reasoning.effort` that the run sent.** Each of the 32 requests has the expected field, and the route refused none. Runs of the author sent each of the four values, in the requests with `tool_choice: "required"` and in the closing requests. The Subrun, the capture, the consolidation pass, and the intent pass sent `medium` only; the run did not send another value in those kinds of Run.
2. **A Run can have another value than the earlier Run of its Conversation.** The route accepted a request that continues from a prior response with a different value, in the two directions (`medium` to `minimal`, `minimal` to `high`). ADR 0110 section 1 needs no amendment.
3. **`medium` gives the suggestion card of the rewrite after 18.9 s and ends after 24.2 s.** `high` needs 44.9 s and 59.1 s for the same request, and `minimal` 9.8 s and 17.2 s. The output tokens are 796, 2,713, and 401. This is one Run for each value, so the numbers show the order of the values and not a mean.
4. **The Host sentence of ADR 0110 section 5 works on the real route.** A response with text and no function call occurred at `medium`, the next request had the Host sentence, and the Run completed. The response with text and no function call is thus not only an effect of `low`.
5. **The background Runs give valid results at `medium`.** The capture recorded observations, the consolidation pass applied its operations, and the intent pass recorded an intent. This check makes no statement on the quality of the Memory entries; ADR 0110 section 6 requires no new calibration.
6. **With `minimal`, the model called `load_skill` first**, which added one request. The other three values called `propose_edit` in the first request. One Run does not show if this is a rule.

## Limits

- One Run for each case. The run does not measure the spread of the times.
- **No count of reasoning tokens.** The first text of ADR 0110 section 6 and of #2035 required the reported reasoning tokens. The release package cannot give them: the usage of a Model Attempt has the input tokens and the output tokens only, and the check used the release package with no change. So the tables give the reported output tokens, which include the reasoning tokens, and this pull request amends ADR 0110 section 6. The trial of 2026-12-01 used a changed build that wrote the reported usage to the log: there the route reported `output_tokens_details.reasoning_tokens`.
- The check did not compare the quality of the texts. The author judged on 2026-12-01 that the quality depends on the model and the prompt more than on the value.
- The Conversation capture did not run: the script stopped the Worker before the quiet time of 30 minutes ended.

# Live run of the Chapter numbers (#2767), 2027-01-01

One round of three Runs on `volcengine_agent_plan`, with the release package of `240b42722809b2df39684921cc99a1b37fe9523d`. The book has a 楔子 and the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`, so 第2章 is the third Chapter of the list.

| Run | Requests | Input tokens | Output tokens | Chapters read | Result |
| --- | --- | --- | --- | --- | --- |
| `chapter_two` | 2 | 17,521 | 204 | 2 | The answer is about 雨夜来客 |
| `prologue` | 3 | 28,507 | 944 | 2, 1 | The answer names the 楔子 by its title |
| `all_places` | 4 | 58,101 | 2,355 | 2, 6, 1, 3, 4, 5, 7 | 楔子和第1、2、3、4、5、7章 |

In all: 9 model requests, 104,129 input tokens, 3,503 output tokens, and no refusal of the guard. Each Run is `completed`. No answer and no Work Note has a number below 0.

**Different from the plan**

- No read used the address -1. The 楔子 was the open Chapter, so each request had its text. Two searches returned it with the address -1, and the answer named it 楔子. Only the store tests and the rehearsal prove a read at -1.
- The largest request had 21,640 input tokens, and the plan expected at most 12,000. It is after seven reads of a Chapter.

- `live-1/`: the wire payloads (`wire/`), the ToolCalls, the answers (`record.json`), the guard, and the logs of the Server and the Worker.
- `live.ts`, `run.sh`, `request-guard.sql`, `scan.sh`, `plan.md`: the scripts and the plan. `STORYOS_LIVE_REHEARSAL=1` with `host_fake` rehearses the run.

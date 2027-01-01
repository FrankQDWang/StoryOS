# Live Run of the Kept Text (2027-01-01)

This report gives the result of the one live run of [#2770](https://github.com/FrankQDWang/StoryOS/issues/2770): 停止 keeps the half text of an answer, and the next request gives it to the model as not complete ([ADR 0177](../adr/0177-keep-each-text-for-the-author-at-its-place.md)). The raw evidence is on the Git tag `evidence/kept-text-2027-01-01`: the plan, the scripts and the request guard, each wire payload, the Model Attempts, the ToolCalls, the Runs, and the logs.

**The run passed.** The model quoted the half sentence at which its first answer stopped, and then it completed the analysis.

- **Product:** the release package of `527d09db40f0553f4b1780ed65e4c748b56191d6`, on `volcengine_agent_plan`, with the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`.
- **Requests:** 3 model requests of 2 Runs (cap 8). The two complete requests have 18,775 reported input tokens and 769 output tokens. No cap and no stop took effect.

| Author | Requests | Time | Result |
| --- | --- | --- | --- |
| 请写一篇八百字左右的分析，讲第1章的节奏：先说开头，再说中段，最后说结尾。 Then 停止 at 155 characters | 2 | 15.5 s | The Run is `cancelled`. The Run read and the Conversation read have the 155 characters as one Kept Text |
| 刚才那篇分析，你写到哪里停下的？先引用你写出来的最后一句，再用两三句话把后面没写完的补上。 | 1 | 11.0 s | The quotation is equal to the last half sentence of the Kept Text, and the rest of the analysis follows |

## Different from the plan

- **One refused `finish`.** The first request gave only a `finish` call with no text. StoryOS refused it, as before this change, and the second request wrote the analysis.
- **Place of the half text.** It stands in the text of the earlier turns below `Assistant:`, and the sentence "The author stopped the work on this turn before your answer was complete." follows it. It is not an input item of its own.

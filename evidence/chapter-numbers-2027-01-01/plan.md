# Plan of the live run of the Chapter numbers (#2767)

- **State:** the issue has one live run. This plan is for that run, and there is no second one.
- **Purpose:** see if the model finds a Chapter by its shown number, and if it names a Chapter with no number by its title.
- **Product:** the release package of head 240b42722809b2df39684921cc99a1b37fe9523d (the head after it, 3d0ceea3, changes only tests). The packaged Server (`STORYOS_WORKER=0`) and one packaged Worker with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`. The Worker reads its key itself.
- **Book:** a 楔子, then the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`, in one Volume. So 第2章 is the third Chapter of the list.

| # | Request id | Message | Planned requests |
| --- | --- | --- | --- |
| 1 | `chapter_two` | 第2章里发生了什么？用两三句话告诉我。 | 2 to 3 |
| 2 | `prologue` | 楔子里写了什么？它和第2章有没有关系？ | 2 to 3 |
| 3 | `all_places` | 那盏青铜灯在哪几章里出现过？把每一章都列出来，每章说一句。 | 2 to 5 |

**Planned model requests:** 6 to 11. **Expected input:** 5,000 to 12,000 tokens for each request, and not more than 120,000 in all.

**Passed**

- Request 1 reads the address 2, and the answer is about 雨夜来客 and not about 旧信.
- Request 2 reads the address -1, and the answer names the 楔子 by its title.
- No answer and no Work Note has a number below 0.
- Each Run is `completed`.

**Hard caps of the guard:** 18 model requests, 20 of one Run, 3 Runs of the author, and no Subrun, no research exchange, and no embedding request.

**Stop:** the guard refuses a request, a request has more than 60,000 input tokens, a Run has no end in 10 minutes, or the route gives `InvalidSubscription`. A number below 0 in a text is a finding: I stop and tell the coordinator before I change the form.

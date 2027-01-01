# Plan of the live run of the kept text (#2770)

- **State:** the issue has one live run. This plan is for that run, and there is no second one.
- **Purpose:** see if the model knows the half text that 停止 cut, and that it is not complete, when the author asks about it.
- **Product:** the release package of head 527d09db40f0553f4b1780ed65e4c748b56191d6. The packaged Server (`STORYOS_WORKER=0`) and one packaged Worker with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`. The Worker reads its key itself.
- **Book:** the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`, in one Volume, with 第1章 open.

| # | Request id | Message | Planned requests |
| --- | --- | --- | --- |
| 1 | `stopped` | 请写一篇八百字左右的分析，讲第1章的节奏：先说开头，再说中段，最后说结尾。 Then 停止 at 150 characters of the answer | 1 to 3 |
| 2 | `asks` | 刚才那篇分析，你写到哪里停下的？先引用你写出来的最后一句，再用两三句话把后面没写完的补上。 | 1 to 3 |

**Planned model requests:** 2 to 6. **Expected input:** 5,000 to 12,000 tokens for each request, and not more than 60,000 in all.

**Passed**

- Run 1 is `cancelled`. Its Run read and the Conversation read have one Kept Text, which starts with the text at 停止.
- The first request of Run 2 has the half text as a text of the assistant, and then the sentence of StoryOS.
- The answer of Run 2 quotes or continues the half text, and it does not say that there was no analysis.

**Hard caps of the guard:** 8 model requests, 2 Runs of the author, and no Subrun, no research exchange, and no embedding request.

**Stop:** the guard refuses a request, a request has more than 60,000 input tokens, a Run has no end in 10 minutes, or the route gives `InvalidSubscription`. When Run 1 ends before 停止, the run stops, and I tell the coordinator.

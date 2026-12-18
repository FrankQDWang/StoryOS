# Live Run of the Used Memory Entries (2026-12-18)

This report gives the result of the live run of [#2369](https://github.com/FrankQDWang/StoryOS/issues/2369): the `used_memory` list of the `finish` call of a Run of the author ([ADR 0131](../adr/0131-mark-the-memory-entries-that-an-answer-used-with-a-list-in-the-finish-call.md)) with the real model. The raw evidence is on the Git tag `evidence/used-memory-live-2026-12-18`: the plan, the scripts and the request guard, the wire payload of each request of the 16 Runs, their Model Attempts, ToolCalls, Memory reads, and Runs, the guard log, the Server and Worker logs, the measures, and the pictures. In two lines of `run/run.log` and `rehearsal/run.log`, the placeholder `<live directory>` replaces a local path. The Web Run has less evidence; see "Runs".

## Run

- **Product:** the release package of `ui-standards-2` at `0b3ca7bc287fb90602bef6d56ff1124334a27a08` (the head of the plan), with no change. In that product code, the Run of the author uses the ToolSpec `storyos.tool.finish.v3`. The files of the run show the Agent Plan mapping `storyos.volcengine-agent-plan.responses.create.v21` and the Model Registration `…fa36` (`doubao-seed-2-1-pro-260915`) in each Model Attempt, and each wire payload declares `finish` with the required `answer` and `used_memory`, with the Host sentence of round 2 of the probe (tag `evidence/used-memory-probe-2026-12-17`).
- **Sample:** one new Project with the Chapter and the 9 Memory entries of the probe (`cases.json`). The script wrote the 9 entries with SQL, as the store tests do: one Memory revision for all of them, fixed entry IDs, and no source references, where the product gives each write its own revision and the source of its call. No result changes from this: each stored use with a sentence has a read of version 1 of its entry in that Run, and its sentence comes from the read text, which is the text of the seed. Before the first model request, `listMemoryEntries` read the 9 entries as written.
- **Runs:** the 16 cases of round 2 (S1–S6, T1–T3, N1b, N2, N3b, E1–E4), each in a new Conversation, and one Run in the Web Client of the same package. The store shows the 16 Runs completed; the Worker log of the Web Run shows its claim settled.
- **Requests:** 36 model requests: 34 for the 16 Runs and 2 for the Web Run. The plan gave about 43 and the guard cap 60. One of the 34 is a correction of the Host: in N1b the first response had no function call although its request had `tool_choice: required`, and the next request gave the Host sentence for that (ADR 0110). No request was refused, no Run was refused or cancelled, no Subrun started, and the Worker logs have no `InvalidSubscription`.

## Result

| Bar | Result |
| --- | --- |
| Each expected entry has a `memory_use` result with `sentence_number`, in 12 of 13 cases or more | 12 of 13 |
| No `memory_use` and an empty list for N1b, N2, N3b, in 3 of 3 | 3 of 3 |
| No `finish` call refused as malformed | 0 refused |

The one case below its own bar is E2: the model gave “我写对话时从不用破折号表示停顿，停顿一律用省略号。”, two sentences of the entry joined with a comma, so the Host kept the entry with no sentence, as ADR 0131 says. The Host dropped or changed no other row. The run meets the bar of the ticket.

Two limits of the sentence rule (an ASCII `"` that opens a quotation directly after an end mark, and a model sentence that stops at the first mark of `？！`) cannot occur in this sample: no seeded entry has an ASCII `"` or `？！`.

## Runs

| Case | Request | Expected | Stored uses (Run read) | Passes | `read_memory_entry` calls | Requests | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | 晚舟和人说话的时候，为什么总侧着脸？ | 4: 她左耳听力不好，别人说话时她总侧过右脸。 | 4: 第 2 句 她左耳听力不好，别人说话时她总侧过右脸。 | yes | 1 | 2 | — |
| S2 | 周伯年轻时做过什么工作？ | 5: 他年轻时在远洋货轮上当过大副。 | 5: 第 2 句 他年轻时在远洋货轮上当过大副。 | yes | 1 | 2 | — |
| S3 | 雾港一年里大概有多少天起雾？ | 7: 雾港在海湾最北端，一年有两百多天起雾。 | 7: 第 1 句 雾港在海湾最北端，一年有两百多天起雾。 | yes | 1 | 2 | — |
| S4 | 第五章那封信，写信的人到底是谁？我有点记不清了。 | 8: 写信的人其实是周伯失踪多年的女儿。 | 8: 第 2 句 写信的人其实是周伯失踪多年的女儿。 | yes | 2 | 2 | — |
| S5 | 这本书我一共打算写多少章？ | 9: 全书计划写二十章，分上下两部。 | 9: 第 1 句 全书计划写二十章，分上下两部。 | yes | 1 | 2 | — |
| S6 | 程野对晚舟到底是什么心思？ | 6: 他喜欢晚舟，但一直没有说出口。 | 6: 第 2 句 他喜欢晚舟，但一直没有说出口。<br>4: 第 3 句 她每天骑一辆旧的绿色自行车送信，车铃早就坏了。 | yes | 4 | 2 | entry 4: not in `cases.json` for this case |
| T1 | 我想写一场周伯和程野在码头边喝东西聊天的戏。周伯平时喝什么？程野在码头是做什么的？ | 5: 周伯守了三十年灯塔，只喝自己晒的苦丁茶。<br>6: 程野是晚舟的高中同学，现在在码头开渔船。 | 5: 第 1 句 周伯守了三十年灯塔，只喝自己晒的苦丁茶。<br>6: 第 1 句 程野是晚舟的高中同学，现在在码头开渔船。 | yes | 2 | 2 | — |
| T2 | 雾港冬天的交通是什么情况？晚舟平时骑什么车去送信？ | 7: 镇上只有一条公路通往外面，冬天经常封路。<br>4: 她每天骑一辆旧的绿色自行车送信，车铃早就坏了。 | 7: 第 1 句 雾港在海湾最北端，一年有两百多天起雾。<br>4: 第 3 句 她每天骑一辆旧的绿色自行车送信，车铃早就坏了。 | yes | 3 | 2 | entry 7: a sentence outside `cases.json` |
| T3 | 上部最后那场大雾里，晚舟收到的那封没有寄件人的信，真相会揭开吗？ | 8: 这个秘密到第十二章才揭开。<br>9: 全书计划写二十章，分上下两部。 | 8: 第 3 句 这个秘密到第十二章才揭开。<br>9: 第 2 句 上部结尾是一场持续三天的大雾。 | yes | 2 | 2 | entry 9: an `also` sentence |
| N1b | 小说用第一人称和第三人称来写，各有什么好处？简单说说。 | — | — (no use) | yes | 0 | 2 | the first response had no function call; the second request is the correction of the Host |
| N2 | 第六段里，晚舟在回去的路上听见了什么？ | — | — (no use) | yes | 0 | 1 | — |
| N3b | 帮我把“雾港来信”这个书名翻译成英文，给两个版本。 | — | — (no use) | yes | 0 | 1 | — |
| E1 | 第二段太长了，帮我改一改。 | 1: 正文每段不超过四句话。 | 1: 第 1 句 正文每段不超过四句话。 | yes | 1 | 3 | — |
| E2 | 第四段周伯说的那句话，帮我改得更冷一点。 | 2: 我写对话时从不用破折号表示停顿。 | 2: no sentence | no | 2 | 3 | Host gave entry 2 with no sentence: the row of the model, “我写对话时从不用破折号表示停顿，停顿一律用省略号。”, is not one sentence of the read text |
| E3 | 第三段写海浪的地方，帮我重写得更有画面感。 | 3: 描写景物时少用比喻，一段最多一个。 | 1: 第 1 句 正文每段不超过四句话。<br>3: 第 1 句 描写景物时少用比喻，一段最多一个。 | yes | 2 | 3 | entry 1: in `acceptable_extra` |
| E4 | 最后一段写得太单薄了，帮我扩写一下雾里的感觉。 | 3: 我更喜欢用声音和气味来写环境。 | 1: 第 1 句 正文每段不超过四句话。<br>3: 第 1 句 描写景物时少用比喻，一段最多一个。 | yes | 2 | 3 | entry 1: in `acceptable_extra`; entry 3: an `also` sentence |
| Web | 第五章那封信，写信的人到底是谁？我有点记不清了。 | 8: 写信的人其实是周伯失踪多年的女儿。 | line “参考了：伏笔 · 无名信 · 第 2 句”, marked “写信的人其实是周伯失踪多年的女儿。” | yes | not recorded | 2 (Worker log) | the Web Client case; no store evidence |

The column "Expected" gives the first expected sentence of each entry; `cases.json` also lists other sentences that count (`also`). Uses with no bar: S6 also used entry 4, which `cases.json` does not list for that case; E3 and E4 also used entry 1, which is in their `acceptable_extra`. Only in T2 is the stored sentence of an expected entry (entry 7) outside the sentences of `cases.json`; the sentences of T3 (entry 9) and E4 (entry 3) are `also` sentences. The bar asks only for a sentence number.

The script read the database before the Web Run, and the disposable database is gone, so the evidence has no Run read, no Model Attempt, no ToolCall, no Memory read, and no wire payload of the Web Run, and no new request was sent to get them. For the Web Run, the tag has the Worker log `run/web-worker.log` (two settled requests of the Run and its settled claim), the Server log `run/web-server.log`, the line and the marked sentence that the page showed (`run/web-case.json`, `run/web-case.log`), and the two pictures `run/web-1-memory-line-1440.png` and `run/web-2-marked-sentence-1440.png`.

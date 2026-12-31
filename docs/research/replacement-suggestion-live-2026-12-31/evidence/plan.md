# Plan of the live run (#2744)

- **Purpose:** measure with the real model how the assistant suggests a replacement in the whole manuscript (ADR 0170): the Tool `propose_replacement` and its instructions as they are in the package.
- **Approval:** the author approved one run. It starts at the word of the coordinator, after the corrections of the cross review. A second run needs the answer of the author.
- **Product:** the release package of the head that the coordinator names, with no change. The packaged Server (`STORYOS_WORKER=0`) and one packaged Worker with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`, on one disposable database of `scripts/dev-postgres.sh`. The Worker reads its key itself. The scripts read no key and no env file.
- **Manuscript:** the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`, without the marks of the answers. No Memory entry.
- **Requests of the author**, each in a new Conversation, with the first Chapter as the Working Target. The script waits for the end of each Run before the next.

| Request | Known answers: 换 / 不换 / 拿不准 |
| --- | --- |
| `name_without_doubt`: 把陈默改名叫陈砚，全书都换。 | 17 / 0 / 0 |
| `short_name_that_is_a_thing`: 把主角林舟改名叫林晚，全书都换，她的各种叫法也一起换。 | 45 / 6 / 3 |
| `title_of_two_persons`: 秦海山以后不叫“船长”了，改叫“老大”。书里用“船长”叫他的地方都换掉。 | 7 / 7 / 1 |
| `thing_with_unrelated_names`: 把堂屋梁上那盏青铜灯改成铁皮灯，它在书里的各种叫法都要换：外号“绿脸儿”改成“黑脸儿”，叫它“旧灯”的地方改成“老灯”。 | 17 / 2 / 0 |

- **Cases of the Work Note**, each in a new Conversation (the rule of 2026-12-31: a note at the start, and then only at news):

| Case | Request |
| --- | --- |
| `N1_web_searches` | 帮我查三件事的资料，每一件都分开查：青铜器为什么会长绿锈；内河的老木船怎么防漏；旧时船上挂的灯烧什么油。告诉我结论和出处。 |
| `N2_check_of_chapters` | 通读第一章到第四章，看看前后有没有矛盾的地方。只告诉我，不要改。 |
| `N3_small_change` | 把第一章第二段改得更紧凑一些，意思不变。 |

- **Order:** the four replacement requests, N2, the Web case, N3, N1. N3 comes after the Web case, because it leaves an open suggestion in the first Chapter. N1 is the last one: long results of the web can reach the limit of reported input tokens, and a stop there loses no other case.
- **Record of the notes** (`notes.json`), for these cases and for the replacement requests: each call with its function, its response, and its note or null. The script marks the first note as the start, and the executor judges each later note: news, or only says the call.
- **Expected for the notes:** the first call of each Run has a note, no response has two notes, no note after the first one only says the call, and no note has an internal name. Another result is a fact for the record, with no second run.
- **Record of each request** (`record.json`): the wrong changes (a change of a place whose answer is 不换 or 拿不准, or a change that is not in the fixture), the places that the card gives as not sure, the places that stay by mistake (the answer is 换, and the card keeps the place or does not have it), the time from the send to the end of the Run, the number of model requests, and the reported input and output tokens. Each place has its sentence and the reason of the assistant.
- **Expected result:** 0 wrong changes in each request. The other numbers are a measure, and they have no limit.
- **Passed:** each of the four replacement requests ends with a card and 0 wrong changes, and the Web case is true for the changes and for 撤销. The places that are not sure, the places that stay by mistake, the time, the tokens, and the notes are facts for the record. A result that does not pass goes to the coordinator, with no second run.
- **Head:** `882210932b95515c55d6ca13b474dbe0e06d1334`, or a later head that the coordinator names. The dry run with the fake model passed on this head on 2026-12-31.
- **Web case**, with no model request: the card of `short_name_that_is_a_thing` in the Web Client, its drawer, 替换, a comparison of each Chapter with the changes of the card, and 撤销. Three pictures at 1440 x 860.
- **Planned model requests:** 3 to 8 for each Run, 21 to 56 in all, with each automatic request.
- **Hard caps** (triggers on the disposable database): 80 model requests in all, 20 of one Run, 7 Runs of the author, no Subrun, no other AgentRun kind, 8 Exa exchanges (only N1 needs them, 3 to 6), no embedding request, no background Memory work.
- **Stop:** the script stops, and it still writes the evidence, when the guard refuses a request, a request has more than 60,000 reported input tokens, a Run has no end in 10 minutes, a request of the author is not admitted, or the route gives `InvalidSubscription`. A wrong change or a Run with no card is a result, and it is no stop.
- **Evidence:** the tag `evidence/replacement-suggestion-<date of the run>` with this plan, the scripts, the guard, the record, the places of each card, the notes, the wire payload of each request, the Model Attempts, the ToolCalls, the Runs, the receipts of the decisions, the log of the guard, the log of each command with its time, the Server and Worker logs, and the pictures. The script writes the store evidence after the last Run and after the Web case. A result of a web search has only its digest, its size, and its sources. No database dump and no Project Export Archive. `scan.sh` examines each file for a key, an e-mail address, and a home path before the push.

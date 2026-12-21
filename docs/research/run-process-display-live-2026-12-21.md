# Live Run of the Display of the Run Process (2026-12-21)

This report gives the result of the live run of [#2506](https://github.com/FrankQDWang/StoryOS/issues/2506) for R16, R17, and R18 of [#2495](https://github.com/FrankQDWang/StoryOS/issues/2495). R16 is the end of a Run at a text with no function call. R17 is the Work Note. R18 is the panel that shows the work of a Run.

The raw evidence is on the Git tag `evidence/run-process-display-2026-12-21`. The tag has the plan, the cases, the scripts, and the request guard. It has the wire payload of each request, the Model Attempts, the ToolCalls, and the Runs. It has the Run read and the Conversation read of each Run, and the store reads of the Registrations. It also has the guard log, the Server and Worker logs, the measures, and the pictures at 1440 x 860.

## Findings

| ID | Finding | Decision |
| --- | --- | --- |
| F1 | The panel shows the Skill identifier `conflict-check` to the author two times after the end of B2. The picture `B2-end-open` shows the step line `用了技能「conflict-check」` and the line `用了技能：conflict-check`. No picture shows the line while the step works. The code (`apps/web/src/run-work.ts`) gives `正在使用技能「conflict-check」` for it. The UI standards give a Skill the Chinese name of its description, here `核对前后矛盾`. | Needs a change: issue 2524, finding 7. |
| F2 | After the end, the panel does not show the Work Note of B1 and the second Work Note of S1. Each is the note of a `propose_edit` call, which has no Tool Use to show. While the Run worked, the panel showed each note at its place. Thus the look changes at the end of the Run. | No change. Line 155 of the UI standards says: "After the end, it is a line of the list of its group at its place, with the 3 px above and below of a line of the list, so a closed group hides it." It also says: "a group with no step does not show". |
| F3 | One response (B1-M1) has a text and a function call. B1 is the only Run with a text beside a call. While B1 worked, `B1-working-1` shows that text below the Work Note of the same call, with nearly the same words. The text goes at the end. | Needs a change: issue 2524, finding 5 (the decision of the coordinator on the ticket). The picture is the evidence for its rule: the Run Preview gives no text of a response after its first function call item. |
| F4 | S1 changed two paragraphs, not three. StoryOS refused the location of paragraph 2 (`conflicting_reservation` in `reads/S1-run.json`): the open candidate of B1 held that paragraph. The panel shows the refused row with the reason of the model and no word of the refusal, and the count sentence counts it (`1 个章节、3 处文字`). Thus the author does not know. | Needs a change: issue 2527. On `main` before this branch. |
| F5 | The model got no word of the refused location: the `propose_edit` result was only "StoryOS opened the Proposal of this change, and the Proposal waits for the decision of the author." (`wire/S1-M3.json`). Thus the answer of S1 says `已按要求只改写前三段`, but StoryOS opened only two locations. | Needs a change: issue 2527. On `main` before this branch. |

## Run

- **Product:** the release package of the integration tip `3f34ad70adaa8d9802c1e94a6388dc1d2f176881`, with no change: the packaged Server (`STORYOS_WORKER=0`) and one continuous packaged Worker with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`, on one disposable database of `scripts/dev-postgres.sh`. The Worker read its keys itself. The scripts read no key and no env file. The tag has no manifest or digest of the release package and no value of the run variables: the build and the variables are the record of the executor.
- **Registrations:** each Model Attempt has the mapping `storyos.volcengine-agent-plan.responses.create.v23` and the Model Registration `…fa38` (`doubao-seed-2-1-pro-260915`, capability profile `…capability.v5`). The research Registration is `018f0000-0000-7001-8000-0000000e0002` (`mcp_remote`, `https://mcp.exa.ai/mcp`, protocol `2025-11-25`) with the tools `web_search_exa` (`storyos.tool.web-search.v1`) and `web_fetch_exa` (`storyos.tool.web-fetch.v1`). Its lifecycle was `active` before the first request and after the last Run.
- **First step:** the read after the setup (`registrations-after-the-setup.json`) has the Agent Plan head `…fa38` and no research row. The read after the admission of A1 (`registrations-before-the-first-request.json`) has the same head and the research Registration. Thus the first `createAgentRun` writes the research Registration of the Project binding ([ADR 0090](../adr/0090-make-web-research-available-in-each-project-without-an-enablement-switch.md)). The script started the Worker only after that read, so that the read is before the first model request. The read logged at 19:40:19.542 UTC, and the first Model Attempt row has 19:40:19.629.
- **Sample:** one new Project with one Chapter of 6 Chinese paragraphs (`cases.json`), written through the public commands.
- **Runs:** A1, A2, B1, B2, and W1 from the script, and S1 from the composer of the Web Client, each in a new Conversation. The Steering Input of S1 went from the composer 228 ms after the send, while the first request of S1 worked. The page showed B1 and B2 while they worked, S1 while it worked, and each Run after its end. All 6 Runs completed.
- **Requests:** 13 model requests (the plan gave about 21, and the guard cap was 30), 3 research exchanges (cap 4), no embedding request, no Subrun, and no Run of another kind. The largest request had 21,177 reported input tokens (limit 60,000). No request was refused, and the Worker log has no `InvalidSubscription`.
- **Dry runs:** before the live run, the same scripts ran on the Host fake, with no model request. The tag does not keep them. `live.ts` reads two variables only for such a run (`STORYOS_LIVE_PAGE_SCRIPT`, `STORYOS_LIVE_CASES`); the live run set neither.
- **Research results:** a research result is a public read, so the tag keeps only its digest, its size, and the URL and title of each source. The digest is one for each search result set (3 digests), not one for each source. `live.ts` puts this summary in the wire payloads and in `tool-calls.json`. After the run, `reduce-research.py` put it in the context of the Run read of W1.

## Request Log

| Request | Time (UTC) | Response ID | Result | Input / output tokens |
| --- | --- | --- | --- | --- |
| A1-M1 | 19:40:19 | `resp_03AaKaHoB-rBdGdQAAAAB-u6x_AQLHhVzrvg1kRACLaswIKCXppwo` | settled | 8,055 / 225 |
| A2-M1 | 19:41:18 | `resp_03AaKaH2V_rBgXsAAAAAB-u6x_AQJ8rCsADEuLKwCLaswIKCXppwo` | settled | 8,063 / 423 |
| B1-M1 | 19:41:30 | `resp_03AaKaH5WOrBg1qgAAAAB-u6x_AQH3RzBN8xwnGACLaswIKCXppwo` | settled | 8,054 / 512 |
| B1-M2 | 19:41:40 | `resp_03AaKaH71trBUJGAAAAAB-u6x_AQJt-ysZmFkJvgCLaswIKCXppwo` | settled | 9,448 / 89 |
| B2-M1 | 19:41:45 | `resp_03AaKaH9CprBU5PgAAAAB-u6x_AQJldJqYatBDKACLaswIKCXppwo` | settled | 7,937 / 224 |
| B2-M2 | 19:41:50 | `resp_03AaKaH-OSrBdkqQAAAAB-u6x_AQJ8Z3dPGmgJoQCLaswIKCXppwo` | settled | 8,697 / 678 |
| B2-M3 | 19:42:08 | `resp_03AaKaICm4rBUPNQAAAAB-u6x_AQJQX3AwTa6rjgCLaswIKCXppwo` | settled | 9,828 / 171 |
| W1-M1 | 19:42:13 | `resp_03AaKaID5arBg4kgAAAAB-u6x_AQEZC03zfmvgigCLaswIKCXppwo` | settled | 7,860 / 496 |
| W1-M2 | 19:42:32 | `resp_03AaKaIIk_rBU9MwAAAAB-u6x_AQJtMHksFt8YBQCLaswIKCXppwo` | settled | 19,223 / 1,883 |
| W1-M3 | 19:43:12 | `resp_03AaKaISSVrBgg9gAAAAB-u6x_AQLnFEidH2knWwCLaswIKCXppwo` | settled | 21,177 / 811 |
| S1-M1 | 19:43:33 | `resp_03AaKaIXZErBU5PgAAAAB-u6x_AQKGb04IXmumiACLaswIKCXppwo` | settled | 7,844 / 211 |
| S1-M2 | 19:43:39 | `resp_03AaKaIY0YrBXXSAAAAAB-u6x_AQLRYce0L0iWfACLaswIKCXppwo` | settled | 9,675 / 936 |
| S1-M3 | 19:43:59 | `resp_03AaKaIdlgrBUd2AAAAAB-u6x_AQI2in67vcd8JwCLaswIKCXppwo` | settled | 11,006 / 192 |

The guard log gives the start of the three research exchanges of W1 at 19:42:26, 19:42:28, and 19:42:30. The Worker log gives their ends at 19:42:28, 19:42:30, and 19:42:32.

## Runs

| Run | Case | Requests | Calls | End | Stored time of the Run |
| --- | --- | --- | --- | --- | --- |
| A1 | 用一句话说说第一人称叙事的好处。 | 1 | `finish` | `finish` | 7 s |
| A2 | “雾港”这个地名，英文怎么翻译比较好？给两个版本。 | 1 | none | text, no call | 12 s |
| B1 | 把第二段改得更紧凑一些。 | 2 | `propose_edit` | text, no call | 15 s |
| B2 | 通读这一章，找出前后矛盾的地方，把最明显的一处改掉。 | 3 | `load_skill`, `propose_edit`, `finish` | `finish` | 28 s |
| W1 | 现实里有哪些常年起雾的海港城市？查一下资料，告诉我两三个例子和它们为什么多雾。 | 3 | 3 `web_search`, `submit_research`, `finish` | `finish` | 79 s |
| S1 | 把整章改得更冷峻一些。, Steering Input 只改前三段，其余保持不变。 | 3 | `read_chapter`, `propose_edit`, `finish` | `finish` | 30 s |

B2 found the contradiction of the sample (thirty years, then ten years) and changed the later sentence. S1 did not change three paragraphs (F4, F5). Its `propose_edit` call changed paragraphs 1, 2, and 3, but StoryOS refused paragraph 2 and opened only paragraphs 1 and 3. The cases share one Project, so the open Proposals of B1 and B2 were in the input of S1. The open candidate of B1 held paragraph 2 (`S1-working-03`).

## End of a Run at a Text With No Function Call (R16)

- **Responses with a text and no function call:** 2, A2-M1 and B1-M2. Each was the last response of its Run, and each ended its Run: the Run completed, and its text is the `answer` result of the Run read.
- **Such a text that was not an answer:** 0.
- The other 4 Runs ended with a counted `finish` call, which R16 keeps.

## Work Notes (R17)

- **Runs with two or more steps:** 4 (B1, B2, W1, S1). **Of them with a Work Note:** 4 of 4.
- **Notes:** 9, each in Chinese, the language of the author. Each is one sentence. The Run Timeline gives each note at the place of its call, before the Tool Use of that call when the call has one.

| Run | Call | Work Note | While the Run worked | After the end |
| --- | --- | --- | --- | --- |
| B1 | `propose_edit` | 我来把第二段压缩，保留关键信息并删掉重复的动作描写。 | yes, as it grew (`B1-working-1` shows a part of it) | no (F2) |
| B2 | `load_skill` | 我先加载核对矛盾的方法，再通读当前章节并修正最明显的一处。 | yes (`B2-working-1`) | yes |
| B2 | `propose_edit` | 我已核对全章，准备把周伯守塔年限前后不一的一处改顺。 | yes (`B2-working-2`) | yes, in the group of `load_skill` |
| W1 | `web_search` | 我先核查现实中常年多雾的海港城市及其成因。 | no picture | yes (`W1-end-open`) |
| W1 | `web_search` | 我再查权威气象或旅游资料对这些港口多雾原因的解释。 | no picture | yes (`W1-end-open`) |
| W1 | `web_search` | 我补充查询南美太平洋港口的雾季和洋流成因。 | no picture | yes (`W1-end-open`) |
| W1 | `submit_research` | 我已核对三个港口型城市的雾日数据和海雾成因，现在整理成可引用的研究结论。 | no picture | yes (`W1-end-open.txt` and the Run read; the picture is cut above it) |
| S1 | `read_chapter` | 我先读取整章，确认所有段落，再统一调整语气。 | yes (`S1-working-02`) | yes |
| S1 | `propose_edit` | 我按你的限定，只把前三段的语气压冷、压短，其余段落不动。 | yes (`S1-working-03`) | no (F2) |

"After the end" is the picture `<Run>-end-open`, with each group open, unless the row names another source. While S1 worked, the page showed the Steering Input as the last item with no sentence of receipt (`S1-working-01`). Then it showed it at its place after the Chapter read (`S1-working-02`, `S1-working-03`). After the end, the last folded line starts with the time of the work. B2 has `用时 28 秒 · 做了 1 步` (`B2-end-open`). W1 has `用时 1 分 19 秒 · 搜索了 3 次` (`W1-end-open`). `W1-end-folded` is at the end of the answer, so only its text file has that line. S1 has `用时 30 秒 · 读了 1 章` (`S1-end-folded.txt`). A1, A2, and B1 have no step, so they show no folded line.

- `正在写修改建议…` shows above the change text that grows (`S1-working-04` to `07`). It is the heading of the box of the change texts ([ADR 0109](../adr/0109-show-the-text-that-the-model-writes-in-the-assistant-panel-while-a-run-works.md)), and `正在处理…` does not show with it. No change.

## Internal Names in a Text for the Author

- **Texts of the model:** the 6 answers, the 9 Work Notes, and the text of B1-M1 have no function name, no Skill identifier, no block ID, no Memory entry ID, and no other internal name. The search used the names of the 15 Tools of the requests, each word with `_`, each name that starts with `storyos.`, and a read of each text.
- **Texts of the panel:** `conflict-check` in two lines (F1). The line of a web search shows the query that the model wrote, for example `网上搜索了「foggiest port cities St John's San Francisco Valparaiso why fog cold current warm moist air」`. That is a query, not an internal name.

## Governed Web Search

The local settings have the research key, so W1 sent one governed web search with the research Registration `…0e0002`: 3 `web_search` calls through StoryOS (each settled, 3 research exchanges in the guard), then `submit_research` and `finish`. The answer gives St. John's, San Francisco, and Valparaíso with the cause of their fog. After the end, the panel shows `搜索了 3 次`, each query, and one source chip for each search result. `W1-end-open` shows the chips of the first two searches and a part of the third. In `W1-end-open`, the site names of some chips are cut to two letters, and the button to the end is over one chip. Both follow the UI standards. No change.

## Faults of the Batch Review

The batch review of the tip found two display faults. Both are in issue 2524 ([decision table](https://github.com/FrankQDWang/StoryOS/issues/2495#issuecomment-7924144091)).

- **(a) A text answer shows two times between the stored Decision and the settlement of the Run.** The run does not show it and does not exclude it. A2 and B1 end at a text, but the page took no picture of them in that interval. The run shows two related cases of one content that shows two times. Both are in issue 2524:
  - `B1-working-1`: the text beside the call of B1-M1 shows below the Work Note of the same call, with nearly the same words (F3).
  - `S1-working-08` and `S1-working-09` (19:44:02 UTC): the request S1-M3 (the `finish` call) started at 19:43:59. The panel still shows `正在写修改建议…` and the change texts of S1-M2 in the dashed box of the Run Preview. The stored Proposals of S1-M2 show below the box. The box keeps the refused text of paragraph 2 until the end.
- **(b) A web search shows two lines of progress.** The run does not show it and does not exclude it. The page took no picture of W1 while it worked.

## Not Proved

- The growth of the answers of A1 and A2: the page took no picture while they worked.
- The pace, the fade, and the follow of a growing text: a picture cannot show them.
- W1 while it worked: the page took no picture of it.
- A Subrun, a refused call, a response with no text and no function call, and a Run that ended at a text after a Steering Input: the run had none.
- A response with more than one text: the run had none.
- B1 had 2 RunSteps, not the 3 of the plan. B2, W1, and S1 meet the criterion of two or more steps.

## Method

`run.sh` installs the request guard (`request-guard.sql`) and starts the Server. `live.ts` writes the sample, sends the Runs, takes the pictures, starts and stops the Worker, and writes the evidence after the last Run and after the Web Client case, in the same `dev-postgres.sh with`. The guard refuses a 9th model request of one Run, more than 30 model requests, more than 6 Author Runs, more than 1 Subrun, a Run of another kind, more than 4 research exchanges, and each embedding request, and it keeps each due time of background Memory work empty. Before the push, a search of each file of the tag found no key, no e-mail address, and no home path. The tag has no real credential. `run.sh` and `live.ts` have only the fixed test session value and the test Challenge Secret of the repository.

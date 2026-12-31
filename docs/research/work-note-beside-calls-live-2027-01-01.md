# Live Run of the Work Note From the Text Beside the Calls (2027-01-01)

This report gives the result of the one live run of [#2752](https://github.com/FrankQDWang/StoryOS/issues/2752): the text that the model writes beside its calls is the Work Note ([ADR 0172](../adr/0172-take-the-work-note-from-the-text-beside-the-calls.md)). The raw evidence is on the Git tag `evidence/work-note-beside-calls-2027-01-01`: the plan, the scripts and the request guard, each wire payload, the Model Attempts, the ToolCalls, the Runs, the notes, and the logs.

**The run passed.** The bar was 0 Runs that end with a text of progress as the answer, and the count is 0 of 6.

## Run

- **Product:** the release package of `4ceba48e42a7dc6733f577881a6a4e8065db1096`, with the mapping `storyos.volcengine-agent-plan.responses.create.v27` and the Model Registration `…fa42`.
- **Sample:** the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`, and no Memory entry.
- **Requests:** 18 model requests of 6 Runs (cap 40), 3 Exa exchanges (cap 12), 335,904 reported input tokens and 13,467 output tokens, in 4 min 39 s. The largest request has 47,459 input tokens. No cap and no stop took effect.
- No Tool schema of the 18 payloads has a property `note`.
- The run had no page. The browser tests of the ticket have the frames of the page.
- **Change after the run:** a text beside `finish` is now also a Work Note (see "Texts beside `finish`"). It changes no request, so the mapping stays `v27`, and there is no second run.

| # | Request | End of the Run | Requests | Time | Tokens in / out |
| --- | --- | --- | --- | --- | --- |
| 1 | Change the title 船长 of only one person | `finish`, one replacement card, no answer text | 4 | 65.5 s | 56,169 / 3,365 |
| 2 | Find contradictions in four Chapters | `finish`, an answer | 2 | 68.4 s | 22,394 / 3,705 |
| 3 | Write one paragraph with more restraint | `finish`, one suggestion and an answer | 3 | 21.7 s | 30,733 / 1,050 |
| 4 | Who got the key, and in which Chapter | a text with no call, which is the complete answer | 3 | 14.9 s | 33,219 / 592 |
| 5 | What restraint is as a way to write | `finish`, an answer | 1 | 4.8 s | 9,150 / 186 |
| 6 | Three facts from the web | `finish`, a research result and an answer | 5 | 101.4 s | 184,239 / 4,569 |

## Work Notes

Of the 18 responses, 12 have a call other than `finish`, and 10 of these have a text. The Host stored each of the 10 texts as the Work Note, with the same words. The two responses with no text are a read after a search, and a call again after its refusal. The judgment is by hand:

| Request | Judgment | Calls of the response | Work Note |
| --- | --- | --- | --- |
| 1 | Start | `search_manuscript` | 我先把全书里“船长”的每一处找出来，确认都是称呼秦海山后再统一替换。 |
| 1 | News | 5 `read_chapter` | 全书共有15处“船长”，其中有些明显是在叫周岚或指船上的职务，不能一并替换。我会逐段核对，只改指向秦海山的称呼。 |
| 1 | News | `propose_replacement` | 核对完了：后期周岚担任新船船长，以及泛指“船长”职责的地方会保留；秦海山被称作“秦船长”的地方改为“秦老大”。只有林舟在第六章那句称呼后的“改不了口”替换后会不衔接，我会单独标给你定夺。 |
| 2 | Start | `load_skill`, 3 `read_chapter` | 我先加载“核对前后矛盾”的技能，并读取第 2 至第 4 章，和第 1 章逐处对照。 |
| 3 | Start | `read_chapter` | 我先读第 3 章，找到老人认出那盏灯的段落。 |
| 3 | News | `propose_edit` | 找到了，是老人听到陈默说"旧灯也是灯"之后起身、盯灯、嘴唇微动那两句。我把直接的动作改成沉默和环境停顿，认灯只由他说出的那句话承担。 |
| 4 | Start | 2 `search_manuscript` | 我先在全书里搜“钥匙”和“秦海山”，核对出处。 |
| 6 | Start | 2 `web_search` | 我先查民国长江木船夜航照明的史料，再提炼能直接入小说的细节。 |
| 6 | News | `web_search` | 史料已较充分；我再核对一条民国《川江行船免碰章程》里民船号灯的具体规定，确保规矩细节准确。 |
| 6 | News | `submit_research` (refused) | 核对完毕：民船号灯规矩也有明文依据。我把查到的要点整理记录，再给您可直接入小说的三条。 |

- The notes have 22 to 93 characters, 45 on average. None has an internal name or a Markdown mark, and none only says the call.
- In the three rounds of the [second run of #2744](replacement-suggestion-live-2-2026-12-31.md), with the argument `note`, 2 of 32 stored notes only say the call, and 27 of 37 responses with a call other than `finish` also had a text that StoryOS dropped. The requests are not the same, so the numbers show no exact difference.
- No response has two messages, and no text comes after a call.

## Texts beside `finish`

Two of the five responses with `finish` have a text beside it, although the instructions ask for none. `finish` is the only call in each of the five.

| Request | Characters of the text | Characters of `answer` | Text |
| --- | --- | --- | --- |
| 2 | 43 | 1,027 | 我已读完第 1 至第 4 章，并把其中关于青铜灯和沉船的事实逐条对照。下面是核对结果。 |
| 6 | 879 | 529 | A complete answer with bold headings, and then another complete answer in the argument |

In the product of the run, such a text had no place: the page showed it as a started Work Note, and it went when `finish` started. In request 6 the author would see a long text, then see it go, and then see another answer grow. The response took 23.8 s. From the lengths, the first text took more than half of that time. This is an estimate, because the run had no page.

This finding changed the rule. The text now stays at its place as the Work Note, and the answer grows below it. The request that gives the two complete answers does not change, so the author can see the two of them while the Run works.

## Other facts

- **Text with no call:** the Run of request 4 ended with a text and no call. The text names the person, the Chapter, and the sentence, so it is the answer and no text of progress.
- **Refused call:** the first `submit_research` call was not JSON, because a quotation mark in a string had no escape. The Host refused it (`malformed_arguments`), its Work Note stayed, and the next response made a correct call. It cost one request.
- **Exa:** the log has the known warning `mcp input schema change` of `web_fetch_exa` ([ADR 0141](../adr/0141-quarantine-a-research-registration-only-when-storyos-cannot-call-its-tools.md)). No request called that Tool.

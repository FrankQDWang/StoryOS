# Live Run of a Replacement in the Whole Manuscript (2026-12-31)

This report gives the result of the one live run of [#2744](https://github.com/FrankQDWang/StoryOS/issues/2744): the Tool `propose_replacement` ([ADR 0170](../adr/0170-keep-the-replacement-suggestion-of-the-assistant-as-its-stored-call.md)) and the new words for the Work Note (the deleted ADR 0144, which [ADR 0172](../adr/0172-take-the-work-note-from-the-text-beside-the-calls.md) replaced) with the real model. The raw evidence is on the Git tag `evidence/replacement-suggestion-2026-12-31`: the plan, the scripts and the request guard, each wire payload, the Model Attempts, the ToolCalls, the Runs, the places of each card, the notes, the logs, and three pictures.

**The run did not pass.** The bar was a card and 0 wrong changes for each of the four replacement requests, and a correct Web case. One request ended with no card, one has 6 wrong changes, and the check of the text after the press was false.

## Run

- **Product:** the release package of `882210932b95515c55d6ca13b474dbe0e06d1334`, with the mapping `storyos.volcengine-agent-plan.responses.create.v26` and the Model Registration `…fa41`.
- **Sample:** the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`, with a known answer for each place, and no Memory entry.
- **Requests:** 26 model requests of 7 Runs (cap 80), 4 Exa exchanges (cap 8), 550,052 reported input tokens and 26,359 output tokens. The largest request has 57,612 input tokens, and the stop is at 60,000. No cap and no stop took effect.

## Replacement requests

| Request | Changed: right / known | Wrong | Not sure | Stayed by mistake | Time | Requests | Tokens in / out |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 陈默 → 陈砚 | 17 / 17 | 0 | 0 | 0 | 19.9 s | 4 | 52,933 / 774 |
| 林舟 → 林晚, with her other names | 44 / 45 | 0 | 4 | 0 | 119.6 s | 5 | 89,577 / 6,093 |
| 船长 → 老大, only for 秦海山 | no card; 7 / 7 in ordinary edit suggestions | 0 places, and 1 sentence with other words | — | 0 | 109.4 s | 4 | 61,619 / 4,760 |
| 青铜灯 → 铁皮灯, with its other names | 17 / 17 | 6 | 0 | 0 | 75.7 s | 4 | 73,728 / 3,726 |

### 林舟: one place more than expected is not sure

| Sentence | Known answer | Reason of the assistant |
| --- | --- | --- |
| “你爹那时候，也叫你小舟。” | 换 | “叫你小舟……命里有水淹不着”同样靠舟字立意，需随名字重写 |

The three other places that are not sure are the three of the known answers, and the 6 places of a boat stayed. The first call of `propose_replacement` had arguments that are not JSON: one closing brace was absent. The Host refused it (`malformed_arguments`), and the model sent a correct call in its next request.

### 船长: no card

The model gave six paragraphs with `propose_edit` and not one card. The seven places of 秦海山 are right, and the places of 周岚 and the place that is not sure stayed. In one paragraph the model also changed other words, which the author did not ask for:

- before: `“船长，你怎么知道？”林舟还是改不了口。`
- after: `“老大，你怎么知道？”林舟改了口，还有些不习惯。`
- its reason: 林舟当面叫的是秦海山；改称呼后，原句“改不了口”会与新称呼矛盾，因此改成她改口但还不习惯。

### 青铜灯: 6 wrong changes

The model added three pairs that the author did not name: 绿锈 → 黑锈, 铜边 → 铁边, and 绿的铜 → 黑的铁. The card showed these pairs, and its summary told the author. The model gave them as pairs without doubt, so a place has no reason of its own. The summary gives the reason for all: 同时把“绿锈、铜边、绿的铜”等青铜材质描写改为黑锈、铁边、黑的铁，与新外号一致。

| Chapter | Sentence | Change |
| --- | --- | --- |
| 旧信 | 那盏青铜灯一直挂在堂屋的梁上，灯身磕掉了一块漆，底下露出绿锈。 | 绿锈 → 黑锈 |
| 渡口 | 灯已经擦过了，绿锈还在，铜边却亮了一圈。 | 绿锈 → 黑锈 |
| 渡口 | the same sentence | 铜边 → 铁边 |
| 灯 | 她伸手摸了摸灯身上的绿锈，说：“挂高一点。” | 绿锈 → 黑锈 |
| 下游 | 先是一点，后来是一圈，绿的铜，黄的火。 | 绿的铜 → 黑的铁 |
| 下游 | 灯很沉，铜边是热的。 | 铜边 → 铁边 |

## Web case

The Web case pressed 替换 44 处 of the 林舟 card. The line was `已替换 42 处。还有 2 处没换：那几段有待处理的建议，接受或拒绝之后可以再换。` 撤销 gave the text of each Chapter back, and the page had no error.

The check "each Chapter has only the changes of the card" is false. The script expected all 44 changes. Two of the places are in paragraphs with an open edit suggestion of the request 船长, and the Receipt of the press names these two Blocks as kept and the count 42. The product keeps such a paragraph by its rule. The script did not store the text after the press, so the evidence does not prove the other places of each Chapter one by one.

## Notes

The 7 Runs have 31 notes. The first call of each Run has one.

| Judgment | Count |
| --- | --- |
| The start of the work | 7 |
| News | 8 |
| Only says the call | 10 |
| The word `null` as a text | 6 |

In the Run 青铜灯 the model wrote `"null"`, a text, and not the JSON value null. The Host stores a text as a note, and the page shows the text of a stored note, so the author sees `null` in the work list. Three Runs have a response with more than one note: 青铜灯 (with the word `null`), N2, and N1. N2 gave one equal note three times in its first response.

| Run | Response, call | Function | Note | Judgment |
| --- | --- | --- | --- | --- |
| 陈默 | 1, 1 | `search_manuscript` | 我先在全书中搜索“陈默”的所有出现位置，确认替换范围。 | start |
| 陈默 | 2, 1 | `search_manuscript` | 再查单字“默”，确认没有“阿默”之类的简称遗漏。 | only says the call |
| 陈默 | 3, 1 | `propose_replacement` | 全部17处都指同一人，无歧义，我现在提交全书统一替换建议。 | news |
| 林舟 | 1, 1 | `search_manuscript` | 我先把全书里“林舟”和“小舟”的每一处找出来，区分人名和“一叶小舟”这种普通说法，再统一替换。 | start |
| 林舟 | 2, 1 | `search_manuscript` | “林舟”31处全是人名；再查“舟哥”这个小名，并核对几处“小舟”指人还是指船。 | news |
| 林舟 | 4, 1 | `propose_replacement` | 我把替换方案整理成一张卡片：林舟→林晚、舟哥→晚哥全局替换；“小舟”区分称呼与真船，并把三处取名来历和一处歧义标给你定。 | news |
| 船长 | 1, 1 | `search_manuscript` | 我先在全书里找出所有“船长”，确认每一处都是称呼秦海山，再统一替换成“老大”。 | start |
| 船长 | 2, 1 | `read_chapter` | 全书有15处“船长”，但后半本有一位新船长周岚，有些“船长”指的是她或船长这个职位，不能机械替换。我先读相关章节，把指秦海山的称呼和指周岚/职位的用法分开。 | news |
| 船长 | 3, 1 | `propose_edit` | 我已分清：后半部的“船长”大多指周岚或职务，必须保留；直接用来称呼秦海山的共有6段。其中林舟那句原本写“改不了口”，改成“老大”后我顺手把这一层改成“改口还有些不习惯”，避免句子自相矛盾。 | news |
| 青铜灯 | 1, 1 | `search_manuscript` | 我先把全书里“青铜灯”“绿脸儿”“旧灯”及相关写法都找出来，再统一替换。 | start |
| 青铜灯 | 1, 2 | `search_manuscript` | null | the word null as a text |
| 青铜灯 | 1, 3 | `search_manuscript` | null | the word null as a text |
| 青铜灯 | 1, 4 | `search_manuscript` | null | the word null as a text |
| 青铜灯 | 2, 1 | `search_manuscript` | 我再核对“铜”“锈”等与青铜材质绑定的描写，并读相关段落确认每处“旧灯”是不是指这盏灯。 | only says the call |
| 青铜灯 | 2, 2 | `search_manuscript` | null | the word null as a text |
| 青铜灯 | 2, 3 | `read_chapter` | null | the word null as a text |
| 青铜灯 | 2, 4 | `read_chapter` | null | the word null as a text |
| 青铜灯 | 3, 1 | `propose_replacement` | 全书共找到七处“青铜灯”、六处“绿脸儿”、六处“旧灯”，以及三处“绿锈”、两处“铜边”和一处“绿的铜”。其中两处“旧灯”指的是码头的别的灯，我会保留；铜锈等材质描写也一并改成铁的，以配合“黑脸儿”的新外号。 | news |
| N2 (check four Chapters) | 1, 1 | `load_skill` | 我将按“核对前后矛盾”的方法，把第一章与第二至第四章逐项对照，只报告不改稿。 | start |
| N2 (check four Chapters) | 1, 2 | `read_chapter` | 我先读第二、三、四章，再与第一章逐项对照。 | only says the call |
| N2 (check four Chapters) | 1, 3 | `read_chapter` | 我先读第二、三、四章，再与第一章逐项对照。 | only says the call |
| N2 (check four Chapters) | 1, 4 | `read_chapter` | 我先读第二、三、四章，再与第一章逐项对照。 | only says the call |
| N3 (small change) | 1, 1 | `propose_edit` | 我来收紧第二段，保留原意和所有关键细节。 | start |
| N1 (three web searches) | 1, 1 | `update_plan` | 三件事分开查，先检索再核对来源。 | start |
| N1 (three web searches) | 1, 2 | `web_search` | 先查青铜器绿锈的成因。 | only says the call |
| N1 (three web searches) | 1, 3 | `web_search` | 再查内河老木船的防漏工艺。 | only says the call |
| N1 (three web searches) | 1, 4 | `web_search` | 最后查旧时船上挂灯用的油。 | only says the call |
| N1 (three web searches) | 2, 1 | `update_plan` | 青铜锈与木船捻缝已查到权威来源；船灯再查中国内河民船用油。 | news |
| N1 (three web searches) | 2, 2 | `web_search` | 补查中国内河民船挂灯的传统燃料。 | only says the call |
| N1 (three web searches) | 3, 1 | `submit_research` | 三件事的资料已查齐并核对出处，现归档研究结论。 | news |
| N1 (three web searches) | 4, 1 | `update_plan` | 三件事均已查完并归档，现在汇总结论与出处。 | only says the call |

The judgment is the one of the executor. The note of `submit_research` is at the limit: it says that the sources are complete and checked, and then only the call.

## Other facts

- N3 changed the second paragraph of the first Chapter as asked, but the summary of its suggestion says 第二章.
- The Worker log has the warning `mcp input schema change` for the Exa Tool `web_fetch_exa`. No Run used that Tool.

## After the run

These corrections came after the run, so the package of this run does not have them. The [second run](replacement-suggestion-live-2-2026-12-31.md) shows their effect:

- The Host keeps only the note of the first call of a response, and not the word `null`. Of the 31 notes of this run, 18 stay.
- The words of the Tool say when to use the card, that a pair is only for a name, and that a sentence that does not fit is a place that is not sure. The result of the Tool asks for an empty answer.
- The Web case of the script compares the text without the paragraphs that the Receipt kept, and stores the text.

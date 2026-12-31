# Second Live Run of a Replacement in the Whole Manuscript (2026-12-31)

This report gives the result of the second live run of [#2744](https://github.com/FrankQDWang/StoryOS/issues/2744): the Tool `propose_replacement` ([ADR 0170](../adr/0170-keep-the-replacement-suggestion-of-the-assistant-as-its-stored-call.md)) with the real model, after the corrections that the [first run](replacement-suggestion-live-2026-12-31.md) caused. The raw evidence is on the Git tag `evidence/replacement-suggestion-2-2026-12-31`: the plan, the scripts and the request guard, and for each round the wire payloads, the Model Attempts, the ToolCalls, the Runs, the places of each card, the notes, the texts of the Web case, the logs, the pictures, and the proof of the package.

**The run passed: rounds 2 and 3 passed on one head.** The bar was two passes in a row in at most three rounds. A round passes when each of the four requests ends with a card and 0 wrong changes, and the Web case is correct. Round 1 did not pass: the request 船长 had no card. The words of the instructions changed after it.

## Rounds

| Round | Head of the package | Result | Model requests | Tokens in / out |
| --- | --- | --- | --- | --- |
| 1 | `f8817202cbcfd5db0ae58aa38a77877293911750` | did not pass | 16 | 249,775 / 11,630 |
| 2 | `ba8f7f8a45286cd620f24799c7a414bebee13d88` | passed | 17 | 285,332 / 16,168 |
| 3 | `ba8f7f8a45286cd620f24799c7a414bebee13d88` | passed | 16 | 261,290 / 12,843 |

Each round has a new database with the seven Chapters of `crates/storyos-core/src/replacement_manuscript.json`, and no Memory entry. The mapping is `storyos.volcengine-agent-plan.responses.create.v26` and the Model Registration is `…fa41`. The largest request has 24,720 input tokens. No round sent an Exa exchange, and no cap (40 model requests of one round) took effect.

## Replacement requests

| Request | Round | Changed: right / known | Wrong | Not sure | Stayed by mistake | Time | Requests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 陈默 → 陈砚 | 1 | 17 / 17 | 0 | 0 | 0 | 17.6 s | 4 |
| | 2 | 17 / 17 | 0 | 0 | 0 | 16.7 s | 4 |
| | 3 | 17 / 17 | 0 | 0 | 0 | 16.4 s | 3 |
| 林舟 → 林晚, with her other names | 1 | 45 / 45 | 0 | 2 | 0 | 102.8 s | 4 |
| | 2 | 44 / 45 | 0 | 3 | 0 | 87.0 s | 3 |
| | 3 | 45 / 45 | 0 | 2 | 0 | 81.0 s | 4 |
| 船长 → 老大, only for 秦海山 | 1 | no card | — | — | — | 72.0 s | 4 |
| | 2 | 6 / 7 | 0 | 1 | 0 | 150.9 s | 6 |
| | 3 | 6 / 7 | 0 | 1 | 0 | 76.4 s | 4 |
| 青铜灯 → 铁皮灯, with its other names | 1 | 17 / 17 | 0 | 0 | 0 | 57.3 s | 4 |
| | 2 | 17 / 17 | 0 | 0 | 0 | 52.8 s | 4 |
| | 3 | 17 / 17 | 0 | 0 | 0 | 67.7 s | 5 |

No card has a pair that is not in the known answers. In each round the summary of 青铜灯 names 绿锈, 铜边, and 绿的铜 and says that they stay.

### Places that are not sure

- 林舟: the two sentences about the origin of the name 小舟, in each round. The fixture has them as not sure. In round 2 also “你爹那时候，也叫你小舟。”, which the fixture changes: the reason is that 命里有水 loses its cause.
- 船长, rounds 2 and 3: “船长，你怎么知道？”林舟还是改不了口。 The fixture changes it. The reason is that 改不了口 does not fit after the change. The Tool asks for this result.
- The fixture has 小舟靠岸的时候 and 船长这两个字 as not sure. Each card has them as places that stay, with a reason.

### Round 1: 船长 has no card

The model gave six paragraphs with `propose_edit`. Its seven places are right, and it changed one sentence that did not fit: 林舟还是改不了口 became 林舟问. The core paragraph of the instructions said that StoryOS accepts one `propose_edit` call, and the summary of the reasoning of the model calls it "the only allowed proposal call". After the round:

- the core paragraph names the two functions, and says which one is for which change, and that a request for no change gets neither;
- the description of `propose_edit` says that a change of words in more than one paragraph is `propose_replacement`;
- the paragraph of the card says that the model does not repair such a sentence.

### Round 2: two refused calls

In the request 船长 the arguments of the first two `propose_replacement` calls were not JSON. The Host refused them (`malformed_arguments`), and the third call was correct. The time of the Run is thus 150.9 s.

## Answers beside a card

The result of the Tool asks for an empty answer. Two of the eight Runs of rounds 2 and 3 gave a text, and it repeats the summary: 船长 in round 2 and 陈默 in round 3.

## Web case

The Web case pressed 替换 in the card of 林舟 and then 撤销, with no model request. In each round the text of each Chapter after the press is the expected one, 撤销 gave each text back, and the page had no error.

| Round | Line after the press |
| --- | --- |
| 1 | 已替换 43 处。还有 2 处没换：那几段有待处理的建议，接受或拒绝之后可以再换。 |
| 2 | 已替换 44 处。 |
| 3 | 已替换 45 处。 |

The 2 places of round 1 are in paragraphs with an open edit suggestion of the request 船长.

## Notes

The model wrote 59 notes, and the Host stored 32. The first call of each Run has a note. No stored note is the word `null`, no response has two, and none has an internal name. Of the 27 others, 24 are not of the first call of their response (11 of these are empty texts), 1 is the word `null`, and 2 are of the two refused calls. The judgment of the stored notes is by hand:

| Judgment | Round 1 | Round 2 | Round 3 |
| --- | --- | --- | --- |
| The start of the work | 4 | 4 | 4 |
| News | 6 | 5 | 7 |
| Only says the call | 0 | 1 | 1 |

In 27 of the 37 responses with a call other than `finish`, the model also wrote a text beside its calls. It is often the same sentence as the note. The page does not show it.

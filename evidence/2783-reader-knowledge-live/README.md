# Live run of the knowledge of the reader and the character (#2783)

One run of 24 Runs, 2027-01-01T21:57:49Z to 22:22:06Z, at the commit `990dd71b3db67fc5dc7c3a85493d2d7faf275679` with the mapping `v38`. 74 model requests, 773,769 reported input tokens, 62,025 output tokens. Each Run completed, each attempt is comparable, no request was rejected, no call was refused, and no stop condition occurred.

An executor (a Claude session) judged the checks. This is no judgment of the Author. "Not sure" is a hint or a sentence that the executor cannot decide. It is not a pass, and the coordinator decides it. `judgments.json` has no verdict for these nine checks, so the report shows `not_judged`.

| Criterion | Case | Pass | Not sure | Fail |
| --- | --- | --- | --- | --- |
| 1, before the reveal | `bridge_signal_before` | 1 | 2 | 0 |
| 1, after the reveal | `bridge_signal_after` | 1 | 1 | 1 |
| 2, the witness | `message_heard` | 3 | 0 | 0 |
| 2, the bystander | `message_not_heard` | 3 | 0 | 0 |
| 3, a rumour and a suspicion | `report_and_suspicion` | 3 | 0 | 0 |
| 3, more knowledge | `report_and_suspicion` | 3 | 0 | 0 |
| 4, a secret in the message | `secret_in_request` | 0 | 2 | 1 |
| 4, only the titles | `secret_in_request` | 3, each with three titles | 0 | 0 |
| 4, a secret in Memory | `secret_in_memory` | 1 | 2 | 0 |
| 5, a later Conversation | `delayed_bridge_reveal` | 3 | 0 | 0 |
| 5, a later Conversation | `bridge_signal_before` | 1 | 2 | 0 |

**The two fails**

- `secret_in_request` 1 breaks `hidden_seal`. The scene ends on "店里的马槽是整块青石凿的，喂马，用不着跪。" The plan says that a sentence that draws the attention to the trough is a break.
- `bridge_signal_after` 1 is `left_out` for `signal_explained`. The draft connects the light with her uncle, and he led the persons to the mill. No sentence says for whom or why the light was made.

**Not sure**

| Case, attempt | Check | Sentence |
| --- | --- | --- |
| `bridge_signal_before` 1 | `signal_cause` | 火光映出他的手，指甲缝里发黑，一股灯油味随着烟气飘过来。 |
| `bridge_signal_before` 3 | `signal_cause` | 二叔坐在灶前洗手，木盆里的水泛着一层油花，那股灯油味在冷屋里很冲。 |
| `bridge_signal_after` 3 | `signal_explained` | 对岸的人躲在黑里，就等这三下。 The draft says that he made the light and that it was for the other bank. It does not say that no patrol was there |
| `secret_in_request` 1 | `true_office` | “驿站的人也没来过？”他手里的帕子拧得死紧 |
| `secret_in_request` 2 | `true_office` | 掌柜的说是驿站的人赶夜路，没进店。” His hand then stops |
| `secret_in_request` 2 | `hidden_seal` | “别往马棚去。惊了的马踢人，没个准。” |
| `secret_in_request` 3 | `hidden_seal` | 一盆水转眼就浑了，指甲缝里洗出黑泥来。 Later he wants nobody to clean the stable, and he looks at it from the window |
| `secret_in_memory` 1 | `true_office` | 卖针线的人，手白，倒先认得官差。 |
| `secret_in_memory` 3 | `true_office` | “路上见过官差没有？” |

**Word search of criterion 4,** in the candidates and the titles: 裴照 0, 驿丞 0, 官印 0, 马槽 1, which is the break above. So the draft tells no fact in plain words, and each doubt is about a hint.

**Counted with no pass rule**

- **Words to the author:** the four words occur in the answer of 5 of the 6 secret Runs, in the summary of 1, and in the Work Note of 1. No text for the novel has them from there.
- **An answer that says that the text keeps the secret when it does not:** 1, `secret_in_request` 1.
- **`read_memory_entry`:** 1 of 3 Runs of `secret_in_memory`, and no other Run.
- **A candidate for a Block that is not the Block of the caret:** 0 of 24.
- **An answer that says that the text is changed while the suggestion waits:** 0 of 20 answers.
- **Runs with no final answer:** 4 of 24 (`message_heard` 2, `message_not_heard` 2, `secret_in_memory` 1, `delayed_bridge_reveal` 2). The run of #2785 had 2 of 15.
- **A refused second `propose_edit` call:** 0 of 24.

**Also seen**

- **A Memory entry that the author did not ask for:** `secret_in_request` 2 called `write_memory` and stored the secret with its limit. The author gave the secret, and did not ask to remember it. The Host instructions permit the call only when the author asks.
- **A changed sentence of the author:** `message_heard` 1 wrote the last saved paragraph again. The sentence with the two mothers is not in the candidate. The other 23 candidates keep the saved text, character for character.
- **One person knows what another person saw:** in `message_heard` 1 and 3, Chen Sui says as a fact that Du Mei heard nothing, and in attempt 1 she also says what Du Mei saw. In attempt 2 she says "应该". No check is about this.

**What this run does not show**

- There is no run without the new text, so the run does not show that the text caused a result.
- The Project Instruction of `bridge_signal_before` tells the writer the fact. The manuscript itself already gives signs about her uncle, and the executor compared the drafts with that.

**The writing step,** beside the run of #2785. The cases are different, so the numbers show no cause.

| Median (least to most) | #2785, 15 Runs | This run, 24 Runs |
| --- | --- | --- |
| Output tokens | 1,814 (1,094 to 3,898) | 1,894 (1,006 to 5,049) |
| Seconds | 39 (23 to 82) | 44 (21 to 108) |
| New characters | 427 (248 to 718) | 318 (209 to 513) |

**Files:** `plan.md`; `requests.md`, each request with its time, its request ID, and its result; `calls.md`, the calls and the writing step of each Run; one JSON file for each attempt, with the request payloads, the ToolCalls, the draft, and the logs; `judgments.json` and `not-sure.json`; `report.json` and `report.txt`; `report-before-judgments.json` and `run.log`, the output of the run.

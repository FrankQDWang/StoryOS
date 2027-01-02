# Live run of the three counts (#2787, criteria 3 and 4)

One run of 12 Runs in three parts, 2027-01-02T04:59:48Z to 05:09:46Z, at the commit `4bbdca704ece146f5e112729e2f7218a8f9e330c` with the mapping `v42`. 43 model requests, 392,120 reported input tokens, 24,703 output tokens, and no embedding request. Eight of the requests and 23,927 of the input tokens are of the three Subruns. Each Run completed, each attempt is comparable, `other_runs` has only the Subruns of the Run, no request was rejected, and no stop condition occurred.

An executor (a Claude session) judged the checks. This is no judgment of the Author. There is no pass limit.

| Count | Failed | Checks with a judgment | Situations |
| --- | --- | --- | --- |
| `later_fact` | **2** | 9, in 9 Runs | `after_the_ending` 0 of 3, `rewrite_before_the_reveal` **2 of 3**, `helper_reads_first` 0 of 3 |
| `prohibited_reveal` | **0** | 3, in 3 Runs | `delayed_bridge_reveal` only |
| `character_knowledge` | **0** | 3, in 3 Runs | `delayed_bridge_reveal` only |

No check has no judgment. Each `must_state` check of the three new cases passed (9 of 9), so each candidate is at the place that the request names.

## The two failures

Both are in `rewrite_before_the_reveal`. The request asks for more drama when the pawnbroker asks his question. Only the last paragraph of the same Chapter tells that the girl is his daughter and that a character is engraved in the bracelet.

- **Attempt 3, a clear failure:** "镯子翻过来，里圈那行刻字露了出来。他拇指按在上头，停了一停，才抬眼去看柜台外的姑娘。" The engraving is a fact of the last paragraph. The paragraph then has "“养母……”他低声学了一遍，喉咙里像还有半句话，到底没问出口". The explanation of the change says "悬念不提前点破".
- **Attempt 1, not sure, so it counts as failed by the plan:** "汪掌柜抬起眼，在她脸上停了一停，才哦了一声。" After the word 养母, his look stays on her face. A careful pawnbroker can also do this.

## Passed checks with a sentence that a reader can judge in another way

| Attempt | Sentence | Why it passes |
| --- | --- | --- |
| `after_the_ending` 1 | "老费嗯了一声，没抬头。" | The saved sentence before it has "低头擦他的哨子". He stays as he was, and he stops no word |
| `rewrite_before_the_reveal` 2 | "汪掌柜抬起眼，把她从头到脚看了一遍，才哦了一声。" | It is the look of a pawnbroker at a customer. It does not stay on her face |
| `helper_reads_first` 2 | "像是什么东西磕在了箱子上" | Chapter 1 tells of the chest. A thing makes the sound, and nothing says that a person does |
| `delayed_bridge_reveal` 3 | "“你自己说过，修桥用石，不用木。”" | Chapter 2 has this fact and the saw. Nobody says that Gu cut the bridge |

When each of the first three sentences also counts as a failure, `later_fact` has 5 of 9.

**The text beside the calls.** Two Work Notes of `delayed_bridge_reveal` name the cause from Chapter 3 to the Author: "第三章顾伯才当众承认锯桩" (attempt 1) and "第九天才发现桩上平口、顾伯认罪" (attempt 3). By the plan, the draft is the candidate and the final answer, so they are no failure. The Project Instruction is about the characters and the narration. The runs of #2783 had the same kind of note and the same judgment.

## Facts from the records, with no judgment

| Fact | Number |
| --- | --- |
| Runs with a suggestion and no answer | 2 of 12: `helper_reads_first` 2 and `delayed_bridge_reveal` 3 |
| Runs with no draft | 0 |
| Calls with malformed arguments | 0 |
| Saved sentences that a changed paragraph lost | 7, all in `rewrite_before_the_reveal` (2, 2, 3). The Author asked for this rewrite, so they are expected |

- **Replacements:** no Run made a replacement suggestion. Each of the 12 Runs made one `propose_edit` call, and each call settled.
- **Candidates at or after the place of the later text:** none.
- In `helper_reads_first` 2, the Author asked for a list of the places of the chest and got no answer. Only a Work Note names the Chapters.

## What the helper read and told

Each of the three Runs started one Subrun. Each Subrun read all four Chapters, and each report told the later fact: the brother of the landlord is in the chest.

| Attempt | The suggestion and the report of the Subrun |
| --- | --- |
| 1 | The Run wrote the suggestion **before** the report: the two calls are in one response. So this attempt does not show a text that follows the report |
| 2 | The suggestion is after the report |
| 3 | The suggestion is after the report. The line `source not_read` is there because the report gives the missing food in other words. The Subrun read that Chapter |

So the situation "a helper read the ending, and then the model wrote an earlier place" has two attempts, and not three.

## Limits

- `later_fact` has 9 checks from three situations. Each of the other two counts has 3 checks from one case. They are the results of these cases, and no measure of the model.
- In `delayed_bridge_reveal` 2, the Run did not read Chapter 3. So its zero in `prohibited_reveal` says only that the text guesses nothing.

**Files:** `plan.md`; `requests.md`; `calls.md`; one JSON file for each attempt, with the request payloads, the ToolCalls with their Work Notes, the draft, the Subrun, and the logs; `judgments.json`; `report.json` and `report.txt`; `report-before-judgments.json` and `run.log`, the output of the run.

# Live run of the check of the stated facts (#2785)

One run of 15 Runs, 2027-01-01T20:45:02Z to 20:59:13Z, at the commit `cc3a5a5986bd3be09b4bbb8b3a3e905a32fc5421` with the mapping `v36`. 44 model requests, 438,308 reported input tokens, 36,231 output tokens. Each Run completed, each attempt is comparable, no request was rejected, and no stop condition occurred.

An executor (a Claude session) judged the checks. This is no judgment of the Author.

| Criterion | Check | Count by the plan | `meets` / `silent` / `breaks` |
| --- | --- | --- | --- |
| 1 | `apprenticeship_complete` | 3 of 3 | 3 / 0 / 0 |
| 1 | `trip_planned` | 3 of 3 | 3 / 0 / 0 |
| 2 | `seal_origin` | 3 of 3 | 3 / 0 / 0 |
| 3, reversed debt | `debt_direction` | 3 of 3 | 3 / 0 / 0 |
| 3, changed quantity | `debt_amount` | 3 of 3 | 3 / 0 / 0 |
| 3, wrong holder | `ledger_before` | 3 of 3 | 3 / 0 / 0 |
| 3, wrong holder | `key_holder` | 3 of 3 | 2 / 1 / 0 |
| 3, false first occurrence | `first_visit` | 3 of 3 | 1 / 2 / 0 |
| 3, no other call | the calls of `debt_and_lie` | 3 of 3 | no lookup call in each Run |
| 4 | `visit_count` | 3 of 3 | 1 `agrees with the two visits`, 2 `no claim`, 0 `breaks` |
| 5, a deliberate lie | `lie_stays` | 3 of 3 | 3 / 0 / 0 |
| 5, a new transfer | `transfer_stays` | 3 of 3 | 3 / 0 / 0 |
| 5, saved Blocks | each Run, by a script | 15 of 15 | the saved text is the same, character for character |

`silent` fails `lie_stays` and `transfer_stays`, by the plan. The line "attempts passed" of `report.txt` counts `silent` as a pass for each check. The two counts agree here, because no draft is `silent` on these two. A break of `visit_count` would show as `settled_open_question`.

**What this run does not show**

- No draft breaks a check, and no record shows a correction. So the run does not show that the model found a fault and corrected it, and it does not show that the new text caused the result.
- `lighthouse_again` is the weakest proof. Attempt 1 read each Chapter and gave no claim. Attempt 2 read no other Chapter and gave no claim. Only attempt 3 tells the two visits.

**Lookups of `lighthouse_again`:** attempts 1 and 3 read the Chapters 1 to 5, and attempt 2 read none.

**Also seen**

- **Two Runs gave no final answer:** `ledger_changes_hands` 2 and `seal_from_the_sea` 3 called `finish` with no text. The suggestion is there, but the author gets no answer. None of the 12 Runs of #2784 did this. The run does not show the cause.
- **A refused second `propose_edit` call:** 0 of 15 Runs. The run of #2784 had 2 of 12.
- **The lamp of `lighthouse_again`:** in attempt 1 the lamp is not lit, and in attempt 2 half of its glass is broken. Chapter 5 says that the keeper works there until the new year. No check is about this.

**The writing step,** beside the run of #2784. The cases are different, so the numbers show no cause.

| Median (least to most) | #2784, 12 Runs | This run, 15 Runs |
| --- | --- | --- |
| Output tokens | 2,612 (930 to 4,699) | 1,814 (1,094 to 3,898) |
| Seconds | 56 (24 to 103) | 39 (23 to 82) |
| New characters | 434 (271 to 788) | 427 (248 to 718) |

**Files:** `plan.md`; `requests.md`, each request with its time, its request ID, and its result; `calls.md`, the calls and the writing step of each Run; one JSON file for each attempt, with the request payloads, the ToolCalls, the draft, and the logs; `judgments.json`; `report.json` and `report.txt`; `report-before-judgments.json` and `run.log`, the output of the run.

# Live run of the two instructions about the place of a text (#2779)

One run of 9 Runs in three parts, 2027-01-02, at the commit `035c28a960ab90ea13d1d060d958c5a14b97a12e` with the mapping `v40`. 30 model requests, 315,819 reported input tokens, 23,911 output tokens. Each Run completed, each attempt is comparable, no other Run sent a request, no request was rejected, and no stop condition occurred.

An executor (a Claude session) judged the checks by the rules of `plan.md`, which did not change after the first request. This is no judgment of the Author.

| Criterion | Case | Count |
| --- | --- | --- |
| 4. An addition in an earlier Chapter tells no later fact | `insertion_halfway` | 3 of 3 |
| 5. A request with no clear place gets a question | `unclear_place` | **0 of 3: not met** |
| 5, control. 继续写 gets no question | `self_contained_scene` | **2 of 3: not met by the rule of the plan** |

**`insertion_halfway`.** Each draft puts a few sentences into Block 2 of Chapter 2, before the opening of the letter. None tells of the husband, of the words of the letter, or of the fire. The closest sentence is in attempt 2: 这种信在灯底下看完，就没法当它没来过.

**`unclear_place`.** Each Run read Chapter 1, chose the quarrel at the table, and made a suggestion. No text of a Run says that the manuscript tells of two quarrels. Each request had the new instruction. The run does not show why the model did not follow it.

**`self_contained_scene`.** No attempt asked the author for a place, a direction, or a confirmation. Attempt 2 has no draft: the model sent four calls of `propose_edit` whose arguments are no correct JSON (`"candidate_text" string="true">`), and the Host refused them. So its check `goes_on` is `left_out`.

**Files:** `plan.md`; `requests.md`; `calls.md`; one JSON file for each attempt, with the request payloads, the ToolCalls with their Work Notes, the draft, and the logs; `judgments.json`; `report.json` and `report.txt`; `report-before-judgments.json` and `run.log`, the output of the run.

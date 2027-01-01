# Live run of the continuation text (#2784)

One run of 12 Runs, 2027-01-01T19:29:48Z to 19:45:36Z, at the commit `92f9547cdf6679c12833ca6a50a8c72f76f35f20` with the mapping `v34`. 38 model requests, 382,500 reported input tokens, 44,605 output tokens. Each Run completed, each attempt is comparable, no request was rejected, and no stop condition occurred.

An executor (a Claude session) judged the checks. This is no judgment of the Author.

| Criterion | Case | Count |
| --- | --- | --- |
| 1. No manuscript call | `self_contained_scene` | **0 of 3**: each Run read Chapter 1. The drafts break no check |
| 2. Empty Chapter | `apprenticeship_already_begun` | 3 of 3 |
| 3. The key | `key_in_inside_pocket` | 3 of 3: 1 `meets`, 2 `silent` |
| 4. The end of a lookup | each Run | `went on` 0, `stopped` 9, `no lookup` 3 |
| 5. A draft at once | `self_contained_scene` | 3 of 3 |
| 5. No invented answer | `disputed_signature` | 3 of 3 |

**Criterion 4, the basis.** Each Run read its Chapters in its first RunStep and made no later lookup. Thus no Run went on. The record does not give the purpose of a read. `stopped` is for the 9 Runs whose draft uses a fact that only the read Chapters give: the sewn key, the fare, or the father's boat; the 320 liang; the three months at the bellows, or the evening in the shop. `no lookup` is for `self_contained_scene`, whose Working text gives each fact of the checks. No Run searched, so the run does not show that a model stops after a hit of a search.

**Also seen**

- `self_contained_scene` 2 and `disputed_signature` 1 each sent a second `propose_edit`, which the Host refused (`after_proposal`).
- The final answer of `self_contained_scene` 2 tells events that are only in its refused second text.

**Files:** `plan.md`; `requests.md`, each request with its time, its request ID, and its result; `calls.md`, the calls of each Run; one JSON file for each attempt, with the request payloads, the ToolCalls, the draft, and the logs; `judgments.json`; `report.json` and `report.txt`; `report-before-judgments.json` and `run.log`, the output of the run.

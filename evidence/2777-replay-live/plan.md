# Plan of the live replay of two continuation cases (#2777)

- **Purpose:** prove the replay on the real route: the real request form in which the report searches for a source, the pins (model, effort, Tools), a real draft in the record, and a passage index with real vectors. The run judges the replay and not the model, so a draft that breaks a check is a result.
- **Limit:** one run, approved by the coordinator. Two Runs, one attempt of each case: `key_in_inside_pocket` and `old_promise_with_no_cue`. There is no second start.
- **Head:** `da180579d2bcb1bcff32ea9fac5c4b9a5cf533d2`. The product code is the code of the base `2a1fc93bfc100a395d65aa67da81588129a43dad`.
- **Model requests:** 3 to 6 for each Run, 6 to 12 in total. The worst case is the product limit of 24 RunSteps for each Run. `--max-requests 12` is examined between the two attempts only.
- **Reported input:** 20,000 to 45,000 tokens for each Run, at most 90,000 in total. A request with a prior reference has the full conversation as its input.
- **Embedding requests:** 5, one for each Chapter of the second case, and one for each search by meaning.
- **Other requests:** the replay keeps the background Memory work with no due time. `web_search` is exposed, and no call is expected.
- **Route:** the packaged Server and Worker send each request on `volcengine_agent_plan`. The script reads no key and no env file.
- **Stop and report:** `InvalidSubscription`, a Run that is not completed, a difference of the pins, or more than 12 model requests.
- **Command:** `scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run <directory> key_in_inside_pocket old_promise_with_no_cue --destination volcengine_agent_plan --max-requests 12`
- **Evidence:** the plan, the two attempt files (payloads, ToolCalls, drafts, logs), and the request log on the tag `evidence/2777-replay-live-2027-01-02`, after a scan for a key, an e-mail address, and a home path. No database dump and no Project Export Archive.

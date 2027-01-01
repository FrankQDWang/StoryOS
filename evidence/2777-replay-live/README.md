# Live replay of two continuation cases (#2777)

One run on 2027-01-01 UTC, 17:31:44 to 17:35:09, at commit `da180579d2bcb1bcff32ea9fac5c4b9a5cf533d2`. Six model requests and five embedding requests. Each request has the observed result of a success.

- `plan.md`: the plan, as it was before the run.
- `requests.md`: each request, with its time, its request ID, its result, and its usage.
- `key_in_inside_pocket-1.json`, `old_promise_with_no_cue-1.json`: one attempt each, as the replay wrote it. Each has the snapshot, the model requests, the ToolCalls, the draft, and the logs of the Server and the Worker.
- `run.log`: the output of the run. It repeats the full report after each report line. The commit `f44f8ae2f8d8f37b46759b9f1384d7c9818232df` removes this fault.
- `judgments.json`: the judgments of the executor, written after the run.
- `report.json`, `report.txt`: the report of that later commit from the same two attempt files, with the judgments. It sent no new request.

The drafts show that the replay works. They are no evidence for a criterion of another ticket.

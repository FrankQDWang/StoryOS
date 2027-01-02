# Evidence of the live comparison of the continuation variants (issue 2826)

The live run of 2027-01-02: 12 situations, 5 variants, 3 attempts, 180 Runs on `doubao-seed-2-1-pro-260915` with the reasoning effort `medium`. This folder has the 150 completed Runs and the one refused attempt of the ten public situations. The two private situations give only aggregate numbers, in `costs.json` and in the pull request.

- `plan.md`: the plan of the run.
- `variants/`: the difference of each variant from the tip `6236c3313f9b`. `combined` is the tip.
- `records/<variant>/<situation>-<attempt>.json`: the sent payloads, the usage, the Tool calls, and the draft. The two long manuscripts are one time in `snapshots/`.
- `logs/`: the log of the Server and of the Worker for each attempt.
- `requests.json`: each request with its time, its response identity, and its result.
- `run.log`: the lines of the command, with no line of a private situation. It shows the stop for the local connection (10:09:06 UTC) and the stop for the quota (10:50:43 UTC).
- `costs.json`: the costs of each variant, with the private situations in the sums.

There is no database dump, no key of the blind sheet, and no judgment.

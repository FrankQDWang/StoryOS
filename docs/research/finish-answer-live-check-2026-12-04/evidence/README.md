# Raw evidence of the live check of #2067 (2026-12-04)

The record is `docs/research/finish-answer-live-check-2026-12-04.md` in pull request #2068. The check has three runs. This tag commit has two parents: the head `520eeb6b1681fa747ffa85c920415a4cee864456` of the third run, and the earlier tag commit `7045788f8d3d4d5ec96e513946e8dd4b6fae511e` of the two first runs (tag `evidence/finish-answer-live-check-2-2026-12-04`). The tag `evidence/finish-answer-live-check-2026-12-04` holds only the first run. This tag `evidence/finish-answer-live-check-3-2026-12-04` holds the three runs.

The second run was necessary because review round 1 changed the text that the model reads and the Host rule for a cut response after the first run. The third run was necessary because review round 2 changed the Host rule at the response with the `finish` call after the second run.

- `request-guard.sql`, `run.sh`, `live.ts`: the request guard and the scripts. The second run added the mode `STORYOS_LIVE_ONLY=QDC` to `live.ts`, which stops after Run C.

First run (the release package of `6362516f`):

- `plan.md`: the plan, also on the issue before the first live request.
- `run/`: the first part (Q1, Q2, D, C, and Run S, which the stop rule of the plan stopped).
- `run-s/`: the second part (Run S alone, in a new Conversation of a new database, with `STORYOS_LIVE_ONLY=S` and `STORYOS_LIVE_MODEL_CAP=30`).
- `rehearsal/`: the rehearsal on `host_fake`.

Second run (the release package of `ba7e920c`):

- `plan-2.md`: the plan, also on the issue before the first live request of the second run.
- `run-2/`: the first part (Q1, Q2, D, C in one Conversation, with `STORYOS_LIVE_ONLY=QDC` and `STORYOS_LIVE_MODEL_CAP=16`).
- `run-2s/`: the second part (Run S alone, in a new Conversation of a new database, with `STORYOS_LIVE_ONLY=S` and `STORYOS_LIVE_MODEL_CAP=9`).
- `rehearsal-2/`: the rehearsal of the first part on `host_fake`.

Third run (the release package of `520eeb6b`):

- `plan-3.md`: the plan, also on the issue before the first live request of the third run.
- `run-3/`: the first part (Q1, Q2, D, C in one Conversation, with `STORYOS_LIVE_ONLY=QDC` and `STORYOS_LIVE_MODEL_CAP=10`).
- `run-3s/`: the second part (Run S alone, in a new Conversation of a new database, with `STORYOS_LIVE_ONLY=S` and `STORYOS_LIVE_MODEL_CAP=6`).
- `rehearsal-3/`: the rehearsal of the first part on `host_fake`.

Each run folder has the script log (`loader.log`), the Server log, the Worker log, the wire payloads (`wire/M<n>.json`, in the order of the Model Attempts), the Model Attempts with their items, the ToolCalls, the stored Runs, the guard log, and `measures.json`. The tag holds no database dump, no Project Export Archive, and no key.

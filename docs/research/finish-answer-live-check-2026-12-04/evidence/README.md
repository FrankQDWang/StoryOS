# Raw evidence of the live check of #2067 (2026-12-04)

The record is `docs/research/finish-answer-live-check-2026-12-04.md` in pull request #2068. The check has two runs. This tag commit has two parents: the head `ba7e920cb3c0731aa5869d21ead5f8012c0ca612` of the second run, and the earlier tag commit `f5f77dbb713a534b5117d32893233a70de7378ba` of the first run, whose parent is the head `6362516f10cdebcc1c6ddab67efb27f4a1248f7b`. The earlier tag `evidence/finish-answer-live-check-2026-12-04` holds only the first run. This tag `evidence/finish-answer-live-check-2-2026-12-04` holds the two runs.

The second run was necessary because review round 1 changed the text that the model reads and the Host rule for a cut response after the first run. The times and the repeat check of criterion 18 come from the second run.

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

Each run folder has the script log (`loader.log`), the Server log, the Worker log, the wire payloads (`wire/M<n>.json`, in the order of the Model Attempts), the Model Attempts with their items, the ToolCalls, the stored Runs, the guard log, and `measures.json`. The tag holds no database dump, no Project Export Archive, and no key.

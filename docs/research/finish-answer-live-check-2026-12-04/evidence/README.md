# Raw evidence of the live check of #2067 (2026-12-04)

The record is `docs/research/finish-answer-live-check-2026-12-04.md` in pull request #2068. The product is the release package of the clean head `6362516f10cdebcc1c6ddab67efb27f4a1248f7b` of that pull request. This tag commit has that head as its parent.

- `plan.md`: the plan, also on the issue before the first live request.
- `request-guard.sql`, `run.sh`, `live.ts`: the request guard and the scripts.
- `run/`: the first part (Q1, Q2, D, C, and Run S, which the stop rule of the plan stopped).
- `run-s/`: the second part (Run S alone, in a new Conversation of a new database, with `STORYOS_LIVE_ONLY=S` and `STORYOS_LIVE_MODEL_CAP=30`).
- `rehearsal/`: the rehearsal on `host_fake`.

Each folder has the script log (`loader.log`), the Server log, the Worker log, the wire payloads (`wire/M<n>.json`, in the order of the Model Attempts), the Model Attempts with their items, the ToolCalls, the stored Runs, the guard log, and `measures.json`. The tag holds no database dump, no Project Export Archive, and no key.

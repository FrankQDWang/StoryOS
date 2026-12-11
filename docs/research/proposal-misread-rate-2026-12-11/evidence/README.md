# Raw evidence of the measurement of #2070 (2026-12-11)

The record is the result comment on issue #2070. The plan is `plan.md`, also on the issue before the first live request. The product is the release package of `make release-package` on clean `main` `734e5c08f8ddd1d1d3511defbb5ede546fcf5a9b` (tree `584759237fd30af3de18625240e67165a8e68905`), Registration `018f0000-0000-7001-8000-00000000fa33`, mapping `storyos.volcengine-agent-plan.responses.create.v18`, effort `medium`. This tag commit has one parent: that `main` commit.

- `request-guard.sql`, `run.sh`, `live.ts`: the request guard and the scripts, from the tag `evidence/finish-answer-live-check-3-2026-12-04`. The changes: five repetitions of Q1, D, C (no Q2 and no S); the wire file name `wire/R<n>-<Run>-M<k>.json` and `wire-index.json`; the refusal and the refused candidate of each `propose_edit` call in `measures.json`; the guard counts the Runs of the author for each Project (3), and in all (15), and it refuses each Subrun.
- `run/`: the live run (one disposable database, five Projects, 15 Runs of the author, 31 model requests).
- `rehearsal/`: the rehearsal on `host_fake` with the same scripts.

Each run folder has the script log (`loader.log`), the Server log, the Worker log, the wire payloads (`wire/R<n>-<Run>-M<k>.json`: repetition n, Run, the k-th Model Attempt of the Run), `wire-index.json`, the Model Attempts with their items, the ToolCalls, the stored Runs, the guard log, and `measures.json`. `run/requests.json` is the log of each live request: the time (from the guard log), the Model Attempt, the response reference of the provider, the state, the mapping, the Registration, the effort, and the reported tokens.

The tag holds no database dump, no Project Export Archive, and no key. Each file was examined for a key, an e-mail address, and a home path with `grep`: key words (bearer, authorization, api key, secret, password, access key), an e-mail pattern, home and temporary paths, and each token of 32 or more characters that is not a UUID or a reference of the provider. The only hit is the test-only Command Challenge secret constant of `run.sh`.

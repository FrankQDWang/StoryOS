# Raw evidence of the Memory reference probe (2026-12-17)

This is a probe on a local trial branch (TRIAL-USED-MEMORY, never merge). The plan is `plan.md`, with its addendum before round 2. The cases, the chapter, the Memory entries, and the expected entry and sentence of each case are in `cases.json`. The results are in `results.md` and `results.json` (from `python3 -I analyze.py . round1=run-1,run-1b,run-1c round2=run-2`).

- Product: the release package of the trial branch. Round 1: the trial commits up to the cases commit. Round 2: the same, with the changed Host sentence. Registration `018f0000-0000-7001-8000-00000000fa33` (`doubao-seed-2-1-pro-260915`), mapping `storyos.volcengine-agent-plan.responses.create.v20`, effort `medium`.
- `run.sh`, `live.ts`, `request-guard.sql`: the scripts and the request guard, from the measurement of #2070 (tag `evidence/proposal-misread-rate-2026-12-11`). The changes: one Project with one Chapter and the Memory seed of `cases.json`; one new Conversation for each Run; the guard keeps the due time of background Memory work empty and permits 2 Subruns; the script also stops on the SQL state `P0001` in the Worker log.
- `rehearsal/`: the rehearsal on `host_fake` (16 Runs, 16 fake requests).
- `run-1/`, `run-1b/`, `run-1c/`: round 1 on three disposable databases. N1 (run-1) and N3 (run-1b) called `web_search`; the guard refused the Exa exchange, and these Runs did not end. N1b and N3b replace them.
- `run-2/`: round 2 on one disposable database.
- `requests.json`: each of the 74 live model requests (38 in round 1, 36 in round 2): the time from the guard log, the Model Attempt, the response reference of the provider, the state, the mapping, the Registration revision, and the reported tokens.

The directory has no database dump, no Project Export Archive, and no key. Each file was examined with `grep` for key words, an e-mail pattern, home and temporary paths, and each token of 32 or more characters that is not a UUID or a reference of the provider. The only hits are the word "secret" in the model reasoning summaries about the story and the test-only Command Challenge secret constant of `run.sh`.

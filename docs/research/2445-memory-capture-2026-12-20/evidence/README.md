# Chapter capture trial for issue 2445, 2026-12-20

The [request plan](https://github.com/FrankQDWang/StoryOS/issues/2445#issuecomment-7886438262) came before the live requests.
The source at the start of this ticket was `840848ed2d116e8dc3a06f2c63a3e0397340aaad`, tree
`af7973da120aa9e8254edeac3cea117425be525f`. This is the only parent of the evidence commit.
The only difference from the verified package source `f38d353e8d089c39da4c425affe6e283c68c1bb6`,
tree `014bc9691cd4d8f0fc37ce5451b3e6be4417d51f`, is the report of #2444.
The Web manifest of the package was `sha256:e51cf7276b52bf6f8e0a916abdabef53aee3a1db9ac0d815293019e85fafa35a`.

Run `python3 score.py` in this directory to check the four forced outcomes and reproduce `scores.json` offline.
The human readings in `readings.json` map the targets in `cases.json` to the positions of the accepted rows.
The same row can give both teachers when it distinguishes the two people in N.
Each reading uses only those rows and the initial entry. Read the rows in the corresponding `measure.json`.
A further live trial needs a new decision.

- `cases.json` holds the fictional fixture, starting entry, goals, pairs and trial order.
  The letters N, R, C and E identify the cases. The digit identifies the repeat. The last letter gives the wording.
- `guard.sql`, `run.mjs` and `batch.sh` adapt the disposable guard and setup from #2444.
  The fixture has the form of the HTTP harness helper `seedMemoryEntry`. Only the Chapter schedule could become due.
  Each new database had one author Run and one Chapter capture.
- The host fake directories `rehearsal/corrected`, `rehearsal/limit`, `rehearsal/empty` and `rehearsal/conflict`
  used controlled calls. The other four rehearsals N1A, R1B, C1A and E1B checked the setup only.
- Each directory below `live` holds one trial. `measure.json` gives the initial entry, capture ID, Run ID, Run status,
  capture outcome and accepted observations. Intervals are in milliseconds. The capture interval covers one
  invocation of the one-pass Worker after the scheduling pass. The two earlier invocations have separate times.
- Each `requests.json` gives the dispatch record times, Model Attempt IDs, response references, usage,
  results and returned items. The wire files M1, M2 and later have the exact stored request bodies.
  The `run_kind` distinguishes setup from capture. The guard log and ToolCalls link the requests and results.
  The Server, author Worker, scheduling Worker and capture Worker have separate logs.

The review covered each added file. The script creates a random Challenge secret at run time and does not record the value.
No local settings file, private manuscript, database dump or Project Export Archive is in this evidence.

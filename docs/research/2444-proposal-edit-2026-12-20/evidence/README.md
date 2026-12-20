# Proposal edit trial, 2026-12-20

The [plan](https://github.com/FrankQDWang/StoryOS/issues/2444#issuecomment-7886115082) came before the live requests.
The package of `make release-package` used commit `f38d353e8d089c39da4c425affe6e283c68c1bb6`,
tree `014bc9691cd4d8f0fc37ce5451b3e6be4417d51f`, and Web manifest
`sha256:e51cf7276b52bf6f8e0a916abdabef53aee3a1db9ac0d815293019e85fafa35a`.
The evidence commit has that source commit as its only parent.

Run `python3 score.py` in this directory to compute `scores.json` from the stored results without a model request.
The old plan covers only the finished trial. A new live trial needs a new decision.

- `cases.json` holds only new fictional text and the order of the trial. S and M mean one and two edits.
  The number gives the pair. A has the goal. B adds the example.
- `guard.sql` uses the disposable guard of #2406 with one Run and at most six model requests per database.
  `run.mjs` prepares one Chapter with public commands and runs the packaged Worker once. `batch.sh` ran the 12 live cases.
- The four `rehearsal` directories each used a new disposable database and the host fake.
  The `misplaced` and `valid` cases use the same one-edit goal and a controlled ToolCall.
  The two other cases test the public setup only. No rehearsal sent an external request.
- The 12 `live` directories each hold one independent Run. Each directory has the exact stored wire bodies
  (`M1.json` and `M2.json`), `requests.json` with dispatch record times, Model Attempt IDs, results,
  returned items and usage, `tool-calls.json`, `guard.json`, the Server and Worker logs and `measure.json`.
  This last file holds the measured interval, Block IDs, Validation Receipt status and candidate texts.
  It has no full copy of a public read. No Proposal was accepted.
- The guard and the requests give 24 live decisions, zero retrievals and no other Run.
  All 12 first edits opened the exact Proposal. No live refusal gave a chance to compare correction.

The review checked every added file for credentials, e-mail addresses, local paths, unexpected identifiers
and private content. The setup generates a random Challenge secret at run time. It does not record the value.
The evidence includes no database dump, Project Export Archive or local settings file.

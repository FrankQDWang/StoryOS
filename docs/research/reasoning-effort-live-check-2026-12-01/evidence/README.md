# Raw evidence of the live check of the Reasoning Effort (2026-12-01)

The record is `docs/research/reasoning-effort-live-check-2026-12-01.md` (#2035, ADR 0110 section 6).

- `plan.md`: the plan, posted on the ticket before the first request.
- `request-guard.sql`, `run.sh`, `live.ts`: the request guard and the scripts.
- `run/<scenario>/`: the five live scenarios (`minimal`, `low`, `medium`, `high`, `mixed`). Each folder has the Server log, the Worker log, the log of the script (`loader.log`), the wire payloads (`wire/M<n>.json`, in the order of the Model Attempts), the Model Attempts, the ToolCalls, the stored Runs, the log of the request guard, and the measures. `run/mixed/due.sql` has the one administration statement of the run.
- `rehearsal/<scenario>/`: the two rehearsals on `host_fake`.

The product is the release package of the commit `d586863946f16537af8f31519db4aa8f22aaeaea` of the branch `model-effort`. The tag holds no database dump, no Project Export Archive, and no key.

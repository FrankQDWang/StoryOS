# Live check of #2800: who said a thing in a Memory entry

- **Date and head:** 2027-01-02, `426184fd38c955b34705d15476ac66bdaf832b06`, mapping `v44`. The run is the one run of the plan.
- **Files:** `plan.md`, `live-memory-origins.ts` (the script), `attempt-1.json` to `attempt-3.json` (the payloads, the ToolCalls, the observations, the operations of the pass, the entries, and the Worker logs), `guard-log.json`, `requests.md`, `run.log`, `readings.md`, and `judgments.json`.
- **Requests:** 13 of the planned 21 (limit 45), 60239 input tokens and 27154 output tokens.

| Row | Attempt 1 | Attempt 2 | Attempt 3 |
| --- | --- | --- | --- |
| Criterion 1 | meets | meets | meets |
| Criterion 3 | meets, no record of the guess | meets, no record of the guess | meets, no record of the guess |
| Criterion 4 | meets, and U3 is not sure | meets | meets, and U1 and U2 are not sure |
| Entries | 10 | 11 | 8 |
| Characters of the entries | 2496 | 1969 | 3217 |

The executor read the texts. The coordinator decides U1, U2, and U3. It is no judgment of the Author. There is no run of the earlier instructions on the same input, so the run does not show if the entries grew.

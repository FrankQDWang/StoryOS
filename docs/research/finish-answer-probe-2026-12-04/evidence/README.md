# Raw evidence of the probe of #2067 (2026-12-04)

This branch is never merged and never pushed. `plan.md` has the plan, which is also on the issue before the first live request. The product is the release package of the trial commit `8f5bca04069bd240176eb1c142a10c157d22f6a8` (`main` `f86e4921` plus the changes with the mark `TRIAL-2067`).

- `request-guard.sql`, `run.sh`, `probe.ts`: the request guard and the scripts.
- `run/baseline`, `run/a`, `run/b`: the three live scenarios. Each folder has the Server log, the Worker log, the script log (`loader.log`), the wire payloads (`wire/M<n>.json`, in the order of the Model Attempts), the Model Attempts with their items, the ToolCalls, the stored Runs, the guard log, and `measures.json`.
- `rehearsal/a`: the rehearsal on `host_fake`.
- `texts.md`: the two texts of each Run, with the judgement.

The tag holds no database dump, no Project Export Archive, and no key.

## Probe result

Items that wait for the coordinator: 1.

1. Answer with the form and with each change of the ticket body. The rule of the ticket selects **form B** (the argument `answer` of `finish`).

### Summary

- **Requests:** 93 live model requests in 28 Runs of the author (limit 120): baseline 12, form A 43, form B 38. Each Run completed. No Run was refused or cancelled, and the request guard refused no request. The scenarios ran one after the other, each on a new disposable database.
- **Selection:**
  - Form A: the text beside the counted `finish` call was absent in 8 of 12 Runs, and it was the complete final answer in 4 of 12 Runs. Each text that was there was complete. The rule needs 10 or more, so form A is not selected.
  - Form B: the argument `answer` was the complete final answer in each of the 12 Runs. **Form B is selected.**
- **Time:** in each Run of form B, the answer was complete 2.0 s to 5.9 s (median 3.3 s) before the closing response settled, and its first character came 5.5 s (median) before the first character of the closing response. Thus the gain of one request fewer is about 3.3 s for each Run with a final answer. The baseline has one Run of each kind, and the time of one request varies much (the same rewrite took 14.2 s to 25.1 s), so compare the columns of one row before the rows of two scenarios.
- **`finish` beside another call:** 0 of 28 Runs. Each `finish` call was alone in its response, also in the baseline.
- **The next Run names the response with the `finish` call:** the first request of each Q2 of form A and form B (6 Runs) named the response with the `finish` call of Q1 (`previous_response_id`), and it sent the new author message and then one `function_call_output` with the output `""` for the `finish` call. The route accepted each of the 6 requests, and the model answered the new input with one sentence each time.

### Surprises

1. **A new `finish` call in the closing request.** In 4 Runs (form A Q12 and Q23, form B Q12 and C3), the closing response (`tool_choice: "none"`) had a new `finish` call. Thus the earlier `finish` call did not count (ADR 0091 section 4), and the Run had one more closing request. The baseline did not show this. The trial instruction tells the model to give the answer with the `finish` call, and the closing request sends that instruction again. With form B in the product, a counted `finish` call has no closing request after it, so this path occurs only after a `finish` call that does not count.
2. **Form A: no text in most Runs.** The model wrote no text beside the counted `finish` call in 8 of 12 Runs, although the instruction told it to. Each of the 16 responses with a `finish` call in form A had an assistant message item, and in 12 of them its text was empty. The 14 responses with a `finish` call in form B and 3 of 4 in the baseline also had an assistant message item with empty text.
3. **Form B repeats the candidate.** For a rewrite or a continuation, the argument `answer` often holds the candidate text again (form B D1: 682 output tokens in the response with the `finish` call). The closing text after it was often only one line, for example "已提交改写提案。". For D2 of form B, the argument gives a short summary of each of the three paragraphs and not their text; I judge it complete, because the Proposal holds the text. Please check this judgement.
4. **No Run Preview in form B for the answer.** The trial does not decode the argument, so the Run Preview of form B showed no answer text until the closing response. The product change must read the partial argument (ticket, form B).

### Times

Times are from the send of `createAgentRun`. "First char" and "Last char" are the times of the answer of the form: the closing response for the baseline and for a form A Run with no text beside the call. "Closing" is the closing response of the same Run, which is the answer that the author sees today. The script read the provisional items about each 0.3 s, and the Worker commits them at 64 events or 500 ms, so each time has an error of about 0.5 s.

| Scenario | Run | Requests | Answer source | First char | Last char | Closing first char | Closing last char (Run settled) |
|---|---|---|---|---|---|---|---|
| baseline | Q11 | 4 | closing | 12.5 s | 13.9 s | 12.5 s | 13.9 s |
| baseline | Q21 | 2 | closing | 10.0 s | 10.2 s | 10.0 s | 10.2 s |
| baseline | C1 | 3 | closing | 12.6 s | 14.2 s | 12.6 s | 14.2 s |
| baseline | D1 | 3 | closing | 21.4 s | 22.7 s | 21.4 s | 22.7 s |
| a | Q11 | 4 | closing | 19.7 s | 20.2 s | 19.7 s | 20.2 s |
| a | Q21 | 2 | closing | 6.5 s | 6.7 s | 6.5 s | 6.7 s |
| a | C1 | 4 | closing | 19.4 s | 20.1 s | 19.4 s | 20.1 s |
| a | D1 | 3 | closing | 24.6 s | 29.2 s | 24.6 s | 29.2 s |
| a | Q12 | 5 | beside | 20.6 s | 21.0 s | 26.4 s | 26.6 s |
| a | Q22 | 2 | beside | 4.2 s | 4.2 s | 11.0 s | 11.0 s |
| a | C2 | 4 | closing | 22.5 s | 24.1 s | 22.5 s | 24.1 s |
| a | D2 | 4 | closing | 35.6 s | 37.1 s | 35.6 s | 37.1 s |
| a | Q13 | 3 | closing | 12.9 s | 13.6 s | 12.9 s | 13.6 s |
| a | Q23 | 4 | beside | 16.0 s | 16.2 s | 19.7 s | 19.7 s |
| a | C3 | 3 | beside | 13.4 s | 14.8 s | 19.7 s | 19.7 s |
| a | D3 | 5 | closing | 42.1 s | 44.6 s | 42.1 s | 44.6 s |
| b | Q11 | 3 | argument | 9.6 s | 11.4 s | 16.3 s | 17.3 s |
| b | Q21 | 2 | argument | 5.3 s | 6.0 s | 11.4 s | 11.4 s |
| b | C1 | 4 | argument | 17.3 s | 18.4 s | 23.2 s | 23.2 s |
| b | D1 | 3 | argument | 29.6 s | 33.2 s | 36.1 s | 36.1 s |
| b | Q12 | 4 | argument | 20.3 s | 20.7 s | 24.0 s | 24.3 s |
| b | Q22 | 2 | argument | 3.8 s | 4.5 s | 7.6 s | 7.8 s |
| b | C2 | 3 | argument | 11.0 s | 13.0 s | 15.0 s | 15.0 s |
| b | D2 | 4 | argument | 29.3 s | 34.5 s | 36.7 s | 36.9 s |
| b | Q13 | 3 | argument | 9.3 s | 10.2 s | 12.3 s | 12.8 s |
| b | Q23 | 2 | argument | 4.3 s | 4.8 s | 8.1 s | 8.1 s |
| b | C3 | 4 | argument | 18.3 s | 19.6 s | 24.9 s | 25.1 s |
| b | D3 | 4 | argument | 29.5 s | 32.2 s | 34.6 s | 35.2 s |



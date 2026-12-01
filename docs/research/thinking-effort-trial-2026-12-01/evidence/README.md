# Raw evidence of the thinking effort trial of 2026-12-01

The author approved the trial on 2026-12-01 in conversation. `plan.md` has the plan. This branch is never merged.

- **Product:** `main` `f60e5fb037bfe8265c35fd7ffe1f6bd7413ca63d` plus the two changes with the mark `TRIAL-7c1e`: the adapter puts `reasoning.effort` from the Worker variable `STORYOS_TRIAL_REASONING_EFFORT` into each request of a Run of the author, and it writes the reported usage to the Worker log.
- **Requests:** 48 live model requests in 16 Runs of the author. No embedding request and no Exa exchange.
- **`run/default`, `run/low`, `run/minimal`:** the first pass. The three levels ran at the same time, each with its own database. Each directory has the Server log, the Worker log, the loader log, the wire payloads `wire/M*.json`, the Model Attempts, the ToolCalls, the Run rows, the guard log, and `measures.json` (not for `low`, which stopped at the refused Run D).
- **`run/repeat-default`, `run/repeat-minimal`, `run/repeat-low`:** the repeats, one level after the other. From about 09:53:16Z to 09:54:41Z the route took 30 to 80 s for each request of the first pass, also for a request with 18 output tokens. This changed Run A of `default` and of `minimal` and Run B of `low`. The repeats ran these Runs again, and Run D of `low`.
- **Usage lines:** each line of a Worker log that starts with `[TRIAL-7c1e] usage` has the reported usage of one response, with `output_tokens_details.reasoning_tokens`, and the `reasoning` object that the route returned.

## Times

Each cell is the time to the first result of the Run and the time to the settlement, from the send of the command. Run A has no Proposal.

| Run | `default` | `low` | `minimal` |
| --- | --- | --- | --- |
| A, a question that needs Chapter 1 | - / 14.6 s (repeat) | - / 11.5 s | - / 9.4 s (repeat) |
| B, an exact small change | 7.4 / 16.9 s | 8.7 / 16.1 s (repeat) | 4.1 / 11.6 s |
| C, a rewrite of one paragraph | 50.9 / 65.8 s | 16.8 / 26.3 s | 8.3 / 16.8 s |
| D, a continuation of three paragraphs | 47.3 / 66.0 s | no Proposal in two Runs | 9.3 / 15.6 s |

Reasoning tokens of the request that wrote the change: `default` C 2,053 and D 1,476; `low` C 400 and D 608; `minimal` 0.

## Run D of `low`

- **First pass:** the request at position 0 is a settled `propose_edit`. The response at position 1 has text and no function call (`tool_choice` is `required`). The request at position 2 has `"input": []`, the route refused it, and the Run is `refused` with `destination_refused` (`run/low/wire/M10.json` to `M12.json`).
- **Repeat:** the responses at positions 0 and 1 have text and no function call. The Host sent the full author request again each time. Position 2 is `finish`, and the final answer has the three paragraphs as text. The Run opened no Proposal (`run/repeat-low/wire/M4.json` to `M7.json`).

## Texts for the author

The author read the candidate texts of Runs C and D with no level names. For C: 甲 = `minimal`, 乙 = `default`, 丙 = `low`. For D: 甲 = `low` (first pass), 乙 = `minimal`, 丙 = `default`. The author said that each text is poor and that the cause is the model and the prompt, not the effort, and made no choice between the levels.

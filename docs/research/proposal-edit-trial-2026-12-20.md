# Proposal quality after an edit refusal, 2026-12-20

**Keep the current behavior.** All 12 live Runs gave an exact Proposal on the first edit call.
An example in the fictional author message increased reported input in every pair.
No live call needed correction. The trial gives no estimate of the correction rate.

## Question and controls

[Issue 2444](https://github.com/FrankQDWang/StoryOS/issues/2444) concerns a private Run trace observed on 2026-12-20.
The failure was a refusal of malformed `propose_edit` arguments. The call put `summary` inside a change
and omitted it at the top level. The [current parameters](../../crates/storyos-core/src/propose_edit.rs)
require one `summary` beside `changes`. A change takes only `block_id`, `candidate_text` and `explanation`.
A past refusal does not predict the behavior of the live model today.

I forced the two forms through the packaged Worker with the host fake on two new disposable databases.
Each case had the same fictional text, target position, replacement and explanation.
The [fictional reproduction](https://github.com/FrankQDWang/StoryOS/blob/6c1bd9e5cfd254aea0e4163cfceaea1b685d0ff1/docs/research/2444-proposal-edit-2026-12-20/evidence/rehearsal/misplaced/tool-calls.json)
put the summary in the same wrong location. The Host refused the edit at intake with `intake_malformed`.
It settled the `finish` call in that response but kept the Run open and withheld the answer.
The [next request](https://github.com/FrankQDWang/StoryOS/blob/6c1bd9e5cfd254aea0e4163cfceaea1b685d0ff1/docs/research/2444-proposal-edit-2026-12-20/evidence/rehearsal/misplaced/M2.json)
told the model to correct the refused call and then call `finish` again.
The fake called only `finish`. The Run completed with no Proposal despite the opportunity to correct the edit.
With the summary at the top level, the first edit call settled and the Proposal had the intended candidate
and a Validation Receipt. The other two [rehearsals](https://github.com/FrankQDWang/StoryOS/tree/6c1bd9e5cfd254aea0e4163cfceaea1b685d0ff1/docs/research/2444-proposal-edit-2026-12-20/evidence/rehearsal)
checked setup only. S1A used the single edit goal alone. M1B used the multiple edit goal with the example.
The fake called only `finish` in each. None of these four rehearsals contributes to the live correction rate.

## Matched live Runs

I posted the [plan](https://github.com/FrankQDWang/StoryOS/issues/2444#issuecomment-7886115082)
before the first live request. It called for 12 Runs and an expected 24 requests.
Each Run allowed six requests in all, including automatic requests and each Retrieve, for a total limit of 72.
The 24 actual requests were decisions. There were no retrievals, extra Runs, guard refusals or provider errors.
All 24 requests had a response reference and reported usage. Their dispatch records span 11:47:06 to 11:49:10 UTC.

I used the package of `f38d353e8d089c39da4c425affe6e283c68c1bb6` on the
[local real model route](../operations/local-real-model-route.md).
The [Registration](../../crates/storyos-core/src/tool_loop_profile.rs) was
`018f0000-0000-7001-8000-00000000fa36`, with model `doubao-seed-2-1-pro-260915`,
mapping `storyos.volcengine-agent-plan.responses.create.v21` and medium effort.
Each trial started with a new disposable database, Project, three-paragraph Chapter and Conversation.
Only the author Run of that trial could start. The guard blocked background work and external Tools.

- S changed a description of a box in the first paragraph.
- M made that change and changed a bridge name in the third paragraph.
- Both tasks protected every other character, the count of bells in the middle paragraph, punctuation and order.
- A asked for one Proposal, correction on refusal, then `finish`. B added one argument example with the summary at the top level.

The order was S1 AB, M1 BA, M2 AB, S2 BA, S3 AB, M3 BA.
The first wire bodies in each pair matched after removal of the example and replacement of instance IDs.
The Tool definitions and model settings matched across all 24 requests.
The Host instructions matched across the 12 first requests and across the 12 continuations.
Each second request used the response reference of the first.

## Results

In each of S-A, S-B, M-A and M-B, all three first `propose_edit` calls settled and opened a Proposal
with a Validation Receipt. Each candidate matched its target Block ID and full expected text.
All 18 requested changes were present, with zero extra or altered changes. Each next call was `finish`.
No one accepted a Proposal. All 12 source Chapters kept the original Block IDs and text.

The first input difference was the example. In the first edit arguments, the summary wording differed
in every pair. The positions and candidate texts matched in all six pairs. Neither arm repeated the historical error.
There were zero live refusals with a later chance to correct the edit and zero without that chance.
A correction needs a later request with the refusal result and an edit attempt still available.
The denominator is zero for both a valid correction and an exact correction. The forced case cannot supply a live rate.

Each cell gives A / B. Time runs from submission to the exit of the one-pass Worker on a shared Mac.
Usage sums both requests of the Run, including the continuation.

| Pair | Time (ms) | Reported input tokens | Reported output tokens |
| --- | ---: | ---: | ---: |
| S1 | 8,167 / 7,879 | 13,196 / 13,390 | 279 / 288 |
| S2 | 7,924 / 7,509 | 13,204 / 13,375 | 298 / 288 |
| S3 | 6,556 / 7,060 | 13,198 / 13,394 | 271 / 283 |
| M1 | 8,250 / 7,788 | 13,284 / 13,456 | 371 / 384 |
| M2 | 8,186 / 9,858 | 13,291 / 13,457 | 389 / 400 |
| M3 | 7,779 / 8,992 | 13,283 / 13,451 | 375 / 381 |
| Total | 46,862 / 49,086 | 79,456 / 80,523 | 1,983 / 2,024 |

B used 166 to 196 more input tokens per pair. This exceeds the largest input range of 19 tokens
in the three repeats of any one task and arm. B used 1,067 more input tokens in all.
Output rose by 41 tokens in total but fell by 10 in S2. The output ranges overlap for each task.
B was faster in three pairs and slower in three. The median paired difference was 108 ms more for B,
with differences from 462 ms less to 1,672 ms more. The times do not show a consistent gain.

The main limitation is that both direct replacement tasks already succeeded without an example.
A more difficult task could give a refusal. Evidence of more exact first Proposals or better correction
without unwanted edits could change the decision. This trial gives no reason to change the prompt,
the registered profile, validation or the three-refusal limit. Reversal requires no product action.

## Evidence

The reviewed tag [`evidence/2444-proposal-edit-2026-12-20`](https://github.com/FrankQDWang/StoryOS/tree/6c1bd9e5cfd254aea0e4163cfceaea1b685d0ff1/docs/research/2444-proposal-edit-2026-12-20/evidence)
holds the plan, cases, guard, scripts, wire bodies, Model Attempt IDs and times, ToolCalls, measurements,
and Server and Worker logs. Run `python3 score.py` in the evidence directory to recompute the scores offline.

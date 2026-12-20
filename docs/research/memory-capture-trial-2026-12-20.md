# Memory capture after an invalid observation, 2026-12-20

**Keep the current behavior.** Both versions of the fictional passages met all 12 capture goals.
No live capture repeated the historical refusal. A valid empty result and a capture that reached the step
limit both had a completed Run in the controlled tests. The capture outcome and the accepted observations
distinguish them.

## Historical observation and control

A private trace observed on 2026-12-20 motivated [issue 2445](https://github.com/FrankQDWang/StoryOS/issues/2445).
An observation of a fact had a non-null `entry`. The same type of call repeatedly gave `observation_invalid`.
The Run completed but the capture reached `step_limit`. Only the failure pattern informed this trial.

A [Memory Observation](../glossary/artifact-and-provenance.md) is a record that waits for consolidation.
The [Host validation](../../crates/storyos-core/src/record_memory_observations.rs) requires a null `entry`
and a null `reason` on a fact. A conflict needs the number of a current entry of the author and a reason.
A refused list creates no Memory Observation. The ToolCall record keeps the refusal and its result text.
I tested this with fresh fictional Chapters and the packaged host fake.

| Controlled input | Run status | Capture outcome | Accepted observations |
| --- | --- | --- | --- |
| Fact with entry 1, then the same fact with only `entry` set to null | completed | `observations_recorded` | One relationship after `observation_invalid` |
| The same invalid fact in each of eight steps | completed | `step_limit` | None, after eight refusals |
| [Conflict with entry 1 and the reason](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/rehearsal/conflict/measure.json) | completed | `observations_recorded` | One conflict |
| [Empty list](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/rehearsal/empty/measure.json) | completed | `no_observation` | None, as intended |

See the [corrected call](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/rehearsal/corrected/tool-calls.json),
the [eight refusals](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/rehearsal/limit/tool-calls.json)
and the [settlement at the limit](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/rehearsal/limit/measure.json).
Of the eight rehearsals, only the four in the table tested the outcomes.
The other four, N1A, R1B, C1A and E1B, tested setup only. The [eight-step limit](../../crates/storyos-core/src/agent_run_kind.rs)
and [capture outcome rule](../../crates/storyos-core/src/memory_capture.rs) explain why the two zero-row results differ.
Of the two zero-row controls, only the empty list completed the capture task.

## Matched live Runs

The [request plan](https://github.com/FrankQDWang/StoryOS/issues/2445#issuecomment-7886438262)
came before the first live request. Integration commit `840848ed2d116e8dc3a06f2c63a3e0397340aaad` differs
from the package source `f38d353e8d089c39da4c425affe6e283c68c1bb6` only by the report of #2444.
I used that package on the [local Agent Plan route](../operations/local-real-model-route.md) with Registration
`018f0000-0000-7001-8000-00000000fa36`, model `doubao-seed-2-1-pro-260915`,
mapping `storyos.volcengine-agent-plan.responses.create.v21` and medium effort.

Each trial had its own disposable database. A short Run of the author on an empty Chapter permitted scheduled capture.
A fixture then gave the Project one relationship entry of the author, number 1.
Two people share the name Zhong Jia. The paper cutter is Yu Yun's older sister. The clockmaker is no relative.
I wrote the passage with an Author Edit and made only its Chapter schedule due.
One Worker pass started the capture. A second pass ran it. I stopped before consolidation.
The fixture, guard and schedule time changes applied to the disposable database only.

I compared three pairs for each task. A used indirect wording. B made the same facts explicit in the fictional passage.
Each pair had the same character count. The [capture instructions](../../crates/storyos-adapter-volcengine-responses/src/capture_wire.rs)
and the Tool definitions came from the package.

| Case | Expected result |
| --- | --- |
| N, same name | The paper cutter studies under Fan Mo and the clockmaker under Gan Miao. One relationship row can cover both assignments. |
| R, existing relationship | One new relationship. The paper cutter teaches Xi Ya. The sister relation can give context. A separate repeat is a duplicate. |
| C, conflict | One conflict on entry 1 about which sister is older. The Chapter calls the paper cutter the younger sister. |
| E, no new fact | A settled empty list and `no_observation`. |

I read the accepted rows by position for each capture. The score counts missing targets, unsupported additions,
duplicates and a wrong record form separately. A complete result needs all targets in the expected form and no extra observation.
A correction needs a later request with the refusal result and a settled output call. To recover the fact, that call must also pass the task.

## Request count and results

The plan expected 48 to 72 live requests and allowed up to 264, including automatic requests and retrievals.
The guard allowed at most two requests for setup and nine for capture in each disposable database.
Between 12:10:38 and 12:17:04 UTC the guard recorded 55 live requests. Each had a distinct response reference
and reported usage. There was no Retrieve or request outside the plan.

The [batch](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/batch.sh)
ran one trial at a time. Its three Worker invocations ran in sequence. The first dispatch times in
`requests.json` give the observed order of the pairs and the order within each pair.
AB means A ran first. BA means B ran first.

1. N1 AB, R1 BA, C1 AB, E1 BA
2. E2 AB, C2 BA, R2 AB, N2 BA
3. R3 BA, N3 AB, E3 BA, C3 AB

The [export](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/run.mjs#L127-L131)
kept the input and output token counts from `usage`. It omitted the separate
[cache observations](../../crates/storyos-adapter-postgres/src/provider_evidence.rs#L79-L94).
The cached input count is unavailable for all 30 capture requests and all 25 setup requests.
No stored count establishes zero cache use. The trial did not control provider cache state or other host load.

- Setup used 25 requests, 150,931 input tokens and 1,478 output tokens. In
  [C3B](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/C3B/tool-calls.json), the first `finish` omitted `used_memory`.
  The Host refused it with `intake_malformed`. The next call included the empty list and settled.
  This happened before the fixture and the Chapter text. It was a correction in the author Run.
- The 24 Chapter captures used 30 requests, 71,548 input tokens and 7,253 output tokens.
  Each arm had three preliminary `read_memory_entry` calls. All 24 first `record_memory_observations` calls settled.
  No capture had a refusal, with or without a later opportunity. A live correction rate has no denominator.

The first capture request of each pair matched after removal of the passage text.
All 24 capture Runs completed. N, R and C gave `observations_recorded` in each trial.
E gave `no_observation` in each trial. The 21 accepted rows were 15 relationships and six conflicts.
They covered all 18 new relationships and all six expected conflicts.
The readings gave zero omissions, unsupported additions, separate duplicates or wrong record types.

The links in the table give the Run ID, capture ID, outcome and accepted rows for each reading.
Values use the order A / B. The time covers the capture Worker on a shared Mac.
It excludes the earlier Worker calls for setup and scheduling. The counts include each capture request after a read.

| Trials | Requests | Accepted rows | Time (ms) | Input tokens | Output tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| [N1A] / [N1B] | 1 / 1 | 1 / 2 | 8,468 / 8,584 | 2,350 / 2,350 | 281 / 336 |
| [N2A] / [N2B] | 1 / 1 | 1 / 2 | 11,839 / 9,114 | 2,350 / 2,350 | 445 / 372 |
| [N3A] / [N3B] | 1 / 1 | 2 / 1 | 7,696 / 10,467 | 2,350 / 2,350 | 329 / 389 |
| [R1A] / [R1B] | 2 / 1 | 1 / 1 | 18,632 / 15,787 | 4,876 / 2,353 | 569 / 680 |
| [R2A] / [R2B] | 1 / 1 | 1 / 1 | 9,082 / 9,410 | 2,352 / 2,353 | 401 / 327 |
| [R3A] / [R3B] | 1 / 2 | 1 / 1 | 9,223 / 9,821 | 2,352 / 4,876 | 279 / 340 |
| [C1A] / [C1B] | 2 / 2 | 1 / 1 | 13,733 / 8,412 | 4,867 / 4,868 | 396 / 303 |
| [C2A] / [C2B] | 2 / 2 | 1 / 1 | 9,779 / 8,174 | 4,867 / 4,866 | 391 / 263 |
| [C3A] / [C3B] | 1 / 1 | 1 / 1 | 5,111 / 4,711 | 2,347 / 2,347 | 211 / 219 |
| [E1A] / [E1B] | 1 / 1 | 0 / 0 | 3,777 / 3,351 | 2,354 / 2,354 | 88 / 98 |
| [E2A] / [E2B] | 1 / 1 | 0 / 0 | 4,291 / 3,038 | 2,354 / 2,354 | 115 / 114 |
| [E3A] / [E3B] | 1 / 1 | 0 / 0 | 6,507 / 2,638 | 2,354 / 2,354 | 218 / 89 |
| Total | 15 / 15 | 10 / 11 | 108,138 / 93,507 | 35,773 / 35,775 | 3,723 / 3,530 |

## Interpretation

- In N1 and N2, A combined both teachers in one row. B gave separate rows. N3 reversed that pattern.
  Both assignments were explicit in all six trials. I read the last phrase of [N2A] as a restatement that the
  teachers differ. The phrase can also suggest separate schools or lineages. The passage identifies the two
  teachers only. On the second reading, both targets still match but one unsupported addition reduces A
  to 11 complete results. B still has 12. The table gives observed row counts under either reading.
- In R1 only A read entry 1 first. In R3 only B did. The input difference changed from 2,523 fewer tokens
  for B to 2,524 more. Each recorded the new apprenticeship. The prior family relationship gave context.
- C1 and C2 read entry 1 first in both arms. C3 used the index alone. Every conflict named entry 1
  and identified the reversal of the ages. C3A gave its reason in English. The score was for meaning.
- B was faster in eight pairs, including all of C and E. The E times did not overlap
  (A 3,777 to 6,507 ms, B 2,638 to 3,351 ms). The other three tasks had overlapping ranges.
  The median paired difference was 840 ms less for B, with differences from 5,321 ms less to 2,771 ms more.
  B used two more input tokens and 193 fewer output tokens in total. Output rose in six pairs and fell in six.

The three E pairs used the same two passages repeatedly. B ran first in E1 and E3 and second in E2.
Output length also varied. For example, E3 gave 218 output tokens in A and 89 in B.
The elapsed interval includes Worker startup and the service response. With three repeats, unknown cache use
and uncontrolled load, the E times alone cannot show how much of the difference came from the wording.

The trial cannot tell whether explicit subjects help a model correct an invalid entry.
It tested short passages against one author entry and stopped before consolidation.
Keep the existing capture instructions, privacy rules, profile, validation and eight-step budget.
A fact still requires a null entry. The Host still returns a refusal for correction and can end at the step limit.
Repeated evidence of fewer omissions or false additions on harder passages could change the decision.

## Evidence

The reviewed tag [`evidence/2445-memory-capture-2026-12-20`](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/README.md)
holds the plan, fixture, scripts, request times and IDs, wire bodies, ToolCalls, outcomes and logs.
The [readings](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/readings.json)
map each expected fact to positions in the accepted rows. Run `python3 score.py` in the evidence directory
to check the controlled results and recompute the scores from those readings without a model request.

### Check the correction opportunity offline

The [tagged scorer](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/score.py#L85-L88)
compares the original refusal text with the serialized output. It can miss feedback with escaped quotes.
The live runs had no refused capture call, so this limitation leaves their scores unchanged.
The scorer checks the controlled outcomes separately. It does not verify delivery of that feedback.

I checked the two controlled refusals in the archived files. In the
[corrected case](https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/rehearsal/corrected/M3.json),
the next request carried the refusal and correction instruction. The next call settled with only the entry changed.
At the limit, the first seven refusals each reached the next step. All seven next calls failed.
The eighth refusal had no later opportunity. The last request contains earlier results too.
Match the call ID in the same Run and use only the next decision to count each opportunity once.

To repeat this check, run the Python code below in the evidence directory. The two fake cases have
one output call per decision. Read JSON first, then parse the `tool_result` element once.
The [Host](../../crates/storyos-core/src/tool_result.rs#L148-L160) escapes ampersands, angle brackets
and double quotes as `&amp;`, `&lt;`, `&gt;` and `&quot;`. Compare the decoded text exactly.
The last three columns are opportunities, immediate corrections and refusals with no next step.
Expect `corrected 1 1 0` and `limit 7 0 1`.

```python
from pathlib import Path
import json
from xml.etree.ElementTree import fromstring

for case in ("corrected", "limit"):
    path = Path("rehearsal") / case
    def read(name):
        return json.loads((path / name).read_text())
    run = read("measure.json")["outcome"]["run_id"]
    calls = [c for c in read("tool-calls.json") if c["run_id"] == run]
    steps = {r["decision_position"]: r for r in read("requests.json") if r["run_id"] == run}
    assert [c["decision_position"] for c in calls] == list(range(len(steps)))
    chances = fixes = last = 0
    for i, call in enumerate(calls):
        if call["state"] != "refused":
            continue
        if i + 1 not in steps:
            last += 1
            continue
        item, = [x for x in steps[i]["items"] if x["name"] == call["function_name"]]
        outputs = read(steps[i + 1]["wire"])["tool_outputs"]
        result, = [o for o in outputs if o["call_id"] == item["call_id"]]
        node = fromstring(result["output"])
        assert node.tag == "tool_result" and node.get("source") == item["call_id"]
        assert node.get("state") == "rejected" and node.text == call["result_text"]
        chances += 1
        fixes += int(calls[i + 1]["state"] == "settled")
    print(case, chances, fixes, last)
```

[N1A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/N1A/measure.json
[N1B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/N1B/measure.json
[N2A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/N2A/measure.json
[N2B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/N2B/measure.json
[N3A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/N3A/measure.json
[N3B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/N3B/measure.json
[R1A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/R1A/measure.json
[R1B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/R1B/measure.json
[R2A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/R2A/measure.json
[R2B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/R2B/measure.json
[R3A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/R3A/measure.json
[R3B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/R3B/measure.json
[C1A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/C1A/measure.json
[C1B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/C1B/measure.json
[C2A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/C2A/measure.json
[C2B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/C2B/measure.json
[C3A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/C3A/measure.json
[C3B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/C3B/measure.json
[E1A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/E1A/measure.json
[E1B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/E1B/measure.json
[E2A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/E2A/measure.json
[E2B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/E2B/measure.json
[E3A]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/E3A/measure.json
[E3B]: https://github.com/FrankQDWang/StoryOS/blob/1f1963acd92482b7c20d2dd32c5ba33a08672e96/docs/research/2445-memory-capture-2026-12-20/evidence/live/E3B/measure.json

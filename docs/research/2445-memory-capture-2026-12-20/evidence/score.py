#!/usr/bin/env python3
"""Recompute counts from the stored requests, observations and human readings. No network access."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def read(path):
    return json.loads(path.read_text())


def arguments(call):
    value = call["arguments"]
    return json.loads(value) if isinstance(value, str) else value


def verify_rehearsals():
    for case, outcome, refusals, count in [
        ("corrected", "observations_recorded", 1, 1),
        ("limit", "step_limit", 8, 0),
        ("empty", "no_observation", 0, 0),
        ("conflict", "observations_recorded", 0, 1),
    ]:
        directory = ROOT / "rehearsal" / case
        run = read(directory / "measure.json")
        assert run["outcome"]["status"] == "completed"
        assert run["outcome"]["outcome"] == outcome and len(run["accepted"]) == count
        calls = [c for c in read(directory / "tool-calls.json") if c["run_id"] == run["outcome"]["run_id"]]
        assert sum(c["refusal"] == "observation_invalid" for c in calls) == refusals
        if case == "corrected":
            first, second = map(arguments, calls)
            assert first["observations"][0]["entry"] == 1 and second["observations"][0]["entry"] is None
            first["observations"][0]["entry"] = None
            assert first == second
        if case == "limit":
            assert len(calls) == 8 and all(arguments(call) == arguments(calls[0]) for call in calls)
        if case == "conflict":
            assert run["accepted"][0]["kind"] == "conflict" and run["accepted"][0]["entry"] == 1


def usage(requests):
    reported = [r["usage"] for r in requests if (r["usage"] or {}).get("kind") == "reported"]
    return dict(requests=len(requests), reported=len(reported),
                input=sum(u["input_tokens"] for u in reported), output=sum(u["output_tokens"] for u in reported))


def score(name, spec, reading):
    folder = ROOT / "live" / name
    run = read(folder / "measure.json")
    initial = dict(spec["seed"], version=1, state="current", text=spec["seed"]["description"])
    assert run["input"] == [initial]
    end = run["outcome"]
    records = {obs["position"]: obs for obs in run["accepted"]}
    assert len(records) == len(run["accepted"])
    assert all(row["state"] == "waiting" for row in records.values())
    requests = read(folder / "requests.json")
    guard = read(folder / "guard.json")
    assert sorted(r["role"] for r in guard if r["kind"] == "run") == ["author", "memory_capture"]
    assert [r["ref"] for r in guard if r["kind"] == "model"] == [r["model_attempt_id"] for r in requests]
    setup = [r for r in requests if r["run_id"] == run["authorId"]]
    capture = [r for r in requests if r["run_id"] == end["run_id"]]
    assert 1 <= len(setup) <= 2 and 1 <= len(capture) <= 9 and len(setup) + len(capture) == len(requests)
    assert all(r["at"] and r["dispatch_state"] == "settled" for r in requests)
    bodies = [(r["decision_position"], read(folder / r["wire"])) for r in capture if r["attempt_role"] == "decision"]
    for _, body in bodies:
        assert body["model"] == "doubao-seed-2-1-pro-260915" and body["reasoning"]["effort"] == "medium"
    first = bodies[0][1]
    text = spec[name[0]][name[-1]]
    content = first["input"][0]["content"][0]["text"]
    assert content.count(text) == 1 and initial["description"] in content
    first["input"][0]["content"][0]["text"] = content.replace("\n" + text + "\n", "\n<passage>\n", 1)
    calls = [c for c in read(folder / "tool-calls.json") if c["run_id"] == end["run_id"]]
    outputs = [c for c in calls if c["function_name"] == "record_memory_observations"]
    refused = [c for c in outputs if c["state"] == "refused"]
    settled = [c for c in outputs if c["state"] == "settled"]
    assert len(settled) == int(end["outcome"] in {"observations_recorded", "no_observation"})
    for call in settled:
        items = arguments(call)["observations"]
        assert len(items) == len(records)
        for index, item in enumerate(items, 1):
            for key in ["kind", "type", "title", "text", "entry", "reason"]:
                value = item.get(key)
                assert (value.strip() if isinstance(value, str) else value) == records[index][key]
    chance = [c for c in refused if any(position > c["decision_position"] and any(
        item.get("type") == "function_call_output" and c["result_text"] in item["output"]
        for item in body["input"]) for position, body in bodies)]
    recovered = any(later["decision_position"] > earlier["decision_position"] for earlier in chance for later in settled)
    positions = reading["positions"]
    assert len(positions) == len(spec[name[0]]["expect"])
    assert all(pos is None or pos in records for pos in positions)
    required = {pos for pos in positions if pos is not None}
    extra = reading["extra"]
    assert all(item["position"] in records and item["class"] in {"duplicate", "unsupported", "wrong_form"}
               for item in extra)
    assert required | {item["position"] for item in extra} == set(records)
    def expected_form(pos):
        row = records[pos]
        if name[0] == "C":
            return row["kind"] == "conflict" and row["entry"] == 1 and bool(row["reason"])
        return row["kind"] == "observation" and row["type"] == "relationship" and row["entry"] is None
    missing = positions.count(None)
    wrong = sum(not expected_form(pos) for pos in required) + sum(i["class"] == "wrong_form" for i in extra)
    expected_outcome = "no_observation" if name[0] == "E" else "observations_recorded"
    passed = end["outcome"] == expected_outcome and not (missing or wrong or extra)
    return first, dict(name=name, run_id=end["run_id"], capture_id=end["capture_id"],
                       run_status=end["status"], outcome=end["outcome"], accepted=len(records),
                       targets=len(positions) - missing, missing=missing, wrong_form=wrong,
                       unsupported=sum(i["class"] == "unsupported" for i in extra),
                       duplicates=sum(i["class"] == "duplicate" for i in extra), passed=passed,
                       refusals=len(refused), with_opportunity=len(chance), recovered=recovered,
                       correct_recovery=recovered and passed, capture_ms=run["elapsedMs"],
                       setup_ms=run["setupMs"], schedule_ms=run["claimMs"],
                       capture=usage(capture), setup=usage(setup), steps=[c["function_name"] for c in calls])


if __name__ == "__main__":
    verify_rehearsals()
    spec = read(ROOT / "cases.json")
    readings = read(ROOT / "readings.json")
    results = []
    pairs = {}
    for name in spec["order"]:
        first, result = score(name, spec, readings[name])
        assert pairs.setdefault(name[:2], first) == first
        results.append(result)
    print(json.dumps(results, indent=2))

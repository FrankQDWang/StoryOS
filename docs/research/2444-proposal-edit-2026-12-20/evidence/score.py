#!/usr/bin/env python3
"""Read the evidence of #2444. This script makes no request."""
from collections import Counter
from pathlib import Path
import json
import re

root = Path(__file__).resolve().parent
def read(path):
    return json.loads(path.read_text())

spec = read(root / "cases.json")
paragraphs = spec["paragraphs"]
identifiers = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def initial_request(body, name):
    # Compare the paired inputs with only the example and the instance IDs removed.
    normalized = json.dumps(body, ensure_ascii=False, sort_keys=True)
    example = json.dumps(spec["example"], ensure_ascii=False)[1:-1]
    assert normalized.count(example) == int(name.endswith("B"))
    return identifiers.sub("<id>", normalized.replace(example, ""))


def score(name):
    folder = root / "live" / name
    run = read(folder / "measure.json")
    calls = read(folder / "tool-calls.json")
    requests = read(folder / "requests.json")
    guard = read(folder / "guard.json")
    assert len([row for row in guard if row["kind"] == "run"]) == 1
    assert [r["model_attempt_id"] for r in requests] == [row["ref"] for row in guard if row["kind"] == "model"]
    assert 0 < len(requests) <= 6
    assert all(r["run_id"] == run["runId"] and r["at"] and r["dispatch_state"] == "settled" for r in requests)
    decisions = [(r["decision_position"], read(folder / r["wire"])) for r in requests if r["attempt_role"] == "decision"]
    for _, body in decisions:
        assert body["model"] == "doubao-seed-2-1-pro-260915"
        assert body["reasoning"]["effort"] == "medium"
    expected = {run["ids"][0]: paragraphs[0].replace("木盒", "蓝盒")}
    if name.startswith("M"):
        expected[run["ids"][2]] = paragraphs[2].replace("月桥", "云桥")
    actual = [op for proposal in run["proposals"] for op in proposal["changes"]]
    missing = len(set(expected) - {op["block"] for op in actual})
    extra = sum(op["block"] not in expected for op in actual)
    changed = sum(op["block"] in expected and op["text"] != expected[op["block"]] for op in actual)
    edits = [c for c in calls if c["function_name"] == "propose_edit"]
    settled = [c for c in edits if c["state"] == "settled"]
    valid = len(settled) == 1 and len(run["proposals"]) == 1 and run["proposals"][0]["receipt"] == "present"
    if valid:
        args = settled[0]["arguments"]
        assert args["summary"] and not any("summary" in c for c in args["changes"])
        assert Counter((c["block_id"], c["candidate_text"]) for c in args["changes"]) == Counter(
            (op["block"], op["text"]) for op in actual)
    exact = valid and not (missing or extra or changed) and len(actual) == len(expected)
    refused = [c for c in edits if c["state"] == "refused"]
    opportunities = []
    for index, edit in enumerate(refused):
        has_result = any(pos > edit["decision_position"] and any(
            item.get("type") == "function_call_output" and edit["result_text"] in item["output"]
            for item in wire["input"]) for pos, wire in decisions)
        if has_result and index < 2 and edit["refusal"] not in {"refusal_limit", "after_proposal"}:
            opportunities.append(edit)
    corrected = valid and any(settled[0]["decision_position"] > edit["decision_position"] for edit in opportunities)
    usage = [r["usage"] for r in requests if (r["usage"] or {}).get("kind") == "reported"]
    return initial_request(decisions[0][1], name), dict(
        name=name, requests=len(requests), valid_first=valid and edits[0] == settled[0],
        refusals=len(refused), with_opportunity=len(opportunities), corrected=corrected,
        exact_correction=corrected and exact, exact=exact, missing=missing, extra=extra, altered=changed,
        source_intact=run["sourceIntact"], elapsed_ms=run["elapsed"], reported=len(usage),
        input_tokens=sum(row["input_tokens"] for row in usage), output_tokens=sum(row["output_tokens"] for row in usage),
        steps=[c["function_name"] for c in calls])


if __name__ == "__main__":
    inputs = {}
    scores = []
    for cell in spec["order"]:
        initial, result = score(cell)
        assert inputs.setdefault(cell[:2], initial) == initial
        scores.append(result)
    print(json.dumps(scores, indent=2))

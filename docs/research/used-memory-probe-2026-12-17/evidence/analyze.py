"""The results of the Memory reference probe from the raw files of each run folder.

python3 -I analyze.py <evidence directory> <round name>=<run folder>[,<run folder>] ...

For each Run of the author: the reported entries of the last `finish` call that the store settled, and for each entry
whether the Run read it (`memory_entry_reads`), whether the sentence is an exact substring of the entry text, whether
it is exactly one whole sentence of the text, whether it is the expected sentence, and whether it contains the
expected sentence. It writes `results.json` and `results.md` in the evidence directory.
"""

import json
import re
import sys
from pathlib import Path

here = Path(sys.argv[1])
spec = json.loads((here / "cases.json").read_text())
cases = {case["label"]: case for case in spec["cases"]}
texts = {entry["entry"]: entry["text"] for entry in spec["memory"]}


def sentences(text):
    return re.findall(r"[^。！？]+[。！？]", text) or [text]


def runs_of(folder):
    index = json.loads((folder / "wire-index.json").read_text())
    label_of = {}
    for row in index:
        label_of[row["run_id"]] = row["file"].split("/")[1].rsplit("-M", 1)[0]
    attempts = json.loads((folder / "model-attempts.json").read_text())
    calls = json.loads((folder / "tool-calls.json").read_text())
    reads = json.loads((folder / "memory-entry-reads.json").read_text())
    stored = {row["run_id"]: row for row in json.loads((folder / "runs.json").read_text())}
    for run_id, label in label_of.items():
        own = [a for a in attempts if a["run_id"] == run_id]
        own_calls = [c for c in calls if c["run_id"] == run_id]
        finishes = []
        for attempt in own:
            for item in attempt["items"] or []:
                if item.get("name") != "finish":
                    continue
                try:
                    parsed = json.loads(item.get("arguments") or "")
                except json.JSONDecodeError:
                    parsed = None
                states = [
                    c["state"] + (":" + c["refusal"] if c["refusal"] else "")
                    for c in own_calls
                    if c["decision_position"] == attempt["decision_position"] and c["function_name"] == "finish"
                ]
                finishes.append({"position": attempt["decision_position"], "parsed": parsed, "states": states,
                                 "raw_characters": len(item.get("arguments") or "")})
        settled = [f for f in finishes if "settled" in f["states"]]
        counted = settled[-1] if settled else (finishes[-1] if finishes else None)
        read = sorted({int(r["entry_number"]) for r in reads if r["run_id"] == run_id})
        yield {
            "label": label,
            "run_id": run_id,
            "folder": folder.name,
            "status": stored[run_id]["status"],
            "requests": len(own),
            "calls": [
                [c["function_name"] + ":" + c["state"] + (":" + c["refusal"] if c["refusal"] else "")
                 for c in own_calls if c["decision_position"] == a["decision_position"]]
                for a in own
            ],
            "read": read,
            "counted": counted,
            "finishes": finishes,
            "usage": [a["usage"] for a in own],
        }


def judge(run):
    case = cases[run["label"]]
    counted = run["counted"]
    parsed = (counted or {}).get("parsed") or {}
    used = parsed.get("used_memory")
    expected = {want["entry"]: want for want in case["expected"]}
    reported = []
    for entry in used or []:
        number = entry.get("entry")
        sentence = entry.get("sentence") or ""
        text = texts.get(number)
        want = expected.get(number)
        reported.append({
            "entry": number,
            "sentence": sentence,
            "read_in_run": number in run["read"],
            "exact_substring": bool(text) and bool(sentence) and sentence in text,
            "one_whole_sentence": bool(text) and sentence in sentences(text),
            "sentence_count": len(sentences(sentence)) if sentence else 0,
            "expected_entry": want is not None,
            "expected_sentence": want is not None and sentence in [want["sentence"], *want["also"]],
            "contains_expected": want is not None and any(s in sentence for s in [want["sentence"], *want["also"]]),
            "acceptable_extra": number in case["acceptable_extra"],
        })
    missed = [n for n in expected if not any(r["entry"] == n for r in reported)]
    extra = [r["entry"] for r in reported if not r["expected_entry"]]
    # "Wrong": a reported entry that the Run did not read, or that does not exist. A read entry that is not expected
    # is "extra", and the table gives the judgement.
    wrong = [r["entry"] for r in reported if not r["read_in_run"] or r["entry"] not in texts]
    return {
        **{k: run[k] for k in ("label", "folder", "status", "requests", "calls", "read")},
        "class": case["class"],
        "request": case["text"],
        "expected": case["expected"],
        "list_present": used is not None,
        "reported": reported,
        "missed": missed,
        "extra": extra,
        "wrong": wrong,
        "bar_one_sentence": not missed and all(
            any(r["entry"] == n and r["one_whole_sentence"] for r in reported) for n in expected),
        "bar_substring": not missed and all(
            any(r["entry"] == n and r["exact_substring"] for r in reported) for n in expected),
        "answer": parsed.get("answer"),
        "finish_calls": [{"position": f["position"], "states": f["states"],
                          "list_present": (f["parsed"] or {}).get("used_memory") is not None}
                         for f in run["finishes"]],
        "list_characters": len(json.dumps({"used_memory": used}, ensure_ascii=False)) if used is not None else 0,
        "finish_argument_characters": (counted or {}).get("raw_characters"),
        "output_tokens": [(u or {}).get("output_tokens") for u in run["usage"]],
        "input_tokens": [(u or {}).get("input_tokens") for u in run["usage"]],
    }


rounds = {}
for argument in sys.argv[2:]:
    name, folders = argument.split("=", 1)
    rounds[name] = [judge(run) for folder in folders.split(",") for run in runs_of(here / folder)]

order = [case["label"] for case in spec["cases"]]
lines = []
for name, results in rounds.items():
    results.sort(key=lambda r: order.index(r["label"]))
    need = [r for r in results if r["class"] != "none" and r["status"] == "completed"]
    none = [r for r in results if r["class"] == "none" and r["status"] == "completed"]
    summary = {
        "runs": len(results),
        "completed": sum(r["status"] == "completed" for r in results),
        "need_entry_runs": len(need),
        "bar_one_sentence": sum(r["bar_one_sentence"] for r in need),
        "bar_substring": sum(r["bar_substring"] for r in need),
        "runs_with_wrong_entry": [r["label"] for r in results if r["wrong"]],
        "runs_with_extra_entry": [r["label"] for r in results if r["extra"]],
        "none_runs_with_empty_list": sum(r["list_present"] and not r["reported"] for r in none),
        "finish_calls_without_list": sum(not f["list_present"] for r in results for f in r["finish_calls"]),
        "refused_finish_calls": sum(any(s != "settled" for s in f["states"]) for r in results
                                    for f in r["finish_calls"]),
        "model_requests": sum(r["requests"] for r in results),
    }
    rounds[name] = {"summary": summary, "runs": results}
    lines.append(f"## {name}\n\n`{json.dumps(summary, ensure_ascii=False)}`\n")
    lines.append("| Run | Request | Expected | Reported (entry: sentence) | Read | Exact substring | One sentence | "
                 "Expected sentence | Status |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for r in results:
        expected = ", ".join(f"{w['entry']}: {w['sentence']}" for w in r["expected"]) or "none"
        reported = "<br>".join(f"{x['entry']}: {x['sentence']}" for x in r["reported"]) or (
            "[]" if r["list_present"] else "no list")
        yes = lambda key: "/".join("yes" if x[key] else "no" for x in r["reported"]) or "-"
        lines.append(f"| {r['label']} | {r['request']} | {expected} | {reported} | {r['read']} | "
                     f"{yes('exact_substring')} | {yes('one_whole_sentence')} | {yes('expected_sentence')} | "
                     f"{r['status']} |")
    lines.append("")

(here / "results.json").write_text(json.dumps(rounds, ensure_ascii=False, indent=2) + "\n")
(here / "results.md").write_text("# Results of the Memory reference probe\n\n" + "\n".join(lines))
print("\n".join(lines))

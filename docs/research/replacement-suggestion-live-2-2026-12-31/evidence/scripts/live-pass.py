"""Exit 0 when the round passed by 2744-live-plan-2.md: four cards, no wrong change, and a true Web case."""
import json, sys
from pathlib import Path
out = Path(sys.argv[1]); faults = []
def load(name):
    try: return json.loads((out / name).read_text())
    except (OSError, ValueError) as error: faults.append(f"{name}: {error}"); return None
record = load("record.json") or []
expected = ["name_without_doubt", "short_name_that_is_a_thing", "title_of_two_persons", "thing_with_unrelated_names"]
if [row["id"] for row in record] != expected: faults.append(f"requests: {[row['id'] for row in record]}")
for row in record:
    if row.get("card") is None: faults.append(f"{row['id']}: no card")
    elif row["wrong_changes"]: faults.append(f"{row['id']}: {len(row['wrong_changes'])} wrong changes")
web = load("web-case.json") or {}
for key in ("each Chapter has only the changes of the card, without the kept paragraphs", "each Chapter has its text back after 撤销"):
    if web.get(key) is not True: faults.append(f"web case: {key}: {web.get(key)}")
if web.get("page_errors") != [] or web.get("model_requests_of_the_web_case") != 0: faults.append("web case: page errors or model requests")
print("ROUND PASSED" if not faults else "ROUND DID NOT PASS: " + "; ".join(faults))
sys.exit(bool(faults))

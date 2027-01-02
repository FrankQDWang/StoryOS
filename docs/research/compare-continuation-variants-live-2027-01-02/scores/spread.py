"""The difference of each variant from `base`, beside the spread of the three attempts of one situation.

python3 spread.py RUN_DIR [PRIVATE_CASES_JSON]. It prints only numbers, and it names no private situation."""
import json, statistics as st, sys
from pathlib import Path

run = Path(sys.argv[1])
private = {case["id"] for case in json.loads(Path(sys.argv[2]).read_text())} if sys.argv[2:] else set()
LOOKUPS = {"read_chapter", "search_manuscript", "hybrid_search_manuscript", "read_memory_entry", "search_memory"}
VARIANTS = ["base", "scene", "lookup", "review", "combined"]
ATTEMPTS = (1, 2, 3)
facts = {variant: {} for variant in VARIANTS}
for variant in VARIANTS:
    for path in (run / variant).glob("*.json"):
        if "refused" in path.name or path.name.endswith("report.json"):
            continue
        record = json.loads(path.read_text())
        runs = [record["run"], *record["other_runs"]]
        requests = [request for one in runs for request in one["requests"]]
        total = lambda key: sum((request["usage"] or {}).get(key) or 0 for request in requests)
        facts[variant][record["case"], record["attempt"]] = {
            "plan_units": (total("input_tokens") + total("output_tokens")) * 2.5 / 10_000,
            "input_tokens": total("input_tokens"), "output_tokens": total("output_tokens"),
            "seconds": record["run"]["milliseconds"] / 1000, "requests": len(requests),
            "lookups": sum(call["function_name"] in LOOKUPS for one in runs for call in one["tool_calls"])}
cases = sorted({case for case, _ in facts["base"]})


def of_case(variant, case, measure):
    return [facts[variant][case, attempt][measure] for attempt in ATTEMPTS]


result = {}
for measure in facts["base"][cases[0], 1]:
    result[measure] = {"median_range_of_three_attempts": round(st.median(
        max(of_case(v, c, measure)) - min(of_case(v, c, measure)) for v in VARIANTS for c in cases), 2)}
    noise = {v: st.mean(st.variance(of_case(v, c, measure)) for c in cases) / (3 * len(cases)) for v in VARIANTS}
    for variant in VARIANTS:
        mean = lambda group: round(st.mean(x for c in group for x in of_case(variant, c, measure)), 2)
        row = {"mean": mean(cases)}
        if private:
            row["mean_of_public_runs"] = mean([c for c in cases if c not in private])
        if variant != "base":
            by_case = [st.mean(of_case(variant, c, measure)) - st.mean(of_case("base", c, measure)) for c in cases]
            row |= {"difference": round(st.mean(by_case), 2),
                "standard_error": round((noise[variant] + noise["base"]) ** 0.5, 2),
                "median_difference_of_a_case": round(st.median(by_case), 2),
                "difference_without_the_largest_case": round(st.mean(sorted(by_case, key=abs)[:-1]), 2),
                "cases_higher_equal_lower": [sum(d > 0 for d in by_case), sum(d == 0 for d in by_case), sum(d < 0 for d in by_case)]}
        result[measure][variant] = row
print(json.dumps(result, indent=1))

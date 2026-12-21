"""Print the comparison tables for one run of the workload in the writing report."""

import json
from pathlib import Path
from statistics import median
import sys


rows = [json.loads(line) for line in Path(sys.argv[1]).read_text().splitlines()]
profiles = ["manual", "daily", "novel", "path", "retained"]
if [row["profile"] for row in rows] != profiles * 3:
    raise SystemExit("Expected three passes in the order of the report.")
if len({row["start"] for row in rows}) != len(rows):
    raise SystemExit("Each observation needs a distinct start time.")
for profile in profiles:
    dimensions = {(row["manuscriptBytes"], row["path"], row["originalRuns"], row["exportBytes"],
                   row.get("busy", {}).get("responseBytes")) for row in rows if row["profile"] == profile}
    if len(dimensions) != 1:
        raise SystemExit(f"The workload changed within the {profile} profile.")
sources = {(row["source_commit"], row["source_tree"], row["chrome"]) for row in rows}
if len(sources) != 1:
    raise SystemExit("The samples must use one release and browser version.")


def cell(samples, field, spread=False):
    values = [sample[field] for sample in samples]
    middle = f"{median(values):,}"
    if spread:
        return f"{middle} ({min(values):,}–{max(values):,})"
    return middle


def line(*fields):
    return "| " + " | ".join(fields) + " |"


foreground = [line("Profile", "Phase", "Input", "Save (range)", "Undo", "Change", "Stop (range)"),
              line("---", "---", "---:", "---:", "---:", "---:", "---:")]
traffic = [line("Profile", "Phase", "To DB (B)", "From DB (B)", "To page (B)",
                "Server / Worker CPU (ms)", "Server / Worker peak RSS (KiB)"),
           line("---", "---", "---:", "---:", "---:", "---:", "---:")]
totals = [line("Profile", "Writing from DB (B, range)", "Writing statistics requests", "Total to DB (B)",
               "Total from DB (B)", "Total to page (B)", "Total statistics requests", "Server / Worker CPU (ms)",
               "Server / Worker peak RSS (KiB)"),
          line("---", "---:", "---:", "---:", "---:", "---:", "---:", "---:", "---:")]
storage = [line("Profile", "Reload (ms)", "Export (ms)", "File (B)", "After setup (B)",
                "At end (B)", "Inserted / updated / deleted rows"),
           line("---", "---:", "---:", "---:", "---:", "---:", "---:")]
for profile in profiles:
    group = [row for row in rows if row["profile"] == profile]
    phases = ["quiet"] if profile == "manual" else ["quiet", "busy", "recovered"]
    for phase in phases:
        samples = [row[phase] for row in group]
        stop = cell(samples, "stop", spread=True) if phase == "busy" else "—"
        foreground.append(line(profile, phase, cell(samples, "input"), cell(samples, "save", spread=True),
                               cell(samples, "undo"), cell(samples, "change"), stop))
        peaks = [sample["peakKiB"] for sample in samples]
        traffic.append(line(profile, phase, cell(samples, "toDatabase"), cell(samples, "fromDatabase"),
                            cell(samples, "toPage"), cell(samples, "serverCpuMs") + " / " + cell(samples, "workerCpuMs"),
                            cell(peaks, "server") + " / " + cell(peaks, "worker")))
    writing = [row["writing"] for row in group]
    total = [row["total"] for row in group]
    peaks = [sample["peakKiB"] for sample in total]
    totals.append(line(profile, cell(writing, "fromDatabase", spread=True), cell(writing, "statistics"),
                       cell(total, "toDatabase"), cell(total, "fromDatabase"), cell(total, "toPage"),
                       cell(total, "statistics"), cell(total, "serverCpuMs") + " / " + cell(total, "workerCpuMs"),
                       cell(peaks, "server") + " / " + cell(peaks, "worker")))
    growth = [row["growth"] for row in group]
    operations = " / ".join(cell(growth, field) for field in ("inserted", "updated", "deleted"))
    storage.append(line(profile, cell(group, "recover"), cell(group, "export"), cell(group, "exportBytes"),
                        cell(group, "seedRelationBytes"), cell(growth, "relationBytes"), operations))

for table in (foreground, traffic, totals, storage):
    print(*table, sep="\n", end="\n\n")

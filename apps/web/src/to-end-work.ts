import { settledRun, type ShownRun } from "./assistant-run-outcome.ts";
import { shownPreview } from "./assistant-run-preview.ts";
import { newestWorkingStep, type WorkStep } from "./run-work.ts";

/** What the button 回到底部 shows (docs/design/ui-standards.md, "Writing assistant"). */
export type ToEndWork = "stops" | "still" | "splits" | "reads" | "searches" | "writes" | "thinks" | "result" | "rest";

/** What the panel knows of its current Run. */
export type PanelWork = {
  /** True while the panel waits for a Run, also before the first read of the Run. */
  works: boolean;
  run: ShownRun | undefined;
  /** True from 停止 to the end of the Run. */
  stopping: boolean;
  /** True while the panel shows that it has no connection. */
  offline: boolean;
  /** True while a text of the Run grows. */
  textGrows: boolean;
  /** True when a Run ended below the view and the author was not at the end since. */
  unseen: boolean;
};

function stepWork(step: WorkStep): ToEndWork {
  if (step.kind === "subrun") return "splits";
  switch (step.use.kind) {
    case "chapter_read": case "memory_read": case "web_fetch": case "skill_load":
      return "reads";
    case "keyword_search": case "hybrid_search": case "memory_search": case "web_search":
      return "searches";
    case "change_proposal": case "research_result":
      return "writes";
  }
}

/** The first state that applies, in the order of the UI standards. */
export function toEndWork({ works, run, stopping, offline, textGrows, unseen }: PanelWork): ToEndWork {
  if (stopping) return "stops";
  if (offline || (run?.status === "paused" && !settledRun(run))) return "still";
  if (!works) return unseen ? "result" : "rest";
  if (run === undefined) return "thinks";
  const step = newestWorkingStep(run);
  if (step !== undefined) return stepWork(step);
  // A Work Note is a thought, so a preview with only a note is no answer and no change that grows.
  const preview = shownPreview(run);
  return textGrows && preview !== undefined && (preview.answer !== undefined || preview.changes.length > 0)
    ? "writes" : "thinks";
}

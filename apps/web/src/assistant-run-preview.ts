import { settledRun, type ShownRun } from "./assistant-run-outcome.ts";

/**
 * The texts and the change texts of the Run Preview of a Run that works (ADR 0109), or `undefined` for a settled Run.
 */
export function shownPreview(run: ShownRun): { texts: string[]; changes: string[] } | undefined {
  if (settledRun(run) || run.run_preview === undefined) return undefined;
  const { work_notes: notes = [], answer_text: answer = "", change_texts: changes = [] } = run.run_preview;
  return { texts: [...notes, answer].filter((text) => text !== ""), changes: changes.filter((text) => text !== "") };
}

/**
 * True when the newest part of the work of `run` is a text: the one that the model writes, also above an input that no
 * RunStep read, or a stored text with no step after it.
 */
export function textIsNewest(run: ShownRun): boolean {
  const last = run.timeline?.at(-1)?.kind;
  return (shownPreview(run)?.texts.length ?? 0) > 0 || last === "work_note" || last === "kept_text";
}

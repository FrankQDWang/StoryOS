import { settledRun, type ShownRun } from "./assistant-run-outcome.ts";

/** The Run Preview of a Run that works (ADR 0109), or `undefined` for a settled Run. */
export function shownPreview(run: ShownRun)
  : { answer?: string; changes: string[] } | undefined {
  if (settledRun(run) || run.run_preview === undefined) return undefined;
  const answer = run.run_preview.answer_text;
  return { ...answer === undefined || answer.length === 0 ? {} : { answer },
    changes: (run.run_preview.change_texts ?? []).filter((text) => text.length > 0) };
}

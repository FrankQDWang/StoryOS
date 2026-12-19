import type { GetAgentRunResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { settledRun, type ShownRun } from "./assistant-run-outcome.ts";

/** The line above the change texts of a Run Preview (ADR 0109). */
const WRITING_CHANGE_WORDS = "正在写修改建议…";

/** The Run Preview of a Run that works, or `undefined` for a settled Run. */
export function shownPreview(run: ShownRun & Pick<GetAgentRunResponse, "run_preview">)
  : { answer?: string; changes: string[] } | undefined {
  if (settledRun(run) || run.run_preview === undefined) return undefined;
  const answer = run.run_preview.answer_text;
  return { ...answer === undefined || answer.length === 0 ? {} : { answer },
    changes: (run.run_preview.change_texts ?? []).filter((text) => text.length > 0) };
}

/**
 * The change texts that the model writes, one paragraph for each text, in a box that is not a Proposal: it has no
 * Accept, no Reject, and no link, and the manuscript does not change (ADR 0109).
 */
export function RunPreviewChanges({ texts }: { texts: readonly string[] }) {
  return texts.length === 0 ? null : <div className="assistant-run-preview-changes" data-run-preview-changes="">
    <p data-run-preview-notice="">{WRITING_CHANGE_WORDS}</p>
    <div className="assistant-run-preview-change-box">
      {texts.map((text, index) => <p key={index} data-run-preview-change="">{text}</p>)}
    </div>
  </div>;
}

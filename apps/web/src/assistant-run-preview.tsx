import type { GetAgentRunResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { settledRun } from "./assistant-run-outcome.ts";

/** The line above the change texts of a Run Preview (ADR 0109 section 2). */
const WRITING_CHANGE_WORDS = "正在写修改建议…";

/**
 * The Run that the panel shows after the read `result`. While the Run works, a read with no decision keeps the
 * decision that the panel shows (ADR 0108 section 1). A read with no answer text, or an empty one, keeps the shown
 * answer text, and a read with no change text that is not empty keeps the shown change texts. A newer text that is
 * not empty replaces the shown text (ADR 0109 section 2). The read of a settled Run has no Run Preview, so it goes.
 */
export function keptRun(shown: GetAgentRunResponse | undefined, result: GetAgentRunResponse): GetAgentRunResponse {
  if (shown === undefined || settledRun(result)) return result;
  const kept = { ...result,
    decision: shown.decision.kind !== "absent" && result.decision.kind === "absent" ? shown.decision : result.decision };
  const answer = result.run_preview?.answer_text || shown.run_preview?.answer_text;
  const fresh = result.run_preview?.change_texts;
  const changes = fresh?.some((text) => text.length > 0) ? fresh : shown.run_preview?.change_texts;
  if (answer === undefined && changes === undefined) {
    delete kept.run_preview;
    return kept;
  }
  return { ...kept, run_preview: { ...answer === undefined ? {} : { answer_text: answer },
    ...changes === undefined ? {} : { change_texts: changes } } };
}

/** The Run Preview of a Run that works, or `undefined` for a settled Run. */
export function shownPreview(run: GetAgentRunResponse): { answer?: string; changes: string[] } | undefined {
  if (settledRun(run) || run.run_preview === undefined) return undefined;
  const answer = run.run_preview.answer_text;
  return { ...answer === undefined || answer.length === 0 ? {} : { answer },
    changes: (run.run_preview.change_texts ?? []).filter((text) => text.length > 0) };
}

/**
 * The change texts that the model writes, one paragraph for each text, in a box that is not a Proposal: it has no
 * Accept, no Reject, and no link, and the manuscript does not change (ADR 0109 section 2).
 */
export function RunPreviewChanges({ texts }: { texts: readonly string[] }) {
  return texts.length === 0 ? null : <div className="assistant-run-preview-changes" data-run-preview-changes="">
    <p data-run-preview-notice="">{WRITING_CHANGE_WORDS}</p>
    <div className="assistant-run-preview-change-box">
      {texts.map((text, index) => <p key={index} data-run-preview-change="">{text}</p>)}
    </div>
  </div>;
}

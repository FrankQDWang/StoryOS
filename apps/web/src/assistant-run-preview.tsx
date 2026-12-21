import type { GetAgentRunResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { InkedText } from "./answer-text.tsx";
import { settledRun, type ShownRun } from "./assistant-run-outcome.ts";
import { usePacedText } from "./paced-text.ts";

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
 * The change texts that the model writes in the Run `runId`, one paragraph for each text, in a box that is not a
 * Proposal: it has no Accept, no Reject, and no link, and the manuscript does not change (ADR 0109). They grow at the
 * pace of the answer text (ADR 0145).
 */
export function RunPreviewChanges({ texts, runId }: { texts: readonly string[]; runId: string }) {
  return texts.length === 0 ? null : <div className="assistant-run-preview-changes" data-run-preview-changes="">
    <p data-run-preview-notice="">{WRITING_CHANGE_WORDS}</p>
    <div className="assistant-run-preview-change-box">
      {texts.map((text, index) => <ChangeText key={index} text={text} paceKey={`${runId} change ${index}`}
        group={runId} />)}
    </div>
  </div>;
}

function ChangeText({ text, paceKey, group }: { text: string; paceKey: string; group: string }) {
  const shown = usePacedText(paceKey, text, text.length, false, group);
  return <p data-run-preview-change="" aria-busy="true"><InkedText text={text} shown={shown} /></p>;
}

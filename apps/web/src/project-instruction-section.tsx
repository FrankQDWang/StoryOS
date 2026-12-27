import { useEffect, useRef, useState } from "react";

import {
  readProjectInstruction,
  saveProjectInstruction,
  type InstructionSaveFlight,
  type InstructionSaveOutcome,
  type SavedInstruction,
} from "./project-instruction.ts";
import type { SettingsSectionProps } from "./project-settings.tsx";
import { UNKNOWN_SAVE_SENTENCE } from "./save-sentences.ts";
import { useReadOnlyTab } from "./read-only-line.tsx";

/** The sentence of each save outcome. The author approved these words on 2026-11-16. */
const OUTCOME_SENTENCES: Record<InstructionSaveOutcome["kind"], string> = {
  applied: "已保存。新的指令从下一次请求开始生效。",
  unchanged: "没有改动。",
  conflicted: "项目指令已在别处修改。请刷新后再保存。",
  over_limit: "项目指令太长，没有保存。请缩短后再保存。",
  unknown: UNKNOWN_SAVE_SENTENCE,
};

/** The Project Instruction section of the settings card (ADR 0094). It has no automatic save. */
export function ProjectInstructionSection({
  scope, baseUrl, fetchImpl, cryptoImpl, onUnsavedChange, onCommand,
}: SettingsSectionProps) {
  const [saved, setSaved] = useState<SavedInstruction | "unavailable">();
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<InstructionSaveOutcome["kind"]>();
  const flight = useRef<InstructionSaveFlight>(undefined);
  const { owner_user_id: ownerUserId, project_id: projectId } = scope;
  const readOnly = useReadOnlyTab();
  useEffect(() => {
    let current = true;
    readProjectInstruction({ baseUrl, fetchImpl, scope: { owner_user_id: ownerUserId, project_id: projectId } })
      .catch(() => undefined)
      .then((read) => {
        if (!current) return;
        setSaved(read ?? "unavailable");
        if (read !== undefined) setText(read.text);
      });
    return () => { current = false; };
  }, [baseUrl, fetchImpl, ownerUserId, projectId]);
  const unsaved = typeof saved === "object" && text !== saved.text;
  useEffect(() => { onUnsavedChange(unsaved); }, [onUnsavedChange, unsaved]);
  const save = async (base: SavedInstruction) => {
    setSaving(true);
    onCommand?.("waiting");
    // The sentence of an applied save shows at the click (ADR 0123). The saved text gets `没有改动。` at the answer.
    setOutcome(text === base.text ? undefined : "applied");
    const result = await saveProjectInstruction({ baseUrl, fetchImpl, cryptoImpl, scope, text,
      expected: base.revision, flight: flight.current });
    flight.current = result.flight;
    if (result.outcome.kind === "applied") {
      setSaved(result.outcome.saved);
      // The page decides on a link that waits in the same render as the end of the save.
      onUnsavedChange(text !== result.outcome.saved.text);
    }
    setOutcome(result.outcome.kind);
    setSaving(false);
    onCommand?.(result.outcome.kind === "applied" || result.outcome.kind === "unchanged" ? "applied" : "failed");
  };
  return (
    <section className="settings-section instruction-section" aria-labelledby="project-instruction-heading"
      data-project-instruction-section="">
      <h2 id="project-instruction-heading">项目指令</h2>
      <p className="settings-hint">保存后从下一次请求开始生效，进行中的请求不受影响。</p>
      {saved === undefined ? null : saved === "unavailable" ? (
        <p role="alert">无法读取项目指令，请稍后再试。</p>
      ) : (
        <form onSubmit={(event) => {
          event.preventDefault();
          if (!saving && !readOnly) void save(saved);
        }}>
          <textarea aria-labelledby="project-instruction-heading" value={text} readOnly={saving || readOnly}
            data-project-instruction="" onChange={(event) => {
              setText(event.currentTarget.value);
              if (outcome === "applied") setOutcome(undefined);
            }} />
          <div className="instruction-actions">
            {outcome === undefined ? null : (
              <p role="status" data-project-instruction-outcome={outcome}>{OUTCOME_SENTENCES[outcome]}</p>
            )}
            <button type="submit" disabled={saving || readOnly} data-project-instruction-save="">保存</button>
          </div>
        </form>
      )}
    </section>
  );
}

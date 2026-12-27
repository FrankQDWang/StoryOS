import { useEffect, useState } from "react";

/** 保存中 shows only when the state stays `saving` for this time with no applied save. */
export const SLOW_SAVE_MS = 5_000;

/**
 * The text of the status line below the manuscript (docs/design/ui-standards.md, "Manuscript"). The line shows no
 * text for `saved`, and 保存中 only when the state stays `saving` for `SLOW_SAVE_MS` with no applied save. Each applied
 * save starts the time again: a save of the manuscript moves the authoritative `revision`, and each settled save, also
 * a save in a candidate that moves only its Proposal Revision, adds one to `settlements`. A decision that waits for
 * its answer is `saving` here. The element of the line keeps the state of the text in `data-save-state`.
 */
export function SaveStateText({ state, revision, settlements, opening, undoing }: {
  state: string;
  revision: string;
  settlements: number;
  opening: boolean;
  undoing: boolean;
}) {
  const saving = state === "saving";
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!saving) return undefined;
    const timer = setTimeout(() => setSlow(true), SLOW_SAVE_MS);
    return () => clearTimeout(timer);
  }, [saving, revision, settlements]);
  return undoing ? "正在撤销…"
    : opening ? "正在打开本章…"
    : state === "saved" ? null
    : saving ? (slow ? "保存中" : null)
    : state === "needs_attention" ? "需要处理"
    : "未保存";
}

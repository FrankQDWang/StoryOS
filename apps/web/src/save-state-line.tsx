import { useEffect, useState } from "react";

/** A save shows 保存中 only when it takes longer than this. */
export const SLOW_SAVE_MS = 5_000;

/**
 * The text of the status line below the manuscript (docs/design/ui-standards.md, "Manuscript"). The line shows no
 * text for `saved`, and 保存中 only when `saving` stays for `SLOW_SAVE_MS`. The attribute `data-save-state` of the line
 * keeps the state.
 */
export function SaveStateText({ state, opening, undoing }: { state: string; opening: boolean; undoing: boolean }) {
  const saving = state === "saving";
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!saving) return undefined;
    const timer = setTimeout(() => setSlow(true), SLOW_SAVE_MS);
    return () => clearTimeout(timer);
  }, [saving]);
  return opening ? "正在打开本章…"
    : undoing ? "正在撤销…"
    : state === "saved" ? null
    : saving ? (slow ? "保存中" : null)
    : state === "needs_attention" ? "需要处理"
    : "未保存";
}

import { useEffect, useState } from "react";

import { useSaveKey } from "./save-key.ts";

/** 保存中 shows only when the state stays `saving` for this time with no applied save. */
export const SLOW_SAVE_MS = 5_000;
/** 已保存 shows for this time after ⌘S. */
export const SAVED_MS = 2_000;

/**
 * The text of the status line below the manuscript (docs/design/ui-standards.md, "Manuscript"). With no ⌘S, the line
 * shows no text for `saved`, and 保存中 only when the state stays `saving` for `SLOW_SAVE_MS` with no applied save. Each
 * applied save starts the time again: a save of the manuscript moves the authoritative `revision`, and each settled save,
 * also a save in a candidate that moves only its Proposal Revision, adds one to `settlements`. A decision that waits for
 * its answer is `saving` here. The element of the line keeps the state of the text in `data-save-state`.
 *
 * ⌘S shows 保存中 at once until all text is saved, then 已保存 for `SAVED_MS`. Another state ends the press, and so does a
 * text that goes into 本地恢复内容, because the Server did not take it. The press also ends with its line.
 */
export function SaveStateText({ state, revision, settlements, opening, undoing, sendNow, allSaved, listWrites }: {
  state: string;
  revision: string;
  settlements: number;
  opening: boolean;
  undoing: boolean;
  /** Sends the text that waits, with no idle wait. */
  sendNow: () => void;
  /** With the state `saved`: false when the page has text that waits for another Chapter, or does not know the text. */
  allSaved: boolean;
  /** Counts the writes that put a text into 本地恢复内容. */
  listWrites: number;
}) {
  const saving = state === "saving";
  const [press, setPress] = useState<{ step: "waits" | "saved"; listWrites: number }>();
  const step = press === undefined || undoing || opening || listWrites !== press.listWrites ? undefined
    : state === "saved" && allSaved ? "saved" : saving && press.step === "waits" ? "waits" : undefined;
  if (step !== press?.step) setPress(step && { step, listWrites });
  useSaveKey(() => {
    sendNow();
    setPress({ step: "waits", listWrites });
  });
  useEffect(() => {
    if (press?.step !== "saved") return undefined;
    const timer = setTimeout(() => setPress(undefined), SAVED_MS);
    return () => clearTimeout(timer);
  }, [press]);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!saving) return undefined;
    const timer = setTimeout(() => setSlow(true), SLOW_SAVE_MS);
    return () => clearTimeout(timer);
  }, [saving, revision, settlements]);
  return undoing ? "正在撤销…"
    : opening ? "正在打开本章…"
    : state === "saved" ? (step === "saved" ? "已保存" : null)
    : saving ? (slow || step === "waits" ? "保存中" : null)
    : state === "needs_attention" ? "需要处理"
    : "未保存";
}

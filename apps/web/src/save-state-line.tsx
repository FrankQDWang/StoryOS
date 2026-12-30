import { useEffect, useState } from "react";

import { useSaveKey } from "./save-key.ts";

/** 保存中 shows only when the state stays `saving` for this time with no applied save. */
export const SLOW_SAVE_MS = 5_000;
/** With a text that waits for this time with no applied save, the line tells where the text is. */
export const LONG_SAVE_MS = 30_000;
/** 已保存 shows for this time after ⌘S. */
export const SAVED_MS = 2_000;

/** True when `on` lasts for `milliseconds` with no change of `saves`. */
export function useLasts(on: boolean, milliseconds: number, saves = "") {
  const [lasted, setLasted] = useState<string>();
  useEffect(() => {
    if (!on) return undefined;
    const timer = setTimeout(() => setLasted(saves), milliseconds);
    return () => {
      clearTimeout(timer);
      setLasted(undefined);
    };
  }, [on, milliseconds, saves]);
  return on && lasted === saves;
}

/** How long the page waits for a save, for the status line and for a message to the assistant. */
export interface SaveWait {
  /** The state is `saving` for `SLOW_SAVE_MS` with no applied save. */
  readonly slow: boolean;
  /** The same for a text, so a decision or a composition alone does not count. */
  readonly slowText: boolean;
  /** A text waits for `LONG_SAVE_MS`, and the browser has it. */
  readonly longText: boolean;
}

/**
 * The one owner of the time of `SaveWait`. Each applied save starts the time again: a save of the manuscript moves the
 * authoritative `revision`, and each settled save, also a save in a candidate that moves only its Proposal Revision, adds
 * one to `settlements`. A decision that waits for its answer is `saving` here.
 */
export function useSaveWait({ saving, textWaits, onlyOnPage, revision, settlements }: {
  saving: boolean;
  textWaits: boolean;
  onlyOnPage: boolean;
  revision: string;
  settlements: number;
}): SaveWait {
  const saves = `${revision} ${String(settlements)}`;
  const text = saving && textWaits;
  const slow = useLasts(saving, SLOW_SAVE_MS, saves);
  const slowText = useLasts(text, SLOW_SAVE_MS, saves);
  const long = useLasts(text, LONG_SAVE_MS, saves);
  // Each letter is only on the page for the short time of its write into the store.
  const notStored = useLasts(onlyOnPage, SLOW_SAVE_MS);
  return { slow, slowText, longText: long && !notStored };
}

/**
 * The text of the status line below the manuscript (docs/design/ui-standards.md, "Manuscript"). With no ⌘S, the line
 * shows no text for `saved`, and for `saving` only what `wait` tells. The element of the line keeps the state of the text
 * in `data-save-state`.
 *
 * ⌘S shows 保存中 at once until all text is saved, then 已保存 for `SAVED_MS`. Another state ends the press, and so does a
 * text that goes into 本地恢复内容, because the Server did not take it. The press also ends with its line. The sentence of a
 * long wait stays at ⌘S.
 */
export function SaveStateText({ state, wait, opening, undoing, sendNow, allSaved, listWrites }: {
  state: string;
  wait: SaveWait;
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
  return undoing ? "正在撤销…"
    : opening ? "正在打开本章…"
    : state === "saved" ? (step === "saved" ? "已保存" : null)
    : saving ? (wait.longText ? "暂时保存不了，新写的内容留在这个浏览器里，恢复后会自动保存。" : wait.slow || step === "waits" ? "保存中" : null)
    : state === "needs_attention" ? "需要处理"
    : "未保存";
}

import { useEffect, useEffectEvent } from "react";

import { MAC } from "./manuscript-tiptap-adapter.ts";

/** ⌘S, or Ctrl+S on a system that is not from Apple. During a composition, only its place on the keyboard tells the key. */
function isSaveKey(event: KeyboardEvent): boolean {
  const [own, other] = MAC ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
  return own && !other && !event.altKey && !event.shiftKey
    && (event.key.toLowerCase() === "s" || event.code === "KeyS" && !/^[a-z]$/i.test(event.key));
}

/**
 * Keeps the browser from its save dialog, from each place of the page, and runs `press` at each press. No other part of
 * the page gets the key, so it ends no jump, no menu, and no composition.
 */
export function useSaveKey(press?: () => void): void {
  const pressed = useEffectEvent((event: KeyboardEvent) => {
    if (!isSaveKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) press?.();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => { pressed(event); };
    globalThis.addEventListener("keydown", listener, true);
    return () => { globalThis.removeEventListener("keydown", listener, true); };
  }, []);
}

/** The save of ⌘S. It lives longer than each status line, because the editor part can start again before the save ends. */
export interface PressedSave {
  /** Sends the text that waits, with no idle wait. */
  readonly send: () => void;
  /** True from the press until all text is saved. */
  waits: boolean;
}

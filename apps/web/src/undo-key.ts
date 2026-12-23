import { useEffect } from "react";
import { keydownHandler } from "@tiptap/pm/keymap";
import type { EditorView } from "@tiptap/pm/view";

import { modalOpen } from "./workspace-card.tsx";

/** The Undo or Redo key of `event`. */
export function historyKey(view: EditorView, event: KeyboardEvent): "undo" | "redo" | undefined {
  let key: "undo" | "redo" | undefined;
  const redo = () => { key = "redo"; return true; };
  // One handler, as in the editor: with Caps Lock, two handlers can both match one key.
  keydownHandler({ "Mod-z": () => { key = "undo"; return true; }, "Shift-Mod-z": redo, "Mod-y": redo })(view, event);
  return key;
}

/**
 * The Undo or Redo key of `event` outside each text field. A text field, an open composition, and the manuscript with
 * its card buttons have their own keys, so they give nothing here.
 */
export function pageUndoKey(view: EditorView, event: KeyboardEvent): "undo" | "redo" | undefined {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.target instanceof Element
    && event.target.closest("input, textarea, [contenteditable='true']") !== null) return undefined;
  return historyKey(view, event);
}

/** True while a menu, a card, or a drawer is open over the workspace. The card of a selection can be hidden. */
export const workspaceCovered = (): boolean => modalOpen()
  || document.querySelector(".menu:not([hidden]), [data-paragraph-rail-card]") !== null;

/**
 * Chrome has one undo list for the page, and its undo changes the element of the latest step also when the focus is in
 * another place. A browser undo or redo changes only the text field with the focus, and never the manuscript (#2555).
 */
export function useBrowserUndoOfFocus(): void {
  useEffect(() => {
    const limit = (event: InputEvent) => {
      if (!event.inputType.startsWith("history") || !(event.target instanceof Element)) return;
      if (event.target === document.activeElement && event.target.closest("[data-manuscript-editor]") === null) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("beforeinput", limit, true);
    return () => { document.removeEventListener("beforeinput", limit, true); };
  }, []);
}

import { keydownHandler } from "@tiptap/pm/keymap";
import type { EditorView } from "@tiptap/pm/view";

import { modalOpen } from "./workspace-card.tsx";

const undo = keydownHandler({ "Mod-z": () => true });
const redo = keydownHandler({ "Shift-Mod-z": () => true });

/**
 * The Undo or Redo key of `event` outside each text field. A text field keeps its own undo. The manuscript and its card
 * buttons have the keys of the editor, so they give nothing here, and one key starts one Author Undo.
 */
export function pageUndoKey(view: EditorView, event: KeyboardEvent): "undo" | "redo" | undefined {
  if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable]") !== null) {
    return undefined;
  }
  return undo(view, event) ? "undo" : redo(view, event) ? "redo" : undefined;
}

/** True while a menu, a card, or a drawer is open over the workspace. */
export const workspaceCovered = (): boolean =>
  modalOpen() || document.querySelector(".menu") !== null;

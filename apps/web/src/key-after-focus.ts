import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { isRecord } from "./browser-record.ts";

/**
 * Keeps the caret that a key moved before the browser tells it (`selectionchange`): `read` gives the selection of the page.
 * ProseMirror puts its own caret back for a caret at the start of the text less than 200 ms after a focus, and in a timer of
 * 20 ms after it. At a blur it reads none.
 */
export function keyAfterFocus(read: (view: EditorView) => TextSelection | undefined): Plugin {
  let keyed = false;
  const settle = (view: EditorView, puts: boolean) => {
    const { selection } = view.state;
    if (view.isDestroyed || view.composing || !(selection instanceof TextSelection)) return;
    const page = read(view);
    if (page?.eq(selection) === true) return;
    if (keyed && page !== undefined) view.dispatch(view.state.tr.setSelection(page));
    else if (puts && view.hasFocus()) view.focus();
  };
  return new Plugin({ props: { handleDOMEvents: {
    // The key of a card button comes here too. The next focus of the text ends its mark.
    keydown: (view) => {
      keyed = true;
      // The library has no public way to end its time after a focus. With only listeners of `keydown` and `selectionchange`,
      // the library still puts its caret back at two quick keys, and the next letter goes to the earlier place.
      if ("input" in view && isRecord(view.input)) view.input.lastFocus = 0;
    },
    focus: (view) => {
      keyed = false;
      // The library starts no timer for a focus that it has. A key can come between two timers, so this one does the work of both.
      if ("focused" in view) view.focused = true;
      setTimeout(() => { settle(view, true); }, 20);
    },
    blur: (view) => { settle(view, false); },
  } } });
}

import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { isRecord } from "./browser-record.ts";

/**
 * Keeps the caret that a key moved before the browser tells it (`selectionchange`): `adopt` takes the selection of the page.
 * ProseMirror puts its own caret back for a caret at the start of the text less than 200 ms after a focus, and in a timer of
 * 20 ms after it. At a blur it reads none.
 */
export function keyAfterFocus(adopt: (view: EditorView) => void): Plugin {
  let keyed = false;
  const take = (view: EditorView) => { if (keyed && !view.isDestroyed && !view.composing) adopt(view); };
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
      // This handler comes before the one of ProseMirror, and so does its timer.
      setTimeout(take, 20, view);
    },
    blur: take,
  } } });
}

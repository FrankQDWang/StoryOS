import { type FocusEvent, useEffect, useRef } from "react";

import { focusIsFree } from "./tree-change.ts";

/**
 * The focus of a title field that is there while `open`. `selectsTitle` selects the title at the first focus of the field.
 * After Enter or Esc, the author types on in the text: a key that closes the field calls `closesByKey`, and `focusText`
 * runs when the field went and nothing else has the focus. After a blur nothing runs.
 */
export function useTitleField(open: boolean, focusText: (() => void) | undefined) {
  const [closed, entered] = [useRef(false), useRef(false)];
  // Not a layout effect: the editor gives its controls again after the tree.
  useEffect(() => {
    if (open) return;
    entered.current = false;
    if (!closed.current) return;
    closed.current = false;
    if (focusIsFree()) focusText?.();
  });
  return {
    closesByKey: () => { closed.current = true; },
    selectsTitle: (event: FocusEvent<HTMLInputElement>) => {
      if (!entered.current) event.currentTarget.select();
      entered.current = true;
    },
  };
}

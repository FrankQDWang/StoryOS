import { useEffect, useRef } from "react";

import { focusIsFree } from "./tree-change.ts";

/**
 * After Enter or Esc in a title field, the author types on in the text: `focusText` runs when the field went, `open` is
 * false, and nothing else has the focus. The field calls the returned function at the key. After a blur nothing runs.
 */
export function useTextAfterField(open: boolean, focusText: (() => void) | undefined): () => void {
  const ended = useRef(false);
  // Not a layout effect: the editor gives its controls again after the tree.
  useEffect(() => {
    if (open || !ended.current) return;
    ended.current = false;
    if (focusIsFree()) focusText?.();
  });
  return () => { ended.current = true; };
}

import type { ReactNode } from "react";

import "./undo-foot.css";

/**
 * The foot of a list after a delete: its words, with 撤销 while the delete can go back. The words are for the eye only: a
 * `FootStatus` says them. `marks` are the data attributes of the foot, and `undoMark` is the one of the button.
 */
export function UndoFoot({ children, marks, undoMark, onUndo }: {
  children: ReactNode;
  marks: Record<`data-${string}`, string | number>;
  undoMark: `data-${string}`;
  onUndo?: (() => void) | undefined;
}) {
  return (
    <div className="undo-foot" {...marks}>
      <span aria-hidden="true">{children}</span>
      {onUndo === undefined ? null : <button type="button" className="undo-button" {...{ [undoMark]: "" }} onClick={onUndo}>撤销</button>}
    </div>
  );
}

/**
 * The live region of a foot. It stays in the page at one place while the list shows, and only its words change, so that a
 * screen reader says each change.
 */
export function FootStatus({ children, marks }: { children: ReactNode; marks: Record<`data-${string}`, string> }) {
  return <p role="status" className="undo-foot-status" {...marks}>{children}</p>;
}

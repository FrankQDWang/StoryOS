import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

function isCandidate(node: ProseMirrorNode): boolean {
  return node.type.name === "blockProposal";
}

/** The part of a selection in the candidate text of its first selected character, or else the whole selection. */
export function firstOwnerRange(doc: ProseMirrorNode, from: number, to: number): { from: number; to: number } {
  let first: number | undefined;
  doc.nodesBetween(from, to, (node, position) => {
    if (first === undefined && node.isText && Math.max(from, position) < Math.min(to, position + node.nodeSize)) {
      first = Math.max(from, position);
    }
    return first === undefined;
  });
  if (first === undefined) return { from, to };
  const $first = doc.resolve(first);
  for (let depth = $first.depth; depth > 0; depth -= 1) {
    if (isCandidate($first.node(depth))) {
      return { from: Math.max(from, $first.start(depth)), to: Math.min(to, $first.end(depth)) };
    }
  }
  return { from, to };
}

/** Narrows a selection from a candidate text to the part in its candidate. Returns true when it narrowed it. */
export function narrowToFirstOwner(view: EditorView): boolean {
  const { from, to, empty } = view.state.selection;
  if (empty) return false;
  const range = firstOwnerRange(view.state.doc, from, to);
  if (range.from === from && range.to === to) return false;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, range.from, range.to)));
  return true;
}

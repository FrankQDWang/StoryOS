import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";

import { heldBlocksKey, keptPlaceKey, returnedBlocks } from "./accepted-at-click.ts";
import { namedBlockIds, type CapturedManuscriptEdit } from "./manuscript-doc.ts";

/** An open candidate of a Proposal of the Chapter, as the page knows it, also while the page draws no card. */
export interface OpenCandidate { blockId: string; proposalId: string; operationId: string }

export const openCandidatesKey = new PluginKey<readonly OpenCandidate[]>("storyos-open-candidates");

/** The plugin of the open candidates. A transaction with the `openCandidatesKey` meta gives the new list. */
export function openCandidatesPlugin(): Plugin<readonly OpenCandidate[]> {
  return new Plugin<readonly OpenCandidate[]>({
    key: openCandidatesKey,
    state: {
      init: () => [],
      apply: (transaction, value) => (transaction.getMeta(openCandidatesKey) as readonly OpenCandidate[] | undefined)
        ?? value,
    },
  });
}

export interface InputRange { from: number; to: number }

/** The range of a deletion at a caret: it includes the Chapter Block that the deletion joins at the edge of its Block. */
export function deletionRange(doc: ProseMirrorNode, range: InputRange, direction: "backward" | "forward"): InputRange {
  const $caret = doc.resolve(range.from);
  if (range.from !== range.to || $caret.depth !== 1 || $caret.parent.type.name === "blockProposal") return range;
  const backward = direction === "backward";
  if ($caret.parentOffset !== (backward ? 0 : $caret.parent.content.size)) return range;
  let other: InputRange | undefined;
  doc.forEach((node, position) => {
    if (node.type.name === "blockProposal") return;
    const end = position + node.nodeSize - 1;
    if (backward ? end < range.from : other === undefined && position + 1 > range.to) {
      other = { from: end, to: position + 1 };
    }
  });
  if (other === undefined) return range;
  return backward ? { from: other.from, to: range.to } : { from: range.from, to: other.to };
}

/**
 * The one rule of each input of the editor (ADR 0125): the Blocks that the input names and that take none, which have an
 * open candidate or show another text than the document (`HeldBlock`). An input names each Chapter Block that `range`
 * touches, its edges included, and each Block that `edit` names. A paragraph that comes back is not in the document yet: an
 * input at the caret names it when it is the place of the caret, and so does one that joins the Blocks around it.
 */
export function refusedBlocks(state: EditorState, range?: InputRange, edit?: CapturedManuscriptEdit): string[] {
  const closed = new Set([...openCandidatesKey.getState(state) ?? [], ...heldBlocksKey.getState(state) ?? []]
    .map(({ blockId }) => blockId));
  if (closed.size === 0) return [];
  const named = new Set(edit === undefined ? [] : namedBlockIds(edit));
  if (range !== undefined) {
    state.doc.forEach((node, position) => {
      if (node.type.name !== "blockProposal" && range.from <= position + node.nodeSize - 1 && range.to >= position + 1) {
        named.add(node.attrs.id as string);
      }
    });
  }
  const ids: unknown[] = [];
  state.doc.forEach((node) => { if (node.type.name !== "blockProposal") ids.push(node.attrs.id); });
  const isNamed = (id: unknown) => typeof id === "string" && named.has(id);
  const kept = isNamed(state.selection.$head.parent.attrs.id) ? keptPlaceKey.getState(state)?.owner : undefined;
  const back = [...returnedBlocks(state)].filter(([id, after]) => id === kept || isNamed(after) && isNamed(ids[ids.indexOf(after) + 1]));
  return [...named, ...back.map(([id]) => id)].filter((id) => closed.has(id));
}

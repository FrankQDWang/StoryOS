import type { Node } from "@tiptap/pm/model";

import { contiguousUtf16Replace } from "./manuscript-doc.ts";
import type { DraftReference } from "./selection-reference-draft.ts";

type Block = { readonly manuscript_block_id: string; readonly text: string };

/**
 * A place in a Block, or in the text of a candidate, whose `owner` is `proposalId:operationId`. The offset `Infinity` is the
 * end of its text, also when that gets more Blocks.
 */
export type Place = { readonly owner: string; readonly offset: number };
export type Selected = { readonly anchor: Place; readonly head: Place } | undefined;

/** The open card of a selection: its typed text, the selected text, and the selection in its field when that has the focus. */
export interface KeptCard {
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly selectedText: string;
  readonly entries: readonly Omit<DraftReference, "key">[];
  readonly field: readonly [number | null, number | null] | undefined;
}
/**
 * The selection of an editor part for the next one: `blocks` has the Blocks of its text, and `focused` gives the focus.
 * `card` is its open card. `authored`: the author made the selection in an Arriving Chapter, which shows no card. `placed`:
 * an act of the author gave the caret, so it is the Insertion Point of a request.
 */
export interface KeptCaret {
  readonly selected: Selected;
  readonly blocks: readonly Block[];
  readonly focused: boolean;
  readonly placed: boolean;
  readonly authored?: boolean;
  readonly card?: KeptCard | undefined;
}

const candidateOwner = (node: Node) => `${String(node.attrs.proposalId)}:${String(node.attrs.operationId)}`;
export const ownerOf = (node: Node) => node.type.name === "blockProposal" ? candidateOwner(node) : String(node.attrs.id);

export function selectedPlaces(doc: Node, selection: { readonly anchor: number; readonly head: number }): Selected {
  const place = (position: number): Place | undefined => {
    const at = doc.resolve(position);
    return at.depth === 0 ? undefined : { owner: ownerOf(at.parent), offset: at.parentOffset };
  };
  const [anchor, head] = [place(selection.anchor), place(selection.head)];
  return anchor === undefined || head === undefined ? undefined : { anchor, head };
}

export function positionOf(doc: Node, { owner, offset }: Place): number | undefined {
  let found: number | undefined;
  doc.forEach((node, start) => {
    if (ownerOf(node) === owner) found = start + 1 + Math.min(offset, node.content.size);
  });
  return found;
}

/**
 * The place of a caret whose Block `gone` left the text, as after a Block Join (ADR 0116): the end of the nearest Block
 * before it that stays, also when that Block got new Blocks after it, or the start of the first Block.
 */
function placeAfterRemoval(earlier: readonly string[], after: readonly Block[], gone: string): Place | undefined {
  if (after.length === 0) return undefined;
  const indexOf = (id: string) => after.findIndex((block) => block.manuscript_block_id === id);
  const previous = earlier.slice(0, Math.max(earlier.indexOf(gone), 0)).reverse().find((id) => indexOf(id) >= 0);
  return previous === undefined ? { owner: after[0]!.manuscript_block_id, offset: 0 } : endOf(earlier, after, previous);
}
/** The end of the Block `id` in `after`. The new Blocks of a split follow the Block that keeps its ID. */
function endOf(earlier: readonly string[], after: readonly Block[], id: string): Place {
  let index = after.findIndex((block) => block.manuscript_block_id === id);
  while (index + 1 < after.length && !earlier.includes(after[index + 1]!.manuscript_block_id)) index += 1;
  return { owner: after[index]!.manuscript_block_id, offset: after[index]!.text.length };
}

/** The place `at` of the text `before` of its Block in the text `after`: a change before it moves it. */
function movedIn(at: Place, before: string, after: string): Place {
  const change = contiguousUtf16Replace(before, after);
  return change === undefined || change.to > at.offset || change.from === at.offset ? at
    : { ...at, offset: at.offset + change.text.length - (change.to - change.from) };
}

/** The place `at` with its offset, or as after a removal when its Block left the text `before`. */
export function placeIn(at: Place, before: readonly Block[], after: readonly Block[]): Place {
  const isIn = (blocks: readonly Block[]) => blocks.some((block) => block.manuscript_block_id === at.owner);
  const ids = before.map((block) => block.manuscript_block_id);
  if (!isIn(before)) return at;
  if (!isIn(after)) return placeAfterRemoval(ids, after, at.owner) ?? at;
  return at.offset === Infinity ? endOf(ids, after, at.owner) : at;
}

/** `selected` of the text `before` in the text `after`: each end stays at its letter in its Block or candidate, or goes as after a removal. */
export function keptPlaces(selected: Selected, before: readonly Block[], after: readonly Block[]): Selected {
  const place = (at: Place) => {
    const [had, has] = [before, after].map((blocks) => blocks.find((block) => block.manuscript_block_id === at.owner));
    return had === undefined || has === undefined || at.offset === Infinity ? placeIn(at, before, after) : movedIn(at, had.text, has.text);
  };
  return selected && { anchor: place(selected.anchor), head: place(selected.head) };
}

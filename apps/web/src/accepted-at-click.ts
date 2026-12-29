/// <reference types="vite/client" />
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { keptPlaces, ownerOf, type Place, positionOf } from "./kept-caret.ts";
import { candidateParts } from "./selection-reference-draft.ts";
import "./accepted-at-click.css";

/**
 * A Block of an Acceptance from the click until the install of the new state (ADR 0123): the page shows the Blocks of
 * the accepted text of a replacement, and no Block for a removal. The document keeps the saved text. An Author Undo of an
 * Acceptance shows the earlier text in the same way until its answer (ADR 0151). A Block that it gives back and that the
 * document does not have shows after the Block `after`, or first.
 */
export type HeldBlock = { blockId: string; text: string } | { blockId: string; removal: true }
  | { blockId: string; text: string; heading: boolean; after: string | undefined };

export const heldBlocksKey = new PluginKey<readonly HeldBlock[]>("storyos-held-blocks");

/** The Blocks that an Author Undo gives back and that the document does not have, each with the Block of the document before it. */
export function returnedBlocks(state: EditorState): ReadonlyMap<string, string | undefined> {
  const places = new Map<string, string | undefined>();
  for (const item of heldBlocksKey.getState(state) ?? []) {
    if ("after" in item) places.set(item.blockId, item.after !== undefined && places.has(item.after) ? places.get(item.after) : item.after);
  }
  return places;
}

/**
 * The one place of the caret in a text that shows and that the document does not have: the change of an Author Undo that
 * waits, the paragraph that comes back and that the author clicked, or the end of an accepted text. The caret of the
 * editor stands near it.
 */
export const keptPlaceKey = new PluginKey<Place | undefined>("storyos-kept-place");

/** Puts the caret at `place` of the text that shows, until the author goes to another paragraph. */
export function keepsPlace(state: EditorState, place: Place): Transaction {
  const { owner } = place;
  const returned = returnedBlocks(state);
  const position = positionOf(state.doc, returned.has(owner) ? { owner: String(returned.get(owner)), offset: Infinity } : place);
  return state.tr.setSelection(position === undefined ? TextSelection.atStart(state.doc) : TextSelection.create(state.doc, position))
    .setMeta(keptPlaceKey, { place });
}
/** The document has the text that shows. The caret goes to its place, and the view stays. */
export function landsPlace(state: EditorState, place: Place): Transaction {
  const position = positionOf(state.doc, place);
  const transaction = state.tr.setMeta(keptPlaceKey, { place: undefined });
  return position === undefined ? transaction : transaction.setSelection(TextSelection.create(state.doc, position));
}
/** True while the page shows another text in the Block `owner` than the document has. */
export const isHeld = (state: EditorState, owner: string): boolean => (heldBlocksKey.getState(state) ?? []).some(({ blockId }) => blockId === owner);

const removedBlocks = (state: EditorState) =>
  new Set((heldBlocksKey.getState(state) ?? []).flatMap((item) => "removal" in item ? [item.blockId] : []));
/**
 * Where an ordinary editor has the caret when its card at the paragraph `blockId` goes away, or this paragraph: at
 * the end of the paragraph, of the accepted text there, or of the paragraph before an accepted removal. When the removal
 * was the first paragraph, it is the start of the next one.
 */
export function placeAfter(state: EditorState, blockId: string): Place {
  const removed = removedBlocks(state);
  const blocks: { manuscript_block_id: string; text: string }[] = [];
  state.doc.forEach((node) => {
    if (node.type.name !== "blockProposal") blocks.push({ manuscript_block_id: String(node.attrs.id), text: node.textContent });
  });
  const end = { owner: blockId, offset: Infinity };
  const place = keptPlaces({ anchor: end, head: end }, blocks.map((block) => block.manuscript_block_id),
    blocks.filter((block) => !removed.has(block.manuscript_block_id)))!.head;
  return place.offset > 0 ? { owner: place.owner, offset: Infinity } : place;
}
/** Moves the caret out of a paragraph that an accepted removal hides, or gives undefined with none there. */
export function leavesRemoved(state: EditorState): Transaction | undefined {
  const id = String(state.selection.$head.parent.attrs.id);
  if (!removedBlocks(state).has(id)) return undefined;
  const place = placeAfter(state, id);
  return place.owner === id ? undefined : isHeld(state, place.owner) ? keepsPlace(state, place) : landsPlace(state, place);
}
export const keptPlacePlugin = () => new Plugin<Place | undefined>({
  key: keptPlaceKey,
  state: {
    init: () => undefined,
    apply: (transaction, place, _earlier, { selection }) => {
      const given = transaction.getMeta(keptPlaceKey) as { place: Place | undefined } | undefined;
      if (given !== undefined) return given.place;
      const { $head } = selection;
      const leaves = transaction.selectionSet && !transaction.docChanged && ($head.depth === 0 || ownerOf($head.parent) !== place?.owner);
      return leaves ? undefined : place;
    },
  },
});

/** A shown part of an accepted candidate. An empty text has the height of one line, as an empty Block has. */
function shownPart(tag: "span" | "p" | "h1", text: string, part?: string): HTMLElement {
  const shown = document.createElement(tag);
  shown.dataset.acceptedText = "";
  if (part !== undefined) shown.dataset.acceptedPart = part;
  if (text.length === 0) shown.append(document.createElement("br"));
  else shown.textContent = text;
  return shown;
}

/**
 * Each Block of the document as the page shows it, in order: `parts` is undefined for a Block that is not held, empty for
 * a Block that a removal hides, and else the texts of the Blocks that the Server installs (`accepted_chapter_blocks`,
 * ADR 0106). The first part shows in the Block, with the type of the Block, and each later part shows as a paragraph
 * after the Block and its cards. When each Block leaves, the first Block shows with empty text.
 */
function heldParts(state: EditorState) {
  const held = heldBlocksKey.getState(state) ?? [];
  const blocks: { node: ProseMirrorNode; position: number; end: number; item: HeldBlock | undefined }[] = [];
  state.doc.forEach((node, position) => {
    const item = held.find((each) => !("after" in each) && each.blockId === node.attrs.id);
    if (node.type.name !== "blockProposal") blocks.push({ node, position, end: position + node.nodeSize, item });
    // The cards of a Block show before the new Blocks of its candidate.
    else if (blocks.length > 0) blocks.at(-1)!.end = position + node.nodeSize;
  });
  const eachRemoved = !held.some((item) => "after" in item) && blocks.every(({ item }) => item !== undefined && "removal" in item);
  return blocks.map(({ item, ...block }, index) => {
    const text = item === undefined ? undefined : !("removal" in item) ? item.text : eachRemoved && index === 0 ? "" : null;
    const parts = text === undefined || text === null ? [] : candidateParts(text).map((part) => part.text);
    // An empty text is one empty Block.
    return { ...block, blockId: item?.blockId,
      parts: text === undefined ? undefined : text === null ? [] : parts.length === 0 ? [""] : parts };
  });
}

/** The part of a Block that an Author Undo gives back and that the document does not have. */
const RETURNED = -1;

/** A paragraph that the page shows: the part `part` of the Block at `position`. Part 0 shows in the Block. */
export interface ShownBlock { position: number; part: number; blockId: string | undefined; heading: boolean; text: string }

/** The paragraphs that the page shows, as `heldParts` gives them. */
export function shownBlocks(state: EditorState): ShownBlock[] {
  const shown: ShownBlock[] = heldParts(state).flatMap(({ node, position, blockId, parts }) => (parts ?? [node.textContent])
    .map((text, part) => ({ position, part, blockId, heading: part === 0 && node.type.name === "heading", text })));
  for (const item of heldBlocksKey.getState(state) ?? []) {
    if (!("after" in item)) continue;
    const at = shown.map((block) => String(block.blockId ?? state.doc.nodeAt(block.position)?.attrs.id)).lastIndexOf(String(item.after));
    shown.splice(at + 1, 0, { position: shown[at]?.position ?? 0, part: RETURNED, blockId: item.blockId, heading: item.heading, text: item.text });
  }
  return shown;
}

/** The element of a paragraph of `shownBlocks`: the Block, or the paragraph that shows a later part. */
export function shownElement(view: EditorView, block: ShownBlock): Node | null {
  return block.part === 0 ? view.nodeDOM(block.position)
    : view.dom.querySelector(`[data-accepted-part="${block.blockId}:${block.part}"]`);
}

/** The decorations of the held Blocks of `heldParts`. A hidden Block, and the saved text of a held Block, do not show. */
function heldDecorations(state: EditorState): DecorationSet {
  if ((heldBlocksKey.getState(state) ?? []).length === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  for (const { node, position, end, blockId, parts } of heldParts(state)) {
    if (parts === undefined) continue;
    if (parts.length === 0) {
      decorations.push(Decoration.node(position, position + node.nodeSize, { class: "held-block-hidden" }));
      continue;
    }
    const [first = "", ...later] = parts;
    if (node.content.size > 0) {
      decorations.push(Decoration.inline(position + 1, position + 1 + node.content.size,
        { class: "held-block-hidden" }));
    }
    // An empty Block already has the height of one line.
    if (node.content.size > 0 || first.length > 0) {
      decorations.push(Decoration.widget(position + 1, () => shownPart("span", first),
        { side: -1, key: `accepted:${blockId}:${first}` }));
    }
    later.forEach((part, order) => {
      decorations.push(Decoration.widget(end, () => shownPart("p", part, `${blockId}:${order + 1}`),
        { side: order - later.length, key: `accepted:${blockId}:${order}:${part}` }));
    });
  }
  // The Blocks that come back stand one after the other, and each one before its cards (`projectBlockProposals`).
  const places = new Map(heldParts(state).map(({ node, end }) => [String(node.attrs.id), end]));
  for (const [order, item] of (heldBlocksKey.getState(state) ?? []).entries()) {
    if (!("after" in item)) continue;
    let card: number | undefined;
    state.doc.forEach((node, position) => { if (node.type.name === "blockProposal" && node.attrs.blockId === item.blockId) card ??= position; });
    const at = card ?? (item.after === undefined ? 0 : places.get(item.after) ?? 0);
    places.set(item.blockId, at);
    decorations.push(Decoration.widget(at, () => shownPart(item.heading ? "h1" : "p", item.text, `${item.blockId}:${RETURNED}`),
      { side: order + 1, key: `back:${item.blockId}:${item.text}` }));
  }
  return DecorationSet.create(state.doc, decorations);
}

/** The plugin of the held Blocks. A transaction with the `heldBlocksKey` meta gives the new list. */
export function heldBlocksPlugin(): Plugin<readonly HeldBlock[]> {
  return new Plugin<readonly HeldBlock[]>({
    key: heldBlocksKey,
    state: {
      init: () => [],
      apply: (transaction, value) => (transaction.getMeta(heldBlocksKey) as readonly HeldBlock[] | undefined) ?? value,
    },
    props: {
      decorations: heldDecorations,
      handleDOMEvents: {
        // A later part is no part of the document, so a press on it is one in its Block, which takes no input.
        mousedown: (view, event) => {
          const part = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-accepted-part]") : null;
          const [owner] = [...returnedBlocks(view.state).keys()].filter((id) => part?.dataset.acceptedPart === `${id}:${RETURNED}`);
          if (owner !== undefined) {
            event.preventDefault();
            view.dispatch(keepsPlace(view.state, { owner, offset: Infinity }));
            view.focus();
            return true;
          }
          if (keptPlaceKey.getState(view.state) !== undefined) view.dispatch(view.state.tr.setMeta(keptPlaceKey, { place: undefined }));
          const block = heldParts(view.state).find(({ blockId }) => blockId !== undefined && part?.dataset.acceptedPart?.startsWith(`${blockId}:`));
          if (block === undefined) return false;
          event.preventDefault();
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, block.position + 1 + block.node.content.size)));
          view.focus();
          return true;
        },
      },
    },
  });
}

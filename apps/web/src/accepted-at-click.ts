/// <reference types="vite/client" />
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { candidateParts } from "./selection-reference-draft.ts";
import "./accepted-at-click.css";

/**
 * A Block of an Acceptance from the click until the install of the new state (ADR 0123): the page shows the Blocks of
 * the accepted text of a replacement, and no Block for a removal. The document keeps the saved text.
 */
export type HeldBlock = { blockId: string; text: string } | { blockId: string; removal: true };

export const heldBlocksKey = new PluginKey<readonly HeldBlock[]>("storyos-held-blocks");

/** A shown part of an accepted candidate. An empty text has the height of one line, as an empty Block has. */
function shownPart(tag: "span" | "p", text: string): HTMLElement {
  const shown = document.createElement(tag);
  shown.dataset.acceptedText = "";
  if (text.length === 0) shown.append(document.createElement("br"));
  else shown.textContent = text;
  return shown;
}

/**
 * The decorations of the held Blocks: the Blocks that the Server installs (`accepted_chapter_blocks`, ADR 0106). The
 * first part of a candidate shows in its Block, with the type of the Block, and each later part shows as a paragraph
 * after the Block and its cards. A removal hides its Block, but when each Block leaves, the first Block shows with
 * empty text.
 */
function heldDecorations(state: EditorState): DecorationSet {
  const held = heldBlocksKey.getState(state) ?? [];
  if (held.length === 0) return DecorationSet.empty;
  const blocks: { node: ProseMirrorNode; position: number; end: number }[] = [];
  state.doc.forEach((node, position) => {
    if (node.type.name !== "blockProposal") blocks.push({ node, position, end: position + node.nodeSize });
    // The cards of a Block show before the new Blocks of its candidate.
    else if (blocks.length > 0) blocks.at(-1)!.end = position + node.nodeSize;
  });
  const heldOf = (node: ProseMirrorNode) => held.find((item) => item.blockId === node.attrs.id);
  const eachRemoved = blocks.every(({ node }) => {
    const item = heldOf(node);
    return item !== undefined && "removal" in item;
  });
  const decorations: Decoration[] = [];
  blocks.forEach(({ node, position, end }, index) => {
    const item = heldOf(node);
    if (item === undefined) return;
    const text = !("removal" in item) ? item.text : eachRemoved && index === 0 ? "" : undefined;
    if (text === undefined) {
      decorations.push(Decoration.node(position, position + node.nodeSize, { class: "held-block-hidden" }));
      return;
    }
    const [first = "", ...later] = candidateParts(text).map((part) => part.text);
    if (node.content.size > 0) {
      decorations.push(Decoration.inline(position + 1, position + 1 + node.content.size,
        { class: "held-block-hidden" }));
    }
    // An empty Block already has the height of one line.
    if (node.content.size > 0 || first.length > 0) {
      decorations.push(Decoration.widget(position + 1, () => shownPart("span", first),
        { side: -1, key: `accepted:${item.blockId}:${first}` }));
    }
    later.forEach((part, order) => {
      decorations.push(Decoration.widget(end, () => shownPart("p", part),
        { side: order - later.length, key: `accepted:${item.blockId}:${order}:${part}` }));
    });
  });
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
    props: { decorations: heldDecorations },
  });
}

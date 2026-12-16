import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * A Block of an Acceptance from the click until the install of the new state (ADR 0123): the page shows the accepted
 * text of a replacement, and no Block for a removal. The document keeps the saved text.
 */
export type HeldBlock = { blockId: string; text: string } | { blockId: string; removal: true };

export const heldBlocksKey = new PluginKey<readonly HeldBlock[]>("storyos-held-blocks");

/** The decorations of the held Blocks. */
function heldDecorations(state: EditorState): DecorationSet {
  const held = heldBlocksKey.getState(state) ?? [];
  if (held.length === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  state.doc.forEach((node, position) => {
    const block = node.type.name === "blockProposal" ? undefined
      : held.find((item) => item.blockId === node.attrs.id);
    if (block === undefined) return;
    if ("removal" in block) {
      decorations.push(Decoration.node(position, position + node.nodeSize, { style: "display: none" }));
      return;
    }
    // After the end of the decision the editor takes input again, and no input goes into the saved text under the form.
    decorations.push(Decoration.node(position, position + node.nodeSize, { contenteditable: "false" }));
    if (node.content.size > 0) {
      decorations.push(Decoration.inline(position + 1, position + 1 + node.content.size, { style: "display: none" }));
    }
    decorations.push(Decoration.widget(position + 1, () => {
      const shown = document.createElement("span");
      shown.dataset.acceptedText = "";
      // An empty text has the height of one line, as the empty Block of the installed state has.
      if (block.text.length === 0) shown.append(document.createElement("br"));
      else shown.textContent = block.text;
      return shown;
    }, { side: -1, key: `accepted:${block.blockId}:${block.text}` }));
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

import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

/** The Block of the open card of a paragraph (docs/design/ui-standards.md, "Manuscript"): it is on `--fill`. */
const markedKey = new PluginKey<DecorationSet>("storyos-marked-block");

export const markedBlock = Extension.create({
  name: "storyosMarkedBlock",
  addProseMirrorPlugins() {
    return [new Plugin({
      key: markedKey,
      state: {
        init: () => DecorationSet.empty,
        apply: (transaction, marks) => {
          const position = transaction.getMeta(markedKey) as number | null | undefined;
          if (position === null) return DecorationSet.empty;
          if (position === undefined) return marks.map(transaction.mapping, transaction.doc);
          const node = transaction.doc.nodeAt(position);
          return node === null ? DecorationSet.empty : DecorationSet.create(transaction.doc,
            [Decoration.node(position, position + node.nodeSize, { class: "marked-block" })]);
        },
      },
      props: { decorations: (state) => markedKey.getState(state) },
    })];
  },
});

/** Marks the top-level Block at `position`, or removes the mark with `null`. */
export function markBlock(view: EditorView, position: number | null): void {
  if (view.isDestroyed) return;
  view.dispatch(view.state.tr.setMeta(markedKey, position).setMeta("addToHistory", false));
}

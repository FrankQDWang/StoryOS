import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

/** The common part "Landing mark" (docs/design/ui-standards.md). The mark goes at the end of its fade. */
interface Landing { position: number; round: number }

const landingKey = new PluginKey<{ round: number; marks: DecorationSet }>("storyos-landing-mark");

export const landingMark = Extension.create({
  name: "storyosLandingMark",
  addProseMirrorPlugins() {
    return [new Plugin({
      key: landingKey,
      state: {
        init: () => ({ round: 0, marks: DecorationSet.empty }),
        apply: (transaction, value) => {
          const landing = transaction.getMeta(landingKey) as Landing | null | undefined;
          if (landing === null) return { round: value.round, marks: DecorationSet.empty };
          if (landing === undefined) return { round: value.round, marks: value.marks.map(transaction.mapping, transaction.doc) };
          const node = transaction.doc.nodeAt(landing.position);
          if (node === null) return value;
          // Each mark has the other animation name of the two, so that a second jump to the same Block shows again.
          return { round: landing.round, marks: DecorationSet.create(transaction.doc, [Decoration.node(landing.position,
            landing.position + node.nodeSize, { class: `landing-mark landing-mark-${landing.round % 2}` })]) };
        },
      },
      props: {
        decorations: (state) => landingKey.getState(state)?.marks,
        handleDOMEvents: {
          animationend: (view, event) => {
            const mark = landingKey.getState(view.state);
            if (event.animationName === `landing-mark-${(mark?.round ?? 0) % 2}` && mark?.marks !== DecorationSet.empty) {
              view.dispatch(view.state.tr.setMeta(landingKey, null).setMeta("addToHistory", false));
            }
            return false;
          },
        },
      },
    })];
  },
});

/** Marks an element that is no Block of the document as the target of a jump, as a paragraph of an accepted candidate. */
export function showLandingMarkOn(element: HTMLElement): void {
  const round = Number(element.dataset.landingRound ?? 0) + 1;
  element.dataset.landingRound = String(round);
  element.classList.remove(`landing-mark-${(round + 1) % 2}`);
  element.classList.add("landing-mark", `landing-mark-${round % 2}`);
  // The mark goes at the end of its fade, as the mark of a Block, and also when a hide of the element cancels the fade:
  // else the mark plays again at the next show. The promise `finished` ends in the two cases.
  const name = `landing-mark-${round % 2}`;
  const end = () => {
    if (element.dataset.landingRound === String(round)) element.classList.remove("landing-mark", name);
  };
  const fade = element.getAnimations().find((item) => item instanceof CSSAnimation && item.animationName === name);
  fade?.finished.then(end, end);
}

/** Marks the top-level Block at `position` as the target of a jump. */
export function showLandingMark(view: EditorView, position: number): void {
  const round = (landingKey.getState(view.state)?.round ?? 0) + 1;
  view.dispatch(view.state.tr.setMeta(landingKey, { position, round } satisfies Landing).setMeta("addToHistory", false));
}

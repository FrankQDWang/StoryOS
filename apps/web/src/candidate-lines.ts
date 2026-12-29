import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/** `made`: the start of each empty line that the author made, or that had the caret. */
type LinesState = { made: readonly number[]; decorations: DecorationSet };

const linesKey = new PluginKey<LinesState>("storyos-candidate-lines");

/** Each line of the candidate at `position`, from the first line feed to the next one. */
function linesOf(candidate: ProseMirrorNode, position: number): { from: number; to: number }[] {
  let from = position + 1;
  return candidate.textContent.split("\n").map((line) => {
    const place = { from, to: from + line.length };
    from = place.to + 1;
    return place;
  });
}

function eachCandidate(doc: ProseMirrorNode, visit: (lines: { from: number; to: number }[]) => void): void {
  doc.forEach((node, position) => {
    // A small heading has no paragraph look.
    if (node.type.name === "blockProposal" && node.attrs.firstLine !== "none") visit(linesOf(node, position));
  });
}

/**
 * The line feed after a line that shows is the border to the next one, or the end of the last one. Each other line feed is
 * hidden, and with it its empty line. The caret at the end of a line needs a line feed that shows, for its place.
 */
function lineDecorations(doc: ProseMirrorNode, made: readonly number[]): DecorationSet {
  const decorations: Decoration[] = [];
  eachCandidate(doc, (lines) => {
    const shows = lines.map(({ from, to }) => from < to || made.includes(from));
    lines.slice(0, -1).forEach(({ to }, index) => {
      const name = !shows[index] ? "candidate-line-hidden"
        : shows.includes(true, index + 1) ? "candidate-line-end" : "candidate-last-line-end";
      decorations.push(Decoration.inline(to, to + 1, { class: name }, { hidden: !shows[index] }));
    });
  });
  return DecorationSet.create(doc, decorations);
}

/** The start of each empty line of the candidates. The one line of an empty candidate always shows. */
function emptyLines(doc: ProseMirrorNode): number[] {
  const empty: number[] = [];
  eachCandidate(doc, (lines) => {
    if (lines.length > 1) empty.push(...lines.filter(({ from, to }) => from === to).map(({ from }) => from));
  });
  return empty;
}

/** The empty lines of the document of `state` that the author made, or that had the caret. `made` are those before `transaction`. */
function madeLines(transaction: Transaction, made: readonly number[], earlier: EditorState, { doc, selection }: EditorState): number[] {
  const mapped = (lines: readonly number[]) => new Set(lines.map((from) => transaction.mapping.map(from, -1)));
  const shown = mapped(made);
  const byAuthor = transaction.docChanged && transaction.getMeta("storyos.hydrate") !== true;
  const known = byAuthor ? mapped(emptyLines(earlier.doc)) : undefined;
  return emptyLines(doc).filter((from) => shown.has(from) || known?.has(from) === false || selection.empty && selection.from === from);
}

/** The place next to `position` with a shown character at `side`, because a hidden line feed has no place on the page. */
export function besideShown(state: EditorState, position: number, side: 1 | -1): number {
  const { decorations } = linesKey.getState(state) ?? {};
  let place = position;
  const hidden = () => decorations?.find(Math.min(place, place + side), Math.max(place, place + side),
    (spec: { hidden?: boolean }) => spec.hidden === true).some(({ from }) => from === Math.min(place, place + side)) === true;
  while (hidden()) place += side;
  return place;
}

/**
 * Shows each line of a candidate as the paragraph that 接受 makes of it (ADR 0106): with the space of the manuscript
 * after it, and with no empty line, except one that the author makes. The text of the candidate stays as it is. During an
 * IME composition the plugin only maps the decorations, so that the composed text keeps its element.
 */
export function candidateLines(): Plugin<LinesState> {
  let composing = false;
  return new Plugin<LinesState>({
    key: linesKey,
    state: {
      init: (_config, { doc }) => ({ made: [], decorations: lineDecorations(doc, []) }),
      apply(transaction, value, earlier, state) {
        const ended = transaction.getMeta(linesKey) === true;
        if (!transaction.docChanged && !transaction.selectionSet && !ended) return value;
        const made = madeLines(transaction, value.made, earlier, state);
        if (composing) return { made, decorations: value.decorations.map(transaction.mapping, transaction.doc) };
        const same = !transaction.docChanged && !ended && made.length === value.made.length;
        return same ? value : { made, decorations: lineDecorations(state.doc, made) };
      },
    },
    props: {
      decorations: (state) => linesKey.getState(state)?.decorations,
      handleDOMEvents: {
        compositionstart: () => {
          composing = true;
          return false;
        },
        compositionend: (view) => {
          composing = false;
          setTimeout(() => {
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(linesKey, true));
          });
          return false;
        },
      },
    },
  });
}

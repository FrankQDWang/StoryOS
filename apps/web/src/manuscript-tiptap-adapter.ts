import { Extension, isiOS, isMacOS, type Editor } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import Document from "@tiptap/extension-document";
import Heading from "@tiptap/extension-heading";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import UniqueID from "@tiptap/extension-unique-id";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { keydownHandler } from "@tiptap/pm/keymap";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";

import type { FirstLine } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { InputOrigin } from "./editor-types.ts";
import { blockProposalDecoration, capturedCandidateEdit } from "./block-proposal-decoration.ts";
import { historyKey } from "./undo-key.ts";
import { keyAfterFocus } from "./key-after-focus.ts";
import { landingMark } from "./landing-mark.ts";
import { markedBlock } from "./marked-block.ts";
import {
  captureManuscriptChange,
  originOfReplacement,
  type CapturedManuscriptEdit,
  type ManuscriptParagraph,
  manuscriptBlocksJson,
  manuscriptJson,
  paragraphsEqual,
  paragraphsFromPlainTextReplacement,
  readManuscriptParagraphs,
} from "./manuscript-doc.ts";

import { deletionRange, openCandidatesPlugin, refusedBlocks, type InputRange } from "./candidate-input-rule.ts";
import { firstOwnerRange, narrowToFirstOwner } from "./first-owner-range.ts";
import { uuidV7 } from "./client-identity.ts";
import { ownerOf, positionOf, type Selected } from "./kept-caret.ts";
import { candidateEditLimit, chapterEditLimit, chapterTakes, type EditLimit } from "./author-edit-limit.ts";

const STORYOS_HYDRATE = "storyos.hydrate";
const STORYOS_ORIGIN = "storyos.origin";
const STORYOS_CAPTURED_EDIT = "storyos.capturedEdit";
const STORYOS_CANDIDATE_EDIT = "storyos.candidateEdit";

export function capturedCandidateEditFromTransaction(
  transaction: { getMeta: (key: string) => unknown },
) {
  return transaction.getMeta(STORYOS_CANDIDATE_EDIT) as
    | ReturnType<typeof capturedCandidateEdit>["edit"] | undefined;
}

export function capturedManuscriptEditFromTransaction(
  transaction: { getMeta: (key: string) => unknown },
): CapturedManuscriptEdit | undefined {
  const value = transaction.getMeta(STORYOS_CAPTURED_EDIT);
  if (value === null || typeof value !== "object" || !("kind" in value)) {
    return undefined;
  }
  switch (value.kind) {
    case "replace_block_selection":
    case "split_block":
    case "join_blocks":
    case "contiguous_replacement":
    case "move_block":
    case "retype_block":
    case "set_first_line":
      return value as CapturedManuscriptEdit;
    default:
      return undefined;
  }
}

export function isStoryosHydrateTransaction(transaction: { getMeta: (key: string) => unknown }): boolean {
  return transaction.getMeta(STORYOS_HYDRATE) === true;
}

/** Gives the editor the text `blocks`, with its cards. The selection goes to `caret`. With `scrolls`, it comes into view. */
export function hydrateManuscriptBlocks(editor: Editor, blocks: readonly ManuscriptParagraph[],
  caret?: Selected, scrolls = false): void {
  const { doc } = editor.state;
  const transaction = editor.state.tr.replaceWith(0, doc.content.size, manuscriptContentWithCandidates(doc, blocks));
  transaction.setMeta(STORYOS_HYDRATE, true);
  transaction.setMeta("addToHistory", false);
  const [anchor, head] = caret === undefined ? [] : [positionOf(transaction.doc, caret.anchor), positionOf(transaction.doc, caret.head)];
  if (anchor !== undefined && head !== undefined) transaction.setSelection(TextSelection.create(transaction.doc, anchor, head));
  editor.view.dispatch(scrolls ? transaction.scrollIntoView() : transaction);
}

export function originFromTransaction(
  transaction: { getMeta: (key: string) => unknown },
  edit: { from: number; to: number; text: string },
): InputOrigin {
  const origin: unknown = transaction.getMeta(STORYOS_ORIGIN);
  if (origin === "paste" || origin === "cut" || origin === "drop"
    || origin === "move_block" || origin === "retype_block" || origin === "set_first_line" || origin === "join_blocks"
    || origin === "composition_confirmation") {
    return origin;
  }
  return originOfReplacement(edit);
}

const PARAGRAPH_FIRST_LINE = new PluginKey<FirstLine>("storyosParagraphFirstLine");

/** The default first line of the paragraphs of the Project (ADR 0126), for the keys and the rows that read it. */
const paragraphFirstLine = new Plugin<FirstLine>({
  key: PARAGRAPH_FIRST_LINE,
  state: {
    init: () => "indented",
    apply: (transaction, value) => (transaction.getMeta(PARAGRAPH_FIRST_LINE) as FirstLine | undefined) ?? value,
  },
});

/** The default first line of the Project that the editor has. */
const projectFirstLine = (state: EditorState): FirstLine => PARAGRAPH_FIRST_LINE.getState(state) ?? "indented";

/** Gives the editor the default first line of the Project. */
export function setParagraphFirstLine(view: EditorView, value: FirstLine): void {
  if (PARAGRAPH_FIRST_LINE.getState(view.state) === value) return;
  view.dispatch(view.state.tr.setMeta(PARAGRAPH_FIRST_LINE, value).setMeta("addToHistory", false));
}

/** True when `transaction` gives the editor a new default first line of the Project. */
export function changesParagraphFirstLine(transaction: Transaction): boolean {
  return transaction.getMeta(PARAGRAPH_FIRST_LINE) !== undefined;
}

/** The first line that a paragraph shows: its own value, or the default of the Project. A small heading has none. */
export function shownFirstLine(state: EditorState, node: ProseMirrorNode): FirstLine | undefined {
  if (node.type.name !== "paragraph") return undefined;
  const own: unknown = node.attrs.firstLine;
  return own === "indented" || own === "flush" ? own : PARAGRAPH_FIRST_LINE.getState(state) ?? "indented";
}

function isBlockNode(name: string): boolean {
  return name === "paragraph" || name === "heading";
}

function manuscriptIndex(doc: ProseMirrorNode, childIndex: number): number {
  let index = 0;
  for (let child = 0; child < childIndex; child += 1) {
    if (doc.child(child).type.name !== "blockProposal") index += 1;
  }
  return index;
}

export function manuscriptContentWithCandidates(
  doc: ProseMirrorNode,
  blocks: readonly ManuscriptParagraph[],
): Fragment {
  const manuscript = doc.type.schema.nodeFromJSON(manuscriptBlocksJson(blocks));
  const attached = new Map<string, ProseMirrorNode[]>();
  let anchor = "";
  doc.forEach((node) => {
    if (node.type.name !== "blockProposal") {
      anchor = node.attrs.id as string;
    } else {
      const nodes = attached.get(anchor) ?? [];
      nodes.push(node);
      attached.set(anchor, nodes);
    }
  });
  const nodes: ProseMirrorNode[] = [];
  manuscript.forEach((node) => {
    nodes.push(node, ...(attached.get(node.attrs.id as string) ?? []));
  });
  return Fragment.fromArray(nodes);
}

/** The position at `offset` in the Chapter block at `index`. Candidate blocks do not count. */
function manuscriptPosition(doc: ProseMirrorNode, index: number, offset: number): number {
  let position = doc.content.size;
  let seen = 0;
  doc.forEach((node, start) => {
    if (node.type.name === "blockProposal") return;
    if (seen === index) position = start + 1 + Math.min(offset, node.content.size);
    seen += 1;
  });
  return position;
}

function replacesCrossingSelection(state: EditorState, transaction: Transaction): boolean {
  const [step] = transaction.steps;
  const { from, to, empty } = state.selection;
  if (empty || transaction.steps.length !== 1 || !(step instanceof ReplaceStep)
    || step.from !== from || step.to !== to) return false;
  const range = firstOwnerRange(state.doc, from, to);
  return range.from !== from || range.to !== to;
}

function insertNewline(view: EditorView): boolean {
  const { from, to } = view.state.selection;
  view.dispatch(view.state.tr.insertText("\n", from, to));
  return true;
}

/**
 * Replaces `from` to `to` in Chapter text with lines, as one transaction. Each line after the first starts a new block,
 * and the caret goes to the end.
 */
function replaceWithLinesTransaction(
  state: EditorState,
  from: number,
  to: number,
  lines: readonly string[],
): Transaction | undefined {
  const paragraph = state.schema.nodes.paragraph;
  if (!isBlockNode(state.doc.resolve(from).parent.type.name) || !isBlockNode(state.doc.resolve(to).parent.type.name)
    || paragraph === undefined) return undefined;
  const transaction = state.tr.delete(from, to);
  let position = from;
  lines.forEach((line, index) => {
    if (index > 0) {
      transaction.split(position, 1, [{ type: paragraph, attrs: { id: uuidV7() } }]);
      position += 2;
    }
    if (line !== "") transaction.insertText(line, position);
    position += line.length;
  });
  return transaction.setSelection(TextSelection.create(transaction.doc, position));
}

/**
 * The selection of the page, or undefined when it is not in the editor. A key that comes at once after a click can come
 * before the editor reads the new selection of the page (#1914).
 */
export function pageSelection(view: EditorView): TextSelection | undefined {
  const selection = view.dom.ownerDocument.getSelection();
  const { anchorNode, focusNode } = selection ?? {};
  if (selection === null || anchorNode == null || focusNode == null
    || !view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return undefined;
  const { doc } = view.state;
  // After the click on a button of a card, the caret of the page can stay between two paragraphs when the card goes. It
  // shows at the start of the next one, and a click there changes nothing.
  const made = TextSelection.between(doc.resolve(view.posAtDOM(anchorNode, selection.anchorOffset)),
    doc.resolve(view.posAtDOM(focusNode, selection.focusOffset)));
  return made instanceof TextSelection ? made : undefined;
}

/** Takes the selection of the page when it is in the editor and the text selection of the editor is different (#2019). */
function adoptPageSelection(view: EditorView): void {
  const selection = pageSelection(view);
  if (selection !== undefined && view.state.selection instanceof TextSelection && !selection.eq(view.state.selection)) {
    view.dispatch(view.state.tr.setSelection(selection));
  }
}

/**
 * Deletes a selection that is not empty. The first block keeps its identity and kind, also for a selection from its
 * start, where the default deletion removes the first block (#2018, ADR 0017).
 */
function deleteNonEmptySelection(view: EditorView): boolean {
  const { from, to, empty } = view.state.selection;
  if (empty) return false;
  view.dispatch(view.state.tr.delete(from, to).scrollIntoView());
  return true;
}

/** The default join removes an empty first block, but the first block keeps its identity and kind (#2021, ADR 0017). */
function joinIntoEmptyFirstBlock(view: EditorView, key: "Backspace" | "Delete"): boolean {
  const { doc, selection } = view.state;
  const first = doc.firstChild;
  if (!selection.empty || first === null || doc.childCount < 2 || !isBlockNode(first.type.name)
    || first.content.size !== 0 || !isBlockNode(doc.child(1).type.name)) return false;
  const boundary = first.nodeSize;
  if (selection.from !== (key === "Delete" ? 1 : boundary + 1)) return false;
  view.dispatch(view.state.tr.delete(1, boundary + 1).scrollIntoView());
  return true;
}

/**
 * The kinds of edit of one Block: the keys ⌘⌥1, ⌥⇧↑, and ⌥⇧↓, Backspace and Tab at the start of a paragraph, the rows of
 * the paragraph menu, and the first line of the card of selected text (`indented` and `flush`).
 */
export type BlockEditKind = "retype" | "up" | "down" | "delete" | FirstLine;

/**
 * True, after a call of `refuse` with its owner, when an input over `range` goes into a candidate that takes no letter now.
 * The browser gives no `beforeinput` there.
 */
function refusesCandidate(view: EditorView, { from, to }: InputRange, refuse?: (owners: string[]) => void): boolean {
  const { doc } = view.state;
  const { parent } = doc.resolve(firstOwnerRange(doc, from, to).from);
  if (parent.type.name !== "blockProposal" || (parent.attrs.candidateEditable ?? parent.attrs.eligible) === true) return false;
  refuse?.([ownerOf(parent)]);
  return true;
}

/** True, after a call of `refuse`, when the rule refuses the input over `range` (`refusedBlocks`). */
function refusesInput(view: EditorView, range: InputRange, refuse?: (blockIds: string[]) => void): boolean {
  if (refusesCandidate(view, range, refuse)) return true;
  const refused = refusedBlocks(view.state, range);
  if (refused.length > 0) showRefusal(view, refused, refuse);
  return refused.length > 0;
}

/** Shows a refusal. The draw of the reason writes the editor selection, so the editor first takes that of the page. */
function showRefusal(view: EditorView, refused: string[], refuse?: (blockIds: string[]) => void): void {
  adoptPageSelection(view);
  refuse?.(refused);
}

/** The selection of an input as the author made it: the selection of the page (#2019), or else of the editor. */
function madeSelection(view: EditorView): InputRange {
  const { from, to } = pageSelection(view) ?? view.state.selection;
  return { from, to };
}

/**
 * The edit `kind` of the Block at `position` for the keys and the paragraph menu, or undefined when it has no effect.
 * `refused` gives the Blocks with an open candidate that it names.
 */
export function blockEdit(state: EditorState, kind: BlockEditKind, position: number, selection?: TextSelection)
  : { transaction: Transaction; refused: string[] } | undefined {
  const { doc } = state;
  const node = doc.nodeAt(position);
  const blocks = readManuscriptParagraphs(doc);
  if (node === null || !isBlockNode(node.type.name) || blocks === undefined) return undefined;
  const index = manuscriptIndex(doc, doc.resolve(position).index(0));
  const transaction = selection === undefined ? state.tr : state.tr.setSelection(selection);
  const { $from } = transaction.selection;
  const offset = $from.depth > 0 && $from.before(1) === position ? $from.parentOffset : 0;
  if (kind === "indented" || kind === "flush") {
    if (shownFirstLine(state, node) === kind || node.type.name !== "paragraph") return undefined;
    transaction.setNodeMarkup(position, undefined, { ...node.attrs, firstLine: kind });
    transaction.setMeta(STORYOS_ORIGIN, "set_first_line");
  } else if (kind === "retype") {
    const heading = node.type.name === "heading";
    const type = heading ? state.schema.nodes.paragraph : state.schema.nodes.heading;
    if (type === undefined) return undefined;
    transaction.setNodeMarkup(position, type, heading ? { id: node.attrs.id } : { ...node.attrs, level: 1 });
    transaction.setMeta(STORYOS_ORIGIN, "retype_block");
  } else if (kind === "up" || kind === "down") {
    const toIndex = index + (kind === "up" ? -1 : 1);
    if (toIndex < 0 || toIndex >= blocks.length) return undefined;
    const next = blocks.map((block) => ({ ...block }));
    const [block] = next.splice(index, 1);
    next.splice(toIndex, 0, block!);
    transaction.replaceWith(0, doc.content.size, manuscriptContentWithCandidates(doc, next));
    transaction.setSelection(TextSelection.create(transaction.doc, manuscriptPosition(transaction.doc, toIndex, offset)));
    transaction.setMeta(STORYOS_ORIGIN, "move_block");
  } else {
    const end = position + node.nodeSize;
    const next = doc.nodeAt(end);
    if (blocks.length === 1) transaction.delete(position + 1, end - 1);
    else if (index > 0) transaction.delete(position, end);
    else if (next !== null && isBlockNode(next.type.name)) {
      // The first Block keeps its identity (ADR 0017): it joins the second Block and takes its kind and the first line
      // that it showed (ADR 0126), so the text of the second Block keeps its place and its look.
      transaction.delete(position + 1, end + 1);
      // When only the first Block has a value of its own, it takes the value that the second Block showed: only an undo
      // takes a value away.
      const own: unknown = next.type === node.type ? node.attrs.firstLine : null;
      transaction.setNodeMarkup(position, next.type, { ...next.attrs, id: node.attrs.id,
        ...next.attrs.firstLine == null && own != null ? { firstLine: shownFirstLine(state, next) } : {} });
    } else return undefined;
    const caret = index < blocks.length - 1 || blocks.length === 1 ? manuscriptPosition(transaction.doc, index, 0)
      : manuscriptPosition(transaction.doc, index - 1, Infinity);
    transaction.setSelection(TextSelection.create(transaction.doc, caret)).scrollIntoView();
    // A structural origin, as for a move: the next letter starts its own Undo step.
    transaction.setMeta(STORYOS_ORIGIN, "join_blocks");
  }
  const after = readManuscriptParagraphs(transaction.doc);
  const edit = after === undefined ? undefined : captureManuscriptChange(blocks, after);
  return edit === undefined ? undefined : { transaction, refused: refusedBlocks(state, undefined, edit) };
}

/** The selection of the page (#2019), the top-level position of its Block, and the position of its start. */
export function pageBlock(view: EditorView): { selection: TextSelection; position: number; at: number } | undefined {
  const selection = pageSelection(view);
  if (selection === undefined || selection.$from.depth === 0 || !isBlockNode(selection.$from.parent.type.name)) {
    return undefined;
  }
  return { selection, position: selection.$from.before(1), at: selection.from };
}

/**
 * The present edit of the Block at the caret: ⌘⌥1 changes its kind, and ⌥⇧↑ and ⌥⇧↓ move it. The edit starts from the
 * selection of the page, so the editor does not write its earlier selection to the page.
 */
function editCurrentBlock(view: EditorView, kind: BlockEditKind, refuse?: (blockIds: string[]) => void): boolean {
  const block = pageBlock(view);
  const edit = block === undefined ? undefined : blockEdit(view.state, kind, block.position, block.selection);
  if (edit !== undefined && edit.refused.length > 0) showRefusal(view, edit.refused, refuse);
  else if (edit !== undefined) view.dispatch(edit.transaction);
  return true;
}

/** The present edit of the first line of the current paragraph: the card of selected text (ADR 0126). */
export function setCurrentFirstLine(view: EditorView, firstLine: FirstLine,
  refuse?: (blockIds: string[]) => void): boolean {
  return editCurrentBlock(view, firstLine, refuse);
}

/** The present edit of the kind of the current Block (⌘⌥1): a paragraph becomes a small heading, and back. */
export function retypeCurrentBlock(view: EditorView, refuse?: (blockIds: string[]) => void): boolean {
  return editCurrentBlock(view, "retype", refuse);
}

export function storyosManuscriptExtensions(
  blockId: string,
  onHistoryKey?: (move: "undo" | "redo", repeat: boolean) => void,
  canAcceptCandidateInput?: (candidate: { proposalId: string; operationId: string; revisionId: string;
    candidateEditable?: boolean }) => boolean,
  /** True while a composition is open whose end the editor settles: a crossing one, or a refused one (ADR 0125). */
  holdsComposition?: () => boolean,
  /** False while the editor accepts no input. */
  acceptsInput?: () => boolean,
  /** Gets the Blocks with an open candidate that a refused input names (`refusedBlocks`). */
  onCandidateRefusal?: (blockIds: string[]) => void,
  /**
   * Gets the limit of each edit that one Author Edit or the Chapter cannot have, which the filter refuses, and
   * `undefined` for each edit that it takes (ADR 0136).
   */
  onEditLimit?: (limit: EditLimit | undefined) => void,
  /** The heads of open Proposals that the next Author Edit of the Chapter names, when the editor knows them. */
  proposalHeads?: () => number | undefined,
  /** True during an input method composition: the end of the composition measures its text (ADR 0136). */
  composing?: () => boolean,
) {
  // The editor tells a taken edit only after a refused large edit, so a normal input does not render the view again.
  let refusedLarge = false;
  const editLimit = (limit: EditLimit | undefined) => {
    if (limit !== undefined || refusedLarge) onEditLimit?.(limit);
    refusedLarge = limit !== undefined;
  };
  return [
    Document.extend({ content: "(paragraph | heading | blockProposal)+" }),
    // A block keeps its line break characters when the editor reads a changed block from the page (#1894).
    Paragraph.extend({
      whitespace: "pre",
      addAttributes() {
        return {
          ...this.parent?.(),
          // The first line of the paragraph, null when it follows the default of the Project (ADR 0126).
          firstLine: {
            default: null,
            parseHTML: (element: HTMLElement) => {
              const value = element.getAttribute("data-first-line");
              return value === "indented" || value === "flush" ? value : null;
            },
            renderHTML: (attributes: Record<string, unknown>) =>
              attributes.firstLine == null ? {} : { "data-first-line": attributes.firstLine },
          },
        };
      },
    }),
    Heading.extend({ whitespace: "pre" }).configure({ levels: [1] }),
    Text,
    blockProposalDecoration,
    landingMark,
    markedBlock,
    UniqueID.configure({
      attributeName: "id",
      types: ["paragraph", "heading"],
      generateID: () => uuidV7(),
      updateDocument: false,
    }),
    Extension.create({
      name: "storyosManuscriptAdapter",
      addKeyboardShortcuts() {
        return {
          Enter: () => {
            narrowToFirstOwner(this.editor.view);
            if (this.editor.state.selection.$from.parent.type.name === "blockProposal") {
              return insertNewline(this.editor.view);
            }
            // The deletion of the selection and the block split are one edit, so a refusal changes nothing.
            const { from, to } = this.editor.state.selection;
            const transaction = replaceWithLinesTransaction(this.editor.state, from, to, ["", ""]);
            if (transaction !== undefined) this.editor.view.dispatch(transaction);
            return true;
          },
          "Shift-Enter": () => insertNewline(this.editor.view),
          // The present edit of the place of the current Block: the Block goes one place up or down. ⌘↑ and ⌘↓ go to the
          // start and the end of the text, as in each editor of a Mac.
          "Shift-Alt-ArrowUp": () => editCurrentBlock(this.editor.view, "up", onCandidateRefusal),
          "Shift-Alt-ArrowDown": () => editCurrentBlock(this.editor.view, "down", onCandidateRefusal),
          // From the first caret to the last one, as the author selects the text by hand, so each input takes it (#2635).
          "Mod-a": () => {
            const { doc, tr } = this.editor.state;
            this.editor.view.dispatch(tr.setSelection(
              TextSelection.create(doc, Selection.atStart(doc).from, Selection.atEnd(doc).to)));
            return true;
          },
          "Mod-Alt-1": () => retypeCurrentBlock(this.editor.view, onCandidateRefusal),
          "Mod-b": () => true,
          "Mod-i": () => true,
          "Mod-u": () => true,
        };
      },
      addProseMirrorPlugins() {
        return [
          openCandidatesPlugin(),
          paragraphFirstLine,
          keyAfterFocus(pageSelection),
          new Plugin({
            key: new PluginKey("storyosManuscriptAdapter"),
            props: {
              handleKeyDown: (view, event) => {
                const move = historyKey(event);
                if (move !== undefined) onHistoryKey?.(move, event.repeat);
                return move !== undefined;
              },
            },
            filterTransaction: (transaction, state) => {
              if (transaction.getMeta(STORYOS_HYDRATE) === true || !transaction.docChanged) {
                return true;
              }
              if (holdsComposition?.() === true) return true;
              const next = readManuscriptParagraphs(transaction.doc);
              if (next === undefined) return false;
              const previous = readManuscriptParagraphs(state.doc);
              if (previous === undefined) {
                return state.doc.childCount === 0
                  && next.length === 1
                  && next[0]?.manuscript_block_id === blockId;
              }
              const edit = captureManuscriptChange(previous, next);
              if (edit !== undefined) {
                if (acceptsInput?.() === false) return false;
                const refused = refusedBlocks(state, undefined, edit);
                if (refused.length > 0) {
                  onCandidateRefusal?.(refused);
                  return false;
                }
                const limit = composing?.() === true ? undefined : chapterEditLimit(proposalHeads?.() ?? 0, previous,
                  edit);
                if (limit !== undefined) {
                  editLimit(limit);
                  return false;
                }
              }
              // Each input narrows a selection from a candidate text first, so a crossing replacement is refused.
              if (replacesCrossingSelection(state, transaction)) return false;
              const candidate = capturedCandidateEdit(state.doc, transaction.doc);
              if (!candidate.valid) return false;
              if (candidate.edit !== undefined) {
                if (!paragraphsEqual(previous, next)) return false;
                if (canAcceptCandidateInput?.(candidate.edit.proposal) !== true) return false;
                // The Acceptance measures the Chapter of the candidate, so an input here passes the request limit and
                // the limit of the candidate text.
                const { from, to, text, resultingBody, proposal } = candidate.edit;
                const limit = composing?.() === true ? undefined
                  : candidateEditLimit(from, to, text, resultingBody);
                if (limit !== undefined) {
                  editLimit(limit);
                  return false;
                }
                transaction.setMeta(STORYOS_CANDIDATE_EDIT, candidate.edit);
                editLimit(undefined);
                return true;
              }
              if (edit !== undefined) {
                transaction.setMeta(STORYOS_CAPTURED_EDIT, edit);
                editLimit(undefined);
                return true;
              }
              return paragraphsEqual(previous, next);
            },
          }),
        ];
      },
    }),
  ];
}

/** The platform of the keymap of TipTap: a Mac or an iOS device. */
export const MAC = isMacOS() || isiOS();

type Direction = "backward" | "forward";
/** The deletion keys of the keymap of TipTap on this platform, with their direction. */
const DELETION_KEYS: Record<string, Direction> = {
  Backspace: "backward", "Mod-Backspace": "backward", "Shift-Backspace": "backward",
  Delete: "forward", "Mod-Delete": "forward",
  ...MAC ? { "Ctrl-h": "backward", "Alt-Backspace": "backward", "Ctrl-d": "forward", "Ctrl-Alt-Backspace": "forward",
    "Alt-Delete": "forward", "Alt-d": "forward" } : {},
};

/** The direction of a deletion key of TipTap, as the matcher of ProseMirror reads the key. */
function deletionKey(view: EditorView, event: KeyboardEvent): Direction | undefined {
  let direction: Direction | undefined;
  keydownHandler(Object.fromEntries(Object.entries(DELETION_KEYS).map(([name, value]) =>
    [name, () => { direction = value; return true; }])))(view, event);
  return direction;
}

/**
 * Backspace at the start of a paragraph that shows indented makes it flush, and Tab at the start of a paragraph that
 * shows flush makes it indented (ADR 0126). Each other key and place does what it did before. In an empty paragraph with no
 * first line of its own, a change of the first line shows nothing, so Backspace removes the paragraph (#2655).
 */
function firstLineKey(view: EditorView, event: KeyboardEvent, refuse?: (blockIds: string[]) => void): boolean {
  const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
  const wanted = event.key === "Backspace" ? "flush" : event.key === "Tab" ? "indented" : undefined;
  const block = plain && wanted !== undefined ? pageBlock(view) : undefined;
  if (block === undefined || wanted === undefined || !block.selection.empty || block.selection.$from.parentOffset !== 0) {
    return false;
  }
  const { parent } = block.selection.$from;
  const isFirst = manuscriptIndex(view.state.doc, view.state.doc.resolve(block.position).index(0)) === 0;
  if (wanted === "flush" && !isFirst && parent.childCount === 0 && parent.attrs.firstLine == null) return false;
  // No edit when the paragraph shows this first line already: the key then does what it did before.
  const edit = blockEdit(view.state, wanted, block.position, block.selection);
  if (edit === undefined) return false;
  // Above the bound of the page, a change of a first line is refused (`chapterTakes`, ADR 0136). Backspace after a
  // Block then joins, so the Chapter becomes smaller. At the first Block, the refusal shows its sentence.
  if (wanted === "flush" && !isFirst) {
    const before = readManuscriptParagraphs(view.state.doc);
    const after = readManuscriptParagraphs(edit.transaction.doc);
    if (before !== undefined && after !== undefined && !chapterTakes(before, after)) return false;
  }
  if (edit.refused.length > 0) showRefusal(view, edit.refused, refuse);
  else view.dispatch(edit.transaction);
  return true;
}

// The focus decides, and not the target of the event: with a selection in the text, Chrome gives a paste and a cut to the
// selected text.
export function cardButtonFocused(dom: HTMLElement): boolean {
  const active = dom.ownerDocument.activeElement;
  return active !== null && dom.contains(active) && cardButton(active) !== null;
}

export const cardButton = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLButtonElement>(".proposal-actions button") : null;

const selectAllKey = keydownHandler({ "Mod-a": () => true });

function keptFromText(view: EditorView, event: Event): boolean {
  if (!cardButtonFocused(view.dom)) return false;
  event.preventDefault();
  return true;
}

/** `refuse` gets the Blocks with an open candidate that a refused input names (`refusedBlocks`), or the candidate that takes no letter. */
export function storyosEditorProps(blockId: string, refuse?: (blockIds: string[]) => void) {
  return {
    attributes: {
      class: "manuscript-editor",
      "data-manuscript-editor": "",
      "data-manuscript-block-id": blockId,
      // Without it, the browser takes the focus away when the editor stops its input, and the caret does not come back (#1934).
      tabindex: "0",
    },
    handleKeyDown: (view: EditorView, event: KeyboardEvent) => {
      const { key } = event;
      // The first line is the edit of one paragraph, so the rule of an open candidate reads only that paragraph.
      if (firstLineKey(view, event, refuse)) return true;
      // After the check, each deletion key deletes a selection here. A deletion key with no modifier also joins into an
      // empty first Block here. Else the keymap of TipTap deletes, and the page deletes for a key that the keymap does not
      // have (`beforeinput`).
      const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
      const enter = key === "Enter" && !event.altKey && !event.ctrlKey && !event.metaKey;
      const deletion = deletionKey(view, event);
      if (enter || deletion !== undefined) {
        const made = madeSelection(view);
        const range = deletion === undefined ? made : deletionRange(view.state.doc, made, deletion);
        if (refusesInput(view, range, refuse)) return true;
        if (plain) adoptPageSelection(view);
      }
      if (deletion === undefined) return false;
      narrowToFirstOwner(view);
      return deleteNonEmptySelection(view)
        || plain && joinIntoEmptyFirstBlock(view, deletion === "backward" ? "Backspace" : "Delete");
    },
    handleDOMEvents: {
      keydown: (view: EditorView, event: KeyboardEvent) => {
        // The keys of undo and redo are not an input of the text.
        if (!cardButtonFocused(view.dom) || historyKey(event) !== undefined) return false;
        // The select-all of the browser can give the focus to the text.
        if (selectAllKey(view, event)) event.preventDefault();
        return true;
      },
      keypress: (view: EditorView) => cardButtonFocused(view.dom) || refusesCandidate(view, view.state.selection, refuse),
      // These two come before the library, which reads the HTML with a Trusted Types policy that the page refuses (#2633).
      paste: (view: EditorView, event: Event) => {
        if (keptFromText(view, event)) return true;
        // The browser pastes by itself during a composition.
        if (!(event instanceof ClipboardEvent) || !view.editable || view.composing) return false;
        event.preventDefault();
        const text = plainTextOf(event.clipboardData);
        if (text === "" || refusesInput(view, madeSelection(view), refuse)) return true;
        adoptPageSelection(view);
        dispatchPlainTextReplacement(view, "paste", text, event.clipboardData!.types.includes(MANUSCRIPT_CLIPBOARD_TYPE));
        return true;
      },
      drop: (view: EditorView, event: Event) => {
        if (!(event instanceof DragEvent) || !view.editable) return false;
        event.preventDefault();
        const text = plainTextOf(event.dataTransfer);
        const target = dropTarget(view, event);
        if (text === "" || target === undefined || refusesInput(view, { from: target, to: target }, refuse)) return true;
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, target)));
        // A drag of the text of this editor.
        dispatchPlainTextReplacement(view, "drop", text, view.dragging !== null);
        return true;
      },
      beforeinput: (view: EditorView, event: Event) => {
        if (keptFromText(view, event)) return true;
        if (!(event instanceof InputEvent) || event.isComposing) return false;
        const deletion = event.inputType.startsWith("delete");
        if (!deletion && event.inputType !== "insertText") return false;
        const made = madeSelection(view);
        const range = !deletion ? made
          : deletionRange(view.state.doc, made, event.inputType.includes("Forward") ? "forward" : "backward");
        if (refusesInput(view, range, refuse)) {
          event.preventDefault();
          return true;
        }
        if (deletion && narrowToFirstOwner(view)) {
          event.preventDefault();
          view.dispatch(view.state.tr.deleteSelection());
          return true;
        }
        if (deletion || event.data === null) return false;
        // The browser puts a text over two Blocks in a paragraph of its own.
        if (!narrowToFirstOwner(view)) {
          if (view.composing || view.state.doc.resolve(made.from).sameParent(view.state.doc.resolve(made.to))) return false;
          adoptPageSelection(view);
        }
        event.preventDefault();
        view.dispatch(view.state.tr.insertText(event.data));
        return true;
      },
      mousedown: (view: EditorView, event: Event) => {
        if (!(event instanceof MouseEvent) || event.button !== 0) return false;
        // A press on a button of a card keeps the focus and the caret in the text. An open composition ends at the press.
        if (cardButton(event.target) !== null) {
          if (view.composing || document.activeElement !== view.dom) return false;
          event.preventDefault();
          return true;
        }
        // A click in the empty area below the last block puts the caret at its end.
        if (event.target !== view.dom || !view.editable) return false;
        const { doc } = view.state;
        const last = doc.lastChild === null ? null : view.nodeDOM(doc.content.size - doc.lastChild.nodeSize);
        if (!(last instanceof HTMLElement) || event.clientY <= last.getBoundingClientRect().bottom) return false;
        const end = endOfBlockAbove(view, event.clientY);
        if (end === undefined) return false;
        event.preventDefault();
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
        view.focus();
        return true;
      },
      dragover: (_view: EditorView, event: Event) => {
        event.preventDefault();
        return true;
      },
      cut: (view: EditorView, event: Event) => {
        if (keptFromText(view, event)) return true;
        if (!(event instanceof ClipboardEvent)) return false;
        event.preventDefault();
        const made = madeSelection(view);
        if (made.from !== made.to && refusesInput(view, made, refuse)) return true;
        adoptPageSelection(view);
        narrowToFirstOwner(view);
        const { from, to } = view.state.selection;
        event.clipboardData?.setData("text/plain", view.state.doc.textBetween(from, to, "\n"));
        event.clipboardData?.setData(MANUSCRIPT_CLIPBOARD_TYPE, "1");
        dispatchPlainTextReplacement(view, "cut", "");
        return true;
      },
    },
  };
}

/**
 * The text of a clipboard or of a drag. In the text of a formatted source, one or two line breaks are one border of a
 * paragraph, so an empty paragraph of the source stays.
 */
function plainTextOf(data: DataTransfer | null): string {
  const text = data?.getData("text/plain") ?? "";
  return data?.types.includes("text/html") === true ? text.replace(/(?:\r\n|\n|\r){1,2}/g, "\n") : text;
}

/**
 * The position of a drop, or undefined at a place with no text. A drop on the empty surfaces of the editor goes to the end
 * of the block above it. A drop in the side padding beside a block goes to the line beside it, as a drop in text does.
 */
function dropTarget(view: EditorView, event: DragEvent): number | undefined {
  const beside = event.target === view.dom ? blockBeside(view, event.clientY) : undefined;
  if (event.target === view.dom && beside === undefined) return endOfBlockAbove(view, event.clientY);
  const left = beside === undefined ? event.clientX : Math.min(Math.max(event.clientX, beside.left + 1), beside.right - 1);
  const position = view.posAtCoords({ left, top: event.clientY })?.pos;
  if (position === undefined) return undefined;
  const parent = view.state.doc.resolve(position).parent.type.name;
  return isBlockNode(parent) || parent === "blockProposal" ? position : undefined;
}

/** The box of the block of the editor whose vertical span contains `clientY`, if one does. */
function blockBeside(view: EditorView, clientY: number): DOMRect | undefined {
  let beside: DOMRect | undefined;
  view.state.doc.forEach((_node, offset) => {
    const shown = view.nodeDOM(offset);
    const box = shown instanceof HTMLElement ? shown.getBoundingClientRect() : undefined;
    if (box !== undefined && box.top <= clientY && clientY <= box.bottom) beside = box;
  });
  return beside;
}

/**
 * The end of the last block that takes a caret (a paragraph, a heading, or a candidate that the author can edit) and
 * starts above `clientY`.
 */
function endOfBlockAbove(view: EditorView, clientY: number): number | undefined {
  let end: number | undefined;
  view.state.doc.forEach((node, offset) => {
    if (node.type.name === "blockProposal" && node.attrs.candidateEditable !== true) return;
    const shown = view.nodeDOM(offset);
    if (shown instanceof HTMLElement && shown.getBoundingClientRect().top < clientY) end = offset + node.nodeSize - 1;
  });
  return end;
}

/** The clipboard type of a copy or a cut of the manuscript. Its full-width spaces are text of the author. */
export const MANUSCRIPT_CLIPBOARD_TYPE = "application/x-storyos-manuscript";
/** The full-width spaces at the start of a paragraph of another program. One of them alone is text of the author. */
const PASTED_INDENT = /^\u3000{2,}/;

/**
 * Puts `data` in the place of the selection. The indent of a pasted paragraph is its first line here, because the page and
 * an export show that one (ADR 0126).
 */
function dispatchPlainTextReplacement(
  view: EditorView,
  origin: "paste" | "cut" | "drop",
  data: string,
  ofManuscript = false,
): void {
  // The Server refuses a save with U+0000, so the character does not come into the manuscript.
  const text = data.replaceAll("\0", "");
  const previous = readManuscriptParagraphs(view.state.doc);
  if (previous === undefined) return;
  narrowToFirstOwner(view);
  const { from, to } = view.state.selection;
  const $from = view.state.doc.resolve(from);
  const $to = view.state.doc.resolve(to);
  if ($from.parent.type.name === "blockProposal"
    && $to.parent.type.name === $from.parent.type.name
    && $from.before($from.depth) === $to.before($to.depth)) {
    const transaction = view.state.tr.insertText(text, from, to);
    transaction.setMeta(STORYOS_ORIGIN, origin);
    view.dispatch(transaction);
    return;
  }
  if ($from.parent.type.name !== "paragraph" && $from.parent.type.name !== "heading"
    || $to.parent.type.name !== "paragraph" && $to.parent.type.name !== "heading") {
    return;
  }
  const pasted = text.split(/\r\n|\n|\r/);
  // A text of only these spaces has no paragraph that they can indent.
  const hasIndents = !ofManuscript && /[^\u3000]/.test(text);
  const isIndented = pasted.map((line, index) => hasIndents && PASTED_INDENT.test(line)
    && (index > 0 || $from.parentOffset === 0 && $from.parent.type.name === "paragraph"));
  const lines = pasted.map((line, index) => isIndented[index] ? line.replace(PASTED_INDENT, "") : line);
  const startIndex = manuscriptIndex(view.state.doc, $from.index(0));
  const dispatch = (transaction: Transaction) => {
    isIndented.forEach((indented, index) => {
      if (!indented) return;
      const position = manuscriptPosition(transaction.doc, startIndex + index, 0) - 1;
      if (shownFirstLine(view.state, transaction.doc.nodeAt(position)!) !== "indented") {
        transaction.setNodeAttribute(position, "firstLine", "indented");
      }
    });
    view.dispatch(transaction.setMeta(STORYOS_ORIGIN, origin));
  };
  if ($from.sameParent($to)) {
    const transaction = replaceWithLinesTransaction(view.state, from, to, lines);
    if (transaction !== undefined) dispatch(transaction);
    return;
  }
  const next = paragraphsFromPlainTextReplacement(
    previous,
    startIndex,
    $from.parentOffset,
    manuscriptIndex(view.state.doc, $to.index(0)),
    $to.parentOffset,
    lines.join("\n"),
    uuidV7,
  );
  if (next === undefined) return;
  const content = manuscriptContentWithCandidates(view.state.doc, next);
  const transaction = view.state.tr.replaceWith(0, view.state.doc.content.size, content);
  // The caret stays at the end of the replacement, in the first owner.
  const endOffset = lines.length === 1 ? $from.parentOffset + lines[0]!.length : lines.at(-1)!.length;
  transaction.setSelection(TextSelection.create(transaction.doc,
    manuscriptPosition(transaction.doc, startIndex + lines.length - 1, endOffset)));
  dispatch(transaction);
}

export { manuscriptJson };

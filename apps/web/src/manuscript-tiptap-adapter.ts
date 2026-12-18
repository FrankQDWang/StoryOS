import { Extension, type Editor } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import Document from "@tiptap/extension-document";
import Heading from "@tiptap/extension-heading";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import UniqueID from "@tiptap/extension-unique-id";
import { AllSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";

import type { InputOrigin } from "./editor-types.ts";
import { blockProposalDecoration, capturedCandidateEdit } from "./block-proposal-decoration.ts";
import { landingMark } from "./landing-mark.ts";
import { markedBlock } from "./marked-block.ts";
import {
  captureManuscriptChange,
  type CapturedManuscriptEdit,
  namedBlockIds,
  type ManuscriptParagraph,
  manuscriptBlocksJson,
  manuscriptJson,
  paragraphsEqual,
  paragraphsFromPlainTextReplacement,
  readManuscriptParagraphs,
} from "./manuscript-doc.ts";

import { firstOwnerRange, narrowToFirstOwner } from "./first-owner-range.ts";
import { uuidV7 } from "./client-identity.ts";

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
      return value as CapturedManuscriptEdit;
    default:
      return undefined;
  }
}

export function isStoryosHydrateTransaction(transaction: { getMeta: (key: string) => unknown }): boolean {
  return transaction.getMeta(STORYOS_HYDRATE) === true;
}

export function hydrateManuscriptBlocks(editor: Editor, blocks: readonly ManuscriptParagraph[]): void {
  const next = editor.schema.nodeFromJSON(manuscriptBlocksJson(blocks));
  const transaction = editor.state.tr.replaceWith(0, editor.state.doc.content.size, next);
  transaction.setMeta(STORYOS_HYDRATE, true);
  transaction.setMeta("addToHistory", false);
  editor.view.dispatch(transaction);
}

export function originFromTransaction(
  transaction: { getMeta: (key: string) => unknown },
  edit: { from: number; to: number; text: string },
): InputOrigin {
  const origin: unknown = transaction.getMeta(STORYOS_ORIGIN);
  if (origin === "paste" || origin === "cut" || origin === "drop"
    || origin === "move_block" || origin === "retype_block" || origin === "join_blocks"
    || origin === "composition_confirmation") {
    return origin;
  }
  if (edit.text.length === 0 && edit.to > edit.from) return "deletion";
  if (edit.to > edit.from) return "selection_replacement";
  return "typing";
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

function manuscriptContentWithCandidates(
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
 * Replaces `from` to `to` in Chapter text with lines, as one transaction. Each line after the first starts a
 * new block. A block candidate stays after its target block, the first block, and the caret goes to the end.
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
  const head = transaction.doc.resolve(from).parent;
  let position = from;
  lines.forEach((line, index) => {
    if (index > 0) {
      transaction.split(position, 1, [{ type: paragraph, attrs: { id: uuidV7() } }]);
      position += 2;
    }
    if (line !== "") transaction.insertText(line, position);
    position += line.length;
  });
  const headEnd = transaction.doc.resolve(from).after(1);
  const tailEnd = transaction.doc.resolve(position).after(1);
  let candidatesEnd = tailEnd;
  for (let node = transaction.doc.nodeAt(candidatesEnd); node?.type.name === "blockProposal"
    && node.attrs.blockId === head.attrs.id; node = transaction.doc.nodeAt(candidatesEnd)) {
    candidatesEnd += node.nodeSize;
  }
  if (headEnd !== tailEnd && candidatesEnd > tailEnd) {
    const candidates = transaction.doc.slice(tailEnd, candidatesEnd).content;
    transaction.delete(tailEnd, candidatesEnd).insert(headEnd, candidates);
    position += candidates.size;
  }
  return transaction.setSelection(TextSelection.create(transaction.doc, position));
}

/**
 * The selection of the page, or undefined when it is not in the editor. A key that comes at once after a click can come
 * before the editor reads the new selection of the page (#1914).
 */
function pageSelection(view: EditorView): TextSelection | undefined {
  const selection = view.dom.ownerDocument.getSelection();
  const { anchorNode, focusNode } = selection ?? {};
  if (selection === null || anchorNode == null || focusNode == null
    || !view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return undefined;
  return TextSelection.create(view.state.doc, view.posAtDOM(anchorNode, selection.anchorOffset),
    view.posAtDOM(focusNode, selection.focusOffset));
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

/** The kinds of edit of one Block: the keys ⌘⌥1, ⌘↑, and ⌘↓, and the rows of the paragraph menu. */
export type BlockEditKind = "retype" | "up" | "down" | "delete";

/** True when no open candidate of a Proposal targets the Block. */
export function canRetypeBlock(doc: ProseMirrorNode, blockId: string): boolean {
  let candidate = false;
  doc.forEach((node) => {
    if (node.type.name === "blockProposal" && node.attrs.blockId === blockId) candidate = true;
  });
  return !candidate;
}

/**
 * The one rule of each edit of the editor (ADR 0125): the Blocks with an open candidate that `edit` names. An edit that
 * names such a Block is refused: the Server counts the candidate of each Block that an Author Edit names as a Proposal
 * head that the edit must expect, and an edit of the editor expects none. The author accepts or rejects the candidate,
 * or changes the candidate text.
 */
export function candidateBlocksOf(doc: ProseMirrorNode, edit: CapturedManuscriptEdit): string[] {
  return [...new Set(namedBlockIds(edit))].filter((id) => !canRetypeBlock(doc, id));
}

/**
 * Narrows a selection that crosses owners to its first owner (first-owner-range.ts), but keeps a selection with text in
 * a Block with an open candidate: the rule refuses its input as a whole. True when the input must go through the
 * editor, because the selection crosses owners.
 */
function narrowInput(view: EditorView): boolean {
  const { doc, selection: { from, to, empty } } = view.state;
  if (empty) return false;
  const range = firstOwnerRange(doc, from, to);
  if (range.from === from && range.to === to) return false;
  // A Block with a selected character and an open candidate.
  let candidateBlock = false;
  doc.forEach((node, position) => {
    if (isBlockNode(node.type.name) && Math.max(from, position + 1) < Math.min(to, position + node.nodeSize - 1)
      && !canRetypeBlock(doc, node.attrs.id as string)) candidateBlock = true;
  });
  return candidateBlock || narrowToFirstOwner(view);
}

/**
 * Backspace at the start of a Block after a card, or Delete at the end of a Block before a card, is the join of the two
 * Blocks around the card. The join names the Block of the card, so the rule refuses it and shows the reason.
 */
function joinPastCandidates(view: EditorView, key: "Backspace" | "Delete"): boolean {
  const { doc, selection } = view.state;
  const { $from } = selection;
  if (!selection.empty || $from.depth !== 1 || !isBlockNode($from.parent.type.name)) return false;
  const index = $from.index(0);
  const step = key === "Backspace" ? -1 : 1;
  if ((key === "Backspace" ? $from.parentOffset !== 0 : $from.parentOffset !== $from.parent.content.size)
    || doc.maybeChild(index + step)?.type.name !== "blockProposal") return false;
  let other = index + step;
  while (doc.maybeChild(other)?.type.name === "blockProposal") other += step;
  const block = doc.maybeChild(other);
  if (block === null || !isBlockNode(block.type.name)) return false;
  let start = 0;
  for (let child = 0; child < other; child += 1) start += doc.child(child).nodeSize;
  view.dispatch(key === "Backspace" ? view.state.tr.delete(start + block.nodeSize - 1, $from.pos)
    : view.state.tr.delete($from.pos, start + 1));
  return true;
}

/** The edit from `doc` to `next`, when it is one and names no Block with an open candidate. */
function editWithNoCandidate(doc: ProseMirrorNode, next: ProseMirrorNode): CapturedManuscriptEdit | undefined {
  const before = readManuscriptParagraphs(doc);
  const after = readManuscriptParagraphs(next);
  const edit = before === undefined || after === undefined ? undefined : captureManuscriptChange(before, after);
  return edit !== undefined && candidateBlocksOf(doc, edit).length === 0 ? edit : undefined;
}

/**
 * The edit `kind` of the top-level Block at `position`, from `selection` or else from the selection of the editor, or
 * undefined when it has no effect or names a Block with an open candidate. The keys and the paragraph menu use this one
 * rule. A change of kind keeps the selection, and a move keeps the offset of the caret in the Block.
 */
export function blockEdit(state: EditorState, kind: BlockEditKind, position: number, selection?: TextSelection)
  : Transaction | undefined {
  const { doc } = state;
  const node = doc.nodeAt(position);
  const blocks = readManuscriptParagraphs(doc);
  if (node === null || !isBlockNode(node.type.name) || blocks === undefined) return undefined;
  const index = manuscriptIndex(doc, doc.resolve(position).index(0));
  const transaction = selection === undefined ? state.tr : state.tr.setSelection(selection);
  const { $from } = transaction.selection;
  const offset = $from.depth > 0 && $from.before(1) === position ? $from.parentOffset : 0;
  if (kind === "retype") {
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
      // The first Block keeps its identity (ADR 0017): it joins the second Block and takes its kind, so the text of the
      // second Block keeps its place for the references that point to it.
      transaction.delete(position + 1, end + 1);
      if (next.type !== node.type) transaction.setNodeMarkup(position, next.type, { ...next.attrs, id: node.attrs.id });
    } else return undefined;
    const caret = index < blocks.length - 1 || blocks.length === 1 ? manuscriptPosition(transaction.doc, index, 0)
      : manuscriptPosition(transaction.doc, index - 1, Infinity);
    transaction.setSelection(TextSelection.create(transaction.doc, caret)).scrollIntoView();
    // A structural origin, as for a move: the next letter starts its own Undo step.
    transaction.setMeta(STORYOS_ORIGIN, "join_blocks");
  }
  return editWithNoCandidate(doc, transaction.doc) === undefined ? undefined : transaction;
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
 * The present edit of the Block at the caret: ⌘⌥1 changes its kind, and ⌘↑ and ⌘↓ move it. The edit starts from the
 * selection of the page, so the editor does not write its earlier selection to the page.
 */
function editCurrentBlock(view: EditorView, kind: BlockEditKind): boolean {
  const block = pageBlock(view);
  const transaction = block === undefined ? undefined
    : blockEdit(view.state, kind, block.position, block.selection);
  if (transaction !== undefined) view.dispatch(transaction);
  return true;
}

/** The present edit of the kind of the current Block (⌘⌥1): a paragraph becomes a small heading, and back. */
export function retypeCurrentBlock(view: EditorView): boolean {
  return editCurrentBlock(view, "retype");
}

export function storyosManuscriptExtensions(
  blockId: string,
  onAuthorUndo?: () => boolean,
  canAcceptCandidateInput?: (hardBoundary: boolean, candidate?: { proposalId: string; operationId: string }) => boolean,
  /**
   * True while a composition is open whose end the editor settles: one over a crossing selection, and one in a Block
   * with an open candidate (ADR 0125).
   */
  holdsComposition?: () => boolean,
  /** False for an input that the editor does not accept, from the origin of its transaction (ADR 0105). */
  acceptsInput?: (origin: unknown) => boolean,
  /** Gets the Blocks with an open candidate that a refused input names (`candidateBlocksOf`). */
  onCandidateRefusal?: (blockIds: string[]) => void,
) {
  return [
    Document.extend({ content: "(paragraph | heading | blockProposal)+" }),
    // A block keeps its line break characters when the editor reads a changed block from the page (#1894).
    Paragraph.extend({ whitespace: "pre" }),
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
            narrowInput(this.editor.view);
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
          // The present edit of the place of the current Block: the Block goes one place up or down.
          "Mod-ArrowUp": () => editCurrentBlock(this.editor.view, "up"),
          "Mod-ArrowDown": () => editCurrentBlock(this.editor.view, "down"),
          "Mod-Alt-1": () => retypeCurrentBlock(this.editor.view),
          "Mod-b": () => true,
          "Mod-i": () => true,
          "Mod-u": () => true,
          "Mod-z": () => onAuthorUndo?.() ?? true,
          "Mod-y": () => true,
          "Shift-Mod-z": () => true,
        };
      },
      addProseMirrorPlugins() {
        return [
          new Plugin({
            key: new PluginKey("storyosManuscriptAdapter"),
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
                if (acceptsInput?.(transaction.getMeta(STORYOS_ORIGIN)) === false) return false;
                const refused = candidateBlocksOf(state.doc, edit);
                if (refused.length > 0) {
                  onCandidateRefusal?.(refused);
                  return false;
                }
              }
              // Each input narrows a crossing selection first, so a replacement that still crosses owners is refused.
              if (replacesCrossingSelection(state, transaction)) return false;
              const candidate = capturedCandidateEdit(state.doc, transaction.doc);
              if (!candidate.valid) return false;
              if (candidate.edit !== undefined) {
                if (!paragraphsEqual(previous, next)) return false;
                const origin = transaction.getMeta(STORYOS_ORIGIN);
                const hardBoundary = origin === "paste" || origin === "cut"
                  || origin === "drop";
                if (canAcceptCandidateInput?.(hardBoundary, candidate.edit.proposal) !== true) return false;
                transaction.setMeta(STORYOS_CANDIDATE_EDIT, candidate.edit);
                return true;
              }
              if (edit !== undefined) {
                transaction.setMeta(STORYOS_CAPTURED_EDIT, edit);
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

export function storyosEditorProps(blockId: string) {
  return {
    attributes: {
      class: "manuscript-editor",
      "data-manuscript-editor": "",
      "data-manuscript-block-id": blockId,
    },
    handleKeyDown: (view: EditorView, event: KeyboardEvent) => {
      // A key with a modifier keeps its earlier handling, for example Shift-Delete, the cut of Windows.
      const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
      if (plain && (event.key === "Enter" || event.key === "Backspace" || event.key === "Delete")) {
        adoptPageSelection(view);
      }
      const { key } = event;
      if (key !== "Backspace" && key !== "Delete") return false;
      if (view.state.selection instanceof AllSelection) return deleteSelectAll(view);
      narrowInput(view);
      return plain && (deleteNonEmptySelection(view) || joinIntoEmptyFirstBlock(view, key)
        || joinPastCandidates(view, key));
    },
    handlePaste: (view: EditorView, event: ClipboardEvent) => {
      event.preventDefault();
      dispatchPlainTextReplacement(
        view,
        "paste",
        event.clipboardData?.getData("text/plain") ?? "",
      );
      return true;
    },
    handleDrop: (view: EditorView, event: DragEvent) => {
      event.preventDefault();
      // A drop on the empty surfaces of the editor goes to the end of the block above it. A drop in
      // the side padding beside a block goes to the line beside it, as a drop in text does.
      const beside = event.target === view.dom ? blockBeside(view, event.clientY) : undefined;
      const above = event.target === view.dom && beside === undefined ? endOfBlockAbove(view, event.clientY) : undefined;
      const left = beside === undefined ? event.clientX
        : Math.min(Math.max(event.clientX, beside.left + 1), beside.right - 1);
      const dropPos = view.posAtCoords({ left, top: event.clientY });
      if (above !== undefined) {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, above)));
      } else if (dropPos !== null) {
        const $pos = view.state.doc.resolve(dropPos.pos);
        if ($pos.parent.type.name === "paragraph" || $pos.parent.type.name === "heading"
          || $pos.parent.type.name === "blockProposal") {
          view.dispatch(view.state.tr.setSelection(
            TextSelection.create(view.state.doc, dropPos.pos),
          ));
        }
      }
      dispatchPlainTextReplacement(
        view,
        "drop",
        event.dataTransfer?.getData("text/plain") ?? "",
      );
      return true;
    },
    handleDOMEvents: {
      beforeinput: (view: EditorView, event: Event) => {
        if (!(event instanceof InputEvent) || event.isComposing) return false;
        if (event.inputType.startsWith("delete") && narrowInput(view)) {
          event.preventDefault();
          view.dispatch(view.state.tr.deleteSelection());
          return true;
        }
        if (event.inputType !== "insertText" || event.data === null) return false;
        if (!narrowInput(view)) return false;
        event.preventDefault();
        view.dispatch(view.state.tr.insertText(event.data));
        return true;
      },
      // A click in the empty area below the last block puts the caret at its end.
      mousedown: (view: EditorView, event: Event) => {
        if (!(event instanceof MouseEvent) || event.button !== 0 || event.target !== view.dom || !view.editable) {
          return false;
        }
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
        if (!(event instanceof ClipboardEvent)) return false;
        narrowInput(view);
        const { from, to } = view.state.selection;
        event.clipboardData?.setData("text/plain", view.state.doc.textBetween(from, to, "\n"));
        event.preventDefault();
        dispatchPlainTextReplacement(view, "cut", "");
        return true;
      },
    },
  };
}

/** Deletes a select-all and keeps the first block with its identity and kind (#2015). */
function deleteSelectAll(view: EditorView): boolean {
  const { doc } = view.state;
  let candidateFirst = false;
  let textFound = false;
  doc.descendants((node) => {
    if (candidateFirst || textFound) return false;
    candidateFirst = node.type.name === "blockProposal";
    textFound = node.isText;
    return !candidateFirst;
  });
  const start = !candidateFirst && isBlockNode(doc.firstChild?.type.name ?? "") ? 1 : 0;
  const end = isBlockNode(doc.lastChild?.type.name ?? "") ? doc.content.size - 1 : doc.content.size;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, start, end)));
  narrowInput(view);
  const { from, to, $from, $to } = view.state.selection;
  if (from === to || !isBlockNode($from.parent.type.name) || !isBlockNode($to.parent.type.name)) return false;
  view.dispatch(view.state.tr.delete(from, to).scrollIntoView());
  return true;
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

function dispatchPlainTextReplacement(
  view: EditorView,
  origin: "paste" | "cut" | "drop",
  text: string,
): void {
  const previous = readManuscriptParagraphs(view.state.doc);
  if (previous === undefined) return;
  narrowInput(view);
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
  const lines = text.split(/\r\n|\n|\r/);
  if ($from.sameParent($to)) {
    // A replacement in one block keeps the candidates of the block after it, and the caret stays at its end.
    const transaction = replaceWithLinesTransaction(view.state, from, to, lines);
    if (transaction === undefined) return;
    transaction.setMeta(STORYOS_ORIGIN, origin);
    view.dispatch(transaction);
    return;
  }
  const startIndex = manuscriptIndex(view.state.doc, $from.index(0));
  const next = paragraphsFromPlainTextReplacement(
    previous,
    startIndex,
    $from.parentOffset,
    manuscriptIndex(view.state.doc, $to.index(0)),
    $to.parentOffset,
    text,
    uuidV7,
  );
  if (next === undefined) return;
  const content = manuscriptContentWithCandidates(view.state.doc, next);
  const transaction = view.state.tr.replaceWith(0, view.state.doc.content.size, content);
  // The caret stays at the end of the replacement, in the first owner.
  const endOffset = lines.length === 1 ? $from.parentOffset + text.length : lines.at(-1)!.length;
  transaction.setSelection(TextSelection.create(transaction.doc,
    manuscriptPosition(transaction.doc, startIndex + lines.length - 1, endOffset)));
  transaction.setMeta(STORYOS_ORIGIN, origin);
  view.dispatch(transaction);
}

export { manuscriptJson };

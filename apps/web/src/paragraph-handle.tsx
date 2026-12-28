import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";

import { heldBlocksKey } from "./accepted-at-click.ts";
import { chapterCharacterCount } from "./chapter-character-count.ts";
import { useComposerPort, type ComposerPort } from "./composer-port.ts";
import { followEditorPlace } from "./editor-place.ts";
import { blockEdit, cardButtonFocused, MAC, pageBlock, shownFirstLine, type BlockEditKind } from "./manuscript-tiptap-adapter.ts";
import { markBlock } from "./marked-block.ts";
import { Menu, type MenuGroup, type MenuRow } from "./menu.tsx";
import { selectedEntries, type EditorReferenceSource } from "./selection-reference-control.tsx";
import { addDraftReferences, draftCanAdd, useReferenceDraft } from "./selection-reference-draft.ts";
import { SymbolButton } from "./symbol-button.tsx";
import {
  BodyTextSymbol, ConversationSymbol, DeleteSymbol, HandleSymbol, HeadingSymbol, IndentedSymbol, MoveDownSymbol,
  MoveUpSymbol,
} from "./ui-symbols.tsx";
import "./paragraph-handle.css";

const HANDLE = 28;
/** The space between the handle and the text of its Block. */
const HANDLE_GAP = 8;
const MENU_WIDTH = 204;
const MENU_GAP = 4;
const KEYS = MAC ? { retype: "⌘⌥1", up: "⌘↑", down: "⌘↓" } : { retype: "Ctrl+Alt+1", up: "Ctrl+↑", down: "Ctrl+↓" };

/** A top-level Block of the Chapter: its node and its position. A candidate is none. */
type Block = { node: ProseMirrorNode; position: number };

/** The Block of the handle and its place. With `at`, the handle is at the line of that position, else at the first line. */
type Target = { id: string; left: number; top: number; at?: number };

/** What the row 添加到对话 needs. */
type Chat = {
  source: EditorReferenceSource | undefined;
  draft: ReturnType<typeof useReferenceDraft>;
  port: ComposerPort | undefined;
  tracked: Set<string>;
};

function blockAt(doc: ProseMirrorNode, match: (node: ProseMirrorNode, position: number) => boolean): Block | undefined {
  let found: Block | undefined;
  doc.forEach((node, position) => {
    if (found === undefined && node.type.name !== "blockProposal" && match(node, position)) found = { node, position };
  });
  return found;
}

const blockOfId = (doc: ProseMirrorNode, id: string) => blockAt(doc, (node) => node.attrs.id === id);

/** The Block of the top-level node that holds `position`, or undefined for a candidate. */
function blockAtPosition(doc: ProseMirrorNode, position: number): Block | undefined {
  const $position = doc.resolve(Math.min(position, doc.content.size));
  const child = Math.min($position.index(0), doc.childCount - 1);
  let start = 0;
  for (let index = 0; index < child; index += 1) start += doc.child(index).nodeSize;
  return blockAt(doc, (_node, at) => at === start);
}

/**
 * The place of the handle at the first line of the Block, or at the line of the position `at` in it, or undefined when
 * that line is not in the view, or when the document has another text than the page (`HeldBlock`).
 */
function handlePlace(editor: Editor, block: Block, at?: number): Omit<Target, "id"> | undefined {
  const element = editor.view.nodeDOM(block.position);
  if (!(element instanceof HTMLElement) || heldBlocksKey.getState(editor.state)?.some(({ blockId }) => blockId === block.node.attrs.id)) return undefined;
  const box = element.getBoundingClientRect();
  const inBlock = at !== undefined && at > block.position && at < block.position + block.node.nodeSize;
  let middle: number;
  if (inBlock) {
    const caret = editor.view.coordsAtPos(at);
    middle = (caret.top + caret.bottom) / 2;
  } else {
    const line = parseFloat(getComputedStyle(element).lineHeight) || box.height;
    middle = box.top + Math.min(line, box.height) / 2;
  }
  const top = middle - HANDLE / 2;
  const view = editor.view.dom.closest(".editor-panel")?.getBoundingClientRect();
  if (view !== undefined && (top < view.top || top + HANDLE > view.bottom)) return undefined;
  return { left: box.left - HANDLE - HANDLE_GAP, top, ...inBlock ? { at } : {} };
}

/** A caret at the start of the Block at `position`, or undefined when the selection is already in it. */
function caretIn(state: EditorState, position: number): TextSelection | undefined {
  const { $from, $to } = state.selection;
  return $from.depth > 0 && $from.before(1) === position && $to.depth > 0 && $to.before(1) === position ? undefined
    : TextSelection.create(state.doc, position + 1);
}

/**
 * The menu of `block`, read while the menu is open. Each edit row runs `blockEdit`, the rule of its key, on the Block as
 * it is at the choice, so it is the same Author Edit with the same Undo step. Each row stays: a row with no effect, or
 * whose edit names a Block with an open candidate, is disabled.
 */
function menuOf(editor: Editor, block: Block, chat: Chat) {
  const { node, position } = block;
  const id = node.attrs.id as string;
  const { view } = editor;
  const heading = node.type.name === "heading";
  const edit = (kind: BlockEditKind, label: string, symbol: ReactNode, keys?: string): MenuRow => ({ key: kind, label,
    symbol, ...keys === undefined ? {} : { keys }, data: { "data-paragraph-action": kind },
    disabled: (blockEdit(editor.state, kind, position, caretIn(editor.state, position))?.refused.length ?? 1) > 0,
    onChoose: () => {
      const now = blockOfId(view.state.doc, id);
      const edit = now === undefined ? undefined
        : blockEdit(view.state, kind, now.position, caretIn(view.state, now.position));
      if (edit !== undefined && edit.refused.length === 0) view.dispatch(edit.transaction);
    } });
  const { source } = chat;
  const entries = source === undefined ? []
    : selectedEntries(editor, source, { from: position + 1, to: position + node.nodeSize - 1 });
  const toChat: MenuRow = { key: "chat", label: "添加到对话", symbol: <ConversationSymbol />,
    data: { "data-paragraph-action": "chat" },
    disabled: source === undefined || entries.length === 0
      || !draftCanAdd(chat.draft, entries.map((entry) => entry.reference)),
    onChoose: () => {
      if (source === undefined) return;
      addDraftReferences(source.scope, entries, chat.tracked);
      chat.port?.reveal();
    } };
  // One row of the first line of a paragraph, with the check when it shows indented: a press gives the other form.
  const indented = shownFirstLine(editor.state, node) === "indented";
  const firstLine: MenuRow[] = heading ? []
    : [{ ...edit(indented ? "flush" : "indented", "首行空两格", <IndentedSymbol />), key: "first-line", checked: indented,
      alone: true, data: { "data-paragraph-action": "first-line" } }];
  const groups: MenuGroup[] = [
    { heading: `${heading ? "小标题" : "正文"} · ${chapterCharacterCount([node.textContent])} 字`,
      rows: [edit("retype", heading ? "改成正文" : "改成小标题", heading ? <BodyTextSymbol /> : <HeadingSymbol />,
        KEYS.retype), ...firstLine] },
    { rows: [edit("up", "上移", <MoveUpSymbol />, KEYS.up), edit("down", "下移", <MoveDownSymbol />, KEYS.down)] },
    { rows: [toChat] },
  ];
  return { groups, removal: edit("delete", "删除段落", <DeleteSymbol />) };
}

/**
 * The handle of a paragraph and its menu (docs/design/ui-standards.md, "Manuscript"). The handle shows at the left of
 * the Block under the pointer, and it takes no focus: ⌘/ (Ctrl+/) opens the menu of the Block of the page selection.
 * The handle does not show on a candidate, while the editor takes no input (also during the hand-over of an Arriving
 * Chapter), during a press, a composition, or typing, or while the card of selected text shows. Each close gives the
 * focus back to the editor.
 */
export function ParagraphHandle({ editor, editable, cardShown, source, tracked }: {
  editor: Editor;
  editable: boolean;
  /** True while the card of selected text shows: then the handle does not show. */
  cardShown: boolean;
  source: EditorReferenceSource | undefined;
  tracked: Set<string>;
}) {
  const [target, setTarget] = useState<Target>();
  const [open, setOpen] = useState(false);
  const handle = useRef<HTMLButtonElement>(null);
  const draft = useReferenceDraft(source?.scope);
  const port = useComposerPort(source?.scope);
  const chat: Chat = { source, draft, port, tracked };
  const latest = useRef({ target, open, cardShown });
  latest.current = { target, open, cardShown };

  useEffect(() => {
    if (!editable) {
      setTarget(undefined);
      setOpen(false);
      return;
    }
    const { dom } = editor.view;
    const panel = dom.closest<HTMLElement>(".editor-panel");
    // From a press or a key in the editor to the next move of the pointer, the handle does not show.
    let quiet = false;
    const hide = () => { if (!latest.current.open) setTarget(undefined); };
    // A new state only for another Block or another place, so a move of the pointer over one Block renders nothing.
    // While the menu is open, each call renders its rows again.
    const place = (next: Target) => {
      const shown = latest.current.target;
      if (!latest.current.open && shown?.id === next.id && shown.left === next.left && shown.top === next.top
        && shown.at === next.at) return;
      setTarget(next);
    };
    const show = (block: Block | undefined) => {
      const at = block === undefined ? undefined : handlePlace(editor, block);
      if (block === undefined || at === undefined) return hide();
      place({ id: block.node.attrs.id as string, ...at });
    };
    const moved = (event: PointerEvent) => {
      if (latest.current.open) return;
      if (event.buttons !== 0) return hide();
      quiet = false;
      if (latest.current.cardShown || editor.view.composing || !editor.isEditable) return hide();
      const box = dom.getBoundingClientRect();
      const padding = getComputedStyle(dom);
      const left = box.left + parseFloat(padding.paddingLeft);
      const right = box.right - parseFloat(padding.paddingRight);
      if (event.clientX < box.left || event.clientX > box.right) return hide();
      const at = editor.view.posAtCoords({ left: Math.min(Math.max(event.clientX, left + 1), right - 1),
        top: event.clientY });
      const block = at === null ? undefined : blockAtPosition(editor.state.doc, at.pos);
      const element = block === undefined ? null : editor.view.nodeDOM(block.position);
      if (!(element instanceof HTMLElement)) return hide();
      // The Block and the space below it, up to the next Block.
      const rect = element.getBoundingClientRect();
      const below = parseFloat(getComputedStyle(element).marginBottom) || 0;
      show(event.clientY >= rect.top && event.clientY <= rect.bottom + below ? block : undefined);
    };
    const pressed = () => {
      quiet = true;
      hide();
    };
    const keys = (event: KeyboardEvent) => {
      if (cardButtonFocused(dom)) return;
      if (event.key === "/" && (MAC ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        if (editor.view.composing || !editor.isEditable) return;
        // The selection of the page, so that a click and ⌘/ at once open the menu of the Block of the click (#1914).
        const caret = pageBlock(editor.view);
        if (caret === undefined) return;
        const block = blockAt(editor.state.doc, (_node, position) => position === caret.position);
        // The first line, else the line of the caret: the page does not scroll.
        const at = block === undefined ? undefined : handlePlace(editor, block) ?? handlePlace(editor, block, caret.at);
        if (block === undefined || at === undefined) return;
        setTarget({ id: block.node.attrs.id as string, ...at });
        setOpen(true);
        return;
      }
      if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) pressed();
    };
    const composed = () => {
      setOpen(false);
      setTarget(undefined);
    };
    // A scroll, a new size of the window, of the editor, or of its panel, and a change of the text move the handle with
    // its Block.
    const follow = () => {
      const shown = latest.current.target;
      if (shown === undefined || (quiet && !latest.current.open)) return;
      const block = blockOfId(editor.state.doc, shown.id);
      const at = block === undefined ? undefined : handlePlace(editor, block, shown.at);
      if (at === undefined) {
        setOpen(false);
        setTarget(undefined);
      } else place({ id: shown.id, ...at });
    };
    panel?.addEventListener("pointermove", moved);
    panel?.addEventListener("pointerleave", hide);
    dom.addEventListener("pointerdown", pressed);
    dom.addEventListener("keydown", keys, true);
    dom.addEventListener("compositionstart", composed);
    editor.on("update", follow);
    const stop = followEditorPlace(dom, follow);
    return () => {
      stop();
      panel?.removeEventListener("pointermove", moved);
      panel?.removeEventListener("pointerleave", hide);
      dom.removeEventListener("pointerdown", pressed);
      dom.removeEventListener("keydown", keys, true);
      dom.removeEventListener("compositionstart", composed);
      editor.off("update", follow);
    };
  }, [editor, editable]);

  useEffect(() => {
    if (cardShown && !open) setTarget(undefined);
  }, [cardShown]);

  // The Block of the open menu is marked.
  const marked = open ? target?.id : undefined;
  useEffect(() => {
    if (marked === undefined) return;
    const block = blockOfId(editor.state.doc, marked);
    if (block !== undefined) markBlock(editor.view, block.position);
    return () => markBlock(editor.view, null);
  }, [marked]);

  const block = target === undefined ? undefined : blockOfId(editor.state.doc, target.id);
  if (target === undefined || block === undefined) return null;
  const { view } = editor;
  const menu = open ? menuOf(editor, block, chat) : undefined;

  return <>
    <SymbolButton ref={handle} className="symbol-button paragraph-handle" name="段落菜单" tabIndex={-1}
      data-paragraph-handle={target.id} aria-haspopup="menu" aria-expanded={open}
      style={{ left: target.left, top: target.top }}
      // A press on the handle keeps the focus and the selection in the editor.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (open) view.focus();
        setOpen(!open);
      }}><HandleSymbol /></SymbolButton>
    {menu === undefined ? null : <Menu label="段落菜单" marker="data-paragraph-menu" control={handle}
      groups={menu.groups} deletes={menu.removal} onClose={() => setOpen(false)} focusBack={() => view.focus()}
      place={() => ({ x: target.left, y: target.top + HANDLE + MENU_GAP, flip: target.top - MENU_GAP,
        width: MENU_WIDTH, edge: "left", side: "below" })} />}
  </>;
}

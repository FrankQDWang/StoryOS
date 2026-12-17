import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

import { useComposerPort } from "./composer-port.ts";
import {
  canRetypeBlock, caretInBlock, deleteBlock, moveCurrentBlock, retypeCurrentBlock,
} from "./manuscript-tiptap-adapter.ts";
import { Menu, type MenuRow } from "./menu.tsx";
import { selectedEntries, type EditorReferenceSource } from "./selection-reference-control.tsx";
import { addDraftReferences, draftCanAdd, useReferenceDraft } from "./selection-reference-draft.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { HandleSymbol } from "./ui-symbols.tsx";
import "./paragraph-handle.css";

const HANDLE = 28;
/** The space between the handle and the text of its Block. */
const HANDLE_GAP = 8;
const MENU_WIDTH = 172;
const MENU_GAP = 4;
const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
const KEYS = MAC ? { retype: "⌘⌥1", up: "⌘↑", down: "⌘↓" } : { retype: "Ctrl+Alt+1", up: "Ctrl+↑", down: "Ctrl+↓" };

/** A top-level Block of the Chapter: its node, its position, and its place among the Blocks. A candidate is none. */
type Block = { node: ProseMirrorNode; position: number; index: number; count: number; next: ProseMirrorNode | undefined };

function blockAt(doc: ProseMirrorNode, match: (node: ProseMirrorNode, position: number) => boolean): Block | undefined {
  const blocks: { node: ProseMirrorNode; position: number }[] = [];
  doc.forEach((node, position) => { if (node.type.name !== "blockProposal") blocks.push({ node, position }); });
  const index = blocks.findIndex((block) => match(block.node, block.position));
  const found = blocks[index];
  return found === undefined ? undefined
    : { ...found, index, count: blocks.length, next: blocks[index + 1]?.node };
}

/** The Block of the top-level node that holds `position`, or undefined for a candidate. */
function blockAtPosition(doc: ProseMirrorNode, position: number): Block | undefined {
  const $position = doc.resolve(Math.min(position, doc.content.size));
  const child = Math.min($position.index(0), doc.childCount - 1);
  let start = 0;
  for (let index = 0; index < child; index += 1) start += doc.child(index).nodeSize;
  return blockAt(doc, (_node, at) => at === start);
}

/** The place of the handle at the first line of the Block, or undefined when that line is not in the view. */
function placeOf(editor: Editor, block: Block): { left: number; top: number } | undefined {
  const element = editor.view.nodeDOM(block.position);
  if (!(element instanceof HTMLElement)) return undefined;
  const box = element.getBoundingClientRect();
  const line = parseFloat(getComputedStyle(element).lineHeight) || box.height;
  const top = box.top + (Math.min(line, box.height) - HANDLE) / 2;
  const view = editor.view.dom.closest(".editor-panel")?.getBoundingClientRect();
  if (view !== undefined && (top < view.top || top + HANDLE > view.bottom)) return undefined;
  return { left: box.left - HANDLE - HANDLE_GAP, top };
}

/**
 * The handle of a paragraph and its menu (docs/design/ui-standards.md, "Manuscript"). The handle shows at the left of
 * the Block under the pointer, and it takes no focus: ⌘/ (Ctrl+/) opens the menu of the Block at the caret. Each edit
 * row puts the caret in its Block and runs the present edit of its key there, so it is the same Author Edit with the
 * same Undo step. The handle does not show on a candidate, in a read-only editor, during a press, a composition, or
 * typing, or while the card of selected text shows.
 */
export function ParagraphHandle({ editor, editable, cardShown, source, tracked }: {
  editor: Editor;
  editable: boolean;
  /** True while the card of selected text shows: then the handle does not show. */
  cardShown: boolean;
  source: EditorReferenceSource | undefined;
  tracked: Set<string>;
}) {
  const [target, setTarget] = useState<{ id: string; left: number; top: number }>();
  const [open, setOpen] = useState(false);
  const [, setVersion] = useState(0);
  const handle = useRef<HTMLButtonElement>(null);
  const latest = useRef({ target, open, cardShown });
  latest.current = { target, open, cardShown };
  const draft = useReferenceDraft(source?.scope);
  const port = useComposerPort(source?.scope);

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
    const show = (block: Block | undefined) => {
      const place = block === undefined ? undefined : placeOf(editor, block);
      if (block === undefined || place === undefined) hide();
      else setTarget({ id: block.node.attrs.id as string, ...place });
    };
    const moved = (event: PointerEvent) => {
      if (latest.current.open) return;
      if (event.buttons !== 0) {
        hide();
        return;
      }
      quiet = false;
      if (latest.current.cardShown || editor.view.composing || !editor.isEditable) {
        hide();
        return;
      }
      const box = dom.getBoundingClientRect();
      const padding = getComputedStyle(dom);
      const left = box.left + parseFloat(padding.paddingLeft);
      const right = box.right - parseFloat(padding.paddingRight);
      if (event.clientX < box.left || event.clientX > box.right) {
        hide();
        return;
      }
      const at = editor.view.posAtCoords({ left: Math.min(Math.max(event.clientX, left + 1), right - 1),
        top: event.clientY });
      const block = at === null ? undefined : blockAtPosition(editor.state.doc, at.pos);
      const element = block === undefined ? null : editor.view.nodeDOM(block.position);
      if (!(element instanceof HTMLElement)) {
        hide();
        return;
      }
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
      if (event.key === "/" && (MAC ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        if (editor.view.composing || !editor.isEditable) return;
        const block = blockAtPosition(editor.state.doc, editor.state.selection.from);
        const place = block === undefined ? undefined : placeOf(editor, block);
        if (block === undefined || place === undefined) return;
        setTarget({ id: block.node.attrs.id as string, ...place });
        setOpen(true);
        return;
      }
      if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) pressed();
    };
    const composed = () => {
      setOpen(false);
      setTarget(undefined);
    };
    // A scroll, a new size of the window, and a change of the text move the handle with its Block.
    const follow = () => {
      const shown = latest.current.target;
      if (shown === undefined) return;
      if (quiet && !latest.current.open) return;
      const block = blockAt(editor.state.doc, (node) => node.attrs.id === shown.id);
      const place = block === undefined ? undefined : placeOf(editor, block);
      if (block === undefined || place === undefined) {
        setOpen(false);
        setTarget(undefined);
      } else setTarget({ id: shown.id, ...place });
      setVersion((version) => version + 1);
    };
    const scrolled = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(dom)) follow();
    };
    panel?.addEventListener("pointermove", moved);
    panel?.addEventListener("pointerleave", hide);
    dom.addEventListener("pointerdown", pressed);
    dom.addEventListener("keydown", keys, true);
    dom.addEventListener("compositionstart", composed);
    editor.on("update", follow);
    addEventListener("scroll", scrolled, true);
    addEventListener("resize", follow);
    return () => {
      panel?.removeEventListener("pointermove", moved);
      panel?.removeEventListener("pointerleave", hide);
      dom.removeEventListener("pointerdown", pressed);
      dom.removeEventListener("keydown", keys, true);
      dom.removeEventListener("compositionstart", composed);
      editor.off("update", follow);
      removeEventListener("scroll", scrolled, true);
      removeEventListener("resize", follow);
    };
  }, [editor, editable]);

  useEffect(() => {
    if (cardShown && !open) setTarget(undefined);
  }, [cardShown]);

  const block = target === undefined ? undefined
    : blockAt(editor.state.doc, (node) => node.attrs.id === target.id);
  if (target === undefined || block === undefined) return null;

  const { node, position, index, count, next } = block;
  const id = node.attrs.id as string;
  const { view } = editor;
  const free = canRetypeBlock(editor.state.doc, id);
  const heading = node.type.name === "heading";
  // A row acts on the Block of the handle as it is at the choice.
  const act = (edit: (at: Block) => void) => () => {
    const now = blockAt(editor.state.doc, (item) => item.attrs.id === id);
    if (now !== undefined) edit(now);
  };
  const entries = source === undefined || node.content.size === 0 ? []
    : selectedEntries(editor, source, { from: position + 1, to: position + node.nodeSize - 1 });
  // A row that a candidate of the Block refuses does not show, as in the card of selected text.
  const rows: MenuRow[] = [
    ...!free ? [] : [{ key: "retype", label: heading ? "改成正文" : "改成小标题", note: KEYS.retype,
      data: { "data-paragraph-action": "retype" },
      onChoose: act((at) => { caretInBlock(view, at.position); retypeCurrentBlock(view); }) }],
    ...index === 0 ? [] : [{ key: "up", label: "上移", note: KEYS.up, data: { "data-paragraph-action": "up" },
      onChoose: act((at) => { caretInBlock(view, at.position); moveCurrentBlock(view, -1); }) }],
    ...index === count - 1 ? [] : [{ key: "down", label: "下移", note: KEYS.down,
      data: { "data-paragraph-action": "down" },
      onChoose: act((at) => { caretInBlock(view, at.position); moveCurrentBlock(view, 1); }) }],
    ...entries.length === 0 || source === undefined || !draftCanAdd(draft, entries.map((entry) => entry.reference))
      ? [] : [{ key: "chat", label: "添加到对话", data: { "data-paragraph-action": "chat" },
        onChoose: () => {
          addDraftReferences(source.scope, entries, tracked);
          port?.reveal();
        } }],
  ];
  // The first Block takes the identity of the second, so a candidate of the second Block keeps it too.
  const removable = free && (index > 0 || count === 1 || (next !== undefined && canRetypeBlock(editor.state.doc,
    next.attrs.id as string)));
  const removal: MenuRow | undefined = !removable ? undefined : { key: "delete", label: "删除段落",
    data: { "data-paragraph-action": "delete" }, onChoose: act((at) => { deleteBlock(view, at.position); }) };

  return <>
    <SymbolButton ref={handle} className="symbol-button paragraph-handle" name="段落菜单" tabIndex={-1}
      data-paragraph-handle={id} aria-haspopup="menu" aria-expanded={open}
      style={{ left: target.left, top: target.top }}
      // A press on the handle keeps the focus and the selection in the editor.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => setOpen((was) => !was)}><HandleSymbol /></SymbolButton>
    {open ? <Menu label="段落菜单" marker="data-paragraph-menu" control={handle} groups={[{ rows }]}
      deletes={removal} onClose={() => setOpen(false)} focusBack={() => view.focus()}
      place={() => ({ x: target.left, y: target.top + HANDLE + MENU_GAP, flip: target.top - MENU_GAP,
        width: MENU_WIDTH, edge: "left", side: "below" })} /> : null}
  </>;
}

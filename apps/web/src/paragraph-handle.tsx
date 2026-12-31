import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

import { heldBlocksKey } from "./accepted-at-click.ts";
import { chapterCharacterCount } from "./chapter-character-count.ts";
import { followEditorPlace } from "./editor-place.ts";
import { cardButtonFocused, MAC, pageBlock } from "./manuscript-tiptap-adapter.ts";
import { markBlock } from "./marked-block.ts";
import { selectedEntries, type EditorReferenceSource } from "./selection-reference-control.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { blockAt, blockOfId, TextCard, type Block, type TextCardControls } from "./text-card.tsx";
import { HandleSymbol } from "./ui-symbols.tsx";
import "./paragraph-handle.css";

const HANDLE = 28;
/** The space between the handle and the text of its Block. */
const HANDLE_GAP = 8;
/** The space between the handle and its card. */
const CARD_GAP = 4;

/**
 * The Block of the handle and its place. With `at`, the handle is at the line of that position, else at the first line.
 * `inView` is false while that line is not in the view and the card is open: then the two do not show.
 */
type Target = { id: string; left: number; top: number; at?: number; inView: boolean };
type Place = Omit<Target, "id" | "inView">;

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
function handlePlace(editor: Editor, block: Block, at?: number): Place | undefined {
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

/**
 * The handle of a paragraph and the card of its text (docs/design/ui-standards.md, "Manuscript"). The handle shows at the
 * left of the Block under the pointer, and it takes no focus: a press on it opens the card with the focus in the editor,
 * and ⌘/ (Ctrl+/) opens the card of the Block of the page selection with the focus on its first control. The handle does
 * not show on a candidate, while the editor takes no input (also before the open of a Chapter), during a press, a
 * composition, or typing, or while the card of selected text shows. A press or a focus outside the card and the handle,
 * and a key in the editor, close the card.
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
  // The open card: opened by a press on the handle, or by ⌘/ with the focus on its first control.
  const [open, setOpen] = useState<"press" | "key">();
  const handle = useRef<HTMLButtonElement>(null);
  const card = useRef<TextCardControls>(null);
  const latest = useRef({ target, open, cardShown });
  latest.current = { target, open, cardShown };

  useEffect(() => {
    if (!editable) {
      setTarget(undefined);
      setOpen(undefined);
      return;
    }
    const { dom } = editor.view;
    const panel = dom.closest<HTMLElement>(".editor-panel");
    // From a press or a key in the editor to the next move of the pointer, the handle does not show.
    let quiet = false;
    const hide = () => { if (latest.current.open === undefined) setTarget(undefined); };
    // A new state only for another Block or another place, so a move of the pointer over one Block renders nothing.
    // While the card is open, each call renders it again.
    const place = (next: Target) => {
      const shown = latest.current.target;
      if (latest.current.open === undefined && shown?.id === next.id && shown.left === next.left && shown.top === next.top
        && shown.at === next.at) return;
      setTarget(next);
    };
    const show = (block: Block | undefined) => {
      const at = block === undefined ? undefined : handlePlace(editor, block);
      if (block === undefined || at === undefined) return hide();
      place({ id: block.node.attrs.id as string, ...at, inView: true });
    };
    const moved = (event: PointerEvent) => {
      if (latest.current.open !== undefined) return;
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
    const close = () => {
      setOpen(undefined);
      setTarget(undefined);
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
        setTarget({ id: block.node.attrs.id as string, ...at, inView: true });
        setOpen("key");
        return;
      }
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      if (latest.current.open === undefined) pressed();
      // The card takes Tab and Esc.
      else if (event.key !== "Tab" && event.key !== "Escape") {
        quiet = true;
        close();
      }
    };
    const outside = (event: Event) => {
      if (latest.current.open === undefined || !(event.target instanceof Node)) return;
      if (card.current?.contains(event.target) === true || handle.current?.contains(event.target) === true) return;
      if (!dom.contains(event.target)) setOpen(undefined);
      // The focus can go back to the editor from the card, and the card stays.
      else if (event.type === "pointerdown") close();
    };
    // A scroll, a new size of the window, of the editor, or of its panel, and a change of the text move the handle with
    // its Block.
    const follow = () => {
      const shown = latest.current.target;
      if (shown === undefined || (quiet && latest.current.open === undefined)) return;
      const block = blockOfId(editor.state.doc, shown.id);
      const at = block === undefined ? undefined : handlePlace(editor, block, shown.at);
      if (at !== undefined) place({ id: shown.id, ...at, inView: true });
      // An open card keeps its text while its line is not in the view.
      else if (block !== undefined && latest.current.open !== undefined) place({ ...shown, inView: false });
      else close();
    };
    panel?.addEventListener("pointermove", moved);
    panel?.addEventListener("pointerleave", hide);
    dom.addEventListener("pointerdown", pressed);
    dom.addEventListener("keydown", keys, true);
    dom.addEventListener("compositionstart", close);
    addEventListener("pointerdown", outside, true);
    addEventListener("focusin", outside, true);
    editor.on("update", follow);
    const stop = followEditorPlace(dom, follow);
    return () => {
      stop();
      panel?.removeEventListener("pointermove", moved);
      panel?.removeEventListener("pointerleave", hide);
      dom.removeEventListener("pointerdown", pressed);
      dom.removeEventListener("keydown", keys, true);
      dom.removeEventListener("compositionstart", close);
      removeEventListener("pointerdown", outside, true);
      removeEventListener("focusin", outside, true);
      editor.off("update", follow);
    };
  }, [editor, editable]);

  useEffect(() => {
    if (cardShown && open === undefined) setTarget(undefined);
  }, [cardShown]);

  // The Block of the open card is marked.
  const marked = open === undefined ? undefined : target?.id;
  useEffect(() => {
    if (marked === undefined) return;
    const block = blockOfId(editor.state.doc, marked);
    if (block !== undefined) markBlock(editor.view, block.position);
    return () => markBlock(editor.view, null);
  }, [marked]);

  const block = target === undefined ? undefined : blockOfId(editor.state.doc, target.id);
  if (target === undefined || block === undefined) return null;
  const { node, position } = block;
  const entries = open === undefined || source === undefined || node.content.size === 0 ? []
    : selectedEntries(editor, source, { from: position + 1, to: position + node.nodeSize - 1 });

  return <>
    {!target.inView ? null : <SymbolButton ref={handle} className="symbol-button paragraph-handle" name="段落菜单" tabIndex={-1}
      data-paragraph-handle={target.id} aria-haspopup="dialog" aria-expanded={open !== undefined}
      style={{ left: target.left, top: target.top }}
      // A press on the handle keeps the focus and the selection in the editor.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        editor.view.focus();
        setOpen(open === undefined ? "press" : undefined);
      }}><HandleSymbol /></SymbolButton>}
    {open === undefined ? null : <TextCard key={`${target.id}:${open}`} editor={editor} source={source} tracked={tracked}
      label="段落" data-paragraph-menu=""
      target={{ entries, count: chapterCharacterCount([node.textContent]), blockId: target.id, inView: target.inView,
        place: { x: target.left, y: target.top + HANDLE + CARD_GAP, flip: target.top - CARD_GAP } }}
      focused={open === "key"} onClose={() => setOpen(undefined)} controls={card} />}
  </>;
}

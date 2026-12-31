import { useEffect, useImperativeHandle, useRef, useState, type FocusEvent, type Ref } from "react";
import type { Editor } from "@tiptap/core";
import { chapterCharacterCount } from "./chapter-character-count.ts";
import { followEditorPlace } from "./editor-place.ts";
import { keepCardText } from "./composer-port.ts";
import type { KeptCard } from "./kept-caret.ts";
import { selectedEntries, useReferenceCopy, type EditorReferenceSource } from "./selection-reference-control.tsx";
import { addFittingReferences } from "./selection-reference-draft.ts";
import { CARD_WIDTH, TextCard, type CardTarget, type TextCardControls } from "./text-card.tsx";

/** The space between the selected lines and the card. */
const CARD_GAP = 8;
/** The space between the card and the side edges of the manuscript panel. */
const PANEL_EDGE = 24;
const HIGHLIGHT = "selection-card";

/** The selection that a card shows. Each card has its own number, and a change of the document moves the same card. */
type Shown = CardTarget & { from: number; to: number; card: number };

/** The selection of the editor that a card can show, or `undefined`. */
function readSelection(editor: Editor, source: EditorReferenceSource): Omit<Shown, "card"> | undefined {
  const { from, to, empty, $from, $to } = editor.state.selection;
  if (empty || editor.view.composing) return undefined;
  const entries = selectedEntries(editor, source);
  if (entries.length === 0) return undefined;
  const block = $from.parent;
  // The controls of a Block are only for a selection in one paragraph or small heading, because one press is one edit.
  const blockId = block === $to.parent && (block.type.name === "paragraph" || block.type.name === "heading")
    && editor.isEditable ? block.attrs.id as string : undefined;
  const start = editor.view.coordsAtPos(from, 1);
  const end = editor.view.coordsAtPos(to, -1);
  const panel = editor.view.dom.closest(".editor-panel")?.getBoundingClientRect();
  const inView = end.bottom > Math.max(0, panel?.top ?? 0)
    && start.top < Math.min(innerHeight, panel?.bottom ?? innerHeight);
  const x = panel === undefined ? end.left
    : Math.max(panel.left + PANEL_EDGE, Math.min(end.left, panel.right - PANEL_EDGE - CARD_WIDTH));
  return { from, to, entries, blockId, count: chapterCharacterCount([editor.state.doc.textBetween(from, to)]),
    place: { x, y: end.bottom + CARD_GAP, flip: start.top - CARD_GAP }, inView };
}

const selectedText = (editor: Editor, { from, to }: { from: number; to: number }) => editor.state.doc.textBetween(from, to, "\n");

/** Marks the selected text while the focus is in the card, because the editor then shows no selection. */
function markSelection(editor: Editor, shown: Omit<Shown, "card"> | undefined): void {
  const highlights = (globalThis.CSS as { highlights?: Map<string, unknown> } | undefined)?.highlights;
  if (highlights === undefined || typeof Highlight === "undefined") return;
  if (shown === undefined) {
    highlights.delete(HIGHLIGHT);
    return;
  }
  const range = document.createRange();
  const start = editor.view.domAtPos(shown.from);
  const end = editor.view.domAtPos(shown.to);
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  highlights.set(HIGHLIGHT, new Highlight(range));
}

/** What the editor part asks of the card before the next part comes. */
export interface SelectionCardControls {
  /** The open card. */
  card(): KeptCard | undefined;
  /** Gives the open card away, so its end keeps no text. */
  take(): KeptCard | undefined;
}

/**
 * The card of selected text (docs/design/ui-standards.md, "Manuscript"). It shows at the end of a press and after a
 * keyboard selection, and it takes no focus.
 */
export function SelectionCard({ editor, source, tracked, onShown, controls, kept, authored: made = false }: {
  editor: Editor;
  source: EditorReferenceSource;
  tracked: Set<string>;
  /** Receives true while the card shows, and false after. */
  onShown?: (shown: boolean) => void;
  controls?: Ref<SelectionCardControls>;
  /** The open card of the earlier editor part of this Chapter. It stays when its selection has the same text. */
  kept?: KeptCard | undefined;
  /** The author made the first selection of the editor in the earlier part, which showed no card. */
  authored?: boolean | undefined;
}) {
  useReferenceCopy(editor, source, tracked);
  const [shown, setShown] = useState<Shown>();
  const card = useRef<TextCardControls>(null);
  const cards = useRef(0);
  const latest = useRef(shown);
  // True from a press in the editor to its end: the card does not show during a drag.
  const pressed = useRef(false);
  // The selection whose card the author closed with Esc, sent, or added to the Conversation. It shows no card again.
  const dismissed = useRef<string>(undefined);
  // True after a key or a press of the author in the editor, until the editor loses the focus. Only such a selection
  // opens a card: a selection that the program makes (a search match) does not.
  const authored = useRef(made);
  // True when the field lost the focus because the selection left the view, until the focus goes to a place again.
  const hiddenFocus = useRef(false);

  const show = (next: Shown | undefined) => {
    latest.current = next;
    setShown(next);
  };
  const close = () => {
    hiddenFocus.current = false;
    show(undefined);
    markSelection(editor, undefined);
  };
  /** Closes the card, and its selection shows no card again. */
  const dismiss = () => {
    if (latest.current !== undefined) dismissed.current = `${latest.current.from}:${latest.current.to}`;
    close();
  };
  // The card of the earlier part until the first read of the selection finds its text, and then the card that goes on.
  const given = useRef(kept);
  const goesOn = useRef<KeptCard>(undefined);
  const openCard = (): KeptCard | undefined => {
    const was = latest.current;
    return was === undefined || card.current === null ? undefined : { ...card.current.typed(), from: was.from, to: was.to,
      entries: was.entries, selectedText: selectedText(editor, was) };
  };
  useImperativeHandle(controls, () => ({ card: openCard, take: () => {
    const open = openCard();
    card.current?.take();
    return open;
  } }));
  // The editor takes the selection of the earlier part in the same commit. Without that text, the typed text goes into the
  // composer, as at each end of a card.
  useEffect(() => {
    queueMicrotask(() => {
      const card = given.current;
      given.current = undefined;
      if (card === undefined || card.text.trim() === "") return;
      addFittingReferences(source.scope, card.entries, new Set());
      keepCardText(source.scope, card.text);
    });
  }, []);
  const inCard = (target: EventTarget | null) => card.current?.contains(target) === true;

  useEffect(() => {
    const dom = editor.view.dom;
    const update = () => {
      if (pressed.current) return;
      const next = readSelection(editor, source);
      if (given.current !== undefined && next !== undefined && selectedText(editor, next) === given.current.selectedText) {
        [goesOn.current, given.current, authored.current] = [given.current, undefined, true];
        show({ ...next, card: 0 });
        return;
      }
      const active = document.activeElement;
      // A card whose selection left the view loses the focus of its field, and it keeps its text.
      const nowhere = active === null || active === document.body;
      if (!nowhere) hiddenFocus.current = false;
      else if (latest.current?.inView === false) hiddenFocus.current = true;
      const focused = editor.isFocused || inCard(active) || hiddenFocus.current;
      if (next === undefined || !focused || dismissed.current === `${next.from}:${next.to}`) {
        if (next === undefined || dismissed.current !== `${next.from}:${next.to}`) dismissed.current = undefined;
        if (latest.current !== undefined) close();
        return;
      }
      dismissed.current = undefined;
      const was = latest.current;
      // A new selection ends the card of the earlier one. A change of the document moves the same card.
      const other = was === undefined || (editor.isFocused && (was.from !== next.from || was.to !== next.to));
      if (other && !authored.current) {
        if (was !== undefined) close();
        return;
      }
      show({ ...next, card: other ? cards.current += 1 : was.card });
      markSelection(editor, inCard(document.activeElement) ? next : undefined);
    };
    const press = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pressed.current = true;
      if (latest.current !== undefined) close();
    };
    const release = () => {
      if (!pressed.current) return;
      pressed.current = false;
      authored.current = true;
      update();
    };
    const blur = ({ event }: { event: globalThis.FocusEvent }) => {
      // A focus that goes into the card, or a window that loses its focus, keeps the card.
      if (!document.hasFocus()) return;
      authored.current = false;
      if (inCard(event.relatedTarget)) return;
      close();
    };
    const keyed = () => { authored.current = true; };
    editor.on("selectionUpdate", update);
    editor.on("update", update);
    editor.on("focus", update);
    editor.on("blur", blur);
    dom.addEventListener("pointerdown", press);
    dom.addEventListener("keydown", keyed, true);
    addEventListener("pointerup", release, true);
    addEventListener("pointercancel", release, true);
    const stop = followEditorPlace(dom, update);
    // A new tree or Revision can give a label to the selection that is already there.
    update();
    return () => {
      stop();
      editor.off("selectionUpdate", update);
      editor.off("update", update);
      editor.off("focus", update);
      editor.off("blur", blur);
      dom.removeEventListener("pointerdown", press);
      dom.removeEventListener("keydown", keyed, true);
      removeEventListener("pointerup", release, true);
      removeEventListener("pointercancel", release, true);
    };
  }, [editor, source.chapterId, source.revisionId, source.saved, source.tree]);
  const visible = shown?.inView === true;
  useEffect(() => { onShown?.(visible); }, [visible]);
  useEffect(() => () => onShown?.(false), []);
  // A Chapter switch, a Project switch, or another end of the editor ends the card too.
  useEffect(() => () => close(), [editor]);

  if (shown === undefined) return null;
  const leave = (event: FocusEvent) => {
    if (inCard(event.relatedTarget) || !document.hasFocus()) return;
    if (latest.current?.inView === false) return;
    markSelection(editor, undefined);
    if (event.relatedTarget !== editor.view.dom) close();
  };
  return <TextCard key={shown.card} editor={editor} source={source} tracked={tracked} target={shown} label="选中文字"
    given={shown.card === 0 ? goesOn.current : undefined} onClose={dismiss} controls={card} data-selection-card=""
    onFocus={() => markSelection(editor, shown)} onBlur={leave} />;
}

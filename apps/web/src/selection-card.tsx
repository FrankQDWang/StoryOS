import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type Ref } from "react";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { chapterCharacterCount } from "./chapter-character-count.ts";
import { followEditorPlace } from "./editor-place.ts";
import { keepCardText, useComposerPort } from "./composer-port.ts";
import { refusedBlocks } from "./candidate-input-rule.ts";
import type { FirstLine } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { changesParagraphFirstLine, retypeCurrentBlock, setCurrentFirstLine, shownFirstLine }
  from "./manuscript-tiptap-adapter.ts";
import type { KeptCard } from "./kept-caret.ts";
import { placeInWindow } from "./menu.tsx";
import { besideShown } from "./candidate-lines.ts";
import { composing } from "./composing.ts";
import { selectedEntries, useReferenceCopy, type EditorReferenceSource } from "./selection-reference-control.tsx";
import {
  addDraftReferences, addFittingReferences, draftCanAdd, draftCanHold, useReferenceDraft, type DraftReference,
} from "./selection-reference-draft.ts";
import { shownSkillName } from "./skill-selection.ts";
import { SymbolButton } from "./symbol-button.tsx";
import {
  BodyTextSymbol, ConversationSymbol, FlushSymbol, HeadingSymbol, IndentedSymbol, SendSymbol, SkillSymbol,
} from "./ui-symbols.tsx";
import "./selection-card.css";

const CARD_WIDTH = 272;
/** The space between the selected lines and the card. */
const CARD_GAP = 8;
/** The space between the card and the side edges of the manuscript panel. */
const PANEL_EDGE = 24;
const HIGHLIGHT = "selection-card";
/** The rows of the list of Skills that the card keeps when the window has little room. */
const SKILL_ROWS_KEPT = 60;

/** The selection that a card shows, with the place of its first and last line. */
type Shown = {
  from: number;
  to: number;
  entries: Omit<DraftReference, "key">[];
  /** The kind of the one Block of the selection when the author may change it, else `undefined`. */
  kind: "paragraph" | "heading" | undefined;
  /** The first line that the paragraph of the selection shows, or `undefined` for a small heading (ADR 0126). */
  firstLine: FirstLine | undefined;
  count: number;
  top: number;
  bottom: number;
  left: number;
  /** False while no selected line is in the view of the manuscript: the card does not show, and its text stays. */
  inView: boolean;
};

/** The selection of the editor that a card can show, or `undefined`. */
function readSelection(editor: Editor, source: EditorReferenceSource): Shown | undefined {
  const { from, to, empty, $from, $to } = editor.state.selection;
  if (empty || editor.view.composing) return undefined;
  const entries = selectedEntries(editor, source);
  if (entries.length === 0) return undefined;
  const block = $from.parent;
  // 正文 and 小标题 are only for a selection in one paragraph or small heading, because one press is one edit.
  const kind = block === $to.parent && (block.type.name === "paragraph" || block.type.name === "heading")
    && editor.isEditable && refusedBlocks(editor.state, { from, to }).length === 0 ? block.type.name : undefined;
  const start = editor.view.coordsAtPos(besideShown(editor.state, from, 1), 1);
  const end = editor.view.coordsAtPos(besideShown(editor.state, to, -1), -1);
  const view = editor.view.dom.closest(".editor-panel")?.getBoundingClientRect();
  const inView = end.bottom > Math.max(0, view?.top ?? 0)
    && start.top < Math.min(innerHeight, view?.bottom ?? innerHeight);
  const firstLine = kind === undefined ? undefined : shownFirstLine(editor.state, block);
  return { from, to, entries, kind, firstLine, count: chapterCharacterCount([editor.state.doc.textBetween(from, to)]),
    top: start.top, bottom: end.bottom, left: end.left, inView };
}

const selectedText = (editor: Editor, { from, to }: { from: number; to: number }) => editor.state.doc.textBetween(from, to, "\n");

/** Marks the selected text while the focus is in the card, because the editor then shows no selection. */
function markSelection(editor: Editor, shown: Shown | undefined): void {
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
 * keyboard selection, and it takes no focus. Tab from the selection goes into it. Its send and its Skills go by the
 * composer (`ComposerPort`). When it closes with text in its field, the text and its references go into the composer.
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
  const draft = useReferenceDraft(source.scope);
  const port = useComposerPort(source.scope);
  const [shown, setShown] = useState<Shown>();
  const [text, setText] = useState("");
  const card = useRef<HTMLDivElement>(null);
  const latest = useRef({ text, shown, port, source });
  latest.current = { text, shown, port, source };
  // True from a press in the editor to its end: the card does not show during a drag.
  const pressed = useRef(false);
  // The selection whose card the author closed with Esc, sent, or added to the Conversation. It shows no card again.
  const dismissed = useRef<string>(undefined);
  // True after a key or a press of the author in the editor, until the editor loses the focus. Only such a selection
  // opens a card: a selection that the program makes (a search match) does not.
  const authored = useRef(made);
  // True when the field lost the focus because the selection left the view, until the focus goes to a place again.
  const hiddenFocus = useRef(false);


  /** Closes the card. Text in its field goes into the composer with its references, so no text is lost. */
  const close = () => {
    const { text: kept, shown: was, source: at } = latest.current;
    if (was !== undefined && kept.trim().length > 0) {
      addFittingReferences(at.scope, was.entries, tracked);
      keepCardText(at.scope, kept);
    }
    latest.current = { ...latest.current, text: "", shown: undefined };
    hiddenFocus.current = false;
    setText("");
    setShown(undefined);
    markSelection(editor, undefined);
  };
  const given = useRef(kept);
  const givenField = useRef<KeptCard["field"]>(undefined);
  const openCard = (): KeptCard | undefined => {
    const { shown: was, text: typed } = latest.current;
    if (was === undefined) return undefined;
    const input = card.current?.querySelector("input");
    return { from: was.from, to: was.to, entries: was.entries, text: typed, selectedText: selectedText(editor, was),
      field: input != null && input === document.activeElement ? [input.selectionStart, input.selectionEnd] : undefined };
  };
  useImperativeHandle(controls, () => ({ card: openCard, take: () => {
    const open = openCard();
    latest.current = { ...latest.current, text: "" };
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
  useLayoutEffect(() => {
    if (givenField.current === undefined) return;
    const input = card.current?.querySelector("input");
    input?.focus();
    input?.setSelectionRange(...givenField.current);
    givenField.current = undefined;
  }, [shown]);
  const inCard = (target: EventTarget | null) => target instanceof Node && card.current?.contains(target) === true;

  useEffect(() => {
    const dom = editor.view.dom;
    const update = () => {
      if (pressed.current) return;
      const next = readSelection(editor, source);
      if (given.current !== undefined && next !== undefined && selectedText(editor, next) === given.current.selectedText) {
        const { text: typed, field } = given.current;
        [given.current, givenField.current, authored.current] = [undefined, field, true];
        latest.current = { ...latest.current, text: typed, shown: next };
        setText(typed);
        setShown(next);
        return;
      }
      const active = document.activeElement;
      // A card whose selection left the view loses the focus of its field, and it keeps its text.
      const nowhere = active === null || active === document.body;
      if (!nowhere) hiddenFocus.current = false;
      else if (latest.current.shown?.inView === false) hiddenFocus.current = true;
      const focused = editor.isFocused || inCard(active) || hiddenFocus.current;
      if (next === undefined || !focused || dismissed.current === `${next.from}:${next.to}`) {
        if (next === undefined || dismissed.current !== `${next.from}:${next.to}`) dismissed.current = undefined;
        if (latest.current.shown !== undefined) close();
        return;
      }
      dismissed.current = undefined;
      const was = latest.current.shown;
      // A new selection ends the card of the earlier one. A change of the document moves the same card.
      const other = was === undefined || (editor.isFocused && (was.from !== next.from || was.to !== next.to));
      if (other && was !== undefined) close();
      if (other && !authored.current) return;
      latest.current = { ...latest.current, shown: next };
      setShown(next);
      markSelection(editor, inCard(document.activeElement) ? next : undefined);
    };
    const press = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pressed.current = true;
      if (latest.current.shown !== undefined) close();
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
    const keys = (event: globalThis.KeyboardEvent) => {
      const at = latest.current.shown;
      if (at === undefined || event.target !== dom) return;
      if (event.key === "Escape") {
        dismissed.current = `${at.from}:${at.to}`;
        close();
      } else if (event.key === "Tab" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && at.inView) {
        // Tab goes into the card before the controls of a candidate in the editor.
        const first = card.current?.querySelector<HTMLElement>("button, input");
        if (first == null) return;
        event.preventDefault();
        first.focus();
      }
    };
    // A new default of the Project changes the first line that a paragraph with no value of its own shows.
    const defaultChange = ({ transaction }: { transaction: Transaction }) => {
      if (changesParagraphFirstLine(transaction)) update();
    };
    editor.on("selectionUpdate", update);
    editor.on("update", update);
    editor.on("transaction", defaultChange);
    editor.on("focus", update);
    editor.on("blur", blur);
    dom.addEventListener("pointerdown", press);
    dom.addEventListener("keydown", keyed, true);
    dom.addEventListener("keydown", keys);
    addEventListener("pointerup", release, true);
    addEventListener("pointercancel", release, true);
    const stop = followEditorPlace(dom, update);
    // A new tree or Revision can give a label to the selection that is already there.
    update();
    return () => {
      stop();
      editor.off("selectionUpdate", update);
      editor.off("update", update);
      editor.off("transaction", defaultChange);
      editor.off("focus", update);
      editor.off("blur", blur);
      dom.removeEventListener("pointerdown", press);
      dom.removeEventListener("keydown", keyed, true);
      dom.removeEventListener("keydown", keys);
      removeEventListener("pointerup", release, true);
      removeEventListener("pointercancel", release, true);
    };
  }, [editor, source.chapterId, source.revisionId, source.saved, source.tree]);
  const visible = shown?.inView === true;
  useEffect(() => { onShown?.(visible); }, [visible]);
  useEffect(() => () => onShown?.(false), []);
  // A Chapter switch, a Project switch, or another end of the editor ends the card too.
  useEffect(() => () => close(), [editor]);

  useLayoutEffect(() => {
    const box = card.current;
    if (box === null || shown === undefined || !shown.inView) return;
    const panel = editor.view.dom.closest(".editor-panel")?.getBoundingClientRect();
    const x = panel === undefined ? shown.left
      : Math.max(panel.left + PANEL_EDGE, Math.min(shown.left, panel.right - PANEL_EDGE - CARD_WIDTH));
    // The card has the height of its content before the place limits it.
    box.style.height = "";
    // With less room than the card with two rows of Skills on the two sides, the card stays over the selection.
    const list = box.querySelector<HTMLElement>(".selection-card-skill-list");
    const minHeight = box.offsetHeight - (list === null ? 0 : Math.max(0, list.offsetHeight - SKILL_ROWS_KEPT));
    placeInWindow(box, { x, y: shown.bottom + CARD_GAP, flip: shown.top - CARD_GAP, width: CARD_WIDTH, edge: "left",
      side: "below", minHeight });
  });

  if (shown === undefined) return null;
  const references = shown.entries.map((entry) => entry.reference);
  const canSend = port?.canSend === true && draftCanHold(draft, references) && text.trim().length > 0;
  const send = () => {
    if (!canSend || port === undefined) return;
    if (!port.send(text, shown.entries, tracked)) return;
    dismissed.current = `${shown.from}:${shown.to}`;
    latest.current = { ...latest.current, text: "" };
    close();
    editor.view.focus();
  };
  // The present edit reads the selection of the page, so the editor takes the focus first.
  const retype = (kind: "paragraph" | "heading") => {
    if (shown.kind === kind) return;
    editor.view.focus();
    retypeCurrentBlock(editor.view);
  };
  const setFirstLine = (firstLine: FirstLine) => {
    if (shown.kind !== "paragraph" || shown.firstLine === firstLine) return;
    editor.view.focus();
    setCurrentFirstLine(editor.view, firstLine);
  };
  const toChat = (andThen?: () => void) => {
    dismissed.current = `${shown.from}:${shown.to}`;
    addDraftReferences(source.scope, shown.entries, tracked);
    if (andThen === undefined) port?.reveal();
    else andThen();
    close();
  };
  const leave = (event: FocusEvent<HTMLDivElement>) => {
    if (inCard(event.relatedTarget) || !document.hasFocus()) return;
    if (latest.current.shown?.inView === false) return;
    markSelection(editor, undefined);
    if (event.relatedTarget !== editor.view.dom) close();
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    // Shift+Tab from the first control goes back to the selection, before the controls of a candidate.
    if (event.key === "Tab" && event.shiftKey && event.target === card.current?.querySelector("button, input")) {
      event.preventDefault();
      editor.view.focus();
      return;
    }
    if (event.key !== "Escape" || composing(event)) return;
    event.preventDefault();
    dismissed.current = `${shown.from}:${shown.to}`;
    close();
    editor.view.focus();
  };

  return <div ref={card} className="menu selection-card" role="dialog" aria-label="选中文字" data-selection-card=""
    hidden={!shown.inView} onKeyDown={keys} onBlur={leave}
    onFocus={() => markSelection(editor, shown)}
    // A press on the card keeps the focus and the selection in the editor. Only the field takes the focus.
    onMouseDown={(event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}>
    <div className="menu-group selection-card-kinds">
      {shown.kind === undefined ? null : <>
        <SymbolButton name="正文" aria-pressed={shown.kind === "paragraph"} data-selection-kind="paragraph"
          onClick={() => retype("paragraph")}><BodyTextSymbol /></SymbolButton>
        <SymbolButton name="小标题" aria-pressed={shown.kind === "heading"} data-selection-kind="heading"
          onClick={() => retype("heading")}><HeadingSymbol /></SymbolButton>
        <span className="selection-card-divider" aria-hidden="true" />
        <SymbolButton name="首行空两格" aria-pressed={shown.firstLine === "indented"} disabled={shown.kind !== "paragraph"}
          data-selection-first-line="indented" onClick={() => setFirstLine("indented")}><IndentedSymbol /></SymbolButton>
        <SymbolButton name="顶格" aria-pressed={shown.firstLine === "flush"} disabled={shown.kind !== "paragraph"}
          data-selection-first-line="flush" onClick={() => setFirstLine("flush")}><FlushSymbol /></SymbolButton>
      </>}
      <span className="selection-card-count" data-selection-count="">{shown.count} 字</span>
    </div>
    {!draftCanAdd(draft, references) ? null : <div className="menu-group">
      <button type="button" className="menu-row" data-add-selection-reference="" onClick={() => toChat()}>
        <ConversationSymbol /><span className="menu-label">添加到对话</span>
      </button>
    </div>}
    {port === undefined || port.skills.length === 0 || !draftCanHold(draft, references) ? null
      : <div className="menu-group selection-card-skills" role="group" aria-labelledby="selection-card-skills">
      <div className="menu-heading" id="selection-card-skills">技能</div>
      <div className="selection-card-skill-list soft-edge">
        {port.skills.map((skill) => <button key={skill.reference.name} type="button" className="menu-row"
          data-selection-skill={skill.reference.name}
          onClick={() => toChat(() => port.addSkill(skill.reference))}>
          <SkillSymbol /><span className="menu-label">{shownSkillName(skill.reference.name, port.skills)}</span>
        </button>)}
      </div>
    </div>}
    {port === undefined ? null : <div className="menu-group">
      <div className="selection-card-field">
        <input name="selection-card-message" aria-label="让助手怎么改这段" placeholder="让助手怎么改这段…"
          maxLength={4000} value={text} onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            // Enter with no send keeps the text and does nothing, as the composer does.
            if (event.key !== "Enter" || composing(event)) return;
            event.preventDefault();
            send();
          }} />
        {canSend ? <SymbolButton className="send-button" name="发送" data-selection-card-send=""
          onClick={send}><SendSymbol /></SymbolButton> : null}
      </div>
    </div>}
  </div>;
}

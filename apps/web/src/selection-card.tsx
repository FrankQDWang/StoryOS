import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import type { Editor } from "@tiptap/core";
import { chapterCharacterCount } from "./chapter-character-count.ts";
import { keepCardText, useComposerPort } from "./composer-port.ts";
import { canRetypeBlock, retypeCurrentBlock } from "./manuscript-tiptap-adapter.ts";
import { placeInWindow } from "./menu.tsx";
import { composing } from "./skill-picker.tsx";
import { selectedEntries, useReferenceCopy, type EditorReferenceSource } from "./selection-reference-control.tsx";
import {
  addDraftReferences, addFittingReferences, draftCanAdd, draftCanHold, useReferenceDraft, type DraftReference,
} from "./selection-reference-draft.ts";
import { shownSkillName } from "./skill-selection.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { BodyTextSymbol, ConversationSymbol, HeadingSymbol, SendSymbol, SkillSymbol } from "./ui-symbols.tsx";
import "./selection-card.css";

const CARD_WIDTH = 272;
/** The space between the selected lines and the card. */
const CARD_GAP = 8;
/** The space between the card and the side edges of the manuscript panel. */
const PANEL_EDGE = 24;
const HIGHLIGHT = "selection-card";

/** The selection that a card shows, with the place of its first and last line. */
type Shown = {
  from: number;
  to: number;
  entries: Omit<DraftReference, "key">[];
  /** The kind of the one Block of the selection when the author may change it, else `undefined`. */
  kind: "paragraph" | "heading" | undefined;
  count: number;
  top: number;
  bottom: number;
  left: number;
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
    && editor.isEditable && canRetypeBlock(editor.state.doc, block.attrs.id as string) ? block.type.name : undefined;
  const start = editor.view.coordsAtPos(from, 1);
  const end = editor.view.coordsAtPos(to, -1);
  return { from, to, entries, kind, count: chapterCharacterCount([editor.state.doc.textBetween(from, to, "\n")]),
    top: start.top, bottom: end.bottom, left: end.left };
}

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

/**
 * The card of selected text (docs/design/ui-standards.md, "Manuscript"). It shows at the end of a press and after a
 * keyboard selection, and it takes no focus. Tab from the selection goes into it. Its send and its Skills go by the
 * composer (`ComposerPort`). When it closes with text in its field, the text and its references go into the composer.
 */
export function SelectionCard({ editor, source, tracked }: {
  editor: Editor;
  source: EditorReferenceSource;
  tracked: Set<string>;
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
  // The selection whose card the author closed with Esc or sent. It shows no card again.
  const dismissed = useRef<string>(undefined);

  /** Closes the card. Text in its field goes into the composer with its references, so no text is lost. */
  const close = () => {
    const { text: kept, shown: was, source: at } = latest.current;
    if (was !== undefined && kept.trim().length > 0) {
      addFittingReferences(at.scope, was.entries, tracked);
      keepCardText(at.scope, kept);
    }
    latest.current = { ...latest.current, text: "", shown: undefined };
    setText("");
    setShown(undefined);
    markSelection(editor, undefined);
  };
  const inCard = (target: EventTarget | null) => target instanceof Node && card.current?.contains(target) === true;

  useEffect(() => {
    const update = () => {
      if (pressed.current) return;
      const next = readSelection(editor, source);
      const focused = editor.isFocused || inCard(document.activeElement);
      if (next === undefined || !focused || dismissed.current === `${next.from}:${next.to}`) {
        if (next === undefined || dismissed.current !== `${next.from}:${next.to}`) dismissed.current = undefined;
        if (latest.current.shown !== undefined) close();
        return;
      }
      dismissed.current = undefined;
      const was = latest.current.shown;
      // A new selection of the author ends the card of the earlier one. A change of the document moves the same card.
      if (was !== undefined && editor.isFocused && (was.from !== next.from || was.to !== next.to)) close();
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
      update();
    };
    const blur = ({ event }: { event: globalThis.FocusEvent }) => {
      // A focus that goes into the card, or a window that loses its focus, keeps the card.
      if (inCard(event.relatedTarget) || !document.hasFocus()) return;
      close();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || latest.current.shown === undefined) return;
      dismissed.current = `${latest.current.shown.from}:${latest.current.shown.to}`;
      close();
    };
    editor.on("selectionUpdate", update);
    editor.on("update", update);
    editor.on("focus", update);
    editor.on("blur", blur);
    const dom = editor.view.dom;
    dom.addEventListener("pointerdown", press);
    dom.addEventListener("keydown", escape);
    addEventListener("pointerup", release, true);
    addEventListener("pointercancel", release, true);
    addEventListener("scroll", update, true);
    // A new width of the editor wraps the selected lines again.
    const resize = new ResizeObserver(update);
    resize.observe(dom);
    // A new tree or Revision can give a label to the selection that is already there.
    update();
    return () => {
      resize.disconnect();
      editor.off("selectionUpdate", update);
      editor.off("update", update);
      editor.off("focus", update);
      editor.off("blur", blur);
      dom.removeEventListener("pointerdown", press);
      dom.removeEventListener("keydown", escape);
      removeEventListener("pointerup", release, true);
      removeEventListener("pointercancel", release, true);
      removeEventListener("scroll", update, true);
    };
  }, [editor, source.chapterId, source.revisionId, source.saved, source.tree]);
  // A Chapter switch, a Project switch, or another end of the editor ends the card too.
  useEffect(() => () => close(), [editor]);

  useLayoutEffect(() => {
    const box = card.current;
    if (box === null || shown === undefined) return;
    const panel = editor.view.dom.closest(".editor-panel")?.getBoundingClientRect();
    const x = panel === undefined ? shown.left
      : Math.max(panel.left + PANEL_EDGE, Math.min(shown.left, panel.right - PANEL_EDGE - CARD_WIDTH));
    // The card has the height of its content before the place limits it.
    box.style.height = "";
    placeInWindow(box, { x, y: shown.bottom + CARD_GAP, flip: shown.top - CARD_GAP, width: CARD_WIDTH, edge: "left",
      side: "below" });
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
  const toChat = (andThen?: () => void) => {
    addDraftReferences(source.scope, shown.entries, tracked);
    if (andThen === undefined) port?.reveal();
    else andThen();
    close();
  };
  const leave = (event: FocusEvent<HTMLDivElement>) => {
    if (inCard(event.relatedTarget) || !document.hasFocus()) return;
    markSelection(editor, undefined);
    if (event.relatedTarget !== editor.view.dom) close();
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    dismissed.current = `${shown.from}:${shown.to}`;
    close();
    editor.view.focus();
  };

  return <div ref={card} className="menu selection-card" role="dialog" aria-label="选中文字" data-selection-card=""
    onKeyDown={keys} onBlur={leave} onFocus={() => markSelection(editor, shown)}
    // A press on the card keeps the focus and the selection in the editor. Only the field takes the focus.
    onMouseDown={(event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}>
    <div className="menu-group selection-card-kinds">
      {shown.kind === undefined ? null : <>
        <SymbolButton name="正文" aria-pressed={shown.kind === "paragraph"} data-selection-kind="paragraph"
          onClick={() => retype("paragraph")}><BodyTextSymbol /></SymbolButton>
        <SymbolButton name="小标题" aria-pressed={shown.kind === "heading"} data-selection-kind="heading"
          onClick={() => retype("heading")}><HeadingSymbol /></SymbolButton>
      </>}
      <span className="selection-card-count" data-selection-count="">{shown.count} 字</span>
    </div>
    {!draftCanAdd(draft, references) ? null : <div className="menu-group">
      <button type="button" className="menu-row" data-add-selection-reference="" onClick={() => toChat()}>
        <ConversationSymbol /><span className="menu-label">添加到对话</span>
      </button>
    </div>}
    {port === undefined || port.skills.length === 0 ? null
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

import {
  useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, type FocusEventHandler, type KeyboardEvent,
  type ReactNode, type Ref,
} from "react";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";

import { keepCardText, useComposerPort } from "./composer-port.ts";
import { composing } from "./composing.ts";
import type { KeptCard } from "./kept-caret.ts";
import { blockEdit, shownFirstLine, type BlockEditKind } from "./manuscript-tiptap-adapter.ts";
import { placeInWindow } from "./menu.tsx";
import type { EditorReferenceSource } from "./selection-reference-control.tsx";
import {
  addDraftReferences, addFittingReferences, draftCanAdd, draftCanHold, useReferenceDraft, type DraftReference,
} from "./selection-reference-draft.ts";
import { shownSkillName } from "./skill-selection.ts";
import { SymbolButton } from "./symbol-button.tsx";
import {
  BodyTextSymbol, ConversationSymbol, DeleteSymbol, FlushSymbol, HeadingSymbol, IndentedSymbol, MoveDownSymbol,
  MoveUpSymbol, SendSymbol, SkillSymbol,
} from "./ui-symbols.tsx";
import "./text-card.css";

export const CARD_WIDTH = 272;
/** The rows of the list of Skills that the card keeps when the window has little room. */
const SKILL_ROWS_KEPT = 60;
/** The controls that take the focus. */
const CONTROLS = "button:not(:disabled), input";

/** A top-level Block of the Chapter: its node and its position. A candidate is none. */
export type Block = { node: ProseMirrorNode; position: number };

export function blockAt(doc: ProseMirrorNode, match: (node: ProseMirrorNode, position: number) => boolean): Block | undefined {
  let found: Block | undefined;
  doc.forEach((node, position) => {
    if (found === undefined && node.type.name !== "blockProposal" && match(node, position)) found = { node, position };
  });
  return found;
}

export const blockOfId = (doc: ProseMirrorNode, id: string) => blockAt(doc, (node) => node.attrs.id === id);

/** The text that a card is for: the selected text, or the whole text of a Block. */
export type CardTarget = {
  /** The references of the text for the next message. A Block with no text has none. */
  entries: Omit<DraftReference, "key">[];
  count: number;
  /** The one Block whose kind, first line, and place the card changes, or `undefined` when the text has none. */
  blockId: string | undefined;
  /** The left edge of the card, its top edge, and its bottom edge above the text when it has no room below. */
  place: { x: number; y: number; flip: number };
  /** False while the text is not in the view of the manuscript: the card does not show, and its text stays. */
  inView: boolean;
};

/** What the owner of an open card asks of it. */
export interface TextCardControls {
  contains(target: EventTarget | null): boolean;
  /** The typed text, and the selection in the field when that has the focus. */
  typed(): Pick<KeptCard, "text" | "field">;
  /** Gives the typed text away, so the end of the card keeps none. */
  take(): void;
}

/** A caret at the start of the Block at `position`, or undefined when the selection is already in it. */
function caretIn(state: EditorState, position: number): TextSelection | undefined {
  const { $from, $to } = state.selection;
  return $from.depth > 0 && $from.before(1) === position && $to.depth > 0 && $to.before(1) === position ? undefined
    : TextSelection.create(state.doc, position + 1);
}

/** The edit `kind` of the Block `id` as it is now, or undefined when it has no effect or names a Block with an open candidate. */
function editOf(editor: Editor, id: string, kind: BlockEditKind) {
  const { state } = editor;
  const block = blockOfId(state.doc, id);
  const edit = block === undefined || !editor.isEditable ? undefined
    : blockEdit(state, kind, block.position, caretIn(state, block.position));
  return edit === undefined || edit.refused.length > 0 ? undefined : edit;
}

/**
 * The controls of one Block: its kind and first line beside `count`, then 上移, 下移, and 删除段落. Each press is
 * `blockEdit`, the rule of the keys, so it is the same Author Edit with the same Undo step. A control whose edit has no
 * effect, or names a Block with an open candidate, is disabled and stays.
 */
function BlockControls({ editor, block: { node }, count, giveText, onClose }: {
  editor: Editor; block: Block; count: ReactNode; giveText: () => void; onClose: () => void }) {
  const id = node.attrs.id as string;
  const can = (kind: BlockEditKind) => editOf(editor, id, kind) !== undefined;
  const run = (kind: BlockEditKind) => {
    const edit = editOf(editor, id, kind);
    if (edit !== undefined) editor.view.dispatch(edit.transaction);
  };
  const heading = node.type.name === "heading";
  const firstLine = heading ? undefined : shownFirstLine(editor.state, node);
  const retypes = can("retype");
  const setsFirstLine = !heading && can(firstLine === "indented" ? "flush" : "indented");
  /** One value of a choice. The press of the present value does nothing. */
  const choice = (name: string, value: string, pressed: boolean, enabled: boolean, kind: BlockEditKind, symbol: ReactNode) =>
    <SymbolButton name={name} aria-pressed={pressed} disabled={!enabled} data-paragraph-action={value}
      onClick={() => { if (!pressed) run(kind); }}>{symbol}</SymbolButton>;
  const act = (name: string, kind: BlockEditKind, symbol: ReactNode) =>
    <button type="button" className="menu-row" data-paragraph-action={kind} disabled={!can(kind)} onClick={() => {
      // The reference of the text follows only an edit that comes after it.
      giveText();
      run(kind);
      onClose();
      editor.view.focus();
    }}>{symbol}<span className="menu-label">{name}</span></button>;
  return <>
    <div className="menu-group text-card-kinds">
      {choice("正文", "paragraph", !heading, retypes, "retype", <BodyTextSymbol />)}
      {choice("小标题", "heading", heading, retypes, "retype", <HeadingSymbol />)}
      <span className="text-card-divider" aria-hidden="true" />
      {choice("首行空两格", "indented", firstLine === "indented", setsFirstLine, "indented", <IndentedSymbol />)}
      {choice("顶格", "flush", firstLine === "flush", setsFirstLine, "flush", <FlushSymbol />)}
      {count}
    </div>
    <div className="menu-group text-card-acts">
      {act("上移", "up", <MoveUpSymbol />)}
      {act("下移", "down", <MoveDownSymbol />)}
      {act("删除段落", "delete", <DeleteSymbol />)}
    </div>
  </>;
}

/**
 * The card of a text of the manuscript (docs/design/ui-standards.md, "Manuscript"), for selected text and for one Block.
 * Its owner opens it, places it, and ends it: `onClose` asks for the end. It takes no focus at its open, but with
 * `focused` its first control has it. Tab from the editor goes into it, and Shift+Tab from its first control and Esc go
 * back. Its send and its Skills go by the composer (`ComposerPort`). At its end, a text in its field goes into the
 * composer with the references of the target, so no text is lost.
 */
export function TextCard({ editor, source, tracked, target, label, focused = false, given, onClose, controls, ...box }: {
  editor: Editor;
  source: EditorReferenceSource | undefined;
  tracked: Set<string>;
  target: CardTarget;
  label: string;
  focused?: boolean;
  /** The text and the field of the card of the earlier editor part. */
  given?: Pick<KeptCard, "text" | "field"> | undefined;
  onClose: () => void;
  controls: Ref<TextCardControls>;
  onFocus?: () => void;
  onBlur?: FocusEventHandler;
} & Record<`data-${string}`, string>) {
  const { entries, blockId, inView, place } = target;
  const draft = useReferenceDraft(source?.scope);
  const port = useComposerPort(source?.scope);
  const [text, setText] = useState(given?.text ?? "");
  const card = useRef<HTMLDivElement>(null);
  const latest = useRef({ text, entries, source, inView, onClose });
  latest.current = { ...latest.current, entries, source, inView, onClose };
  const type = (typed: string) => {
    latest.current.text = typed;
    setText(typed);
  };
  const field = () => card.current?.querySelector("input") ?? null;

  useImperativeHandle(controls, () => ({
    contains: (at) => at instanceof Node && card.current?.contains(at) === true,
    typed: () => {
      const input = field();
      return { text: latest.current.text, field: input !== null && input === document.activeElement
        ? [input.selectionStart, input.selectionEnd] : undefined };
    },
    take: () => { latest.current.text = ""; },
  }), []);
  useLayoutEffect(() => {
    if (focused) (card.current?.querySelector<HTMLElement>(CONTROLS) ?? card.current)?.focus();
    if (given?.field === undefined) return;
    field()?.focus();
    field()?.setSelectionRange(...given.field);
  }, []);
  /** Gives the text of the field with the references to the composer. */
  const giveText = () => {
    const { text: typed, entries: references, source: at } = latest.current;
    if (at === undefined || typed.trim() === "") return;
    latest.current.text = "";
    addFittingReferences(at.scope, references, tracked);
    keepCardText(at.scope, typed);
  };
  useEffect(() => giveText, []);
  // An edit, a candidate, and a new default of the Project change what the controls of the Block show and permit.
  const [, readAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const { dom } = editor.view;
    const keys = (event: globalThis.KeyboardEvent) => {
      if (event.target !== dom || !latest.current.inView) return;
      if (event.key === "Escape") latest.current.onClose();
      else if (event.key === "Tab" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
        // Tab goes into the card before the controls of a candidate in the editor, and it changes no first line.
        const first = card.current?.querySelector<HTMLElement>(CONTROLS);
        if (first == null) return;
        event.preventDefault();
        first.focus();
      }
    };
    editor.on("transaction", readAgain);
    dom.addEventListener("keydown", keys, true);
    return () => {
      editor.off("transaction", readAgain);
      dom.removeEventListener("keydown", keys, true);
    };
  }, [editor]);

  useLayoutEffect(() => {
    const element = card.current;
    if (element === null || !inView) return;
    // The card has the height of its content before the place limits it.
    element.style.height = "";
    // With less room than the card with two rows of Skills on the two sides, the card stays over the text.
    const list = element.querySelector<HTMLElement>(".text-card-skill-list");
    const minHeight = element.offsetHeight - (list === null ? 0 : Math.max(0, list.offsetHeight - SKILL_ROWS_KEPT));
    placeInWindow(element, { ...place, width: CARD_WIDTH, edge: "left", side: "below", minHeight });
  });

  const references = entries.map((entry) => entry.reference);
  const holds = draftCanHold(draft, references);
  const canSend = port?.canSend === true && holds && text.trim().length > 0;
  const send = () => {
    if (!canSend || port === undefined || !port.send(text, entries, tracked)) return;
    latest.current.text = "";
    onClose();
    editor.view.focus();
  };
  const toChat = (then: (() => void) | undefined) => {
    if (source === undefined) return;
    addDraftReferences(source.scope, entries, tracked);
    then?.();
    onClose();
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    // Shift+Tab from the first control goes back to the text, before the controls of a candidate.
    if (event.key === "Tab" && event.shiftKey && event.target === card.current?.querySelector(CONTROLS)) {
      event.preventDefault();
      editor.view.focus();
      return;
    }
    if (event.key !== "Escape" || composing(event)) return;
    event.preventDefault();
    onClose();
    editor.view.focus();
  };
  const block = blockId === undefined ? undefined : blockOfId(editor.state.doc, blockId);
  const count = <span className="text-card-count" data-selection-count="">{target.count} 字</span>;

  return <div {...box} ref={card} className="menu text-card" role="dialog" aria-label={label} tabIndex={-1} hidden={!inView}
    onKeyDown={keys}
    // A press on the card keeps the focus and the selection in the editor. Only the field takes the focus.
    onMouseDown={(event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}>
    {block === undefined ? <div className="menu-group text-card-kinds">{count}</div>
      : <BlockControls editor={editor} block={block} count={count} giveText={giveText} onClose={onClose} />}
    {entries.length === 0 ? null : <>
      <div className="menu-group">
        <button type="button" className="menu-row" data-add-selection-reference="" disabled={!draftCanAdd(draft, references)}
          onClick={() => toChat(port?.reveal)}><ConversationSymbol /><span className="menu-label">添加到对话</span></button>
      </div>
      {port === undefined || port.skills.length === 0 ? null
        : <div className="menu-group text-card-skills" role="group" aria-labelledby="text-card-skills">
        <div className="menu-heading" id="text-card-skills">技能</div>
        <div className="text-card-skill-list soft-edge">
          {port.skills.map((skill) => <button key={skill.reference.name} type="button" className="menu-row" disabled={!holds}
            data-selection-skill={skill.reference.name} onClick={() => toChat(() => port.addSkill(skill.reference))}>
            <SkillSymbol /><span className="menu-label">{shownSkillName(skill.reference.name, port.skills)}</span>
          </button>)}
        </div>
      </div>}
      {port === undefined ? null : <div className="menu-group">
        <div className="text-card-field">
          <input name="selection-card-message" aria-label="让助手怎么改这段" placeholder="让助手怎么改这段…"
            maxLength={4000} value={text} onChange={(event) => type(event.currentTarget.value)}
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
    </>}
  </div>;
}

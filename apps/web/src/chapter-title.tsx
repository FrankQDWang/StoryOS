import { type MouseEvent, type RefObject, useLayoutEffect, useRef, useState } from "react";

import { numberOnly, type ShownTitle, storedTitle } from "./chapter-number.ts";
import { useItemRename } from "./item-rename.tsx";
import { useReadOnlyTab } from "./read-only-line.tsx";
import { textPlaceAt } from "./point-text.ts";
import { sentenceOf, type TreeItemActs } from "./tree-item-acts.ts";

/** The open field of the title above the text. `taken`: the next view has it, with its letters. */
export interface OpenTitleField { chapterId: string; field: HTMLTextAreaElement; composing: boolean; taken: boolean;
  /** What waits for the end of its composition. */
  waits: (() => void)[] }
/** Resolves when no IME composition is open in the field, or the field went away. The page starts a view again only then. */
export const titleComposed = (open: OpenTitleField | undefined): Promise<void> => new Promise((resolve) => {
  if (open?.composing !== true) resolve();
  else open.waits.push(resolve);
});

export interface ChapterTitles {
  acts: TreeItemActs;
  /** Gives the focus to the text at its last caret. */
  focusText: () => void;
  /** It lives longer than each view of the Chapter: the open of an Arriving Chapter starts its view again (ADR 0168). */
  openField: RefObject<OpenTitleField | undefined>;
}

/** The character of the shown title at a click, or undefined for a click of the keyboard and for one after the title. */
function caretOf({ detail, clientX, clientY, currentTarget }: MouseEvent<HTMLElement>): number | undefined {
  const at = detail === 0 ? undefined : textPlaceAt(clientX, clientY);
  return at?.node === currentTarget.firstChild ? at?.offset : undefined;
}

/**
 * The title above the text, which a click makes a field at its place. It stays the heading of the manuscript: below the
 * field, it has the number and the typed name, and it gives the field its height. Its key is the Chapter, so a title goes
 * to its own one. With no `title`, which is unknown before the first tree read, its place is empty.
 */
export function ChapterTitle({ chapterId, title: known, acts, focusText, openField }: ChapterTitles & { chapterId: string; title: ShownTitle | undefined }) {
  const readOnly = useReadOnlyTab();
  const title = known ?? storedTitle("");
  const before = title.number === undefined ? "" : `${numberOnly(title.number)} `;
  const [given] = useState(() => {
    const open = openField.current;
    if (open?.chapterId !== chapterId) return undefined;
    open.taken = true;
    const { field } = open;
    return { typed: field.value, caret: [field.selectionStart, field.selectionEnd] as const, focused: document.activeElement === field };
  });
  const ref = useRef<HTMLTextAreaElement>(null);
  const caret = useRef(given?.focused === true ? given.caret : undefined);
  const [typed, setTyped] = useState(given?.typed);
  const rename = useItemRename({ item: "chapter", target: chapterId, title, acts, focusText,
    above: { ref, typed: given?.typed, onTyped: setTyped } });
  const { editing, failure } = rename;
  /** A title with no name shows the place for it after the number. */
  const nameless = title.name === "";
  // The name stands after the number also in the field. The width follows the font and the size of the text.
  const number = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const [field, shown] = [ref.current, number.current];
    if (field === null || shown === null) return undefined;
    const indents = () => { field.style.setProperty("--chapter-number-width", `${shown.getBoundingClientRect().width}px`); };
    indents();
    const sizes = new ResizeObserver(indents);
    sizes.observe(shown);
    return () => { sizes.disconnect(); };
  }, [editing, before]);
  const latest = useRef(rename);
  latest.current = rename;
  useLayoutEffect(() => {
    const field = ref.current;
    if (!editing || field === null) return undefined;
    setTyped(field.value);
    const open: OpenTitleField = openField.current = { chapterId, field, composing: false, taken: false, waits: [] };
    const composed = () => {
      open.composing = false;
      for (const goesOn of open.waits.splice(0)) goesOn();
    };
    field.addEventListener("compositionstart", () => { open.composing = true; });
    field.addEventListener("compositionend", composed);
    const at = caret.current ?? (failure?.focus === true ? [field.value.length, field.value.length] as const : undefined);
    caret.current = undefined;
    if (at !== undefined) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(...at);
    }
    return () => {
      if (openField.current === open) openField.current = undefined;
      // The browser can send no end of a composition of a field that goes away.
      composed();
      // The page shows another Chapter, and the author is still in the field: the title is saved as at a blur.
      if (!latest.current.editing || open.taken || document.activeElement !== field) return;
      const { value } = field;
      const { submit } = latest.current;
      queueMicrotask(() => { submit(value); });
    };
  }, [editing]);
  return <div className="chapter-title">
    <h2 data-edited={editing ? "" : undefined}>{known === undefined ? null
      : editing ? <>{before === "" ? null : <span ref={number} className="chapter-title-number">{before}</span>}{typed ?? title.name}</> : readOnly ? title.shown
      : <button type="button" aria-description="重命名" onClick={(event) => {
        if (acts.changes.refuses()) return;
        const at = caretOf(event);
        const caretAt = at === undefined ? title.name.length : Math.min(Math.max(at - before.length, 0), title.name.length);
        caret.current = [caretAt, caretAt];
        rename.begin();
      }}>{title.shown}{nameless ? <span className="chapter-name-place" aria-hidden="true"> 章节名</span> : null}</button>}</h2>
    {rename.form}
  </div>;
}

/** The sentence of a rename from the title above the text that failed. It has the place of the sentences above the manuscript. */
export function TitleFailure({ chapterId, acts }: Pick<ChapterTitles, "acts"> & { chapterId: string }) {
  const failure = acts.memory.failures.get(chapterId);
  return failure?.above !== true ? null : <p role="alert" data-rename-heading-error="">{sentenceOf(failure)}</p>;
}

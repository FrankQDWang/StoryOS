import { type ClipboardEvent, type FocusEvent, type FormEvent, type KeyboardEvent, type RefObject, useState } from "react";

import { chapterNameOf, numberOnly, type ShownTitle } from "./chapter-number.ts";
import { givesKeyToComposition } from "./composing.ts";
import { useTitleField } from "./title-field-focus.ts";
import type { TreeItem } from "./tree-acts.ts";
import { leftField } from "./tree-change.ts";
import { sendItemAct, type TreeItemActs } from "./tree-item-acts.ts";

const TITLE_LABELS: Record<TreeItem, string> = { chapter: "章标题", volume: "卷标题" };
const LINE_FEEDS = /\r\n|[\r\n]/g;

/** The field of a title above the text. It can take more than one line, and `typed` is its text from the view before. */
export interface FieldAbove { ref: RefObject<HTMLTextAreaElement | null>; typed: string | undefined; onTyped: (typed: string) => void }

/**
 * The rename of a Chapter or a Volume at its place: in its row of the tree, or `above` the text. Enter or a blur saves the
 * title, and Esc gives up, but not during an IME composition. The field of a Chapter has only its name, and a blank one
 * takes the name away. A blank title of a Volume sends nothing. After Enter and Esc, `focusText` gives the focus to the
 * text. A failed rename opens the field again with the typed title.
 */
export function useItemRename({ item, target, title, acts, focusText, above, shownAbove = false }: {
  item: TreeItem;
  target: string;
  title: ShownTitle;
  acts: TreeItemActs;
  focusText: (() => void) | undefined;
  above?: FieldAbove;
  /** The title above the text is the one of this row, so that field has its failures. */
  shownAbove?: boolean | undefined;
}) {
  const { changes, memory } = acts;
  const kept = memory.failures.get(target);
  const failure = kept?.above === true && shownAbove || above !== undefined && kept?.above !== true ? undefined : kept;
  // The open field, with the text that it starts with when that is not the name.
  const [begun, setBegun] = useState<{ typed?: string } | undefined>(above?.typed === undefined ? undefined : { typed: above.typed });
  const editing = begun !== undefined || failure?.title !== undefined;
  const focus = useTitleField(editing, focusText);
  const close = () => { memory.fail(target, undefined); setBegun(undefined); };
  const submit = (typed: string, byKey = false) => {
    const text = typed.trim();
    // A name can look like a number: 第三章 第一回 has the name 第一回.
    const same = text === title.name || chapterNameOf(text) === title.name;
    const after = item === "volume" ? text : same ? title.stored : text || numberOnly(title.number ?? 1);
    // The queue takes no act before the page has the tree, so the field keeps its letters until then.
    if (!after || changes.refuses() || changes.tree === undefined && after !== title.stored) return;
    if (byKey) focus.closesByKey();
    close();
    sendItemAct(acts, { kind: "rename", item, target, before: title.stored, after }, { title: typed, above: above !== undefined });
  };
  const name = `${item}-title`;
  const field = { name, "aria-label": TITLE_LABELS[item], maxLength: 1024,
    ...item === "volume" ? { required: true } : { placeholder: "章节名" },
    defaultValue: begun?.typed ?? failure?.title ?? title.name,
    onBlur: ({ currentTarget }: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (leftField(currentTarget)) submit(currentTarget.value);
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (givesKeyToComposition(event)) return;
      if (event.key === "Escape") { focus.closesByKey(); close(); }
      // One line in a field that shows more: Enter submits, as in the other one.
      if (above !== undefined && event.key === "Enter") {
        event.preventDefault();
        if (!event.repeat) event.currentTarget.form!.requestSubmit();
      }
    } };
  const form = !editing ? null : <form {...{ [above === undefined ? `data-rename-${item}` : "data-rename-heading"]: target }}
    onSubmit={(event) => {
      event.preventDefault();
      submit(String(new FormData(event.currentTarget).get(name) ?? ""), true);
    }}>
    {above === undefined
      ? <label>{title.number === undefined ? null : <span className="title-number">{numberOnly(title.number)}</span>}<input {...field} autoFocus={failure?.focus ?? true} onFocus={failure?.title === undefined ? focus.selectsTitle : undefined} /></label>
      : <textarea {...field} ref={above.ref} rows={1} onPaste={pastesOneLine} onInput={(event) => { above.onTyped(oneLine(event)); }} />}
  </form>;
  return { editing, form, failure, submit,
    /** Closes a field of the author, and keeps a title that a failed rename gave back. */
    leaves: () => { setBegun(undefined); },
    begin: () => { memory.fail(target, undefined); setBegun({}); } };
}

/** A paste with a line feed goes in as one line, as in a field of one line, and it is one step of the undo of the field. */
function pastesOneLine(event: ClipboardEvent<HTMLTextAreaElement>) {
  const text = event.clipboardData.getData("text/plain");
  if (text.search(LINE_FEEDS) < 0) return;
  event.preventDefault();
  document.execCommand("insertText", false, text.replace(LINE_FEEDS, " "));
}
/** The text of the field. Another input with a line feed, as a drop, becomes one line too. */
function oneLine({ currentTarget: field }: FormEvent<HTMLTextAreaElement>): string {
  if (field.value.search(LINE_FEEDS) >= 0) {
    const { selectionEnd: caret } = field;
    field.value = field.value.replace(LINE_FEEDS, " ");
    field.setSelectionRange(caret, caret);
  }
  return field.value;
}

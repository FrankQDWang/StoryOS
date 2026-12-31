import { useEffect, useRef, useState, type RefObject } from "react";

import type { MemoryEntryInspect, UpdateMemoryEntryRefusalCode }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { MemoryEntries } from "./memory-entries.ts";
import { useReadOnlyTab } from "./read-only-line.tsx";
import type { MemorySaveOutcome } from "./update-memory-entry.ts";

/** The one change of an entry that the author makes (ADR 0132). It has its own state and does not depend on the read. */
type Draft = {
  memoryEntryId: string;
  /** False when the title has no field: a later part of a character has the name of its first part. */
  named: boolean;
  /** The title, the text, and the version at the open, or of the read after `entry_changed`. */
  base: { title: string; text: string; version: string };
  title: string;
  text: string;
  /** True from the click of 保存 to its answer. */
  saving: boolean;
  /** The sentence of the last change that did not apply. */
  sentence?: string;
  /** A change with no known result is kept: the next 保存 sends, also with the text at the open. */
  kept?: boolean;
  /** After `entry_changed`: 保存 waits until a read from this number on gives the entry. */
  waitsRead?: number | undefined;
  /** The present entry from the read after `entry_changed`. */
  present?: { title: string; text: string } | undefined;
  /** The sentence of an entry that is not there or that is not in the section now. 保存 is disabled. */
  blocked?: string | undefined;
};

/** The sentences of a section for a change that does not apply. */
export type DraftSentences = {
  refusals: Record<UpdateMemoryEntryRefusalCode, string>;
  outcomes: Record<Exclude<MemorySaveOutcome["kind"], "applied" | "unchanged" | "refused">, string>;
};

export type EntryDraft = {
  /** The change whose save does not wait: its fields are open. */
  editing: Draft | undefined;
  /** The entry of the change, also while its save waits. */
  entryId: string | undefined;
  /** True while no fields can open: one change waits at a time, in each section. */
  locked: boolean;
  /** The entry of the open fields in the newest read. */
  listed: MemoryEntryInspect | undefined;
  unsaved: boolean;
  sentence: string | undefined;
  canSave: boolean;
  change: (values: { title?: string; text?: string }) => void;
  open: (entry: MemoryEntryInspect, named: boolean) => void;
  /** Ends the open fields, with the focus on 编辑. */
  cancel: () => void;
  /** Ends the open fields before the choice of another entry. */
  drop: () => void;
  save: () => void;
};

/**
 * The one draft of a section of the settings card (ADR 0132). 保存 shows the change at the click. A change that does
 * not apply opens the fields again with the text of the author and a sentence. `onShow` shows the entry of the draft
 * with its title: at 保存 and 取消, and when the fields open again. `lost` gives the sentence of an entry that the section
 * does not show now.
 */
export function useEntryDraft({
  memory, section, place, sentences, lost, onShow, onUnsavedChange, discards, endDraft,
}: {
  memory: MemoryEntries;
  section: string;
  place: RefObject<HTMLElement | null>;
  sentences: DraftSentences;
  lost: (entry: MemoryEntryInspect) => string | undefined;
  onShow: (memoryEntryId: string, title: string) => void;
  onUnsavedChange: (unsaved: boolean, entry?: string) => void;
  discards: number | undefined;
  endDraft: { current: (() => void) | undefined } | undefined;
}): EntryDraft {
  const { entries } = memory;
  const [draft, setDraft] = useState<Draft>();
  // 编辑 after 保存 or 取消 gets the focus.
  const [focusEdit, setFocusEdit] = useState<{ memoryEntryId: string }>();
  useEffect(() => {
    if (focusEdit === undefined) return;
    place.current?.querySelector<HTMLElement>(`[data-memory-entry-id="${focusEdit.memoryEntryId}"] [data-memory-edit]`)
      ?.focus({ preventScroll: true });
  }, [focusEdit]);
  let editing = draft?.saving === false ? draft : undefined;
  // 离开 of the question of the card drops the fields. A change that waits stays.
  const [dropped, setDropped] = useState(discards);
  if (dropped !== discards) {
    setDropped(discards);
    if (editing !== undefined) setDraft(undefined);
    editing = undefined;
  }
  // A hide of the card ends each draft whose save does not wait: the hide comes after the question of a change, so the
  // draft has nothing to keep. A change that waits stays.
  useEffect(() => {
    if (endDraft === undefined) return;
    endDraft.current = () => setDraft((now) => now?.saving === false ? undefined : now);
    return () => { endDraft.current = undefined; };
  }, [endDraft]);
  // After `entry_changed`, the first read that gives a new version of the entry is the present entry.
  const listed = typeof entries === "object" ? entries.find((entry) => entry.memory_entry_id === editing?.memoryEntryId)
    : undefined;
  const own = listed !== undefined && lost(listed) === undefined ? listed : undefined;
  if (editing?.waitsRead !== undefined && memory.shownRead >= editing.waitsRead && listed !== undefined) {
    // The title of an entry that is in another section now is not a name of this section, so the base stays.
    setDraft({ ...editing, waitsRead: undefined, title: editing.named || own === undefined ? editing.title : own.title,
      base: own === undefined ? editing.base : { title: own.title, text: own.text, version: own.version },
      present: { title: listed.title, text: listed.text } });
  }
  // A read with no such entry, or with the entry in another section, disables 保存; the fields stay.
  const blocked = editing === undefined ? undefined : editing.blocked ?? (typeof entries !== "object" ? undefined
    : listed === undefined ? sentences.outcomes.deleted : lost(listed));
  const unsaved = editing !== undefined && (editing.title !== editing.base.title || editing.text !== editing.base.text);
  useEffect(() => { onUnsavedChange(unsaved, editing?.memoryEntryId); }, [unsaved, editing?.memoryEntryId]);
  const readOnly = useReadOnlyTab();
  const canSave = editing !== undefined && !readOnly && memory.savingId === undefined && blocked === undefined
    && editing.waitsRead === undefined && editing.title.trim() !== "" && editing.text.trim() !== "";
  const cancel = () => {
    if (editing === undefined) return;
    setDraft(undefined);
    setFocusEdit({ memoryEntryId: editing.memoryEntryId });
    onShow(editing.memoryEntryId, own?.title ?? editing.base.title);
  };
  const save = () => {
    if (editing === undefined || !canSave) return;
    const change = editing;
    // A value that the author did not change goes as it is, so that a new name does not make the text a new one.
    const settled = (now: string, base: string) => now.trim() === base.trim() ? base : now.trim();
    const title = settled(change.title, change.base.title);
    const text = settled(change.text, change.base.text);
    if (change.kept !== true && title === change.base.title && text === change.base.text) {
      cancel();
      return;
    }
    if (memory.nameInUse(change.memoryEntryId, title)) {
      setDraft({ ...change, sentence: sentences.refusals.memory_entry_exists });
      return;
    }
    setDraft({ ...change, saving: true });
    setFocusEdit({ memoryEntryId: change.memoryEntryId });
    onShow(change.memoryEntryId, title);
    const unknown = { outcome: { kind: "unknown" as const }, kept: false, readAfter: 0 };
    void memory.saveEntry(section, change.memoryEntryId, { title, text, version: change.base.version,
      earlier: change.base.title }, new Date().toISOString()).catch(() => unknown).then(({ outcome, kept, readAfter }) => {
      if (outcome.kind === "applied" || outcome.kind === "unchanged") {
        setDraft(undefined);
        return;
      }
      const sentence = outcome.kind === "refused" ? sentences.refusals[outcome.code] : sentences.outcomes[outcome.kind];
      onShow(change.memoryEntryId, change.base.title);
      setDraft({ ...change, saving: false, sentence, kept: outcome.kind === "unknown" && kept,
        waitsRead: outcome.kind === "changed" ? readAfter : undefined, present: undefined,
        blocked: outcome.kind === "deleted" ? sentence : undefined });
    });
  };
  return {
    editing, entryId: draft?.memoryEntryId, locked: draft !== undefined || memory.savingId !== undefined,
    listed, unsaved, sentence: blocked ?? editing?.sentence, canSave, cancel, save,
    change: (values) => { if (editing !== undefined) setDraft({ ...editing, ...values }); },
    open: (entry, named) => setDraft({ memoryEntryId: entry.memory_entry_id, named,
      base: { title: entry.title, text: entry.text, version: entry.version }, title: entry.title, text: entry.text, saving: false }),
    drop: () => { if (editing !== undefined) setDraft(undefined); },
  };
}

/** 编辑 of an entry. With `named` false, the title has no field. */
export function EntryEditButton({ entry, draft, named = true }: {
  entry: MemoryEntryInspect;
  draft: EntryDraft;
  named?: boolean;
}) {
  const disabled = useReadOnlyTab() || draft.locked;
  return (
    <button type="button" data-memory-edit="" {...disabled ? { "aria-disabled": true } : {}}
      onClick={() => { if (!disabled) draft.open(entry, named); }}>编辑</button>
  );
}

/**
 * The fields of the draft in place, 取消, and 保存, with the focus at the end of the text. After `entry_changed`, the
 * present entry shows below the fields.
 */
export function EntryEdit({ draft, labels, cardFocus }: {
  draft: EntryDraft & { editing: Draft };
  labels: { title: string; text: string };
  cardFocus: boolean;
}) {
  const { editing, sentence } = draft;
  const readOnly = useReadOnlyTab();
  const text = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const field = text.current;
    if (field === null) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);
  return (
    <form className="memory-edit" data-memory-edit-form="" onSubmit={(event) => {
      event.preventDefault();
      draft.save();
    }}>
      {!editing.named ? null : (
        <label>{labels.title}<input type="text" value={editing.title} readOnly={readOnly} data-memory-edit-title=""
          onChange={(event) => draft.change({ title: event.currentTarget.value })} /></label>
      )}
      <label>{labels.text}<textarea ref={text} value={editing.text} readOnly={readOnly} data-memory-edit-text=""
        {...cardFocus ? { "data-card-focus": "" } : {}}
        onChange={(event) => draft.change({ text: event.currentTarget.value })} /></label>
      {sentence === undefined ? null : <p role="alert" data-memory-edit-notice="">{sentence}</p>}
      <div className="memory-edit-actions">
        <button type="button" className="card-cancel" data-memory-edit-cancel="" onClick={draft.cancel}>取消</button>
        <button type="submit" data-memory-save="" disabled={!draft.canSave}>保存</button>
      </div>
      {editing.present === undefined ? null : (
        <div className="memory-edit-current" data-memory-edit-current="">
          <h4>{editing.present.title}</h4>
          <p className="memory-entry-text">{editing.present.text}</p>
        </div>
      )}
    </form>
  );
}

/** Narrows `draft` to a draft with open fields. */
export const fieldsOpen = (draft: EntryDraft): draft is EntryDraft & { editing: Draft } => draft.editing !== undefined;

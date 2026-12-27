import { useEffect, useRef, useState } from "react";

import type { MemoryEntryInspect, MemoryEntrySourceInspect, MemoryEntryTypeInspect, UpdateMemoryEntryRefusalCode }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { showLandingMarkOn } from "./landing-mark.ts";
import type { DeleteStep, MemoryEntries } from "./memory-entries.ts";
import type { Landing, SettingsSectionProps } from "./project-settings.tsx";
import { relativeTime } from "./relative-time.ts";
import { UNKNOWN_SAVE_SENTENCE } from "./save-sentences.ts";
import { useHoverName } from "./symbol-button.tsx";
import type { MemorySaveOutcome } from "./update-memory-entry.ts";
import { useReadOnlyTab } from "./read-only-line.tsx";

// The author approved the group names, the origin lines, and the two sentences on 2026-11-16.
export const GROUP_NAMES: Record<MemoryEntryTypeInspect, string> = {
  writing_preference: "写作偏好",
  foreshadowing: "伏笔",
  character: "人物",
  relationship: "关系",
  major_event: "重大事件",
  other: "其他",
};
const ORIGIN_LINES = { author_request: "你让助手记住的", author_edit: "你改过的", conversation: "来自对话" } as const;
export const EMPTY_SENTENCE = "助手还没有记住任何内容。";
// The ticket #2223 gives the sentence that tells where the entries come from: the background Memory work of each
// Conversation and Chapter, and `write_memory` in each Run of the author.
export const SOURCE_SENTENCE = "助手会在与你的对话和书稿中记下人物和事实；你也可以在对话中告诉助手要记住什么。";
const SOURCE_UNAVAILABLE = "来源已不可用";
const READ_FAILED_SENTENCE = "无法读取记忆，请稍后再试。";
// The ticket #1629 gives the three control words and the two sentences. The author approved them on 2026-11-17.
const CHANGED_SENTENCE = "这条记忆已经改变，没有删除。";
const DELETE_FAILED_SENTENCE = "无法删除这条记忆，请稍后再试。";
// The coordinator decided the words of the foot of a list after a delete on 2026-12-18 (#2371).
const DELETED_ONE = "已删除。";
const RESTORED = "已恢复。";
// The ticket #1589 gives the words and the sentence of a conflict flag. The author approved them on 2026-11-16.
const FLAG_WORDS = "可能已过时";
const FLAG_SENTENCE = "可以在对话中告诉助手哪个是对的，或删除这条记忆。";
// The sentence of a flag in 记忆, where 编辑 is (the sample of the memory page, #2371).
const FLAG_EDIT_SENTENCE = "改成对的内容，或删除这条记忆。";
// The ticket #1824 gives the sentence of a Memory with only character entries. The author approved it on 2026-11-22.
const ONLY_CHARACTERS_SENTENCE = "这里还没有人物以外的记忆。";
// The coordinator decided the sentences of a change that does not apply on 2026-12-18 (#2371).
const REFUSAL_SENTENCES: Record<UpdateMemoryEntryRefusalCode, string> = {
  memory_entry_invalid: "标题只能写一行，标题和内容都不能为空。",
  memory_entry_too_long: "标题最多 30 个字，内容最多 600 个字。",
  memory_entry_exists: "这一类里已经有同名的记忆，请换一个标题。",
  memory_index_full: "记忆已经满了，请先删掉几条再保存。",
  memory_entry_character: "这条记忆现在是人物档案，不能在这里编辑。",
};
const SAVE_SENTENCES: Record<Exclude<MemorySaveOutcome["kind"], "applied" | "unchanged" | "refused">, string> = {
  changed: "这条记忆有了新的内容（见下方），你的修改没有保存。",
  deleted: "这条记忆已经删除，你的修改没有保存。",
  unknown: UNKNOWN_SAVE_SENTENCE,
};
const FULL_TIME = new Intl.DateTimeFormat("zh-CN", { dateStyle: "long", timeStyle: "short" });

type Group = { type: MemoryEntryTypeInspect; entries: MemoryEntryInspect[] };

/** The entries in groups by type. The query gives them in Memory Index order, so a group is a run of one type. */
function groups(entries: readonly MemoryEntryInspect[]): Group[] {
  const result: Group[] = [];
  for (const entry of entries) {
    const last = result.at(-1);
    if (last?.type === entry.entry_type) last.entries.push(entry);
    else result.push({ type: entry.entry_type, entries: [entry] });
  }
  return result;
}

/**
 * The words of the foot of the list of the section `section` (ADR 0133): 已删除。 or 已删除 N 条。 while deletes of
 * the section are held, 已恢复。 after a 撤销 that took back the last one, else none.
 */
function footWords(memory: MemoryEntries, section: string): { words: string; count: number } | undefined {
  const count = memory.held.filter((item) => item.section === section).length;
  if (count === 0 && memory.restored !== section) return undefined;
  return { words: count === 0 ? RESTORED : count === 1 ? DELETED_ONE : `已删除 ${count} 条。`, count };
}

/**
 * The foot of the list, with 撤销 while deletes of the section are held. Its words are for the eye only: the
 * `FootStatus` of the section says them.
 */
export function DeleteFoot({ memory, section, onUndo }: {
  memory: MemoryEntries;
  section: string;
  onUndo: () => void;
}) {
  const foot = footWords(memory, section);
  if (foot === undefined) return null;
  return (
    <div className="memory-foot" data-memory-foot={foot.count === 0 ? "restored" : foot.count}>
      <span aria-hidden="true">{foot.words}</span>
      {foot.count === 0 ? null : <button type="button" data-memory-undo="" onClick={onUndo}>撤销</button>}
    </div>
  );
}

/**
 * The live region of the foot of a section. It stays in the page at one place while the section shows, and only its
 * words change, so that a screen reader says each change.
 */
export function FootStatus({ memory, section }: { memory: MemoryEntries; section: string }) {
  return <p role="status" className="memory-foot-status" data-memory-foot-status="">
    {footWords(memory, section)?.words}
  </p>;
}

/** A place for the focus after 删除 and 撤销. */
export type RowFocus = {
  /** The row of one entry in the list. Without it, the selected row of the list, else 撤销 when the list is empty. */
  row?: string;
  /** The row comes into view with the landing mark (the sample of the memory page). */
  mark?: boolean;
  /** False when a draft keeps the focus. */
  focus?: boolean;
};

/** The focus after 删除 and 撤销, in the list `list` of `section`, after the render of the change. */
export function useRowFocus(section: { current: HTMLElement | null }, list: string) {
  const [focus, setFocus] = useState<RowFocus & { round: number }>({ round: 0 });
  useEffect(() => {
    if (focus.round === 0) return;
    const place = section.current;
    const row = place?.querySelector<HTMLElement>(`${list} ${focus.row ?? '[aria-current="true"]'}`);
    const at = focus.row === undefined ? row ?? place?.querySelector<HTMLElement>("[data-memory-undo]") : row;
    if (focus.focus !== false) at?.focus({ preventScroll: focus.mark === true });
    if (focus.mark === true && row !== null && row !== undefined) {
      row.scrollIntoView({ block: "center" });
      showLandingMarkOn(row);
    }
  }, [focus]);
  return (place: RowFocus = {}) => setFocus((now) => ({ ...place, round: now.round + 1 }));
}

/** The sentence of a failed read and the control that reads again. */
export function ReadFailed({ memory }: { memory: MemoryEntries }) {
  return (
    <div role="alert" data-memory-read-failed="">
      <p>{READ_FAILED_SENTENCE}</p>
      <button type="button" data-memory-read-again="" onClick={memory.readAgain}>重新读取</button>
    </div>
  );
}

/**
 * The text of an entry. When the card opens at this entry with a sentence that the text has, the first place of that
 * sentence is one element, which gets the landing mark (ADR 0131).
 */
export function EntryText({ entry, landing }: { entry: MemoryEntryInspect; landing: Landing | undefined }) {
  const sentence = landing?.memoryEntryId === entry.memory_entry_id ? landing.sentence : undefined;
  const at = sentence === undefined || sentence === "" ? -1 : entry.text.indexOf(sentence);
  return <p className="memory-entry-text">{at < 0 ? entry.text : <>
    {entry.text.slice(0, at)}<span data-landing-sentence="">{sentence}</span>{entry.text.slice(at + sentence!.length)}
  </>}</p>;
}

/** The one change of an entry that the author makes (ADR 0132). It has its own state and does not depend on the read. */
type Draft = {
  memoryEntryId: string;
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
  /** The sentence of an entry that is not there or that is a character now. 保存 is disabled. */
  blocked?: string | undefined;
};

/**
 * The Memory section of the settings card (ADR 0094, ADR 0132): at the left, the titles below their type names; at the
 * right, the selected entry with 编辑 and 删除. The entries of the type character are in the section "人物" (ADR 0101).
 * 编辑 opens the one draft of the section. 保存 shows the change at the click; while it waits, 编辑 of each entry and
 * 删除 of its entry are disabled, and the author can read another entry. A change that does not apply opens the fields
 * again with the text of the author and a sentence. 删除 holds the delete, and the next entry shows (ADR 0133).
 */
export function MemorySection({ scope, memory, landing, now, onUnsavedChange, ask, discards, endDraft, cardFocus }:
  SettingsSectionProps) {
  const { entries } = memory;
  const shown = typeof entries === "object" ? entries.filter((entry) => entry.entry_type !== "character") : [];
  // The selected entry. After 删除, also the other entries, the next entries first, so that the list selects among them.
  const [chosen, setChosen] = useState<{ id: string; following?: readonly string[] }>();
  const [draft, setDraft] = useState<Draft>();
  const editing = draft?.saving === false ? draft : undefined;
  // 编辑 after 保存 or 取消, and 内容 when the fields open, get the focus.
  const column = useRef<HTMLElement>(null);
  const place = useRef<HTMLElement>(null);
  const focusRow = useRowFocus(place, "[data-memory-list]");
  const [focusEdit, setFocusEdit] = useState(0);
  useEffect(() => {
    if (focusEdit > 0) column.current?.querySelector<HTMLElement>("[data-memory-edit]")?.focus({ preventScroll: true });
  }, [focusEdit]);
  // A delete that ended with no effect shows its entry with its sentence, also when the author selected another entry.
  // Open fields stay.
  const [ends, setEnds] = useState(memory.failed.length);
  if (ends !== memory.failed.length) {
    setEnds(memory.failed.length);
    const ended = memory.failed.at(-1);
    if (editing === undefined && ended !== draft?.memoryEntryId
      && shown.some((entry) => entry.memory_entry_id === ended)) setChosen({ id: ended! });
  }
  // 离开 of the question of the card drops the fields. A change that waits stays.
  const [dropped, setDropped] = useState(discards);
  let fields = editing;
  if (dropped !== discards) {
    setDropped(discards);
    if (editing !== undefined) setDraft(undefined);
    fields = undefined;
  }
  // An open of the card at an entry selects it, after the read gives the entry. It drops no fields: only 离开 of the
  // question of the card does. Open fields of another entry stay, and the open selects nothing, also when they came
  // back after the press.
  const [landed, setLanded] = useState<number>();
  if (landing !== undefined && landing.round !== landed && typeof entries === "object") {
    setLanded(landing.round);
    if (shown.some((entry) => entry.memory_entry_id === landing.memoryEntryId)
      && (fields === undefined || fields.memoryEntryId === landing.memoryEntryId)) setChosen({ id: landing.memoryEntryId });
  }
  // A hide of the card ends each draft whose save does not wait: the hide comes after the question of a change, so the
  // draft has nothing to keep. A change that waits stays (ADR 0133).
  useEffect(() => {
    if (endDraft === undefined) return;
    endDraft.current = () => setDraft((now) => now?.saving === false ? undefined : now);
    return () => { endDraft.current = undefined; };
  }, [endDraft]);
  // After `entry_changed`, the first read that gives a new version of the entry is the present entry.
  const listed = typeof entries === "object" ? entries.find((entry) => entry.memory_entry_id === editing?.memoryEntryId)
    : undefined;
  if (editing?.waitsRead !== undefined && memory.shownRead >= editing.waitsRead && listed !== undefined) {
    setDraft({ ...editing, waitsRead: undefined,
      base: { title: listed.title, text: listed.text, version: listed.version },
      present: { title: listed.title, text: listed.text } });
  }
  // A read with no such entry, or with the entry as a character, disables 保存; the fields stay.
  const blocked = editing === undefined ? undefined : editing.blocked ?? (typeof entries !== "object" ? undefined
    : listed === undefined ? SAVE_SENTENCES.deleted
      : listed.entry_type === "character" ? REFUSAL_SENTENCES.memory_entry_character : undefined);
  const unsaved = editing !== undefined && (editing.title !== editing.base.title || editing.text !== editing.base.text);
  useEffect(() => { onUnsavedChange(unsaved, editing?.memoryEntryId); }, [unsaved, editing?.memoryEntryId]);
  const ids = shown.map((entry) => entry.memory_entry_id);
  const wanted = [chosen?.id, ...chosen?.following ?? []].find((id) => ids.includes(id!));
  const selected = shown.find((entry) => entry.memory_entry_id === wanted) ?? shown[0];
  const current = editing?.memoryEntryId ?? selected?.memory_entry_id;
  const choose = (entry: MemoryEntryInspect) => {
    if (entry.memory_entry_id === current) return;
    const go = () => {
      if (editing !== undefined) setDraft(undefined);
      setChosen({ id: entry.memory_entry_id });
    };
    if (unsaved) ask?.(go); else go();
  };
  const open = (entry: MemoryEntryInspect) => {
    setChosen({ id: entry.memory_entry_id });
    setDraft({ memoryEntryId: entry.memory_entry_id, base: { title: entry.title, text: entry.text,
      version: entry.version }, title: entry.title, text: entry.text, saving: false });
  };
  const close = () => {
    setDraft(undefined);
    setFocusEdit((count) => count + 1);
  };
  const save = (change: Draft) => {
    const title = change.title.trim();
    const text = change.text.trim();
    if (change.kept !== true && title === change.base.title && text === change.base.text) {
      close();
      return;
    }
    setDraft({ ...change, saving: true });
    setFocusEdit((count) => count + 1);
    const unknown = { outcome: { kind: "unknown" as const }, kept: false, readAfter: 0 };
    void memory.saveEntry(change.memoryEntryId, { title, text, version: change.base.version },
      new Date().toISOString()).catch(() => unknown).then(({ outcome, kept, readAfter }) => {
      if (outcome.kind === "applied" || outcome.kind === "unchanged") {
        setDraft(undefined);
        return;
      }
      const sentence = outcome.kind === "refused" ? REFUSAL_SENTENCES[outcome.code] : SAVE_SENTENCES[outcome.kind];
      const gone = outcome.kind === "deleted"
        || (outcome.kind === "refused" && outcome.code === "memory_entry_character");
      setChosen({ id: change.memoryEntryId });
      setDraft({ ...change, saving: false, sentence, kept: outcome.kind === "unknown" && kept,
        waitsRead: outcome.kind === "changed" ? readAfter : undefined, present: undefined,
        blocked: gone ? sentence : undefined });
    });
  };
  const remove = (entry: MemoryEntryInspect) => {
    const at = ids.indexOf(entry.memory_entry_id);
    setChosen({ id: entry.memory_entry_id, following: [...ids.slice(at + 1), ...ids.slice(0, at).reverse()] });
    memory.hold(entry, "memory");
    focusRow();
  };
  // With a draft open, the entry comes back with the landing mark, and the selection stays with the draft. The focus
  // goes to 内容: a press of the mouse put it on 撤销, which goes after the last held delete.
  const undo = () => {
    const entry = memory.undo("memory");
    if (entry === undefined) return;
    if (editing === undefined) setChosen({ id: entry.memory_entry_id });
    else column.current?.querySelector<HTMLElement>("[data-memory-edit-text]")?.focus({ preventScroll: true });
    focusRow({ row: `[data-memory-item="${entry.entry_number}"]`, mark: true, focus: editing === undefined });
  };
  const readOnly = useReadOnlyTab();
  const foot = <DeleteFoot memory={memory} section="memory" onUndo={undo} />;
  const columns = editing !== undefined || selected !== undefined;
  return (
    <section className="settings-section memory-section" aria-labelledby="memory-heading" data-memory-section=""
      ref={place}>
      <h2 id="memory-heading">记忆</h2>
      <p className="settings-hint" data-memory-source="">{SOURCE_SENTENCE}</p>
      <FootStatus memory={memory} section="memory" />
      {entries === "failed" ? <ReadFailed memory={memory} /> : null}
      {/* The fields of a change stay while a read is open or failed. */}
      {/* The foot stays while a read is open or failed. */}
      {!columns ? <>
        {typeof entries !== "object" ? null
          : <p data-memory-empty="">{entries.length === 0 ? EMPTY_SENTENCE : ONLY_CHARACTERS_SENTENCE}</p>}
        {foot}
      </> : (
        <div className="character-columns memory-columns">
          <div className="character-list memory-list">
            <ul className="soft-edge" data-memory-list="">
              {groups(shown).map((group) => [
                <li key={group.type} className="memory-list-group" data-memory-group={group.type}>
                  {GROUP_NAMES[group.type]}
                </li>,
                ...group.entries.map((entry) => (
                  <li key={entry.memory_entry_id}>
                    <button type="button" aria-current={entry.memory_entry_id === current ? "true" : undefined}
                      data-memory-item={entry.entry_number} onClick={() => choose(entry)}>{entry.title}</button>
                  </li>
                )),
              ])}
            </ul>
            {foot}
          </div>
          {/* Each entry has its own column, so that the column starts at the top for each chosen entry. */}
          <article key={current} className="character-file memory-file soft-edge" data-memory-file="" ref={column}>
            {editing !== undefined ? (
              <div className="memory-entry" data-memory-entry-id={editing.memoryEntryId}
                {...listed === undefined ? {} : { "data-memory-entry": listed.entry_number }} tabIndex={-1}>
                <EntryEdit edit={editing} sentence={blocked ?? editing.sentence} cardFocus={cardFocus === true}
                  canSave={!readOnly && blocked === undefined && editing.waitsRead === undefined} onChange={setDraft} onCancel={close}
                  onSave={() => save(editing)} />
              </div>
            ) : (
              <div className="memory-entry" data-memory-entry={selected!.entry_number}
                data-memory-entry-id={selected!.memory_entry_id} tabIndex={-1}>
                <div className="character-part-head">
                  <div>
                    <h3>{selected!.title}{selected!.flag === undefined ? null
                      : <span className="memory-tag" data-memory-flag-tag="">{FLAG_WORDS}</span>}</h3>
                    <OriginLine entry={selected!} projectId={scope.project_id} now={now} />
                  </div>
                  <div className="memory-entry-buttons">
                    <button type="button" data-memory-edit=""
                      {...draft === undefined && !readOnly ? {} : { "aria-disabled": true }}
                      onClick={() => { if (draft === undefined && !readOnly) open(selected!); }}>编辑</button>
                    <EntryDelete entry={selected!} memory={memory}
                      editing={draft?.memoryEntryId === selected!.memory_entry_id} onDelete={remove} />
                  </div>
                </div>
                <EntryText entry={selected!} landing={landing} />
                <Flag entry={selected!} projectId={scope.project_id} tagged />
              </div>
            )}
          </article>
        </div>
      )}
    </section>
  );
}

/**
 * The fields of a change in place: 标题, 内容, 取消, and 保存, with the focus in 内容. 保存 is disabled while the title
 * or the text is empty, and while `canSave` is false. After `entry_changed`, the present entry shows below the fields.
 */
function EntryEdit({ edit, sentence, cardFocus, canSave, onChange, onCancel, onSave }: {
  edit: Draft;
  cardFocus: boolean;
  sentence: string | undefined;
  canSave: boolean;
  onChange: (edit: Draft) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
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
      if (canSave) onSave();
    }}>
      <label>标题<input type="text" value={edit.title} readOnly={readOnly} data-memory-edit-title=""
        onChange={(event) => onChange({ ...edit, title: event.currentTarget.value })} /></label>
      <label>内容<textarea ref={text} value={edit.text} readOnly={readOnly} data-memory-edit-text=""
        {...cardFocus ? { "data-card-focus": "" } : {}}
        onChange={(event) => onChange({ ...edit, text: event.currentTarget.value })} /></label>
      {sentence === undefined ? null : <p role="alert" data-memory-edit-notice="">{sentence}</p>}
      <div className="memory-edit-actions">
        <button type="button" className="card-cancel" data-memory-edit-cancel="" onClick={onCancel}>取消</button>
        <button type="submit" data-memory-save=""
          disabled={!canSave || edit.title.trim() === "" || edit.text.trim() === ""}>保存</button>
      </div>
      {edit.present === undefined ? null : (
        <div className="memory-edit-current" data-memory-edit-current="">
          <h4>{edit.present.title}</h4>
          <p className="memory-entry-text">{edit.present.text}</p>
        </div>
      )}
    </form>
  );
}

/** The origin line of an entry: one item and the time of its last change, with the full time at hover. */
export function OriginLine({ entry, projectId, now }: { entry: MemoryEntryInspect; projectId: string; now: Date }) {
  const time = new Date(entry.changed_at);
  const full = useHoverName(FULL_TIME.format(time));
  return (
    <p className="memory-entry-origin">
      <Origin entry={entry} projectId={projectId} />
      <time dateTime={entry.changed_at} onPointerEnter={full.enter} onPointerLeave={full.hide}>
        {relativeTime(time, now)}
      </time>
      {full.tip}
    </p>
  );
}

/**
 * 删除 of an entry, and the sentence under it after a delete that did not apply. 删除 asks nothing: the author can take
 * it back with 撤销 (ADR 0133). It is disabled while a change of the entry waits, in each section (ADR 0123).
 */
export function EntryDelete({ entry, memory, editing = false, onDelete }: {
  entry: MemoryEntryInspect;
  memory: MemoryEntries;
  /** True while the fields of a change of the entry are open. */
  editing?: boolean;
  onDelete: (entry: MemoryEntryInspect) => void;
}) {
  const disabled = useReadOnlyTab() || editing || memory.savingId === entry.memory_entry_id;
  const step: DeleteStep | undefined = memory.steps.get(entry.memory_entry_id);
  const sentence = step === "changed" ? CHANGED_SENTENCE : step === "failed" ? DELETE_FAILED_SENTENCE : undefined;
  return (
    <div className="memory-entry-actions" data-memory-entry-actions="">
      <button type="button" data-memory-delete="" {...disabled ? { "aria-disabled": true } : {}}
        onClick={() => { if (!disabled) onDelete(entry); }}>删除</button>
      {sentence === undefined ? null : <p role="alert" data-memory-delete-notice={step}>{sentence}</p>}
    </div>
  );
}

/** The line of a Chapter source with its title, or `undefined` when the Chapter is not in the manuscript tree now. */
function chapterLine(source: MemoryEntrySourceInspect | null): string | undefined {
  return source?.kind === "chapter" && source.title !== null ? `来自章节《${source.title}》` : undefined;
}

/**
 * The origin of an entry. An available Project Conversation or Chapter is a link to its workspace address. The
 * settings card opens it with no page load, and a new tab opens the address. An unavailable source has no link.
 */
function Origin({ entry, projectId }: { entry: MemoryEntryInspect; projectId: string }) {
  // A change of the author is text with no link, also when its version keeps a source (ADR 0132).
  if (entry.origin === "author_edit") {
    return <span data-memory-entry-origin={entry.origin}>{ORIGIN_LINES[entry.origin]}</span>;
  }
  const line = entry.origin === "chapter" ? chapterLine(entry.source) : ORIGIN_LINES[entry.origin];
  return <SourceLine source={entry.source} line={line} projectId={projectId} mark="data-memory-entry-origin" />;
}

/**
 * The conflict flag of an entry below its title (ADR 0094): "可能已过时", the reason, the source of the conflict,
 * and the sentence that tells the author what to do. An entry with no flag has an empty place. No control removes a flag.
 */
export function Flag({ entry, projectId, tagged = false }: {
  entry: MemoryEntryInspect;
  projectId: string;
  /** The title has 可能已过时 as a tag and the entry has 编辑, so the note has only the reason and asks for a change. */
  tagged?: boolean;
}) {
  const { flag } = entry;
  if (flag === undefined) return <div className="memory-entry-flag" data-memory-entry-flag="" />;
  const line = flag.source.kind === "chapter" ? chapterLine(flag.source) : ORIGIN_LINES.conversation;
  return (
    <div className="memory-entry-flag" data-memory-entry-flag="flagged">
      <p>{tagged ? null : <><strong>{FLAG_WORDS}</strong> </>}<span data-memory-flag-reason="">{flag.reason}</span></p>
      <p><SourceLine source={flag.source} line={line} projectId={projectId} mark="data-memory-flag-source" /></p>
      <p>{tagged ? FLAG_EDIT_SENTENCE : FLAG_SENTENCE}</p>
    </div>
  );
}

/**
 * A source as a link to its workspace address, or as its line and the sentence of an unavailable source with no link.
 * The attribute `mark` has the kind of the source, or `unavailable`.
 */
function SourceLine({ source, line, projectId, mark }: {
  source: MemoryEntrySourceInspect | null;
  line: string | undefined;
  projectId: string;
  mark: "data-memory-entry-origin" | "data-memory-flag-source";
}) {
  if (source === null || source.availability === "unavailable") {
    return <span {...{ [mark]: "unavailable" }}>
      {line === undefined ? null : <span>{line}</span>}
      <span>{SOURCE_UNAVAILABLE}</span>
    </span>;
  }
  const address = source.kind === "conversation"
    ? `/projects/${projectId}?conversation=${source.conversation_id}`
    : `/projects/${projectId}?chapter=${source.chapter_id}`;
  return <a href={address} {...{ [mark]: source.kind }}>{line}</a>;
}

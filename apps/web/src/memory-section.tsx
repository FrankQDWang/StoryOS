import { useEffect, useRef, useState } from "react";

import type { MemoryEntryInspect, MemoryEntrySourceInspect, MemoryEntryTypeInspect, UpdateMemoryEntryRefusalCode }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { DeleteStep, MemoryEntries } from "./memory-entries.ts";
import type { Landing, SettingsSectionProps } from "./project-settings.tsx";
import { relativeTime } from "./relative-time.ts";
import { useHoverName } from "./symbol-button.tsx";
import type { MemorySaveOutcome } from "./update-memory-entry.ts";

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
  // The sentence of an unknown result of the save of the Project Instruction.
  unknown: "无法确认是否已保存，请再试一次。",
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
 * again with the text of the author and a sentence.
 */
export function MemorySection({ scope, memory, landing, now, onUnsavedChange, ask, discards }: SettingsSectionProps) {
  const { entries } = memory;
  const shown = typeof entries === "object" ? entries.filter((entry) => entry.entry_type !== "character") : [];
  // The selected entry. After "确认删除", also the other entries, the next entries first, so that the list at the end
  // of the delete selects among them.
  const [chosen, setChosen] = useState<{ id: string; following?: readonly string[] }>();
  const [draft, setDraft] = useState<Draft>();
  const editing = draft?.saving === false ? draft : undefined;
  // 编辑 after 保存 or 取消, and 内容 when the fields open, get the focus.
  const column = useRef<HTMLElement>(null);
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
  // An open of the card at an entry selects it, after the read gives the entry. A change that waits stays.
  const [landed, setLanded] = useState<number>();
  if (landing !== undefined && landing.round !== landed && typeof entries === "object") {
    setLanded(landing.round);
    if (shown.some((entry) => entry.memory_entry_id === landing.memoryEntryId)) {
      if (editing !== undefined) setDraft(undefined);
      setChosen({ id: landing.memoryEntryId });
    }
  }
  // 离开 of the question of the card drops the fields. A change that waits stays.
  const [dropped, setDropped] = useState(discards);
  if (dropped !== discards) {
    setDropped(discards);
    if (editing !== undefined) setDraft(undefined);
  }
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
  useEffect(() => { onUnsavedChange(unsaved); }, [unsaved]);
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
    // 编辑 ends an open 确认删除 of the entry: the draft and a delete of the same entry do not go together.
    if (memory.steps.get(entry.memory_entry_id) === "confirm") memory.setStep(entry.memory_entry_id, undefined);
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
  const columns = editing !== undefined || selected !== undefined;
  return (
    <section className="settings-section memory-section" aria-labelledby="memory-heading" data-memory-section="">
      <h2 id="memory-heading">记忆</h2>
      <p className="settings-hint" data-memory-source="">{SOURCE_SENTENCE}</p>
      {entries === "failed" ? <ReadFailed memory={memory} /> : null}
      {/* The fields of a change stay while a read is open or failed. */}
      {!columns ? typeof entries !== "object" ? null : (
        <p data-memory-empty="">{entries.length === 0 ? EMPTY_SENTENCE : ONLY_CHARACTERS_SENTENCE}</p>
      ) : (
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
          </div>
          {/* Each entry has its own column, so that the column starts at the top for each chosen entry. */}
          <article key={current} className="character-file memory-file soft-edge" data-memory-file="" ref={column}>
            {editing !== undefined ? (
              <div key={editing.memoryEntryId} className="memory-entry" data-memory-entry-id={editing.memoryEntryId}
                {...listed === undefined ? {} : { "data-memory-entry": listed.entry_number }} tabIndex={-1}>
                <EntryEdit edit={editing} sentence={blocked ?? editing.sentence}
                  canSave={blocked === undefined && editing.waitsRead === undefined} onChange={setDraft} onCancel={close}
                  onSave={() => save(editing)} />
              </div>
            ) : (
              <div key={selected!.memory_entry_id} className="memory-entry" data-memory-entry={selected!.entry_number}
                data-memory-entry-id={selected!.memory_entry_id} tabIndex={-1}>
                <div className="character-part-head">
                  <div>
                    <h3>{selected!.title}{selected!.flag === undefined ? null
                      : <span className="memory-tag" data-memory-flag-tag="">{FLAG_WORDS}</span>}</h3>
                    <OriginLine entry={selected!} projectId={scope.project_id} now={now} />
                  </div>
                  <div className="memory-entry-buttons">
                    <button type="button" data-memory-edit=""
                      {...draft === undefined ? {} : { "aria-disabled": true }}
                      onClick={() => { if (draft === undefined) open(selected!); }}>编辑</button>
                    <EntryDelete entry={selected!} memory={memory}
                      disabled={draft?.memoryEntryId === selected!.memory_entry_id} onConfirm={() => {
                        const at = ids.indexOf(selected!.memory_entry_id);
                        setChosen({ id: selected!.memory_entry_id,
                          following: [...ids.slice(at + 1), ...ids.slice(0, at).reverse()] });
                      }} />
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
function EntryEdit({ edit, sentence, canSave, onChange, onCancel, onSave }: {
  edit: Draft;
  sentence: string | undefined;
  canSave: boolean;
  onChange: (edit: Draft) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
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
      onSave();
    }}>
      <label>标题<input type="text" value={edit.title} data-memory-edit-title=""
        onChange={(event) => onChange({ ...edit, title: event.currentTarget.value })} /></label>
      <label>内容<textarea ref={text} value={edit.text} data-memory-edit-text=""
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

/** The delete control of an entry and the sentence under it after a delete that did not apply. */
export function EntryDelete({ entry, memory, disabled = false, onConfirm }: {
  entry: MemoryEntryInspect;
  memory: MemoryEntries;
  /** True while a change of the entry waits (ADR 0123). */
  disabled?: boolean;
  /** Runs when the author presses "确认删除", before the command is sent. */
  onConfirm?: () => void;
}) {
  const id = entry.memory_entry_id;
  return (
    <div className="memory-entry-actions" data-memory-entry-actions="">
      <DeleteControl
        step={memory.steps.get(id)}
        disabled={disabled}
        onDelete={() => memory.setStep(id, "confirm")}
        onConfirm={() => {
          onConfirm?.();
          void memory.confirmDelete(entry);
        }}
        onCancel={() => memory.setStep(id, undefined)}
      />
    </div>
  );
}

/**
 * The delete control of one entry: "删除", then "确认删除" and "取消". Only "确认删除" sends the command. After a delete
 * that did not apply, the entry shows one sentence under the control.
 */
function DeleteControl({ step, disabled, onDelete, onConfirm, onCancel }: {
  step: DeleteStep | undefined;
  disabled: boolean;
  onDelete: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const sentence = step === "changed" ? CHANGED_SENTENCE : step === "failed" ? DELETE_FAILED_SENTENCE : undefined;
  return <>
    {step === "confirm" || step === "sending" ? <>
      <button type="button" data-memory-delete-confirm="" disabled={step === "sending" || disabled} onClick={onConfirm}>
        确认删除
      </button>
      <button type="button" className="card-cancel" data-memory-delete-cancel="" disabled={step === "sending"} onClick={onCancel}>取消</button>
    </> : <button type="button" data-memory-delete="" {...disabled ? { "aria-disabled": true } : {}}
      onClick={() => { if (!disabled) onDelete(); }}>删除</button>}
    {sentence === undefined ? null : <p role="alert" data-memory-delete-notice={step}>{sentence}</p>}
  </>;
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

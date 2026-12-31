import { useRef, useState, type ReactNode, type RefObject } from "react";

import type { MemoryEntryInspect, MemoryEntryIntentInspect }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { EntryEdit, EntryEditButton, fieldsOpen, useEntryDraft, type DraftSentences } from "./entry-draft.tsx";
import {
  DeleteFoot, DeleteFootStatus, EMPTY_SENTENCE, EntryDelete, EntryText, Flag, OriginLine, ReadFailed, SOURCE_SENTENCE,
  useRowFocus,
} from "./memory-section.tsx";
import type { MemoryEntries } from "./memory-entries.ts";
import type { SettingsSectionProps } from "./project-settings.tsx";
import { UNKNOWN_SAVE_SENTENCE } from "./save-sentences.ts";

/** The author approved the placeholder and the heading with the sketch of the page on 2026-11-22. */
const SEARCH_PLACEHOLDER = "搜索人物";
const FILE_HEADING = "档案";
/** The author approved the headings of the two blocks of an intent result with the sketch of the page on 2026-11-22. */
const INTENT_HEADING = "接下来想做什么";
const QUESTIONS_HEADING = "助手还不清楚的事";
// The ticket #1824 gives the sentence of a Memory with no character entry. The author approved it on 2026-11-22.
const NO_CHARACTER_SENTENCE = "助手还没有记住任何人物。";
// The coordinator decided the sentences of a change that does not apply on 2026-12-31 (#2642).
const SENTENCES: DraftSentences = {
  refusals: {
    memory_entry_invalid: "名字只能写一行，名字和档案都不能为空。",
    memory_entry_too_long: "名字最多 30 个字，档案最多 4000 个字。",
    memory_entry_exists: "已经有同名的人物，请换一个名字。",
    memory_index_full: "记忆已经满了，请先删掉几条再保存。",
  },
  outcomes: {
    changed: "这份档案有了新的内容（见下方），你的修改没有保存。",
    deleted: "这份档案已经删除，你的修改没有保存。",
    unknown: UNKNOWN_SAVE_SENTENCE,
  },
};
const OTHER_TYPE_SENTENCE = "这份档案现在是一条记忆，不能在这里编辑。";

/**
 * The entries of the type character by name, in the order of the Memory Index. Two entries with one title are one
 * character. In each file, the entry of the author comes first (ADR 0101).
 */
function characters(entries: readonly MemoryEntryInspect[]): Map<string, MemoryEntryInspect[]> {
  const files = new Map<string, MemoryEntryInspect[]>();
  for (const entry of entries) {
    if (entry.entry_type !== "character") continue;
    const file = files.get(entry.title);
    if (file === undefined) files.set(entry.title, [entry]);
    else if (entry.author_part === true) file.unshift(entry);
    else file.push(entry);
  }
  return files;
}

/** The selected character. */
type Chosen = {
  name: string;
  /** Its parts at the choice. A part that has a new name now is still the selected character. */
  parts?: readonly string[];
  /** After 删除 in its file, the other names, the next names first, for a file with no other part. */
  following?: readonly string[];
};

/**
 * The section "人物" of the settings card (ADR 0101, ADR 0171): a search, the list of the names, and the file of the
 * selected character. Each part has 编辑 and 删除, with the same rules as in 记忆. The fields of one part leave the other
 * part as it is. The name has a field only in the part that shows first, and a new name is the name of each part.
 */
export function CharacterSection({ scope, memory, landing, now, onUnsavedChange, ask, discards, endDraft, cardFocus }:
  SettingsSectionProps) {
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<Chosen>();
  const { entries } = memory;
  const place = useRef<HTMLElement>(null);
  const focusRow = useRowFocus(place, "[data-character-names]");
  // Selects a character, also when the search hides it.
  const show = (name: string, part: string) => {
    setChosen({ name, parts: [part] });
    if (!name.includes(search.trim())) setSearch("");
  };
  const draft = useEntryDraft({ memory, section: "characters", place, sentences: SENTENCES, onUnsavedChange, discards,
    endDraft, lost: (entry) => entry.entry_type === "character" ? undefined : OTHER_TYPE_SENTENCE,
    onShow: (id, title) => show(title, id) });
  const { editing, unsaved } = draft;
  const focusText = () => place.current?.querySelector<HTMLElement>("[data-memory-edit-text]")
    ?.focus({ preventScroll: true });
  // With open fields, the part comes back with the landing mark on its name, and the selection and the focus stay with
  // the fields, as in 记忆.
  const undo = () => {
    // The entry as the newest read gives it, so its name is the name now.
    const entry = memory.undo("characters");
    if (entry === undefined) return;
    const { title } = entry;
    if (editing === undefined) setChosen({ name: title, parts: [entry.memory_entry_id] });
    else focusText();
    if (!title.includes(search.trim())) setSearch("");
    focusRow({ row: `[data-character-name="${CSS.escape(title)}"]`, mark: true, focus: editing === undefined });
  };
  const foot = <DeleteFoot memory={memory} section="characters" onUndo={undo} />;
  const characterOf = (memoryEntryId: string | undefined) => typeof entries !== "object" ? undefined
    : entries.find((item) => item.memory_entry_id === memoryEntryId && item.entry_type === "character");
  // A delete that ended with no change shows the file of its character with its sentence, also when the author
  // selected another name or the search hides the name. Open fields stay.
  const [ends, setEnds] = useState(memory.failed.length);
  if (ends !== memory.failed.length) {
    setEnds(memory.failed.length);
    const entry = characterOf(memory.failed.at(-1));
    if (entry !== undefined && editing === undefined && entry.memory_entry_id !== draft.entryId) {
      show(entry.title, entry.memory_entry_id);
    }
  }
  // An open of the card at a character entry selects its character, after the read gives the entry. Open fields of
  // another entry stay, as in 记忆.
  const [landed, setLanded] = useState<number>();
  if (landing !== undefined && landing.round !== landed && typeof entries === "object") {
    setLanded(landing.round);
    const entry = characterOf(landing.memoryEntryId);
    if (entry !== undefined && (editing === undefined || editing.memoryEntryId === entry.memory_entry_id)) {
      setChosen({ name: entry.title, parts: [entry.memory_entry_id] });
      setSearch("");
    }
  }
  const files = characters(typeof entries === "object" ? entries : []);
  // The fields of a change stay while a read is open or failed, and when their character has no entry.
  if (editing === undefined && files.size === 0) {
    return <CharacterFrame place={place} memory={memory}>
      {entries === "failed" ? <ReadFailed memory={memory} /> : null}
      {typeof entries !== "object" ? null
        : <p data-character-empty="">{entries.length === 0 ? EMPTY_SENTENCE : NO_CHARACTER_SENTENCE}</p>}
      {foot}
    </CharacterFrame>;
  }
  const all = [...files.keys()];
  const term = search.trim();
  const names = all.filter((name) => name.includes(term));
  // The parts of the choice give the name now. When a delete removed the last part of the selected character, the next
  // name of the list is selected.
  const part = chosen?.parts?.map(characterOf).find((entry) => entry !== undefined);
  const wanted = chosen === undefined ? [] : [part?.title, chosen.name,
    ...files.has(chosen.name) ? [] : chosen.following ?? []];
  const selected = editing === undefined
    ? wanted.find((name) => name !== undefined && names.includes(name)) ?? names[0]
    : characterOf(editing.memoryEntryId)?.title ?? editing.base.title;
  const file = selected === undefined ? [] : files.get(selected) ?? [];
  // The fields of an entry that the read does not give stay in the place that they had.
  const fieldsListed = editing === undefined || file.some((entry) => entry.memory_entry_id === editing.memoryEntryId);
  const parts: readonly (MemoryEntryInspect | undefined)[] = fieldsListed ? file
    : editing.named ? [undefined, ...file] : [...file, undefined];
  // Only the part of the background work has a current intent result (ADR 0101).
  const intent = file.find((entry) => entry.intent !== undefined)?.intent;
  const choose = (name: string) => {
    if (name === selected) return;
    const go = () => {
      draft.drop();
      setChosen({ name, parts: files.get(name)?.map((entry) => entry.memory_entry_id) ?? [] });
    };
    if (unsaved) ask?.(go); else go();
  };
  const remove = (entry: MemoryEntryInspect) => {
    memory.hold(entry, "characters");
    if (editing !== undefined) {
      focusText();
      return;
    }
    const at = all.indexOf(entry.title);
    setChosen({ name: entry.title, parts: file.map((item) => item.memory_entry_id),
      following: [...all.slice(at + 1), ...all.slice(0, at).reverse()] });
    focusRow();
  };
  return (
    <CharacterFrame place={place} memory={memory}>
      {entries === "failed" ? <ReadFailed memory={memory} /> : null}
      <div className="character-columns">
        <div className="character-list">
          <input type="text" value={search} placeholder={SEARCH_PLACEHOLDER} aria-label={SEARCH_PLACEHOLDER}
            data-character-search="" onChange={(event) => setSearch(event.currentTarget.value)} />
          <ul className="soft-edge" data-character-names="">
            {names.map((name) => (
              <li key={name}>
                <button type="button" aria-current={name === selected ? "true" : undefined}
                  data-character-name={name} onClick={() => choose(name)}>{name}</button>
              </li>
            ))}
          </ul>
          {foot}
        </div>
        {selected === undefined ? null : (
          // The order of the sketch: the name with the controls of the first part, its origin line, "档案", and its
          // text. Each later part has its origin line and its controls on its first line.
          <article className="character-file soft-edge" aria-labelledby="character-file-name" data-character-file="">
            {parts.map((entry, index) => {
              const origin = entry === undefined ? null
                : <OriginLine entry={entry} projectId={scope.project_id} now={now} />;
              const id = entry?.memory_entry_id ?? editing!.memoryEntryId;
              return (
                <div key={id} className="character-part" data-memory-entry-id={id} tabIndex={-1}
                  {...entry === undefined ? {} : { "data-character-entry": entry.entry_number }}>
                  <div className="character-part-head">
                    {index === 0 ? <h3 id="character-file-name">{selected}</h3> : origin}
                    {entry === undefined || id === editing?.memoryEntryId ? null : (
                      <div className="memory-entry-buttons">
                        <EntryEditButton entry={entry} draft={draft} named={index === 0} />
                        <EntryDelete entry={entry} memory={memory} onDelete={remove} />
                      </div>
                    )}
                  </div>
                  {index === 0 ? origin : null}
                  {fieldsOpen(draft) && id === draft.editing.memoryEntryId ? (
                    <EntryEdit draft={draft} labels={{ title: "名字", text: FILE_HEADING }}
                      cardFocus={cardFocus === true} />
                  ) : entry === undefined ? null : <>
                    <Flag entry={entry} projectId={scope.project_id} />
                    {index === 0 ? <h4>{FILE_HEADING}</h4> : null}
                    <EntryText entry={entry} landing={landing} />
                  </>}
                </div>
              );
            })}
            {intent === undefined ? null : <IntentBlocks intent={intent} />}
          </article>
        )}
      </div>
    </CharacterFrame>
  );
}

/**
 * The block "接下来想做什么" with the intent and the Chapter at which the pass made it, and the block "助手还不清楚的事"
 * with the questions. A block with no content is not shown. The blocks have no control (ADR 0101).
 */
function IntentBlocks({ intent }: { intent: MemoryEntryIntentInspect }) {
  const chapter = intent.chapter;
  const title = chapter?.availability === "available" ? chapter.title : null;
  return (
    <>
      <div className="character-intent" data-character-intent="">
        <h4>{INTENT_HEADING}</h4>
        <p className="character-intent-text">{intent.text}</p>
        {title === null ? null : <p className="character-intent-chapter">{`写到《${title}》时的想法`}</p>}
      </div>
      {intent.questions.length === 0 ? null : (
        <div className="character-intent" data-character-questions="">
          <h4>{QUESTIONS_HEADING}</h4>
          <ul>
            {intent.questions.map((question, index) => <li key={index}>{question}</li>)}
          </ul>
        </div>
      )}
    </>
  );
}

function CharacterFrame({ place, memory, children }: {
  place: RefObject<HTMLElement | null>;
  memory: MemoryEntries;
  children?: ReactNode;
}) {
  return (
    <section className="settings-section character-section" aria-labelledby="character-heading"
      data-character-section="" ref={place}>
      <h2 id="character-heading">人物</h2>
      <p className="settings-hint" data-character-source="">{SOURCE_SENTENCE}</p>
      <DeleteFootStatus memory={memory} section="characters" />
      {children}
    </section>
  );
}

import { useEffect, useRef, useState } from "react";

import { listMemoryEntries } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { MemoryEntryInspect, ProjectScope }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { deleteMemoryEntryOnce } from "./delete-memory-entry.ts";
import type { MemoryDeleteFlight } from "./delete-memory-entry.ts";
import { sameScope } from "./project-instruction.ts";
import { updateMemoryEntryOnce } from "./update-memory-entry.ts";
import type { MemorySaveFlight, MemorySaveOutcome } from "./update-memory-entry.ts";

/** The step of the delete of one entry after its send, and the sentence under the entry after a delete. */
export type DeleteStep = "sending" | "changed" | "failed";

/** A delete that the author pressed and that is not sent: the entry and the section of the press. */
export type HeldDelete = { entry: MemoryEntryInspect; section: string };

/** The current Memory Entries of the settings card and the delete steps of each entry. */
export type MemoryEntries = {
  /** `undefined` while the first read or a read after "重新读取" is open. */
  entries: readonly MemoryEntryInspect[] | "failed" | undefined;
  steps: ReadonlyMap<string, DeleteStep>;
  readAgain: () => void;
  /**
   * The deletes that the author pressed and that are not sent, in the order of the presses. Their entries
   * are not in `entries`. They are no command that waits: only `flush` sends them.
   */
  held: readonly HeldDelete[];
  /**
   * The section of a 撤销 that took back the last held delete of its section, until `endRestored` or the next `flush`.
   * A press of 删除 shows the count in its place.
   */
  restored: string | undefined;
  endRestored: () => void;
  /**
   * Holds the delete of `entry`, which the author pressed in the section `section`. A read that succeeds and does not
   * have the entry removes it from the held list; a read that gives it as the type of the other section moves it there.
   */
  hold: (entry: MemoryEntryInspect, section: string) => void;
  /** Takes back the last held delete of the section `section`, and gives its entry as the newest read gives it. */
  undo: (section: string) => MemoryEntryInspect | undefined;
  /** Sends each held delete, and gives the number of the sent deletes. The held list is then empty. */
  flush: () => number;
  /** The section of the press of each sent delete and each change. */
  sectionOf: (memoryEntryId: string) => string | undefined;
  /**
   * Sends the change of the entry `memoryEntryId` to `title` and `text` at the version `version` (ADR 0132). One change
   * waits at a time. The entry shows the change from the click to the answer, with the time `at` of the click.
   * `earlier` is the title at the open of the fields. A new name of a character shows on each of its parts, and at the
   * answer each other part gets it with its next version (ADR 0171). The change goes after each delete of a character
   * with the new name. After `entry_changed` the page reads the list again; the answer does not wait for that read.
   * `kept` is true when a change with no known result is kept for the next 保存. The change ends also when the promise
   * rejects, as a change that did not apply.
   */
  saveEntry: (section: string, memoryEntryId: string, change: SentChange, at: string)
    => Promise<{ outcome: MemorySaveOutcome; kept: boolean; readAfter: number }>;
  /** True when another character of `entries` has the name `title`. A held delete does not count. */
  nameInUse: (memoryEntryId: string, title: string) => boolean;
  /** The number of the newest read that gave the entries. After `entry_changed`, a read from `readAfter` on has them. */
  shownRead: number;
  /** True while a delete or a change waits for its answer. */
  waiting: boolean;
  /** The entry of the change that waits for its answer. */
  savingId: string | undefined;
  /**
   * The entries of the deletes that ended with `changed` or `failed`, and of the changes that did not apply, in the
   * order of their ends.
   */
  failed: readonly string[];
};

/** The new title and text, the version that the change goes against, and the title at the open of the fields. */
type SentChange = { title: string; text: string; version: string; earlier: string };

/** A new name of a character: the entry of the change, the name before, and the new name. */
type NewName = { memoryEntryId: string; earlier: string; title: string };

/**
 * One read of `listMemoryEntries` for the whole settings card (ADR 0094), so that the sections "记忆" and
 * "人物" show the same entries. After `entry_changed`, the page reads the list again.
 */
export function useMemoryEntries({ scope, baseUrl, fetchImpl, cryptoImpl }: {
  scope: ProjectScope;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
}): MemoryEntries {
  const [entries, setEntries] = useState<readonly MemoryEntryInspect[] | "failed">();
  const [reads, setReads] = useState(0);
  // Each entry has its own step and its own delete intent, so a delete of one entry does not change another entry.
  const [steps, setSteps] = useState<ReadonlyMap<string, DeleteStep>>(new Map());
  const flights = useRef(new Map<string, MemoryDeleteFlight>());
  const saveFlights = useRef(new Map<string, MemorySaveFlight>());
  // The change that waits for its answer. The entry shows it from the click.
  const [saving, setSaving] = useState<NewName & { text: string; at: string }>();
  // The entries of a delete that waits for its answer, with the title of each author character entry, whose intent
  // ends with it. They leave each list at the click (ADR 0123).
  const [deleting, setDeleting] = useState<ReadonlyMap<string, string | undefined>>(new Map());
  const endDelete = (memoryEntryId: string) => setDeleting((now) => {
    const next = new Map(now);
    next.delete(memoryEntryId);
    return next;
  });
  const [failed, setFailed] = useState<readonly string[]>([]);
  // The held deletes. The ref has the list at once, so that two sends in one event send each delete one time.
  const heldRef = useRef<readonly HeldDelete[]>([]);
  const [held, setHeldState] = useState<readonly HeldDelete[]>([]);
  const setHeld = (next: readonly HeldDelete[]) => {
    heldRef.current = next;
    setHeldState(next);
  };
  const [restored, setRestored] = useState<string>();
  const sections = useRef(new Map<string, string>());
  // The entries that a delete removed. A read that started before the delete must not show them again.
  const removed = useRef(new Set<string>());
  // The answer of the change that waits: its new name when it applied. A delete that goes during the change waits for it.
  const naming = useRef<Promise<NewName | undefined>>(undefined);
  // The deletes of character entries that wait for their answers, with the name of each.
  const leaving = useRef(new Map<string, { title: string; answer: Promise<void> }>());
  // The number of the newest read. Only that read can show its entries.
  const reading = useRef(0);
  // The number of the last read that ended. The newest read is open while the two numbers are different.
  const ended = useRef(0);
  const [shownRead, setShownRead] = useState(0);
  const { owner_user_id: ownerUserId, project_id: projectId } = scope;
  // One read of the list. Only the newest read shows its entries.
  const read = async () => {
    const mine = ++reading.current;
    const answer = await listMemoryEntries({ baseUrl, fetchImpl, projectId })
      .then((response) => sameScope(response.project_scope, { owner_user_id: ownerUserId, project_id: projectId })
        ? response.entries : "failed" as const, () => "failed" as const);
    if (reading.current !== mine) return;
    ended.current = mine;
    setEntries(answer === "failed" ? answer : answer.filter((item) => !removed.current.has(item.memory_entry_id)));
    if (answer === "failed") return;
    setShownRead(mine);
    const present = new Map(answer.map((item) => [item.memory_entry_id, item]));
    const kept = heldRef.current.flatMap((item) => {
      const now = present.get(item.entry.memory_entry_id);
      return now === undefined ? [] : [{ entry: item.entry, section: sectionOfType(now) }];
    });
    if (kept.some((item, index) => item.section !== heldRef.current[index]?.section)
      || kept.length !== heldRef.current.length) setHeld(kept);
  };
  useEffect(() => {
    void read();
    return () => { reading.current += 1; };
  }, [baseUrl, fetchImpl, ownerUserId, projectId, reads]);
  const setStep = (memoryEntryId: string, step: DeleteStep | undefined) => setSteps((shown) => {
    const next = new Map(shown);
    if (step === undefined) next.delete(memoryEntryId);
    else next.set(memoryEntryId, step);
    return next;
  });
  const hold = (entry: MemoryEntryInspect, section: string) => {
    if (heldRef.current.some((item) => item.entry.memory_entry_id === entry.memory_entry_id)) return;
    // The sentence of an earlier delete of the entry ends at the new press.
    setStep(entry.memory_entry_id, undefined);
    // The entry as the Server gave it: a new name that waits for its answer is not in it.
    const read = typeof entries === "object" ? entries.find((item) => item.memory_entry_id === entry.memory_entry_id)
      : undefined;
    setHeld([...heldRef.current, { entry: read ?? entry, section }]);
  };
  const undo = (section: string) => {
    const at = heldRef.current.map((item) => item.section).lastIndexOf(section);
    if (at < 0) return undefined;
    const { entry } = heldRef.current[at]!;
    setHeld(heldRef.current.filter((_, index) => index !== at));
    setRestored(heldRef.current.some((item) => item.section === section) ? undefined : section);
    // The entry as the newest read gives it: a read during the hold can give it a new title.
    return (typeof entries === "object" ? entries.find((item) => item.memory_entry_id === entry.memory_entry_id)
      : undefined) ?? entry;
  };
  const flush = (which: (item: HeldDelete) => boolean = () => true) => {
    const sent = heldRef.current.filter(which);
    if (sent.length > 0) setHeld(heldRef.current.filter((item) => !sent.includes(item)));
    setRestored(undefined);
    for (const { entry, section } of sent) {
      sections.current.set(entry.memory_entry_id, section);
      const answer = sendDelete(entry);
      if (entry.entry_type !== "character") continue;
      const id = entry.memory_entry_id;
      leaving.current.set(id, { title: entry.title, answer });
      void answer.finally(() => leaving.current.delete(id));
    }
    return sent.length;
  };
  // A held delete goes with the version of its press, and with the next one after a new name of its character: the
  // Server answers `changed` when the entry has a newer version.
  const sendDelete = async (entry: MemoryEntryInspect) => {
    const memoryEntryId = entry.memory_entry_id;
    // The delete can end a Character Intent or make an older one current again, so only a new read shows it.
    const author = authorCharacter(entry);
    setStep(memoryEntryId, "sending");
    setDeleting((now) => new Map(now).set(memoryEntryId, author ? entry.title : undefined));
    const named = entry.entry_type === "character" ? await naming.current : undefined;
    // A delete whose send threw ends as a failure: the card, a message, and a Project switch do not wait for it.
    const result = await deleteMemoryEntryOnce({ baseUrl, fetchImpl, cryptoImpl, scope, memoryEntryId,
      version: named === undefined ? entry.version : withName(entry, named).version,
      flight: flights.current.get(memoryEntryId) })
      .catch(() => ({ outcome: "failed" as const, flight: flights.current.get(memoryEntryId) }));
    if (result.flight === undefined) flights.current.delete(memoryEntryId);
    else flights.current.set(memoryEntryId, result.flight);
    // At `changed` or `failed`, the entry shows again in its place when the newest read has it.
    endDelete(memoryEntryId);
    // An entry that the Server does not have leaves the list with no sentence, and a new read shows the list of the
    // Server.
    if (result.outcome === "deleted" || result.outcome === "gone") {
      removed.current.add(memoryEntryId);
      setStep(memoryEntryId, undefined);
      setEntries((shown) => shown === "failed" || shown === undefined
        ? shown : withoutIntent(shown.filter((item) => item.memory_entry_id !== memoryEntryId), author ? [entry.title] : []));
      if (author || result.outcome === "gone") {
        reading.current += 1;
        setReads((count) => count + 1);
      }
      return;
    }
    setStep(memoryEntryId, result.outcome);
    setFailed((ended) => [...ended, memoryEntryId]);
    if (result.outcome === "changed") setReads((count) => count + 1);
  };
  const saveEntry = async (section: string, memoryEntryId: string, change: SentChange, at: string) => {
    sections.current.set(memoryEntryId, section);
    const { title, earlier } = change;
    setSaving({ memoryEntryId, title, earlier, text: change.text, at });
    const name = section === "characters" && title !== earlier ? { memoryEntryId, title, earlier } : undefined;
    // The Server refuses a name that a character still has, so the deletes of that character go first.
    const taken = ({ entry }: HeldDelete) => entry.entry_type === "character" && entry.title === title;
    if (name !== undefined && heldRef.current.some(taken)) flush(taken);
    const first = name === undefined ? [] : [...leaving.current.values()].filter((item) => item.title === title)
      .map((item) => item.answer);
    const sent = sendSave(memoryEntryId, change, at, name, first);
    naming.current = sent.then(({ outcome }) => outcome.kind === "applied" ? name : undefined, () => undefined);
    try {
      return await sent;
    } catch (error) {
      // A change whose send threw ends as a change that did not apply: a card that closed during the wait shows again.
      setFailed((ended) => [...ended, memoryEntryId]);
      throw error;
    } finally {
      naming.current = undefined;
      setSaving(undefined);
    }
  };
  const sendSave = async (memoryEntryId: string, { title, text, version, earlier }: SentChange, at: string,
    name: NewName | undefined, first: readonly Promise<void>[]) => {
    await Promise.all(first);
    const result = await updateMemoryEntryOnce({ baseUrl, fetchImpl, cryptoImpl, scope, memoryEntryId, title, text,
      version, flight: saveFlights.current.get(memoryEntryId) });
    if (result.flight === undefined) saveFlights.current.delete(memoryEntryId);
    else saveFlights.current.set(memoryEntryId, result.flight);
    const { outcome } = result;
    if (outcome.kind === "applied") {
      setEntries((shown) => typeof shown !== "object" ? shown
        : withChange(shown, { memoryEntryId, title, earlier, text, at }, outcome.version));
      if (name !== undefined) setHeld(heldRef.current.map((item) => ({ ...item, entry: withName(item.entry, name) })));
      if (ended.current !== reading.current) {
        // An open read can have the version before the change, so a new read takes its place.
        reading.current += 1;
        setReads((count) => count + 1);
      }
    } else if (outcome.kind !== "unchanged") {
      setFailed((ended) => [...ended, memoryEntryId]);
      // The page shows the version of the Server below the fields, and the next 保存 goes against it. A change with
      // no known result and an entry that is not there also read the list again.
      if (outcome.kind === "changed") void read();
      else if (outcome.kind !== "refused") setReads((count) => count + 1);
    }
    return { outcome, kept: saveFlights.current.has(memoryEntryId), readAfter: reading.current };
  };
  const readAgain = () => {
    setEntries(undefined);
    setReads((count) => count + 1);
  };
  // The entries of the held deletes and of the deletes that wait leave each list, with the intent of an author character
  // entry among them.
  const away = new Map(deleting);
  for (const { entry } of held) away.set(entry.memory_entry_id, authorCharacter(entry) ? entry.title : undefined);
  const kept = typeof entries === "object" && away.size > 0
    ? withoutIntent(entries.filter((item) => !away.has(item.memory_entry_id)),
      [...away.values()].filter((title) => title !== undefined)) : entries;
  const shown = typeof kept === "object" && saving !== undefined ? withChange(kept, saving) : kept;
  const nameInUse = (memoryEntryId: string, title: string) => {
    const characters = typeof shown === "object" ? shown.filter((item) => item.entry_type === "character") : [];
    const own = characters.find((item) => item.memory_entry_id === memoryEntryId);
    return own !== undefined && own.title !== title && characters.some((item) => item.title === title);
  };
  return { entries: shown, steps, readAgain, held, restored, endRestored: () => setRestored(undefined), hold, undo,
    flush: () => flush(), sectionOf: (memoryEntryId) => sections.current.get(memoryEntryId), saveEntry, nameInUse,
    shownRead, waiting: deleting.size > 0 || saving !== undefined, savingId: saving?.memoryEntryId, failed };
}

/** The section of the settings card that shows `entry`: 人物 for a character entry, else 记忆 (ADR 0101). */
const sectionOfType = (entry: MemoryEntryInspect) => entry.entry_type === "character" ? "characters" : "memory";

const authorCharacter = (entry: MemoryEntryInspect) => entry.author_part === true;

/** The entries, with no intent result on a character entry with one of the titles `ended`. */
function withoutIntent(entries: readonly MemoryEntryInspect[], ended: readonly string[]): MemoryEntryInspect[] {
  return entries.map((item) => {
    if (item.entry_type !== "character" || !ended.includes(item.title)) return item;
    const next = { ...item };
    delete next.intent;
    return next;
  });
}

/**
 * The entry `item` after a new name of a character: another part of that character has the name and its next version.
 * A part that a read gave with the new name does not change again.
 */
const withName = (item: MemoryEntryInspect, { memoryEntryId, earlier, title }: NewName): MemoryEntryInspect =>
  title !== earlier && item.entry_type === "character" && item.memory_entry_id !== memoryEntryId && item.title === earlier
    ? { ...item, title, version: String(BigInt(item.version) + 1n) } : item;

/**
 * The entries with the change of the author at the time `at`, with no conflict flag on its entry. A new name of a
 * character is the name of each of its parts, and a change of only the name keeps the origin and the time (ADR 0171).
 */
function withChange(entries: readonly MemoryEntryInspect[], change: NewName & { text: string; at: string },
  version?: string): MemoryEntryInspect[] {
  const { memoryEntryId, title, text, at } = change;
  const character = entries.find((item) => item.memory_entry_id === memoryEntryId)?.entry_type === "character";
  return entries.map((item) => {
    if (item.memory_entry_id !== memoryEntryId) return character ? withName(item, change) : item;
    const next: MemoryEntryInspect = { ...item, title, text, version: version ?? item.version,
      ...character && item.text === text ? {} : { origin: "author_edit", changed_at: at } };
    delete next.flag;
    return next;
  });
}

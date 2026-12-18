import { useEffect, useRef, useState } from "react";

import { listMemoryEntries } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { MemoryEntryInspect, ProjectScope }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { deleteMemoryEntryOnce } from "./delete-memory-entry.ts";
import type { MemoryDeleteFlight } from "./delete-memory-entry.ts";
import { sameScope } from "./project-instruction.ts";
import { updateMemoryEntryOnce } from "./update-memory-entry.ts";
import type { MemorySaveFlight, MemorySaveOutcome } from "./update-memory-entry.ts";

/** The step of the delete control of one entry, and the sentence under the entry after a delete. */
export type DeleteStep = "confirm" | "sending" | "changed" | "failed";

/** The current Memory Entries of the settings card and the delete steps of each entry. */
export type MemoryEntries = {
  /** `undefined` while the first read or a read after "重新读取" is open. */
  entries: readonly MemoryEntryInspect[] | "failed" | undefined;
  steps: ReadonlyMap<string, DeleteStep>;
  readAgain: () => void;
  setStep: (memoryEntryId: string, step: DeleteStep | undefined) => void;
  /** Sends the delete of `entry`. */
  confirmDelete: (entry: MemoryEntryInspect) => Promise<void>;
  /**
   * Sends the change of the entry `memoryEntryId` to `title` and `text` at the version `version` (ADR 0132). One change
   * waits at a time. The entry shows the change from the click to the answer, with the time `at` of the click. After
   * `entry_changed` the page reads the list again; the answer does not wait for that read. `kept` is true when a change
   * with no known result is kept for the next 保存. The change ends also when the promise rejects.
   */
  saveEntry: (memoryEntryId: string, change: { title: string; text: string; version: string }, at: string)
    => Promise<{ outcome: MemorySaveOutcome; kept: boolean; readAfter: number }>;
  /** The number of the newest read that gave the entries. After `entry_changed`, a read from `readAfter` on has them. */
  shownRead: number;
  /** True while a delete or a change waits for its answer. */
  waiting: boolean;
  /**
   * The entries of the deletes that ended with `changed` or `failed`, and of the changes that did not apply, in the
   * order of their ends.
   */
  failed: readonly string[];
};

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
  const [saving, setSaving] = useState<{ memoryEntryId: string; title: string; text: string; at: string }>();
  // The entries of a delete that waits for its answer, with the title of each author character entry, whose intent
  // ends with it. They leave each list at the click (ADR 0123).
  const [deleting, setDeleting] = useState<ReadonlyMap<string, string | undefined>>(new Map());
  const endDelete = (memoryEntryId: string) => setDeleting((now) => {
    const next = new Map(now);
    next.delete(memoryEntryId);
    return next;
  });
  const [failed, setFailed] = useState<readonly string[]>([]);
  // The entries that a delete removed. A read that started before the delete must not show them again.
  const removed = useRef(new Set<string>());
  // The number of the newest read. Only that read can show its entries.
  const reading = useRef(0);
  const [shownRead, setShownRead] = useState(0);
  const { owner_user_id: ownerUserId, project_id: projectId } = scope;
  // One read of the list. Only the newest read shows its entries.
  const read = async () => {
    const mine = ++reading.current;
    const answer = await listMemoryEntries({ baseUrl, fetchImpl, projectId })
      .then((response) => sameScope(response.project_scope, { owner_user_id: ownerUserId, project_id: projectId })
        ? response.entries : "failed" as const, () => "failed" as const);
    if (reading.current !== mine) return;
    setEntries(answer === "failed" ? answer : answer.filter((item) => !removed.current.has(item.memory_entry_id)));
    if (answer !== "failed") setShownRead(mine);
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
  const confirmDelete = async (entry: MemoryEntryInspect) => {
    const memoryEntryId = entry.memory_entry_id;
    // The delete can end a Character Intent or make an older one current again, so only a new read shows it.
    const author = entry.entry_type === "character" && entry.origin === "author_request";
    setStep(memoryEntryId, "sending");
    setDeleting((now) => new Map(now).set(memoryEntryId, author ? entry.title : undefined));
    const result = await deleteMemoryEntryOnce({ baseUrl, fetchImpl, cryptoImpl, scope, memoryEntryId,
      version: entry.version, flight: flights.current.get(memoryEntryId) });
    if (result.flight === undefined) flights.current.delete(memoryEntryId);
    else flights.current.set(memoryEntryId, result.flight);
    // At `changed` or `failed`, the entry shows again in its place when the newest read has it.
    endDelete(memoryEntryId);
    if (result.outcome === "deleted") {
      removed.current.add(memoryEntryId);
      setStep(memoryEntryId, undefined);
      setEntries((shown) => shown === "failed" || shown === undefined
        ? shown : withoutIntent(shown.filter((item) => item.memory_entry_id !== memoryEntryId), author ? [entry.title] : []));
      if (author) {
        reading.current += 1;
        setReads((count) => count + 1);
      }
      return;
    }
    setStep(memoryEntryId, result.outcome);
    setFailed((ended) => [...ended, memoryEntryId]);
    if (result.outcome === "changed") setReads((count) => count + 1);
  };
  const saveEntry = async (memoryEntryId: string, change: { title: string; text: string; version: string },
    at: string) => {
    setSaving({ memoryEntryId, title: change.title, text: change.text, at });
    try {
      return await sendSave(memoryEntryId, change, at);
    } finally {
      setSaving(undefined);
    }
  };
  const sendSave = async (memoryEntryId: string, change: { title: string; text: string; version: string },
    at: string) => {
    const result = await updateMemoryEntryOnce({ baseUrl, fetchImpl, cryptoImpl, scope, memoryEntryId,
      ...change, flight: saveFlights.current.get(memoryEntryId) });
    if (result.flight === undefined) saveFlights.current.delete(memoryEntryId);
    else saveFlights.current.set(memoryEntryId, result.flight);
    const { outcome } = result;
    if (outcome.kind === "applied") {
      // A read that started before the change must not show the version before it.
      reading.current += 1;
      setEntries((shown) => typeof shown !== "object" ? shown : shown.map((item) => {
        if (item.memory_entry_id !== memoryEntryId) return item;
        const next: MemoryEntryInspect = { ...item, title: change.title, text: change.text, version: outcome.version,
          origin: "author_edit", changed_at: at };
        delete next.flag;
        return next;
      }));
    } else if (outcome.kind !== "unchanged") {
      setFailed((ended) => [...ended, memoryEntryId]);
      // The page shows the version of the Server below the fields, and the next 保存 goes against it. A change with
      // no known result, an entry that is not there, and an entry that is a character now also read the list again.
      if (outcome.kind === "changed") void read();
      else if (outcome.kind !== "refused" || outcome.code === "memory_entry_character") setReads((count) => count + 1);
    }
    return { outcome, kept: saveFlights.current.has(memoryEntryId), readAfter: reading.current };
  };
  const readAgain = () => {
    setEntries(undefined);
    setReads((count) => count + 1);
  };
  const kept = typeof entries === "object" && deleting.size > 0
    ? withoutIntent(entries.filter((item) => !deleting.has(item.memory_entry_id)),
      [...deleting.values()].filter((title) => title !== undefined)) : entries;
  // A change shows at the click as a change of the author at the time of the click, with no conflict flag.
  const shown = typeof kept === "object" && saving !== undefined ? kept.map((item) => {
    if (item.memory_entry_id !== saving.memoryEntryId) return item;
    const next: MemoryEntryInspect = { ...item, title: saving.title, text: saving.text, origin: "author_edit",
      changed_at: saving.at };
    delete next.flag;
    return next;
  }) : kept;
  return { entries: shown, steps, readAgain, setStep, confirmDelete, saveEntry, shownRead,
    waiting: deleting.size > 0 || saving !== undefined, failed };
}

/** The entries, with no intent result on a character entry with one of the titles `ended`. */
function withoutIntent(entries: readonly MemoryEntryInspect[], ended: readonly string[]): MemoryEntryInspect[] {
  return entries.map((item) => {
    if (item.entry_type !== "character" || !ended.includes(item.title)) return item;
    const next = { ...item };
    delete next.intent;
    return next;
  });
}

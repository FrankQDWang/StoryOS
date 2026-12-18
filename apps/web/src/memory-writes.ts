import type {
  AgentRunResultInspect, MemoryEntryTypeInspect,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

// The module of the facts of the memory line of an answer (ADR 0130, ADR 0131).

/** The effect of a Run on one Memory Entry: it made the entry, changed it, or deleted it. */
export type Effect = "create" | "change" | "delete";

/** One Memory Entry that a Run wrote, with the effect of the Run on it, and the type and the title of its last write. */
export type WrittenEntry = {
  memoryEntryId: string;
  entryType: MemoryEntryTypeInspect;
  title: string;
  effect: Effect;
  /** True when the entry exists at the read of the Run. */
  current: boolean;
};

export const EFFECT_WORDS: Record<Effect, string> = { create: "已记住", change: "已更新", delete: "已删除" };

/** A stored Memory write of the form from before ADR 0130 has no entry and no type. */
const oldWrite = (result: AgentRunResultInspect) => result.kind === "memory_write"
  && (result as { memory_entry_id?: string }).memory_entry_id === undefined;

/** True when a Memory write of `results` has the form from before ADR 0130. */
export function oldMemoryWrites(results: readonly AgentRunResultInspect[] | undefined): boolean {
  return (results ?? []).some(oldWrite);
}

/**
 * The entries of the Memory writes of `results`, one for each entry, in the order of their first write. The effect
 * compares the entry before the Run and after its last write: 已记住 when the Run made the entry and it exists after
 * the last write, 已更新 when it existed before the Run, 已删除 when the Run deleted an entry that existed before it. An
 * entry that the Run made and deleted has no place. A write of the form from before ADR 0130 has no place.
 */
export function writtenEntries(results: readonly AgentRunResultInspect[]): WrittenEntry[] {
  const entries = new Map<string, WrittenEntry & { made: boolean }>();
  for (const result of results) {
    if (result.kind !== "memory_write" || oldWrite(result)) continue;
    const made = entries.get(result.memory_entry_id)?.made ?? result.action === "create";
    entries.set(result.memory_entry_id, { memoryEntryId: result.memory_entry_id, entryType: result.entry_type,
      title: result.title, current: result.current, made,
      effect: result.action === "delete" ? "delete" : made ? "create" : "change" });
  }
  return [...entries.values()].filter((entry) => !(entry.made && entry.effect === "delete"))
    .map(({ made: _made, ...entry }) => entry);
}

/** One part of the count for each effect that the entries have, in the order 已记住, 已更新, 已删除. */
export function countParts(entries: readonly WrittenEntry[]): string[] {
  return (Object.keys(EFFECT_WORDS) as Effect[]).flatMap((effect) => {
    const count = entries.filter((entry) => entry.effect === effect).length;
    return count === 0 ? [] : [`${EFFECT_WORDS[effect]} ${count} 条`];
  });
}

/** True for a result that the memory line shows, and not the answer: a Memory write or a Memory use. */
export const memoryResult = (result: AgentRunResultInspect) => result.kind === "memory_write"
  || result.kind === "memory_use";

/**
 * One Memory Entry that the final answer used (ADR 0131), with the sentence of the row and its number, when the Host
 * found it in the text that the Run read.
 */
export type UsedEntry = {
  memoryEntryId: string;
  entryType: MemoryEntryTypeInspect;
  title: string;
  sentence?: { number: number; text: string };
  current: boolean;
};

/** The entries that the final answer used, one for each entry, in the order of the list of the model. */
export function usedEntries(results: readonly AgentRunResultInspect[]): UsedEntry[] {
  const entries = new Map<string, UsedEntry>();
  for (const result of results) {
    if (result.kind !== "memory_use" || entries.has(result.memory_entry_id)) continue;
    entries.set(result.memory_entry_id, { memoryEntryId: result.memory_entry_id, entryType: result.entry_type,
      title: result.title, current: result.current,
      ...(result.sentence_number === undefined || result.sentence === undefined ? {}
        : { sentence: { number: result.sentence_number, text: result.sentence } }) });
  }
  return [...entries.values()];
}

/** The parts of the count of the memory line: each effect of the writes, then the used entries. */
export function lineParts(written: readonly WrittenEntry[], used: readonly UsedEntry[]): string[] {
  return [...countParts(written), ...used.length === 0 ? [] : [`参考了 ${used.length} 条记忆`]];
}

import { useId, useState, type ReactNode } from "react";

import type {
  AgentRunResultInspect, MemoryEntryTypeInspect,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { GROUP_NAMES } from "./memory-section.tsx";
import type { MemoryEntryTarget } from "./settings-card-host.tsx";
import { FoldSymbol, MemorySymbol } from "./ui-symbols.tsx";

/** The effect of a Run on one Memory Entry: it made the entry, changed it, or deleted it. */
type Effect = "create" | "change" | "delete";

/** One Memory Entry that a Run wrote, with the effect of the Run on it and its last title. */
type WrittenEntry = {
  memoryEntryId: string;
  entryType: MemoryEntryTypeInspect;
  title: string;
  effect: Effect;
  /** True when the entry exists at the read of the Run. */
  current: boolean;
};

const VERBS: Record<Effect, string> = { create: "已记住", change: "已更新", delete: "已删除" };

/**
 * The entries of the Memory writes of `results`, one for each entry, in the order of their first write. The effect
 * compares the entry before the Run and after its last write: 已记住 when the Run made the entry and it exists after
 * the last write, 已更新 when it existed before the Run, 已删除 when the Run deleted an entry that existed before it. An
 * entry that the Run made and deleted has no place.
 */
export function writtenEntries(results: readonly AgentRunResultInspect[]): WrittenEntry[] {
  const entries = new Map<string, WrittenEntry & { made: boolean }>();
  for (const result of results) {
    if (result.kind !== "memory_write") continue;
    const entry = entries.get(result.memory_entry_id) ?? { memoryEntryId: result.memory_entry_id,
      entryType: result.entry_type, title: result.title, effect: result.action, current: result.current,
      made: result.action === "create" };
    entries.set(result.memory_entry_id, { ...entry, title: result.title, current: result.current,
      effect: result.action === "delete" ? "delete" : entry.made ? "create" : "change" });
  }
  return [...entries.values()].filter((entry) => !(entry.made && entry.effect === "delete"))
    .map(({ made: _made, ...entry }) => entry);
}

const place = (entry: WrittenEntry) => `${GROUP_NAMES[entry.entryType]} · ${entry.title}`;

/**
 * The memory line of an answer (docs/design/ui-standards.md, "Memory line of an answer"): the Memory writes of the Run
 * as one grey line below the answer. One entry shows its whole place; more entries show their count, and a press
 * opens the list. A press on an entry opens it in the settings card. An entry that does not exist at the read of the
 * Run has no link. The line is not a part of the text that 复制 copies.
 */
export function MemoryLine({ results, onOpen }: {
  results: readonly AgentRunResultInspect[];
  onOpen: ((link: HTMLElement, target: MemoryEntryTarget) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const entries = writtenEntries(results);
  if (entries.length === 0) return null;
  const link = (entry: WrittenEntry, text: ReactNode, className?: string) => {
    if (!entry.current || onOpen === undefined) {
      return <span className={className} data-memory-line-entry="">{text}</span>;
    }
    return <button type="button" className={className} data-memory-line-entry={entry.memoryEntryId}
      onClick={(event) => onOpen(event.currentTarget, { memoryEntryId: entry.memoryEntryId,
        character: entry.entryType === "character" })}>{text}</button>;
  };
  if (entries.length === 1) {
    const [entry] = entries as [WrittenEntry];
    return <div className="memory-line" data-memory-line="">
      {link(entry, <><MemorySymbol size={14} /><span>{`${VERBS[entry.effect]}：${place(entry)}`}</span></>, "memory-line-sum")}
    </div>;
  }
  const verbs = new Set(entries.map((entry) => entry.effect)).size > 1;
  return <div className="memory-line" data-memory-line="">
    <button type="button" className="memory-line-sum" aria-expanded={open} aria-controls={list}
      data-memory-line-count="" onClick={() => setOpen(!open)}>
      <MemorySymbol size={14} /><span>{`已记住 ${entries.length} 条`}</span><FoldSymbol />
    </button>
    <ul id={list} hidden={!open} aria-label="记忆">
      {entries.map((entry) => <li key={entry.memoryEntryId}>{link(entry, <>
        {verbs ? <span className="memory-line-verb">{VERBS[entry.effect]}</span> : null}
        <span className="memory-line-place">{`${GROUP_NAMES[entry.entryType]} · `}<b>{entry.title}</b></span>
      </>)}</li>)}
    </ul>
  </div>;
}

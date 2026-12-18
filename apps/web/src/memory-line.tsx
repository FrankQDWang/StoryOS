import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import type { AgentRunResultInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { GROUP_NAMES } from "./memory-section.tsx";
import { EFFECT_WORDS, countParts, writtenEntries, type WrittenEntry } from "./memory-writes.ts";
import type { MemoryEntryTarget } from "./settings-card-host.tsx";
import { FoldSymbol, MemorySymbol } from "./ui-symbols.tsx";

const place = (entry: WrittenEntry) => `${GROUP_NAMES[entry.entryType]} · ${entry.title}`;

/**
 * The memory line of an answer (docs/design/ui-standards.md, "Memory line of an answer"): the Memory writes of the Run
 * as one grey line below the answer. One entry shows its whole place; more entries show the count of each effect, and
 * a press opens the list. A press on an entry opens it in the settings card. An entry that does not exist at the read
 * of the Run has no link. The line is not a part of the text that 复制 copies.
 */
export function MemoryLine({ results, onOpen }: {
  results: readonly AgentRunResultInspect[];
  onOpen: ((link: HTMLElement, target: MemoryEntryTarget) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const shownList = useRef<HTMLUListElement>(null);
  // At the end of a long conversation, the open list comes into view.
  useEffect(() => { if (open) shownList.current?.scrollIntoView({ block: "nearest" }); }, [open]);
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
    const line = `${EFFECT_WORDS[entry.effect]}：${place(entry)}`;
    return <div className="memory-line" data-memory-line="">
      {link(entry, <><MemorySymbol size={14} /><span>{line}</span></>, "memory-line-sum")}
    </div>;
  }
  const parts = countParts(entries);
  return <div className="memory-line" data-memory-line="">
    <button type="button" className="memory-line-sum" aria-expanded={open} aria-controls={list}
      data-memory-line-count="" onClick={() => setOpen(!open)}>
      <MemorySymbol size={14} /><span>{parts.join("，")}</span><FoldSymbol />
    </button>
    <ul id={list} ref={shownList} hidden={!open} aria-label="记忆">
      {entries.map((entry) => {
        const verb = parts.length > 1 ? EFFECT_WORDS[entry.effect] : undefined;
        return <li key={entry.memoryEntryId}>{link(entry, <>
          {/* The colon is for a screen reader only, so that the name of each line has the form of one entry. */}
          {verb === undefined ? null : <><span className="memory-line-verb">{verb}</span>
            <span className="memory-line-gap">：</span></>}
          <span className="memory-line-place">{`${GROUP_NAMES[entry.entryType]} · `}
            <span className="memory-line-title">{entry.title}</span></span>
        </>)}</li>;
      })}
    </ul>
  </div>;
}

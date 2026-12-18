import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { AgentRunResultInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { GROUP_NAMES } from "./memory-section.tsx";
import { EFFECT_WORDS, lineParts, usedEntries, writtenEntries } from "./memory-writes.ts";
import type { MemoryEntryTarget } from "./settings-card-host.tsx";
import { FoldSymbol, MemorySymbol } from "./ui-symbols.tsx";

/** One entry of the memory line: a write with its effect, or a use with its sentence. */
type Line = {
  memoryEntryId: string;
  verb: string;
  /** The type and the title, then the place of the sentence of a use. */
  type: string;
  title: string;
  where: string;
  /** The sentence of a use, which a small card shows at hover and at keyboard focus. */
  sentence?: string;
  current: boolean;
  target: MemoryEntryTarget;
};

/** The lines of the writes, then the lines of the uses (ADR 0130, ADR 0131). */
function lines(results: readonly AgentRunResultInspect[]): Line[] {
  return [
    ...writtenEntries(results).map((entry): Line => ({ memoryEntryId: entry.memoryEntryId,
      verb: EFFECT_WORDS[entry.effect], type: GROUP_NAMES[entry.entryType], title: entry.title, where: "",
      current: entry.current,
      target: { memoryEntryId: entry.memoryEntryId, character: entry.entryType === "character" } })),
    ...usedEntries(results).map((entry): Line => {
      const character = entry.entryType === "character";
      return { memoryEntryId: entry.memoryEntryId, verb: "参考了", type: GROUP_NAMES[entry.entryType],
        title: entry.title, current: entry.current,
        where: entry.sentence === undefined ? "" : ` · ${character ? "档案" : ""}第 ${entry.sentence.number} 句`,
        ...(entry.sentence === undefined ? {} : { sentence: entry.sentence.text }),
        target: { memoryEntryId: entry.memoryEntryId, character,
          ...(entry.sentence === undefined ? {} : { sentence: entry.sentence.text }) } };
    }),
  ];
}

/**
 * The memory line of an answer (docs/design/ui-standards.md, "Memory line of an answer"): the Memory writes of the Run
 * and the entries that its answer used, as one grey line below the answer. One entry shows its whole place; more
 * entries show the count of each effect and of the uses, and a press opens the list. A press on an entry opens it in
 * the settings card. An entry that does not exist at the read of the Run has no link. The line is not a part of the
 * text that 复制 copies.
 */
export function MemoryLine({ results, onOpen }: {
  results: readonly AgentRunResultInspect[];
  onOpen: ((link: HTMLElement, target: MemoryEntryTarget) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState<{ text: string; right: number; top: number }>();
  const list = useId();
  const shownList = useRef<HTMLUListElement>(null);
  // At the end of a long conversation, the open list comes into view.
  useEffect(() => { if (open) shownList.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  const shown = lines(results);
  if (shown.length === 0) return null;
  // The card of a sentence is at the left of the panel, so that it covers no other line, and it takes no focus.
  const say = (line: Line) => line.sentence === undefined ? {} : {
    onPointerEnter: (event: { currentTarget: HTMLElement }) => show(line.sentence!, event.currentTarget),
    onPointerLeave: () => setSaid(undefined),
    onFocus: (event: { currentTarget: HTMLElement }) => show(line.sentence!, event.currentTarget),
    onBlur: () => setSaid(undefined),
  };
  const show = (text: string, element: HTMLElement) => {
    const panel = element.closest(".agent-panel")?.getBoundingClientRect() ?? element.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    setSaid({ text, right: globalThis.innerWidth - panel.left + 8, top: box.top + box.height / 2 });
  };
  const link = (line: Line, text: ReactNode, className?: string) => {
    if (!line.current || onOpen === undefined) {
      return <span className={className} data-memory-line-entry="" {...say(line)}>{text}</span>;
    }
    return <button type="button" className={className} data-memory-line-entry={line.memoryEntryId} {...say(line)}
      onClick={(event) => {
        setSaid(undefined);
        onOpen(event.currentTarget, line.target);
      }}>{text}</button>;
  };
  const card = said === undefined ? null : createPortal(
    <div className="memory-line-sentence" role="tooltip" data-memory-line-sentence=""
      style={{ right: said.right, top: said.top }}>{said.text}</div>, document.body);
  if (shown.length === 1) {
    const [line] = shown as [Line];
    return <div className="memory-line" data-memory-line="">
      {link(line, <><MemorySymbol size={14} /><span>{`${line.verb}：${line.type} · ${line.title}${line.where}`}</span></>,
        "memory-line-sum")}
      {card}
    </div>;
  }
  const parts = lineParts(writtenEntries(results), usedEntries(results));
  return <div className="memory-line" data-memory-line="">
    <button type="button" className="memory-line-sum" aria-expanded={open} aria-controls={list}
      data-memory-line-count="" onClick={() => setOpen(!open)}>
      <MemorySymbol size={14} /><span>{parts.join("，")}</span><FoldSymbol />
    </button>
    <ul id={list} ref={shownList} hidden={!open} aria-label="记忆">
      {shown.map((line) => <li key={`${line.verb}:${line.memoryEntryId}`}>{link(line, <>
        {/* The colon is for a screen reader only, so that the name of each line has the form of one entry. */}
        {parts.length > 1 ? <><span className="memory-line-verb">{line.verb}</span>
          <span className="memory-line-gap">：</span></> : null}
        <span className="memory-line-place">{`${line.type} · `}
          <span className="memory-line-title">{line.title}</span>{line.where}</span>
      </>)}</li>)}
    </ul>
    {card}
  </div>;
}

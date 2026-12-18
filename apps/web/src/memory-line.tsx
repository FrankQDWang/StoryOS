import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
  // The sentence that the card shows, and the line that it describes.
  const [said, setSaid] = useState<{ text: string; line: string; element: HTMLElement; focus: boolean }>();
  const list = useId();
  const cardId = useId();
  const shownList = useRef<HTMLUListElement>(null);
  const card = useRef<HTMLDivElement>(null);
  // At the end of a long conversation, the open list comes into view.
  useEffect(() => { if (open) shownList.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  // The card is at the left of the panel, so that it covers no other line, beside its line and in the window. It
  // takes no focus. Esc and a scroll close it, as they close the name of a symbol button. The scroll that keyboard
  // focus makes to show its line comes before the next animation frame, so the card of a focus listens from then.
  useLayoutEffect(() => {
    const shownCard = card.current;
    if (said === undefined || shownCard === null) return;
    const place = () => {
      const box = said.element.getBoundingClientRect();
      const panel = said.element.closest(".agent-panel")?.getBoundingClientRect() ?? box;
      const height = shownCard.offsetHeight;
      const bottom = document.documentElement.clientHeight - height - 12;
      shownCard.style.left = `${Math.max(8, panel.left - 8 - shownCard.offsetWidth)}px`;
      shownCard.style.top = `${Math.max(12, Math.min(box.top + box.height / 2 - height / 2, bottom))}px`;
    };
    const close = (event: Event) => {
      if (event.type === "scroll" || (event as KeyboardEvent).key === "Escape") setSaid(undefined);
    };
    const listen = () => {
      place();
      globalThis.addEventListener("scroll", close, true);
    };
    place();
    globalThis.addEventListener("keydown", close, true);
    const frame = said.focus ? requestAnimationFrame(listen) : undefined;
    if (frame === undefined) listen();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      globalThis.removeEventListener("scroll", close, true);
      globalThis.removeEventListener("keydown", close, true);
    };
  }, [said]);
  const shown = lines(results);
  if (shown.length === 0) return null;
  const say = (line: Line) => {
    if (line.sentence === undefined) return {};
    const show = (focus: boolean) => (event: { currentTarget: HTMLElement }) => setSaid({ text: line.sentence!,
      line: `${line.verb}:${line.memoryEntryId}`, element: event.currentTarget, focus });
    return { onPointerEnter: show(false), onFocus: show(true), onPointerLeave: () => setSaid(undefined),
      onBlur: () => setSaid(undefined),
      "aria-describedby": said?.line === `${line.verb}:${line.memoryEntryId}` ? cardId : undefined };
  };
  const link = (line: Line, text: ReactNode, className?: string) => {
    if (!line.current || onOpen === undefined) {
      // A deleted entry with a sentence takes the keyboard focus for its card, and it has no press: a screen reader
      // reads it as a disabled button with the sentence as its description.
      return <span className={className} data-memory-line-entry="" {...say(line)}
        {...line.sentence === undefined ? {} : { tabIndex: 0, role: "button", "aria-disabled": true }}>{text}</span>;
    }
    return <button type="button" className={className} data-memory-line-entry={line.memoryEntryId} {...say(line)}
      onClick={(event) => {
        setSaid(undefined);
        onOpen(event.currentTarget, line.target);
      }}>{text}</button>;
  };
  const sentenceCard = said === undefined ? null : createPortal(
    <div className="memory-line-sentence" role="tooltip" id={cardId} ref={card} data-memory-line-sentence="">
      {said.text}</div>, document.body);
  if (shown.length === 1) {
    const [line] = shown as [Line];
    return <div className="memory-line" data-memory-line="">
      {link(line, <><MemorySymbol size={14} /><span>{`${line.verb}：${line.type} · ${line.title}${line.where}`}</span></>,
        "memory-line-sum")}
      {sentenceCard}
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
    {sentenceCard}
  </div>;
}

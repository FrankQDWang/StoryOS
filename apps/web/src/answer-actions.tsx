import { useEffect, useRef, useState } from "react";

import { relativeTime } from "./relative-time.ts";
import { SymbolButton, useHoverName } from "./symbol-button.tsx";
import { CopiedSymbol, CopySymbol } from "./ui-symbols.tsx";

/** The sentence of a copy that the browser refused. */
export const COPY_REFUSED_SENTENCE = "没能复制，请选中文字后手动复制。";
/** The time that the check of 复制 shows. */
const COPIED_TIME = 1500;
const FULL_TIME = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

/** The marker of one list item as the page shows it: a dot, a number, or nothing. */
function marker(item: Element, index: number): string {
  const type = getComputedStyle(item).listStyleType;
  if (type === "none") return "";
  if (type !== "decimal") return "• ";
  const list = item.parentElement;
  return `${(list instanceof HTMLOListElement ? list.start : 1) + index}. `;
}

/**
 * The blocks of `parent` as the page shows them: the text of each paragraph, and each list as its items on their own
 * lines, each with its marker. A control and a hidden part are not text of the answer.
 */
function blocks(parent: Element): string[] {
  const shown: string[] = [];
  let line = "";
  // A block keeps the start of each line. Only the empty lines at its two ends go.
  const end = () => {
    const lines = line.split("\n");
    while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
    while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
    if (lines.length > 0) shown.push(lines.join("\n"));
    line = "";
  };
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) line += node.textContent;
    if (!(node instanceof HTMLElement) || node instanceof HTMLButtonElement || node.hidden) continue;
    const display = getComputedStyle(node).display;
    if (display === "none") continue;
    if (node instanceof HTMLUListElement || node instanceof HTMLOListElement) {
      end();
      const items = [...node.children].flatMap((item, index) => {
        const text = blocks(item).join("\n");
        if (text === "") return [];
        const [first = "", ...rest] = text.split("\n");
        const mark = marker(item, index);
        return [[mark + first, ...rest.map((later) => " ".repeat(mark.length) + later)].join("\n")];
      });
      // A list with no text is not a block.
      if (items.length > 0) shown.push(items.join("\n"));
    } else if (display.startsWith("inline")) line += node.innerText;
    else {
      end();
      shown.push(...blocks(node));
    }
  }
  end();
  return shown;
}

/** The text of the parts of an answer as the page shows them, with an empty line between two blocks. */
export function answerCopyText(parts: readonly Element[]): string {
  return parts.flatMap(blocks).join("\n\n");
}

/**
 * 复制 and the time below an answer (docs/design/ui-standards.md, "Writing assistant"). 复制 copies each part of the
 * exchange with `data-answer-part`, as the page shows it. The check shows at the click for 1.5 s (ADR 0123). A refused
 * copy removes the check and shows one sentence in this row, which stays visible until the next press. Only the last
 * press decides. The time is relative to `now`, the clock of the panel, with the full time at hover. `newest` keeps the
 * row visible.
 */
export function AnswerActions({ sentAt, now, newest }: { sentAt: string | undefined; now: Date; newest: boolean }) {
  const [copy, setCopy] = useState<"rest" | "copied" | "refused">("rest");
  const actions = useRef<HTMLDivElement>(null);
  const press = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The end of the row ends each press, so a late answer of the clipboard changes nothing.
  useEffect(() => () => {
    press.current += 1;
    clearTimeout(timer.current);
  }, []);
  const time = sentAt === undefined ? undefined : new Date(sentAt);
  const shownTime = time === undefined || Number.isNaN(time.getTime()) ? undefined : time;
  const full = useHoverName(shownTime === undefined ? "" : FULL_TIME.format(shownTime));
  const copyAnswer = () => {
    const parts = [...actions.current?.closest(".assistant-exchange")?.querySelectorAll("[data-answer-part]") ?? []];
    const mine = ++press.current;
    clearTimeout(timer.current);
    setCopy("copied");
    timer.current = setTimeout(() => {
      if (press.current === mine) setCopy("rest");
    }, COPIED_TIME);
    // The write starts in the click, because a browser can refuse it later. A page with no clipboard throws.
    let writing: Promise<void>;
    try {
      writing = navigator.clipboard.writeText(answerCopyText(parts));
    } catch (error) {
      writing = Promise.reject(error);
    }
    writing.catch(() => {
      if (press.current !== mine) return;
      clearTimeout(timer.current);
      setCopy("refused");
    });
  };
  return <div className="answer-actions" ref={actions} data-answer-actions="" data-newest={newest ? "" : undefined}
    data-copy-refused={copy === "refused" ? "" : undefined}>
    <SymbolButton name={copy === "copied" ? "已复制" : "复制"} data-copy-answer="" onClick={copyAnswer}>
      {copy === "copied" ? <CopiedSymbol /> : <CopySymbol />}</SymbolButton>
    {shownTime === undefined ? null : <time aria-live="off" dateTime={sentAt} onPointerEnter={full.enter}
      onPointerLeave={full.hide}>
      {relativeTime(shownTime, now)}</time>}
    {copy === "refused" ? <span role="status">{COPY_REFUSED_SENTENCE}</span> : null}
    {full.tip}
  </div>;
}

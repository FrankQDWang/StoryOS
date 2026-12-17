import { useEffect, useRef, useState } from "react";

import { relativeTime } from "./relative-time.ts";
import { SymbolButton, useHoverName } from "./symbol-button.tsx";
import { CopiedSymbol, CopySymbol } from "./ui-symbols.tsx";

/** The sentence of a copy that the browser refused. */
export const COPY_REFUSED_SENTENCE = "没能复制这段回答，请选中文字后手动复制。";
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
  const end = () => {
    if (line.trim() !== "") shown.push(line.trim());
    line = "";
  };
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) line += node.textContent;
    if (!(node instanceof HTMLElement) || node instanceof HTMLButtonElement || node.hidden) continue;
    const display = getComputedStyle(node).display;
    if (display === "none") continue;
    if (node instanceof HTMLUListElement || node instanceof HTMLOListElement) {
      end();
      shown.push([...node.children].map((item, index) => {
        const [first = "", ...rest] = blocks(item).join("\n").split("\n");
        const mark = marker(item, index);
        return [mark + first, ...rest.map((text) => " ".repeat(mark.length) + text)].join("\n");
      }).join("\n"));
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
 * copy removes the check and gives one sentence to `onRefused`. The time is relative, with the full time at hover.
 */
export function AnswerActions({ sentAt, onRefused }: { sentAt: string | undefined; onRefused: (sentence: string) => void }) {
  const [copied, setCopied] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const time = sentAt === undefined ? undefined : new Date(sentAt);
  const shownTime = time === undefined || Number.isNaN(time.getTime()) ? undefined : time;
  const full = useHoverName(shownTime === undefined ? "" : FULL_TIME.format(shownTime));
  const copy = () => {
    const parts = [...actions.current?.closest(".assistant-exchange")?.querySelectorAll("[data-answer-part]") ?? []];
    clearTimeout(timer.current);
    setCopied(true);
    timer.current = setTimeout(() => setCopied(false), COPIED_TIME);
    // A page with no clipboard access throws at the call, and a refused write rejects later.
    void Promise.resolve().then(() => navigator.clipboard.writeText(answerCopyText(parts))).catch(() => {
      clearTimeout(timer.current);
      setCopied(false);
      onRefused(COPY_REFUSED_SENTENCE);
    });
  };
  return <div className="answer-actions" ref={actions} data-answer-actions="">
    <SymbolButton name={copied ? "已复制" : "复制"} data-copy-answer="" onClick={copy}>
      {copied ? <CopiedSymbol /> : <CopySymbol />}</SymbolButton>
    {shownTime === undefined ? null : <time dateTime={sentAt} onPointerEnter={full.enter} onPointerLeave={full.hide}>
      {relativeTime(shownTime, new Date())}</time>}
    {full.tip}
  </div>;
}

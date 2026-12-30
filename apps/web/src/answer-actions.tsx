import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { finishEndedTexts } from "./paced-text.ts";
import { relativeTime } from "./relative-time.ts";
import { SymbolButton, useHoverName } from "./symbol-button.tsx";
import { AgainSymbol, CheckSymbol, CopySymbol, ForkSymbol, NextSymbol, PreviousSymbol } from "./ui-symbols.tsx";
import { useReadOnlyTab } from "./read-only-line.tsx";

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
 * The blocks of `parent` as the page shows them: the text of each paragraph, each list as its items on their own
 * lines, each with its marker, and each table as its rows. A control and a hidden part are not text of the answer.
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
    } else if (node instanceof HTMLTableElement) {
      end();
      // Each row is one line, with a tab between its cells.
      shown.push([...node.rows].map((row) => [...row.cells].map((cell) => cell.innerText).join("\t")).join("\n"));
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

/** The version switch of a turn: the shown version `n` of `m`, and the step to the version before or after it. */
export type VersionSwitch = { n: number; m: number; previous: (() => void) | undefined; next: (() => void) | undefined };

/** The row below a turn (docs/design/ui-standards.md, "Writing assistant"); 复制 copies each `data-answer-part`. */
export function AnswerActions({ at, now, newest, copyable = true, again, versions, branch }: {
  /** The end of the answer, or the send when the Run has no stored end. */
  at: string | undefined;
  now: Date;
  newest: boolean;
  copyable?: boolean;
  again?: (() => void) | undefined;
  versions?: VersionSwitch | undefined;
  /** 从这里分出新对话, after 重新生成. */
  branch?: (() => void) | undefined;
}) {
  const readOnly = useReadOnlyTab();
  const [copy, setCopy] = useState<"rest" | "copied" | "refused">("rest");
  const actions = useRef<HTMLDivElement>(null);
  const press = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The end of the row ends each press, so a late answer of the clipboard changes nothing.
  useEffect(() => () => {
    press.current += 1;
    clearTimeout(timer.current);
  }, []);
  const time = at === undefined ? undefined : new Date(at);
  const shownTime = time === undefined || Number.isNaN(time.getTime()) ? undefined : time;
  const full = useHoverName(shownTime === undefined ? "" : FULL_TIME.format(shownTime));
  const copyAnswer = () => {
    // The copy takes the complete answer, also while its last characters still show.
    flushSync(finishEndedTexts);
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
    {copyable ? <SymbolButton name={copy === "copied" ? "已复制" : "复制"} data-copy-answer="" onClick={copyAnswer}>
      {copy === "copied" ? <CheckSymbol /> : <CopySymbol />}</SymbolButton> : null}
    {again === undefined ? null
      : <SymbolButton name="重新生成" data-regenerate-answer="" onClick={again}><AgainSymbol /></SymbolButton>}
    {branch === undefined ? null
      : <SymbolButton name="从这里分出新对话" disabled={readOnly} onClick={branch}><ForkSymbol /></SymbolButton>}
    {/* A screen reader reads the name of the group, not the shown n/m. */}
    {versions === undefined ? null : <span className="answer-versions" role="group"
      aria-label={`第 ${versions.n} 版，共 ${versions.m} 版`}>
      <SymbolButton name="上一版" disabled={versions.previous === undefined}
        onClick={versions.previous}><PreviousSymbol /></SymbolButton>
      <span aria-hidden="true" data-version-counter="">{versions.n}/{versions.m}</span>
      <SymbolButton name="下一版" disabled={versions.next === undefined}
        onClick={versions.next}><NextSymbol /></SymbolButton>
    </span>}
    {shownTime === undefined ? null : <time aria-live="off" dateTime={at} onPointerEnter={full.enter}
      onPointerLeave={full.hide}>
      {relativeTime(shownTime, now)}</time>}
    {copy === "refused" ? <span role="status">{COPY_REFUSED_SENTENCE}</span> : null}
    {full.tip}
  </div>;
}

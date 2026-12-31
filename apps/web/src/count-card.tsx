import { useEffect, useId, useState } from "react";

import { readCountAtStartOfDay } from "./project-reads.ts";
import "./count-card.css";

const NUMBER = new Intl.NumberFormat("en-US");
/** A count of characters, or the sign of a count that is not known. */
const characters = (count: number | undefined) => count === undefined ? "—" : `${NUMBER.format(count)} 字`;
/** The characters of today with their sign. */
const signed = (count: number) => `${count > 0 ? "+" : count < 0 ? "−" : ""}${characters(Math.abs(count))}`;

/** The count of the manuscript at the start of a day of the browser: `undefined` before the answer of the Server. */
type DayStart = { projectId: string; day: number; count?: number | "failed" };

/**
 * The count of the Chapter in the status line, with its card (docs/design/ui-standards.md, "Manuscript"): 全书 and 今天,
 * the difference from the start of the day. The card shows at hover, at a press, and at keyboard focus, and it takes no
 * focus. A leave, Esc, and a scroll close it. Only its first open on a day reads the start of that day, and the next open
 * reads it again after a failed read.
 */
export function ChapterCount({ projectId, baseUrl, fetchImpl, chapter, manuscript }: {
  projectId: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  /** The count of the Chapter on the screen, or `undefined` with no Chapter. */
  chapter: number | undefined;
  /** The count of the manuscript with the text on the screen, or `undefined` when it is not known. */
  manuscript: number | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<DayStart>();
  const card = useId();
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event.type === "scroll" || (event as KeyboardEvent).key === "Escape") setOpen(false);
    };
    addEventListener("keydown", close, true);
    addEventListener("scroll", close, true);
    return () => {
      removeEventListener("keydown", close, true);
      removeEventListener("scroll", close, true);
    };
  }, [open]);
  const show = () => {
    if (open) return;
    setOpen(true);
    const day = new Date().setHours(0, 0, 0, 0);
    if (start?.projectId === projectId && start.day === day && start.count !== "failed") return;
    const read: DayStart = { projectId, day };
    setStart(read);
    const answer = (count: number | "failed") => setStart((latest) => latest === read ? { ...read, count } : latest);
    readCountAtStartOfDay({ projectId, baseUrl, fetchImpl }, day).then(answer, () => answer("failed"));
  };
  const hide = () => setOpen(false);
  const atStart = start?.projectId === projectId ? start.count : undefined;
  const today = manuscript === undefined || atStart === "failed" ? "—" : atStart === undefined ? "…"
    : signed(manuscript - atStart);

  return <span className="chapter-count">
    <button type="button" data-chapter-count="" aria-describedby={open ? card : undefined}
      // A press keeps the focus and the caret in the text.
      onMouseDown={(event) => event.preventDefault()}
      onClick={show} onPointerEnter={show} onFocus={show} onPointerLeave={hide} onBlur={hide}>
      本章 {chapter ?? "—"} 字
    </button>
    {open ? <span className="count-card" role="tooltip" id={card} data-count-card="">
      <span>全书</span><span data-manuscript-count="">{characters(manuscript)}</span>
      <span>今天</span><span data-count-of-today="">{today}</span>
    </span> : null}
  </span>;
}

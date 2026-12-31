import { useEffect, useId, useRef, useState } from "react";

import { readCountAtStartOfDay } from "./project-reads.ts";
import "./count-card.css";

const NUMBER = new Intl.NumberFormat("en-US");
/** A count of characters, or the sign of a count that is not known. */
const characters = (count: number | undefined) => count === undefined ? "—" : `${NUMBER.format(count)} 字`;
/** The characters of today with their sign. */
const signed = (count: number) => `${count > 0 ? "+" : count < 0 ? "−" : ""}${characters(Math.abs(count))}`;

/** The count of the manuscript at the start of a day of the browser: `undefined` before the answer of the Server. */
type DayStart = { day: number; count?: number | "failed" };
/** The start of the day of the open Project. */
export type CountAtStart = ReturnType<typeof useCountAtStart>;

/**
 * The one owner of the count of the open Project at the start of the day. It lives longer than each editor part, so a
 * Chapter switch keeps the count.
 */
export function useCountAtStart({ projectId, baseUrl, fetchImpl }: { projectId: string; baseUrl: string; fetchImpl: typeof fetch }) {
  const [start, setStart] = useState<DayStart>();
  return {
    count: start?.count,
    /** Reads the start of this day, if no read of the day answers or waits. */
    read: () => {
      const day = new Date().setHours(0, 0, 0, 0);
      if (start?.day === day && start.count !== "failed") return;
      const read: DayStart = { day };
      setStart(read);
      const answer = (count: number | "failed") => setStart((latest) => latest === read ? { ...read, count } : latest);
      readCountAtStartOfDay({ projectId, baseUrl, fetchImpl }, day).then(answer, () => answer("failed"));
    },
  };
}

/**
 * The count of the Chapter in the status line, with its card (docs/design/ui-standards.md, "Manuscript"): 全书 and 今天,
 * the difference from the start of the day. The card shows at hover, at a press, and at keyboard focus, and it takes no
 * focus. A leave, Esc, and a scroll of a part that contains the count close it. Only its first open on a day reads the
 * start of that day, and the next open reads it again after a failed read.
 */
export function ChapterCount({ start, chapter, manuscript }: {
  start: CountAtStart;
  /** The count of the Chapter on the screen, or `undefined` with no Chapter. */
  chapter: number | undefined;
  /** The count of the manuscript with the text on the screen, or `undefined` when it is not known. */
  manuscript: number | undefined;
}) {
  const [open, setOpen] = useState(false);
  const card = useId();
  const line = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event.type === "scroll" ? event.target instanceof Node && event.target.contains(line.current)
        : (event as KeyboardEvent).key === "Escape") setOpen(false);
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
    start.read();
  };
  const hide = () => setOpen(false);
  const today = manuscript === undefined || start.count === "failed" ? "—" : start.count === undefined ? "…"
    : signed(manuscript - start.count);

  return <span className="chapter-count" ref={line}>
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

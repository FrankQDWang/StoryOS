import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { EditorState, Transaction } from "@tiptap/pm/state";

import { heldBlocksKey, shownBlocks, shownElement, type ShownBlock } from "./accepted-at-click.ts";
import { showLandingMark, showLandingMarkOn } from "./landing-mark.ts";

const MAX_LINES = 24;
/** The place below the top of the editor panel that the current paragraph has reached. */
const READING_LINE = 120;
const SCROLL_SHOWN_MS = 700;

type Entry = ShownBlock;

/** The open card of the rail, with its scroll place, or `undefined` while it is closed. */
export type RailCardPlace = { current: { top?: number } | undefined };
/** The page keeps the card of a Chapter here, so it stays when the editor part starts again (#2599). */
export const RailCard = createContext<RailCardPlace | undefined>(undefined);

/**
 * Each paragraph and small heading that the page shows with text, also the paragraphs of an Acceptance from its click
 * (`shownBlocks`), each with its own element. A candidate is not a paragraph of the Chapter.
 */
function entriesOf(state: EditorState): Entry[] {
  return shownBlocks(state).filter((block) => /\S/u.test(block.text))
    .map((block) => ({ ...block, text: block.text.slice(0, 80) }));
}

/** The entries that have a line: the small headings first, then the paragraphs at equal steps, at most 24. */
function lineIndexes(entries: readonly { heading: boolean }[]): number[] {
  const spread = (list: number[], count: number) => list.length <= count ? list
    : Array.from({ length: count }, (_, step) => list[Math.floor(step * list.length / count)]!);
  const headings = spread(entries.flatMap((entry, index) => entry.heading ? [index] : []), MAX_LINES);
  const paragraphs = entries.flatMap((entry, index) => entry.heading ? [] : [index]);
  return [...headings, ...spread(paragraphs, MAX_LINES - headings.length)].sort((a, b) => a - b);
}

/** The last entry that reached the reading line, by a binary search: a few layout reads, not one for each entry. */
function currentEntry(editor: Editor, entries: readonly Entry[], panel: HTMLElement): number {
  const line = panel.getBoundingClientRect().top + READING_LINE;
  let [low, high] = [0, entries.length - 1];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const block = shownElement(editor.view, entries[middle]!);
    // One pixel more, so that a paragraph that a jump put at the reading line is current.
    if (block instanceof HTMLElement && block.getBoundingClientRect().top <= line + 1) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * The short lines at the right edge of the manuscript, one for each paragraph up to 24, and the card of all paragraphs
 * at hover. A click on a row goes to its paragraph with the landing mark.
 */
export function ParagraphRail({ editor }: { editor: Editor }) {
  const [entries, setEntries] = useState(() => entriesOf(editor.state));
  const [current, setCurrent] = useState(0);
  const own = useRef<{ top?: number }>(undefined);
  const place = useContext(RailCard) ?? own;
  const [open, setOpen] = useState(() => place.current !== undefined);
  const show = (next: boolean) => {
    place.current = next ? place.current ?? {} : undefined;
    setOpen(next);
  };
  const rail = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const panelOf = () => rail.current?.closest<HTMLElement>(".editor-panel") ?? null;

  useEffect(() => {
    const panel = panelOf();
    let [frame, shown] = [0, 0];
    let latest = entriesOf(editor.state);
    setEntries(latest);
    const measure = () => {
      frame = 0;
      if (panel !== null && latest.length > 0) setCurrent(currentEntry(editor, latest, panel));
    };
    const later = () => { if (frame === 0) frame = requestAnimationFrame(measure); };
    const changed = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged && transaction.getMeta(heldBlocksKey) === undefined) return;
      latest = entriesOf(editor.state);
      setEntries(latest);
      later();
    };
    const scrolled = () => {
      later();
      panel?.setAttribute("data-scrolling", "");
      clearTimeout(shown);
      shown = window.setTimeout(() => panel?.removeAttribute("data-scrolling"), SCROLL_SHOWN_MS);
    };
    editor.on("transaction", changed);
    panel?.addEventListener("scroll", scrolled, { passive: true });
    // A divider, a collapse of the assistant, and the window change the width of the panel, and so the lines of text.
    const resized = new ResizeObserver(later);
    if (panel !== null) resized.observe(panel);
    later();
    return () => {
      editor.off("transaction", changed);
      panel?.removeEventListener("scroll", scrolled);
      resized.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(shown);
      panel?.removeAttribute("data-scrolling");
    };
  }, [editor]);

  useLayoutEffect(() => {
    if (card.current !== null && place.current?.top !== undefined) {
      card.current.scrollTop = place.current.top;
      return;
    }
    const row = card.current?.querySelector<HTMLElement>("[aria-current]");
    if (card.current !== null && row !== null && row !== undefined) {
      card.current.scrollTop = row.offsetTop - card.current.clientHeight / 2;
    }
  }, [open]);

  // The pointer can leave the card while a new rail replaces the earlier one. The new one then gets no leave.
  useEffect(() => {
    if (!open) return undefined;
    const over = (event: MouseEvent) => {
      if (event.target instanceof Node && rail.current?.contains(event.target) !== true) show(false);
    };
    document.addEventListener("mouseover", over);
    return () => { document.removeEventListener("mouseover", over); };
  }, [open]);

  const go = (entry: Entry) => {
    const panel = panelOf();
    const block = shownElement(editor.view, entry);
    if (panel === null || !(block instanceof HTMLElement)) return;
    const top = panel.scrollTop + block.getBoundingClientRect().top - panel.getBoundingClientRect().top - READING_LINE;
    panel.scrollTo({ top, behavior: "smooth" });
    if (entry.part === 0) showLandingMark(editor.view, entry.position);
    else showLandingMarkOn(block);
  };

  const lines = lineIndexes(entries);
  const currentLine = lines.filter((index) => index <= current).at(-1) ?? lines[0];
  return (
    <div className="paragraph-rail" ref={rail} data-paragraph-rail="">
      {lines.length === 0 ? null : <div className="paragraph-rail-place"
        onMouseEnter={() => show(true)} onMouseLeave={() => show(false)}>
        <div className="paragraph-rail-lines" aria-hidden="true">
          {lines.map((index) => <span key={index} data-heading={entries[index]!.heading || undefined}
            data-current={index === currentLine || undefined} />)}
        </div>
        {open ? <div className="paragraph-rail-card soft-edge" ref={card} data-paragraph-rail-card=""
          onScroll={(event) => { if (place.current !== undefined) place.current.top = event.currentTarget.scrollTop; }}>
          {entries.map((entry, index) => <button key={`${entry.position}:${entry.part}`} type="button"
            data-heading={entry.heading || undefined} aria-current={index === current ? "location" : undefined}
            onClick={() => go(entry)}>{entry.text}</button>)}
        </div> : null}
      </div>}
    </div>
  );
}

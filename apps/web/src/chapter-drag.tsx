import { type MouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { type DropPlace, dropOf, type Tree } from "./tree-acts.ts";
import type { ItemAct } from "./tree-item-acts.ts";

/** A press that moves less is a click. */
const DRAG_DISTANCE = 4;
/** A closed Volume opens when the pointer stays on its row for this time. */
const OPEN_VOLUME_MS = 500;
/** The tree scrolls while the pointer is this near to its top or bottom edge. */
const EDGE = 32;
const SCROLL_STEP = 8;

/** What the rows of the tree show of a drag. It stays the same object while the pointer moves. */
interface Dragged {
  chapterId: string;
  /** The closed Volumes that this drag opened. They are closed again at its end. */
  opened: readonly string[];
}
interface Shown {
  dragged: Dragged;
  title: string;
  x: number;
  y: number;
  /** Where a release puts the Chapter, with the place of its line. None outside of the tree. */
  drop?: { place: DropPlace; top: number; left: number; width: number } | undefined;
}
interface Page {
  tree: Tree;
  /** The matches of the search have the place of the tree, or the tab does not edit. */
  off: () => boolean;
  onDrop: (act: ItemAct) => void;
  focusText: (() => void) | undefined;
}

/** The place of a release at the height `y`, from the row there: the half of a Chapter, or the row of a Volume. */
function dropAt(list: HTMLElement, y: number) {
  const rows = [...list.querySelectorAll<HTMLElement>("li[data-volume-id] > .volume-row, li[data-volume-id] > ul > li[data-chapter-id]")]
    .map((row) => ({ row, box: row.getBoundingClientRect() })).filter(({ box }) => box.height > 0);
  const at = rows.filter(({ box }) => box.top <= y).at(-1) ?? rows[0];
  if (at === undefined) return undefined;
  const { row, box } = at;
  const volume = row.closest<HTMLElement>("li[data-volume-id]")!;
  const volumeId = volume.dataset.volumeId!;
  const of = row.dataset.chapterId;
  const side = y < (box.top + box.bottom) / 2 ? "before" : "after";
  return { top: of !== undefined && side === "before" ? box.top : box.bottom,
    place: of === undefined ? { volumeId } : { volumeId, side, of } as const,
    closed: of === undefined && y >= box.top && y < box.bottom && volume.dataset.volumeExpanded === "false" ? volumeId : undefined };
}

/** The one owner of the drag of a Chapter, from the press to its end. The Server and the queue know nothing of it before the drop. */
function createChapterDrag(page: () => Page, list: () => HTMLElement | null) {
  let shown: Shown | undefined;
  let press: { id: number; ends: AbortController; writes: boolean } | undefined;
  let waits: { volumeId: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let frame: number | undefined;
  // The click of a press that became a drag opens no Chapter.
  let moved = false;
  const listeners = new Set<() => void>();
  const show = (next: Shown | undefined) => {
    shown = next;
    for (const listener of [...listeners]) listener();
  };
  const end = () => {
    if (press === undefined) return;
    press.ends.abort();
    clearTimeout(waits?.timer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    const { writes } = press;
    press = waits = frame = undefined;
    if (shown === undefined) return;
    show(undefined);
    if (writes) page().focusText?.();
  };
  /** Looks for the place below the pointer, in the tree that shows now. */
  const look = (x = shown?.x ?? 0, y = shown?.y ?? 0) => {
    if (shown === undefined) return;
    const box = list()?.getBoundingClientRect();
    const nav = list()?.parentElement?.getBoundingClientRect();
    if (box === undefined || nav === undefined) return;
    const { dragged } = shown;
    const { tree, off } = page();
    if (off() || !tree.volumes.some(({ chapters }) => chapters.some((chapter) => chapter.chapter_id === dragged.chapterId))) {
      end();
      return;
    }
    const inside = x >= nav.left && x < nav.right;
    const at = inside && y >= nav.top && y < nav.bottom ? dropAt(list()!, y) : undefined;
    if (waits?.volumeId !== at?.closed) {
      clearTimeout(waits?.timer);
      const volumeId = at?.closed;
      waits = volumeId === undefined ? undefined : { volumeId, timer: setTimeout(() => {
        waits = undefined;
        if (shown !== undefined) show({ ...shown, dragged: { ...shown.dragged, opened: [...shown.dragged.opened, volumeId] } });
      }, OPEN_VOLUME_MS) };
    }
    const step = !inside ? 0 : Math.abs(y - nav.top) <= EDGE ? -SCROLL_STEP : Math.abs(y - nav.bottom) <= EDGE ? SCROLL_STEP : 0;
    // The scroll event looks again, so the scroll goes on until its end or until the pointer leaves the edge.
    if (step !== 0) frame ??= requestAnimationFrame(() => { frame = undefined; list()?.scrollBy(0, step); });
    else if (frame !== undefined) { cancelAnimationFrame(frame); frame = undefined; }
    const drop = at && { place: at.place, top: Math.max(box.top, Math.min(at.top, box.bottom)), left: box.left, width: list()!.clientWidth };
    if (x !== shown.x || y !== shown.y || JSON.stringify(drop) !== JSON.stringify(shown.drop)) show({ ...shown, x, y, drop });
  };
  return {
    end, look,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    shown: () => shown,
    dragged: () => shown?.dragged,
    onClickCapture: (event: MouseEvent) => {
      // A click of the keyboard has no press.
      if (!moved || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    },
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      const { target, button, pointerType, pointerId: id, clientX, clientY } = event;
      if (press !== undefined) return;
      moved = false;
      const row = target instanceof Element ? target.closest<HTMLElement>("li[data-chapter-id]") : null;
      const title = row?.querySelector<HTMLElement>("[data-chapter-title]");
      if (button !== 0 || pointerType === "touch" || event.metaKey || event.ctrlKey || page().off() || title == null
        || target !== row && target !== title) return;
      const ends = new AbortController();
      const { signal } = ends;
      press = { id, ends, writes: document.activeElement?.closest("[data-manuscript-editor]") != null };
      const moves = (move: PointerEvent) => {
        if (move.pointerId !== id) return;
        // The release was at a place that gives no event.
        if ((move.buttons & 1) === 0) { end(); return; }
        const { clientX: x, clientY: y } = move;
        if (shown === undefined) {
          if (Math.hypot(x - clientX, y - clientY) < DRAG_DISTANCE) return;
          moved = true;
          // The rows get no hover and no other event of the pointer.
          list()?.setPointerCapture(id);
          show({ dragged: { chapterId: row!.dataset.chapterId!, opened: [] }, title: title.textContent, x, y });
        }
        look(x, y);
      };
      const releases = (up: PointerEvent) => {
        if (up.pointerId !== id) return;
        if (shown !== undefined) look(up.clientX, up.clientY);
        const act = shown?.drop && dropOf(page().tree, shown.dragged.chapterId, shown.drop.place);
        end();
        if (act !== undefined) page().onDrop(act);
      };
      addEventListener("pointermove", moves, { signal });
      addEventListener("pointerup", releases, { signal });
      addEventListener("pointercancel", end, { signal });
      addEventListener("blur", end, { signal });
      document.addEventListener("scroll", () => { look(); }, { signal, capture: true });
      // The press selects no text on its way.
      document.addEventListener("selectstart", (start) => { start.preventDefault(); }, { signal });
      addEventListener("keydown", (key) => {
        if (key.key !== "Escape" || shown === undefined) return;
        key.preventDefault();
        key.stopPropagation();
        end();
      }, { signal, capture: true });
    },
  };
}
type ChapterDrag = ReturnType<typeof createChapterDrag>;

/** The drag of a Chapter in the list `list` of the tree. */
export function useChapterDrag(list: RefObject<HTMLElement | null>, page: Page): ChapterDrag & { now: Dragged | undefined } {
  const latest = useRef(page);
  const [drag] = useState(() => createChapterDrag(() => latest.current, () => list.current));
  // The tree can change during the drag, and the drop is for the tree of its moment.
  useLayoutEffect(() => { latest.current = page; });
  // Not a layout effect: a layout before the text of a new view is there takes the scroll place of the text.
  useEffect(() => { drag.look(); });
  useLayoutEffect(() => drag.end, [drag]);
  return { ...drag, now: useSyncExternalStore(drag.subscribe, drag.dragged) };
}

/** The card with the title at the pointer, and the line at the place of the drop. Only this part draws at each move. */
export function ChapterDragLayer({ drag }: { drag: ChapterDrag }) {
  const shown = useSyncExternalStore(drag.subscribe, drag.shown);
  if (shown === undefined) return null;
  const { title, x, y, drop } = shown;
  return <div aria-hidden="true">
    {drop === undefined ? null : <div className="chapter-drop-line" style={{ top: drop.top, left: drop.left, width: drop.width }} />}
    <div className="chapter-drag-card" style={{ top: y, left: x }}>{title}</div>
  </div>;
}

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { changedWidths, columnLayout, keepWidths, readKeptWidths, type Column, type Side }
  from "./column-widths.ts";

const NAMES: Record<Side, string> = { tree: "调整目录宽度", assistant: "调整写作助手宽度" };
// The Subrun drawer is outside the workspace, so the widths are on the root element.
const VARIABLES: Record<Side, string> = { tree: "--tree-width", assistant: "--assistant-panel-width" };
const KEY_STEP = 16;

/** The two dividers of the workspace. They change the widths of the tree and the assistant, which the browser keeps. */
export function ColumnDividers({ workspace, collapsed }: {
  workspace: HTMLElement | null;
  collapsed: boolean;
}) {
  const [kept, setKept] = useState(readKeptWidths);
  const [width, setWidth] = useState<number>();
  const [dragged, setDragged] = useState<Side>();
  const endDrag = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    if (workspace === null) return;
    setWidth(workspace.clientWidth);
    const observer = new ResizeObserver(([entry]) => { if (entry !== undefined) setWidth(entry.contentRect.width); });
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [workspace]);
  const layout = width === undefined ? undefined : columnLayout(kept, width, collapsed);
  const latest = useRef({ kept, width, collapsed });
  latest.current = { kept, width, collapsed };
  useLayoutEffect(() => {
    if (layout === undefined) return;
    const root = document.documentElement.style;
    root.setProperty(VARIABLES.tree, `${layout.tree.value}px`);
    root.setProperty(VARIABLES.assistant, `${layout.assistant.value}px`);
  }, [layout?.tree.value, layout?.assistant.value]);
  useEffect(() => () => {
    endDrag.current?.();
    for (const name of Object.values(VARIABLES)) document.documentElement.style.removeProperty(name);
  }, []);
  if (layout === undefined) return null;

  /** Applies a change of one divider, and gives false when nothing changed. */
  const change = (side: Side, value: number | undefined, keep: boolean) => {
    const current = latest.current;
    if (current.width === undefined) return false;
    const next = changedWidths(current.kept, current.width, current.collapsed, side, value);
    if (next === undefined) return false;
    current.kept = next;
    setKept(next);
    if (keep) keepWidths(next);
    return true;
  };
  // The tree grows to the right, and the assistant grows to the left.
  const toRight = (side: Side) => side === "tree" ? 1 : -1;

  const startDrag = (side: Side, event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || endDrag.current !== undefined) return;
    event.preventDefault();
    const [divider, pointer, start, value] = [event.currentTarget, event.pointerId, event.clientX, layout[side].value];
    let moved = false;
    const move = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== pointer) return;
      moved = change(side, value + (next.clientX - start) * toRight(side), false) || moved;
    };
    const end = (next?: globalThis.PointerEvent) => {
      if (next !== undefined && next.pointerId !== pointer) return;
      for (const name of ["pointermove", "pointerup", "pointercancel", "lostpointercapture"] as const) {
        divider.removeEventListener(name, name === "pointermove" ? move : end);
      }
      if (divider.hasPointerCapture(pointer)) divider.releasePointerCapture(pointer);
      document.body.classList.remove("column-dragging");
      endDrag.current = undefined;
      setDragged(undefined);
      if (moved) keepWidths(latest.current.kept);
    };
    divider.setPointerCapture(pointer);
    divider.addEventListener("pointermove", move);
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
      divider.addEventListener(name, end);
    }
    endDrag.current = end;
    document.body.classList.add("column-dragging");
    setDragged(side);
  };
  const press = (side: Side, event: KeyboardEvent<HTMLDivElement>) => {
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (direction === undefined) return;
    event.preventDefault();
    change(side, layout[side].value + direction * KEY_STEP * toRight(side), true);
  };

  return (["tree", "assistant"] as const).map((side) => side === "assistant" && collapsed ? null
    : <div key={side} className="column-divider" data-column-divider={side} role="separator" tabIndex={0}
      aria-orientation="vertical" aria-label={NAMES[side]} aria-valuenow={layout[side].value}
      aria-valuemin={layout[side].min} aria-valuemax={layout[side].max}
      data-dragging={dragged === side || undefined} data-moves={moves(layout[side], toRight(side))}
      onPointerDown={(event) => startDrag(side, event)} onKeyDown={(event) => press(side, event)}
      onDoubleClick={() => change(side, undefined, true)} />);
}

/** The directions in which a divider can still move, when it is not both. */
function moves(column: Column, toRight: number): "left" | "right" | "none" | undefined {
  const [grows, shrinks] = [column.value < column.max, column.value > column.min];
  if (grows && shrinks) return undefined;
  if (!grows && !shrinks) return "none";
  return grows === (toRight > 0) ? "right" : "left";
}

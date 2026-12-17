import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { columnLayout, keepWidths, readKeptWidths, type Column, type KeptWidths, type Side }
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
  useLayoutEffect(() => {
    if (workspace === null) return;
    setWidth(workspace.clientWidth);
    const observer = new ResizeObserver(([entry]) => { if (entry !== undefined) setWidth(entry.contentRect.width); });
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [workspace]);
  const layout = width === undefined ? undefined : columnLayout(kept, width, collapsed);
  const latest = useRef({ kept, layout });
  latest.current = { kept, layout };
  useLayoutEffect(() => {
    if (layout === undefined) return;
    const root = document.documentElement.style;
    root.setProperty(VARIABLES.tree, `${layout.tree.value}px`);
    root.setProperty(VARIABLES.assistant, `${layout.assistant.value}px`);
  }, [layout?.tree.value, layout?.assistant.value]);
  useEffect(() => () => {
    for (const name of Object.values(VARIABLES)) document.documentElement.style.removeProperty(name);
  }, []);
  if (layout === undefined) return null;

  const change = (side: Side, value: number | undefined, keep: boolean) => {
    const current = latest.current.layout?.[side];
    const next: KeptWidths = { ...latest.current.kept };
    if (value === undefined) delete next[side];
    else if (current !== undefined) next[side] = Math.round(Math.max(current.min, Math.min(current.max, value)));
    latest.current.kept = next;
    setKept(next);
    if (keep) keepWidths(next);
  };
  // The tree grows to the right, and the assistant grows to the left.
  const toRight = (side: Side) => side === "tree" ? 1 : -1;

  const startDrag = (side: Side, event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const [start, value] = [event.clientX, layout[side].value];
    setDragged(side);
    document.body.classList.add("column-dragging");
    const move = (next: globalThis.PointerEvent) => change(side, value + (next.clientX - start) * toRight(side), false);
    const end = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      document.body.classList.remove("column-dragging");
      setDragged(undefined);
      keepWidths(latest.current.kept);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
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

/** The one direction in which a divider at a limit can still move. */
function moves(column: Column, toRight: number): "left" | "right" | undefined {
  const [grows, shrinks] = [column.value < column.max, column.value > column.min];
  if (grows === shrinks) return undefined;
  return grows === (toRight > 0) ? "right" : "left";
}

import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { CheckSymbol } from "./ui-symbols.tsx";
import "./menu.css";

/**
 * Where a menu opens. `x` is its left edge, or its right edge with `edge: "right"`. `y` is its top edge, or its
 * bottom edge with `side: "above"`. The menu moves into the window when the place is outside it.
 */
export interface MenuPlace { x: number; y: number; width: number; edge: "left" | "right"; side: "above" | "below" }

export interface MenuRow {
  key: string;
  label: string;
  /** A grey note after the label. */
  note?: string | undefined;
  symbol?: ReactNode;
  /** True for the selected row of a choice, false for another row of a choice, undefined for an action. */
  checked?: boolean;
  /** The data attributes that tests and journeys read. */
  data?: Record<`data-${string}`, string>;
  onChoose: () => void;
}

export interface MenuGroup { heading?: string; rows: readonly MenuRow[] }

const WINDOW_EDGE = 8;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/** The id of a row of a menu that a text field drives. */
export const menuRowId = (menuId: string, key: string) => `${menuId}-${key}`;

/**
 * The menu of docs/design/ui-standards.md ("Menu"). It takes the focus, Up and Down move it, Enter chooses, and Esc
 * closes. With `field`, a text field keeps the focus and its keys, and the menu shows `field.active` as the
 * highlighted row. A press or a focus outside the menu and `control` closes it. After a choice or Esc, the focus goes
 * back to `control`.
 */
export function Menu({ label, groups, place, control, onClose, marker, field }: {
  label: string;
  groups: readonly MenuGroup[];
  /** Read at each render and each resize of the window. */
  place: () => MenuPlace;
  control: RefObject<HTMLElement | null>;
  onClose: () => void;
  marker: `data-${string}`;
  field?: { id: string; active: string };
}) {
  const box = useRef<HTMLDivElement>(null);
  const placeRef = useRef(place);
  placeRef.current = place;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const apply = () => {
    const menu = box.current;
    if (menu === null) return;
    const at = placeRef.current();
    const width = Math.min(at.width, innerWidth - 2 * WINDOW_EDGE);
    menu.style.width = `${width}px`;
    menu.style.height = "";
    const room = innerHeight - 2 * WINDOW_EDGE;
    const height = Math.min(menu.offsetHeight, room);
    if (menu.offsetHeight > room) menu.style.height = `${room}px`;
    const left = at.edge === "left" ? at.x : at.x - width;
    const top = at.side === "below" ? at.y : at.y - height;
    menu.style.left = `${clamp(left, WINDOW_EDGE, innerWidth - WINDOW_EDGE - width)}px`;
    menu.style.top = `${clamp(top, WINDOW_EDGE, innerHeight - WINDOW_EDGE - height)}px`;
  };
  useLayoutEffect(apply);

  // A layout effect, so that a key that follows the open at once goes to the menu.
  useLayoutEffect(() => {
    if (field === undefined) {
      // The last selected row, which is the choice of the last group, else the first row.
      const rows = [...box.current?.querySelectorAll<HTMLElement>("[data-menu-row]") ?? []];
      (rows.filter((row) => row.getAttribute("aria-checked") === "true").at(-1) ?? rows[0])?.focus();
    }
    const outside = (event: Event) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!box.current?.contains(target) && !control.current?.contains(target)) closeRef.current();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    addEventListener("resize", apply);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      removeEventListener("resize", apply);
    };
    // The menu takes the focus one time, when it opens.
  }, []);

  const back = () => {
    closeRef.current();
    control.current?.focus();
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (field !== undefined) return;
    if (event.key === "Escape") {
      event.preventDefault();
      back();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-menu-row]")];
      const at = rows.findIndex((row) => row === document.activeElement);
      const down = event.key === "ArrowDown";
      rows[at < 0 ? (down ? 0 : rows.length - 1) : (at + (down ? 1 : rows.length - 1)) % rows.length]?.focus();
    }
  };

  return <div ref={box} className="menu" role={field === undefined ? "menu" : "listbox"} aria-label={label}
    id={field?.id} {...{ [marker]: "" }} onKeyDown={keys}>
    {groups.map((group, index) => <div key={group.heading ?? index} className="menu-group" role="group"
      aria-label={group.heading}>
      {group.heading === undefined ? null : <div className="menu-heading" aria-hidden="true">{group.heading}</div>}
      {group.rows.map((row) => <button key={row.key} type="button" className="menu-row" data-menu-row=""
        {...row.data}
        id={field === undefined ? undefined : menuRowId(field.id, row.key)}
        role={field !== undefined ? "option" : row.checked === undefined ? "menuitem" : "menuitemradio"}
        aria-checked={field === undefined ? row.checked : undefined}
        aria-selected={field === undefined ? undefined : row.key === field.active}
        tabIndex={field === undefined ? undefined : -1}
        // The text field keeps the focus while the author clicks a row.
        onMouseDown={field === undefined ? undefined : (event) => event.preventDefault()}
        onClick={() => {
          row.onChoose();
          if (field === undefined) back();
        }}>
        {row.symbol}
        <span className="menu-label">{row.label}</span>
        {row.note === undefined ? null : <small>{row.note}</small>}
        {row.checked === true ? <CheckSymbol /> : null}
      </button>)}
    </div>)}
  </div>;
}

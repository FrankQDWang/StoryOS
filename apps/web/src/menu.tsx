import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { CheckSymbol } from "./ui-symbols.tsx";
import "./menu.css";
import { useReadOnlyTab } from "./read-only-line.tsx";

/**
 * Where a menu opens. `x` is its left edge, or its right edge with `edge: "right"`. `y` is its top edge, or its
 * bottom edge with `side: "above"`. With `flip`, the edge of the other side (the other edge of the control, or the
 * pointer), the menu opens on the other side from `flip` when its rows do not fit on `side` and the other side has more
 * room. The menu moves into the window when the place is outside it. Its height is not more than the free space on
 * its side, or than `maxHeight`.
 */
export interface MenuPlace {
  x: number; y: number; width: number; edge: "left" | "right"; side: "above" | "below"; maxHeight?: number;
  flip?: number;
  /** When the free space is less than this height, the box stays in the window over its place, with its whole height. */
  minHeight?: number;
}

/** Where a menu opens: at its control, or at the pointer of a right click. */
export type MenuOpening = "control" | { x: number; y: number; flip: number };

/**
 * The place of a menu below the left edge of its control (above it with no room below), read at the call, so that the
 * menu follows its control. A menu at the pointer keeps the place of the pointer.
 */
export function placeOf(opening: MenuOpening, control: HTMLElement | null): { x: number; y: number; flip: number } {
  if (opening !== "control") return opening;
  const box = control?.getBoundingClientRect();
  return { x: box?.left ?? 0, y: (box?.bottom ?? 0) + 4, flip: (box?.top ?? 0) - 4 };
}

export interface MenuRow {
  key: string;
  label: string;
  /** A grey note after the label. When the row is too narrow, the note is cut and the label keeps its width. */
  note?: ReactNode;
  /** The keys of the same action, at the right of the row. */
  keys?: string;
  /** A grey count at the right of the row. A long label is cut before it. */
  count?: string;
  /** The row opens this second card beside it, and does nothing else. */
  card?: { heading: string; rows: readonly MenuRow[] };
  symbol?: ReactNode;
  /** True for the selected row of a choice, false for another row of a choice, undefined for an action. */
  checked?: boolean;
  /**
   * True for a row with `checked` that is alone in its choice: a checkbox item for a screen reader, with the look of a
   * row of a choice. The highlight at the open does not go to it.
   */
  alone?: boolean;
  /** The data attributes that tests and journeys read. */
  data?: Record<`data-${string}`, string>;
  /** A row that the author cannot choose now: grey, and the keys and the pointer go past it. */
  disabled?: boolean;
  /** The choice shows a field that takes the focus, so the focus does not go back to the control. */
  opensField?: boolean;
  /** A row that opens this address with a page load. It is a link, and `onChoose` runs before the load. */
  href?: string;
  onChoose: () => void;
}

/** `status` is a line of text after the rows, for example the state of a read. It is not a row. */
export interface MenuGroup { heading?: string; rows: readonly MenuRow[]; status?: string }

/** A text field that keeps the focus and its keys. It owns the highlighted row, and the pointer moves it. */
interface MenuField { id: string; active: string; onActive: (key: string) => void }

const WINDOW_EDGE = 8;
/** The marker of the second card of a menu, its free space to the menu, and a height that cuts a row. */
const CARD = "data-menu-card";
const CARD_GAP = 4;
/** The padding and the heading of a card, above its first row. */
const CARD_HEAD = 31;
const CARD_MAX_HEIGHT = 350;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/** The id of a row of a menu that a text field drives. */
export const menuRowId = (menuId: string, key: string) => `${menuId}-${key}`;

/**
 * Puts a box at `at` in the window, with the rule of a menu: the width of `at`, the height of its content up to the free
 * space and `maxHeight`, the other side when it has more room, and the window edge.
 */
export function placeInWindow(menu: HTMLElement, at: MenuPlace): void {
  const width = Math.min(at.width, innerWidth - 2 * WINDOW_EDGE);
  menu.style.width = `${width}px`;
  // The height of the content, read with no change of the height, so that the scroll stays.
  const last = menu.lastElementChild instanceof HTMLElement ? menu.lastElementChild : null;
  const content = last === null ? 0
    : last.offsetTop + last.offsetHeight + parseFloat(getComputedStyle(menu).paddingBottom);
  const roomOf = (side: MenuPlace["side"], y: number) => side === "above" ? y - WINDOW_EDGE
    : innerHeight - WINDOW_EDGE - y;
  let { side, y } = at;
  const other = side === "above" ? "below" : "above";
  if (at.flip !== undefined && content > roomOf(side, y) && roomOf(other, at.flip) > roomOf(side, y)) {
    side = other;
    y = at.flip;
  }
  let height = Math.max(0, Math.min(content, roomOf(side, y), at.maxHeight ?? Infinity));
  if (at.minHeight !== undefined && height < Math.min(at.minHeight, content)) {
    height = Math.min(content, innerHeight - 2 * WINDOW_EDGE, at.maxHeight ?? Infinity);
  }
  menu.style.height = `${height}px`;
  const left = at.edge === "left" ? at.x : at.x - width;
  const top = side === "below" ? y : y - height;
  menu.style.left = `${clamp(left, WINDOW_EDGE, innerWidth - WINDOW_EDGE - width)}px`;
  menu.style.top = `${clamp(top, WINDOW_EDGE, innerHeight - WINDOW_EDGE - height)}px`;
}

interface Point { x: number; y: number }
/** The pointer moves in whole pixels, so a slow way to a low row can start straight down. */
const WAY_SLACK = 6;
/** True when `to` is on the way of the pointer from `left`, where it left the row of `card`, to the near edge of the card. */
function goesTo(card: DOMRect, left: Point, to: Point): boolean {
  const right = card.left > left.x;
  const x = right ? card.left : card.right;
  const from = { x: left.x + (right ? -WAY_SLACK : WAY_SLACK), y: left.y };
  const corners = [from, { x, y: card.top }, { x, y: card.bottom }] as const;
  const sides = corners.map((one, at) => {
    const other = corners[(at + 1) % 3]!;
    return (other.x - one.x) * (to.y - one.y) - (other.y - one.y) * (to.x - one.x);
  });
  return sides.every((side) => side >= 0) || sides.every((side) => side <= 0);
}

/** The place of the second card: beside the menu, with its first row at the height of `row`, or over it with no room below. With no room for its width, it is on the side with more room. */
function cardPlace(row: HTMLElement, width: number): MenuPlace {
  const menu = row.closest(".menu")!.getBoundingClientRect();
  const room = innerWidth - WINDOW_EDGE - menu.right - CARD_GAP;
  const right = room >= width || room >= menu.left - CARD_GAP - WINDOW_EDGE;
  return { x: right ? menu.right + CARD_GAP : menu.left - CARD_GAP, y: row.getBoundingClientRect().top - CARD_HEAD, width,
    edge: right ? "left" : "right", side: "below", maxHeight: CARD_MAX_HEIGHT, minHeight: Infinity };
}

/**
 * The menu of docs/design/ui-standards.md ("Menu"). The row of `deletes` is alone in the last group. Each row stays, and
 * a row with no effect now is `disabled`. One row that is not disabled is highlighted: the pointer and the keys move it,
 * it scrolls into the view, and it is the one Tab stop of the menu. Without `field`, the menu owns that row and the row
 * has the focus: Up and Down move it, Enter chooses, and Esc closes. With no such row, the menu box has the focus, and
 * Esc closes. A press or a focus outside the menu and `control` closes the menu. For each kind of menu:
 * - A menu of a control: a scroll of a part that contains `control` closes it when the scroll moved `control`, and so
 *   does a hide of `control`, so that a menu acts only on the row that it stands beside. At a resize of the window, it
 *   moves with `control`.
 * - A menu `atPointer`: the same, but a resize of the window closes it.
 * - A menu of a text field (`field`): the field owns the highlighted row and keeps the focus. At a scroll and a resize,
 *   the menu moves with its field, and a hide of the field closes it.
 * - The paragraph menu: its control is the handle, which moves with its paragraph, so the menu moves with it.
 * A row with a `card` opens it at the pointer, a click, Enter, and Right. The card is a menu whose control is the row
 * (`inCard`): Left and Esc close only the card, and a choice in it closes the menu.
 * After a choice or Esc, the focus goes back to `control`, or to `focusBack` (the editor, for the handle that takes no
 * focus), but not after a row with `opensField`, whose field takes it, and not after a link row, which keeps the menu
 * until its page load.
 */
export function Menu({ label, groups: given, deletes, place, atPointer = false, control, onClose, marker, field,
  focusBack, inCard = false }: {
  label: string;
  groups: readonly MenuGroup[];
  deletes?: MenuRow | undefined;
  /** Read at each render, at each resize of the window, and, with `field`, at each scroll that moves the field. */
  place: () => MenuPlace;
  /** True for a menu at the pointer of a right click, which has no control to follow. */
  atPointer?: boolean;
  control: RefObject<HTMLElement | null>;
  onClose: () => void;
  marker: `data-${string}`;
  field?: MenuField;
  focusBack?: () => void;
  inCard?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const placeRef = useRef(place);
  placeRef.current = place;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const groups = deletes === undefined ? given : [...given, { rows: [deletes] }];
  // An action has no effect in a read-only tab. A link and a choice still have one.
  const readOnly = useReadOnlyTab();
  const off = (row: MenuRow) => row.disabled === true
    || readOnly && row.href === undefined && row.checked === undefined;
  const enabled = groups.flatMap((group) => group.rows).filter((row) => !off(row));
  const keys = enabled.map((row) => row.key);
  // Until the author moves the highlight, it is on the last selected row, which is the choice of the last group, else
  // on the first row. So it follows the rows that come after the open.
  const [own, setOwn] = useState<string>();
  const active = field?.active ?? (own !== undefined && keys.includes(own) ? own
    : enabled.filter((row) => row.checked === true && row.alone !== true).at(-1)?.key ?? keys[0]);
  // The row that the pointer highlighted. The menu does not scroll for it.
  const pointed = useRef<string>(undefined);

  const [cardKey, setCardKey] = useState<string>();
  const cardRow = useRef<HTMLButtonElement>(null);
  // The card needs its row: the row can be disabled under an open card.
  const opened = enabled.find((row) => row.key === cardKey && row.key === active && row.card !== undefined);
  // The last place of the pointer in the row of the card.
  const pointer = useRef<Point>(undefined);
  const goesToCard = (to: Point) => {
    const card = opened && document.querySelector(`[${CARD}]`);
    return card != null && pointer.current !== undefined && goesTo(card.getBoundingClientRect(), pointer.current, to);
  };

  const highlight = (key: string, byPointer: boolean) => {
    pointed.current = byPointer ? key : undefined;
    setCardKey(undefined);
    if (field === undefined) setOwn(key);
    else field.onActive(key);
  };

  // The place of the control when the menu took its place.
  const at = useRef<DOMRect>(undefined);
  const apply = () => {
    if (box.current === null) return;
    placeInWindow(box.current, placeRef.current());
    at.current = control.current?.getBoundingClientRect();
  };
  useLayoutEffect(apply);
  // A control that a parent hides has the size 0.
  const hidden = () => {
    const now = control.current?.getBoundingClientRect();
    return now !== undefined && now.width * now.height === 0;
  };
  const moved = () => {
    const now = control.current?.getBoundingClientRect();
    const was = at.current;
    return now !== undefined && was !== undefined && (now.left !== was.left || now.top !== was.top);
  };

  // A layout effect, so that a key that follows the open at once goes to the highlighted row.
  useLayoutEffect(() => {
    const menu = box.current;
    const row = [...menu?.querySelectorAll<HTMLElement>("[data-menu-row]") ?? []]
      .find((element) => element.dataset.menuRow === active);
    if (menu === null) return;
    if (row === undefined) {
      if (field === undefined) menu.focus({ preventScroll: true });
      return;
    }
    // The first row of an open card has the focus.
    if (field === undefined && opened === undefined) row.focus({ preventScroll: true });
    if (pointed.current === active) return;
    const pad = parseFloat(getComputedStyle(menu).paddingTop);
    if (row.offsetTop - pad < menu.scrollTop) menu.scrollTop = row.offsetTop - pad;
    else if (row.offsetTop + row.offsetHeight + pad > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = row.offsetTop + row.offsetHeight + pad - menu.clientHeight;
    }
  }, [active]);

  useLayoutEffect(() => {
    const outside = (event: Event) => {
      const target = event.target instanceof Node ? event.target : null;
      const inItsCard = !inCard && target instanceof Element && target.closest(`[${CARD}]`) !== null;
      if (!box.current?.contains(target) && !control.current?.contains(target) && !inItsCard) closeRef.current();
    };
    // A scroll of the rows of the menu or of another part does not move the control.
    const scrolled = (event: Event) => {
      if (!(event.target instanceof Node && event.target.contains(control.current)) || !moved()) return;
      if (field === undefined || hidden()) closeRef.current();
      else apply();
    };
    const resized = () => {
      if (atPointer || hidden()) closeRef.current();
      else apply();
    };
    const sized = new ResizeObserver(() => { if (hidden()) closeRef.current(); });
    if (control.current !== null) sized.observe(control.current);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", scrolled, true);
    addEventListener("resize", resized);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      removeEventListener("resize", resized);
      sized.disconnect();
    };
  }, []);

  const back = () => {
    closeRef.current();
    if (focusBack === undefined) control.current?.focus();
    else focusBack();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (field !== undefined) return;
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (event.key === "Escape" || inCard && plain && event.key === "ArrowLeft") {
      // Esc closes only the menu, and not a card or a drawer around it.
      event.preventDefault();
      event.stopPropagation();
      back();
    } else if (plain && event.key === "ArrowRight" && enabled.some((row) => row.key === active && row.card !== undefined)) {
      event.preventDefault();
      setCardKey(active);
    } else if (active !== undefined && (event.key === "ArrowDown" || event.key === "ArrowUp") && plain) {
      // An arrow key with a modifier is the key of a row, as ⌥⇧↑ of 上移, and not a move of the highlight.
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : keys.length - 1;
      highlight(keys[(keys.indexOf(active) + step) % keys.length]!, false);
    }
  };

  return <><div ref={box} className="menu soft-edge" role={field === undefined ? "menu" : "listbox"} aria-label={label}
    id={field?.id} {...{ [marker]: "" }} tabIndex={-1} onKeyDown={onKeyDown}
    // A press in the menu keeps the focus where it is: on the highlighted row, or in the text field.
    onMouseDown={(event) => event.preventDefault()}>
    {groups.map((group, index) => <div key={group.heading ?? index} className="menu-group" role="group"
      aria-label={group.heading}>
      {group.heading === undefined ? null : <div className="menu-heading" aria-hidden="true">{group.heading}</div>}
      {group.rows.map((row) => {
        const props = {
          className: "menu-row", "data-menu-row": row.key, ...row.data,
          "data-active": row.key === active ? "" : undefined,
          id: field === undefined ? undefined : menuRowId(field.id, row.key),
          role: field !== undefined ? "option" : row.checked === undefined ? "menuitem"
            : row.alone === true ? "menuitemcheckbox" : "menuitemradio",
          "aria-checked": field === undefined ? row.checked : undefined,
          "aria-selected": field === undefined ? undefined : row.key === active,
          tabIndex: field === undefined && row.key === active ? 0 : -1,
          ...row.card === undefined ? {} : { "aria-haspopup": "menu" as const, "aria-expanded": row === opened },
          onPointerMove: ({ clientX: x, clientY: y }: PointerEvent) => {
            if (off(row) || row !== opened && goesToCard({ x, y })) return;
            pointer.current = { x, y };
            if (row === opened) return;
            if (row.key !== active) highlight(row.key, true);
            if (row.card !== undefined) setCardKey(row.key);
          },
          onClick: () => {
            if (off(row)) return;
            if (row.card !== undefined) {
              highlight(row.key, true);
              setCardKey(row.key);
              return;
            }
            row.onChoose();
            // A link keeps the menu until the page load, so that the link stays on the page for its load.
            if (field !== undefined || row.href !== undefined) return;
            if (row.opensField === true) closeRef.current();
            else back();
          },
        };
        const content = <>
          {row.symbol}
          <span className="menu-label" title={row.label}>{row.label}</span>
          {row.note === undefined ? null : <small>{row.note}</small>}
          {row.count === undefined ? null : <span className="menu-count">{row.count}</span>}
          {row.keys === undefined ? null : <kbd className="menu-keys">{row.keys}</kbd>}
          {row.checked === true ? <CheckSymbol /> : null}
        </>;
        return row.href === undefined
          ? <button key={row.key} ref={row === opened ? cardRow : undefined} type="button" disabled={off(row)} {...props}>{content}</button>
          : <a key={row.key} href={row.href} {...props}>{content}</a>;
      })}
      {group.status === undefined ? null : <p className="menu-status" role="status">{group.status}</p>}
    </div>)}
  </div>
  {opened?.card === undefined ? null : <Menu label={opened.card.heading} marker={CARD} inCard control={cardRow}
    onClose={() => { setCardKey(undefined); }} place={() => cardPlace(cardRow.current!, place().width)}
    groups={[{ heading: opened.card.heading, rows: opened.card.rows.map((row) => ({ ...row, opensField: true,
      onChoose: () => { row.onChoose(); back(); } })) }]} />}
  </>;
}

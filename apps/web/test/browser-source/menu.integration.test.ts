import { act, createElement, createRef, useState, type RefObject } from "react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Menu, type MenuGroup, type MenuPlace } from "../../src/menu.tsx";
import { openPanelHost } from "./assistant-panel-harness.ts";

// The menu of docs/design/ui-standards.md ("Menu").

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/ui-base.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

let close = async () => {};
afterEach(async () => {
  await close();
  await page.viewport(414, 896);
  document.body.replaceChildren();
});

const BELOW: MenuPlace = { x: 40, y: 40, width: 200, edge: "left", side: "below" };

function rowsOf(count: number, events: string[]): MenuGroup[] {
  return [{ heading: "Group", rows: Array.from({ length: count }, (_, index) => ({ key: `row-${index}`,
    label: `Row ${index}`, checked: index === 1, onChoose: () => events.push(`choose ${index}`) })) }];
}

/** A menu that owns its highlighted row, with a control before it and a button after it. */
async function openMenu(place: MenuPlace, count = 3) {
  const panel = openPanelHost();
  close = () => panel.close();
  const control = createRef<HTMLButtonElement>();
  const events: string[] = [];
  const render = () => act(async () => panel.root.render([
    createElement("button", { key: "control", ref: control }, "control"),
    createElement(Menu, { key: "menu", label: "Test", marker: "data-test-menu", control, place: () => place,
      onClose: () => events.push("close"), groups: rowsOf(count, events) }),
    createElement("button", { key: "after" }, "after"),
  ]));
  await render();
  const menu = panel.host.querySelector<HTMLElement>("[data-test-menu]")!;
  return {
    menu, control: control.current!, events, render,
    after: panel.host.querySelector<HTMLElement>(":scope > :last-child")!,
    row: (index: number) => menu.querySelectorAll<HTMLElement>("[data-menu-row]")[index]!,
    focused: () => document.activeElement === control.current ? "control" : document.activeElement?.textContent,
    highlighted: () => [...menu.querySelectorAll("[data-active]")].map((row) => row.textContent),
    /** The rows that show in full in the menu. */
    shown: () => [...menu.querySelectorAll<HTMLElement>("[data-menu-row]")].filter((row) =>
      row.getBoundingClientRect().top >= menu.getBoundingClientRect().top
      && row.getBoundingClientRect().bottom <= menu.getBoundingClientRect().bottom).map((row) => row.textContent),
  };
}

/** A menu that a text field drives: the field owns the highlighted row. */
async function openFieldMenu(count: number, place: (field: HTMLTextAreaElement) => MenuPlace = () => BELOW) {
  const panel = openPanelHost();
  close = () => panel.close();
  const field = createRef<HTMLTextAreaElement>();
  const events: string[] = [];
  let move: (key: string) => void = () => {};
  function Owner({ control }: { control: RefObject<HTMLTextAreaElement | null> }) {
    const [active, setActive] = useState("row-0");
    move = setActive;
    return [createElement("textarea", { key: "field", ref: control }),
      createElement(Menu, { key: "menu", label: "Test", marker: "data-test-menu", control,
        place: () => place(control.current!), onClose: () => events.push("close"),
        field: { id: "test-list", active, onActive: setActive }, groups: rowsOf(count, events) })];
  }
  await act(async () => panel.root.render(createElement(Owner, { control: field })));
  field.current!.focus();
  const menu = panel.host.querySelector<HTMLElement>("[data-test-menu]")!;
  return {
    menu, field: field.current!, events,
    move: (key: string) => act(async () => move(key)),
    row: (index: number) => menu.querySelectorAll<HTMLElement>("[data-menu-row]")[index]!,
    selected: () => [...menu.querySelectorAll("[aria-selected=true]")].map((row) => row.id),
    highlighted: () => [...menu.querySelectorAll("[data-active]")].map((row) => row.id),
  };
}

it.each([
  ["left of the window", { ...BELOW, x: -100 }, 8],
  ["right of the window", { ...BELOW, x: innerWidth + 50, edge: "right" }, innerWidth - 208],
] as const)("keeps a menu at a place %s in the window", async (_case, place, left) => {
  const { menu } = await openMenu(place);

  const box = menu.getBoundingClientRect();

  expect({ left: box.left, width: box.width }).toEqual({ left, width: 200 });
});

it.each([
  ["below its place, with the height of the free space below", BELOW, { top: 40, bottom: innerHeight - 8 }],
  ["above its place, with the height of the free space above", { ...BELOW, y: 300, side: "above" },
    { top: 8, bottom: 300 }],
  ["above its place, with its largest height", { ...BELOW, y: 300, side: "above", maxHeight: 100 },
    { top: 200, bottom: 300 }],
] as const)("puts a long menu %s, with a scroll, so that it does not cover its control", async (_case, place, box) => {
  const { menu } = await openMenu(place, 60);
  const shown = menu.getBoundingClientRect();

  expect({ top: shown.top, bottom: shown.bottom, scrolls: menu.scrollHeight > menu.clientHeight })
    .toEqual({ ...box, scrolls: true });
});

it("keeps the scroll of the menu at a render", async () => {
  const opened = await openMenu(BELOW, 60);
  opened.menu.scrollTop = 200;
  await opened.render();

  expect(opened.menu.scrollTop).toBe(200);
});

const frames = async (count = 3) => { for (let frame = 0; frame < count; frame += 1) await new Promise(requestAnimationFrame); };

it("stays at a scroll of its rows or of another part after a move of its control with no scroll, and closes when a"
  + " scroll of the page moves its control", async () => {
  const opened = await openMenu(BELOW, 60);
  const other = document.body.appendChild(Object.assign(document.createElement("div"), { style: "height: 50px; overflow: auto" }));
  other.append(Object.assign(document.createElement("div"), { style: "height: 500px" }));
  // A change of the layout that comes with the open, as a scroll bar of the page, moves the control.
  opened.control.style.marginLeft = "8px";
  await frames();
  opened.menu.scrollTop = 200;
  other.scrollTop = 100;
  await frames();
  const kept = [...opened.events];
  document.body.style.height = "3000px";
  scrollTo(0, 100);
  await frames();
  const scrolled = [...new Set(opened.events)];
  scrollTo(0, 0);
  document.body.style.height = "";
  // The scroll event comes one frame later: it must not come in the next test.
  await frames();

  expect({ kept, scrolled }).toEqual({ kept: [], scrolled: ["close"] });
});

it("closes when a parent hides its control", async () => {
  const opened = await openMenu(BELOW);
  opened.control.style.display = "none";
  await frames();

  // The menu of this test stays after its close, so it can ask for its close again.
  expect(new Set(opened.events)).toEqual(new Set(["close"]));
});

it("keeps the menu of a text field at its field when the field grows, moves, or scrolls with the page, and closes it"
  + " when a parent hides the field", async () => {
  const opened = await openFieldMenu(3, (field) => ({ ...BELOW, y: field.getBoundingClientRect().bottom }));
  const gap = () => Math.round(opened.menu.getBoundingClientRect().top - opened.field.getBoundingClientRect().bottom);
  opened.field.style.height = "120px";
  opened.field.style.marginTop = "30px";
  await frames();
  document.body.style.height = "3000px";
  scrollTo(0, 50);
  await frames();
  const scrolled = gap();
  scrollTo(0, 0);
  document.body.style.height = "";
  await frames();
  const kept = [...opened.events];
  opened.field.style.display = "none";
  await frames();

  expect({ scrolled, kept, hidden: [...new Set(opened.events)] }).toEqual({ scrolled: 0, kept: [], hidden: ["close"] });
});

it("highlights one row: the selected row at the open, then the row of the keys or of the pointer, which has the focus"
  + " and is the one Tab stop", async () => {
  const opened = await openMenu(BELOW);
  const steps = [[opened.highlighted(), opened.focused()]];
  await userEvent.keyboard("{ArrowDown}");
  steps.push([opened.highlighted(), opened.focused()]);
  await userEvent.hover(opened.row(0));
  steps.push([opened.highlighted(), opened.focused()]);
  await userEvent.keyboard("{ArrowUp}");
  steps.push([opened.highlighted(), opened.focused()]);
  const tabStops = [...opened.menu.querySelectorAll<HTMLElement>("[data-menu-row]")].map((row) => row.tabIndex);
  await userEvent.keyboard("{Enter}");

  expect({ steps, tabStops, events: opened.events, focus: opened.focused() }).toEqual({
    steps: [[["Row 1"], "Row 1"], [["Row 2"], "Row 2"], [["Row 0"], "Row 0"], [["Row 2"], "Row 2"]],
    tabStops: [-1, -1, 0], events: ["choose 2", "close"], focus: "control" });
});

it("scrolls the row of the keys into the view, around the ends", async () => {
  const opened = await openMenu({ ...BELOW, maxHeight: 100 }, 60);
  const open = opened.shown();
  await userEvent.keyboard("{ArrowUp}{ArrowUp}");
  const last = opened.shown();
  await userEvent.keyboard("{ArrowDown}");

  expect({ open: open.includes("Row 1"), last: last.includes("Row 59"), first: opened.shown().includes("Row 0") })
    .toEqual({ open: true, last: true, first: true });
});

it("keeps the focus at a press on a heading, and closes with the focus out at the Tab key", async () => {
  const opened = await openMenu(BELOW);
  await userEvent.click(opened.menu.querySelector(".menu-heading")!);
  const pressed = { focus: opened.focused(), events: [...opened.events] };
  await userEvent.keyboard("{Tab}");

  expect({ pressed, focus: opened.focused(), closed: opened.events.includes("close") })
    .toEqual({ pressed: { focus: "Row 1", events: [] }, focus: "after", closed: true });
});

it("closes at Esc with the focus on the control, and at a click outside the menu and the control", async () => {
  const opened = await openMenu(BELOW);
  await userEvent.keyboard("{Escape}");
  const escaped = { events: [...opened.events], focus: opened.focused() };
  await userEvent.click(opened.control);
  const control = [...opened.events];
  await userEvent.click(opened.after);

  // The press and the focus of the click both close the menu.
  expect({ escaped, control, clicked: new Set(opened.events.slice(control.length)) }).toEqual({
    escaped: { events: ["close"], focus: "control" }, control: ["close"], clicked: new Set(["close"]) });
});

it("lets the text field own the highlighted row: the pointer moves it, a move of the field scrolls it into the view,"
  + " and a press in the list keeps the focus in the field", async () => {
  const opened = await openFieldMenu(60);
  await userEvent.hover(opened.row(2));
  const pointed = [opened.selected(), opened.highlighted()];
  await opened.move("row-59");
  const row = opened.row(59).getBoundingClientRect();
  const list = opened.menu.getBoundingClientRect();
  await userEvent.click(opened.menu.querySelector(".menu-heading")!);

  expect({ pointed, shown: row.bottom <= list.bottom && row.top >= list.top,
    focus: document.activeElement === opened.field, events: opened.events, tabStops: opened.row(2).tabIndex }).toEqual({
    pointed: [["test-list-row-2"], ["test-list-row-2"]], shown: true, focus: true, events: [], tabStops: -1 });
});

/** A menu with a disabled row, a row that opens a field, a link row, and a row that deletes. */
async function openMixedMenu() {
  const panel = openPanelHost();
  close = () => panel.close();
  const control = createRef<HTMLButtonElement>();
  const events: string[] = [];
  function Owner() {
    const [open, setOpen] = useState(true);
    const [field, setField] = useState(false);
    const row = (key: string, extra: object = {}) => ({ key, label: key, onChoose: () => events.push(key), ...extra });
    return [
      createElement("button", { key: "control", ref: control, onFocus: () => events.push("control focus") },
        "control"),
      field ? createElement("input", { key: "field", autoFocus: true, "aria-label": "field" }) : null,
      open ? createElement(Menu, { key: "menu", label: "Test", marker: "data-test-menu", control, place: () => BELOW,
        onClose: () => { events.push("close"); setOpen(false); },
        groups: [{ rows: [row("first"), row("off", { disabled: true }), row("field", { opensField: true,
          onChoose: () => { events.push("field"); setField(true); } }), row("link", { href: "#menu-link" })] }],
        deletes: row("delete") }) : null,
    ];
  }
  await act(async () => panel.root.render(createElement(Owner)));
  const menu = () => panel.host.querySelector<HTMLElement>("[data-test-menu]");
  return {
    menu, events, control: control.current!,
    row: (key: string) => menu()!.querySelector<HTMLElement>(`[data-menu-row="${key}"]`)!,
    highlighted: () => [...menu()?.querySelectorAll("[data-active]") ?? []].map((row) => row.textContent),
    focused: () => document.activeElement === control.current ? "control"
      : document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent,
  };
}

it("puts the row that deletes alone in the last group, and greys a disabled row that the keys and the pointer pass",
  async () => {
    const opened = await openMixedMenu();
    const groups = [...opened.menu()!.querySelectorAll(".menu-group")].map((group) =>
      [...group.querySelectorAll("[data-menu-row]")].map((row) => row.textContent));
    const steps = [opened.highlighted()];
    await userEvent.keyboard("{ArrowDown}");
    steps.push(opened.highlighted());
    await userEvent.keyboard("{ArrowUp}");
    steps.push(opened.highlighted());
    await userEvent.hover(opened.row("off"));
    steps.push(opened.highlighted());
    opened.row("off").click();
    const off = opened.row("off");

    expect({ groups, steps, events: opened.events, disabled: (off as HTMLButtonElement).disabled,
      sameColour: getComputedStyle(off).color === getComputedStyle(opened.row("first")).color }).toEqual({
      groups: [["first", "off", "field", "link"], ["delete"]],
      steps: [["first"], ["field"], ["first"], ["first"]], events: [], disabled: true, sameColour: false });
  });

it("gives the focus to the field that a choice shows, and at no time to the control", async () => {
  const opened = await openMixedMenu();
  await userEvent.click(opened.row("field"));

  expect({ events: opened.events, open: opened.menu() !== null, focus: opened.focused() })
    .toEqual({ events: ["field", "close"], open: false, focus: "field" });
});

it("opens a link row as a link, and keeps the menu for the page load", async () => {
  const opened = await openMixedMenu();
  const followed: string[] = [];
  const follow = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (link !== null) { event.preventDefault(); followed.push(link.getAttribute("href") ?? ""); }
  };
  document.addEventListener("click", follow);
  try {
    await userEvent.click(opened.row("link"));
  } finally {
    document.removeEventListener("click", follow);
  }

  expect({ tag: opened.row("link").tagName, followed, events: opened.events, open: opened.menu() !== null })
    .toEqual({ tag: "A", followed: ["#menu-link"], events: ["link"], open: true });
});

it.each([
  ["opens above from the other edge when the rows do not fit below and the room above is larger",
    { ...BELOW, y: innerHeight - 20, flip: innerHeight - 40 }, { bottom: innerHeight - 40, scrolls: false }],
  ["stays below with the free space below when it has no other edge",
    { ...BELOW, y: innerHeight - 20 }, { top: innerHeight - 20, bottom: innerHeight - 8, scrolls: true }],
  ["stays below when the rows fit below", { ...BELOW, flip: 30 }, { top: 40, scrolls: false }],
] as const)("%s", async (_case, place, box) => {
  const { menu } = await openMenu(place);
  const shown = menu.getBoundingClientRect();

  expect({ top: shown.top, bottom: shown.bottom, scrolls: menu.scrollHeight > menu.clientHeight })
    .toMatchObject(box);
});

it("gives the focus to the menu box when no row can be chosen, and closes at Esc with the focus on the control",
  async () => {
    const panel = openPanelHost();
    close = () => panel.close();
    const control = createRef<HTMLButtonElement>();
    const events: string[] = [];
    function Owner() {
      const [open, setOpen] = useState(true);
      return [
        createElement("button", { key: "control", ref: control }, "control"),
        open ? createElement(Menu, { key: "menu", label: "Test", marker: "data-test-menu", control, place: () => BELOW,
          onClose: () => { events.push("close"); setOpen(false); },
          groups: [{ rows: [{ key: "rename", label: "重命名", disabled: true, onChoose: () => events.push("rename") }] }],
          deletes: { key: "delete", label: "删除", disabled: true, onChoose: () => events.push("delete") } }) : null,
      ];
    }
    await act(async () => panel.root.render(createElement(Owner)));
    const opened = document.activeElement?.hasAttribute("data-test-menu");
    await userEvent.keyboard("{Escape}");

    expect({ opened, events, focus: document.activeElement === control.current }).toEqual({
      opened: true, events: ["close"], focus: true });
  });

it("shows the full label of a row at hover", async () => {
  const { row } = await openMixedMenu();

  expect(row("first").querySelector(".menu-label")?.getAttribute("title")).toBe("first");
});

/** A menu at `place` whose row 1 of 3 opens a card with `count` rows. */
async function openCardMenu(placeOf = (): MenuPlace => BELOW, count = 3) {
  await page.viewport(1000, 700);
  const place = placeOf();
  const panel = openPanelHost();
  close = () => panel.close();
  const control = createRef<HTMLButtonElement>();
  const events: string[] = [];
  const row = (key: string) => ({ key, label: key, onChoose: () => events.push(key) });
  const card = { heading: "Card", rows: Array.from({ length: count }, (_, index) => ({ ...row(`card ${index}`), count: `${index} 章` })) };
  function Owner() {
    const [open, setOpen] = useState(true);
    return [
      createElement("button", { key: "control", ref: control }, "control"),
      open ? createElement(Menu, { key: "menu", label: "Test", marker: "data-test-menu", control, place: () => place,
        onClose: () => { events.push("close"); setOpen(false); },
        groups: [{ rows: [row("first"), { ...row("more"), card }, row("last"), row("end")] }] }) : null,
    ];
  }
  await act(async () => panel.root.render(createElement(Owner)));
  const one = (selector: string) => document.querySelector<HTMLElement>(selector);
  const focus = () => document.activeElement === control.current ? "control"
    : document.activeElement?.querySelector(".menu-label")?.textContent;
  return { events, focus, card: () => one("[data-menu-card]"), row: (key: string) => one(`[data-menu-row="${key}"]`)!,
    /** The open boxes, the state of the row, and the focus. */
    state: () => [one("[data-test-menu]") !== null, one("[data-menu-card]") !== null, focus()] };
}
const ways: [string, (opened: Awaited<ReturnType<typeof openCardMenu>>) => Promise<unknown>][] = [
  ["hover", ({ row }) => userEvent.hover(row("more"))],
  ["a click", ({ row }) => userEvent.click(row("more"))],
  ["Enter", () => userEvent.keyboard("{ArrowDown}{Enter}")],
  ["the right arrow key", () => userEvent.keyboard("{ArrowDown}{ArrowRight}")],
];

it.each(ways)("opens the card beside its row at %s, and closes only the card at the left arrow key and at Esc", async (_name, open) => {
  const opened = await openCardMenu();
  await open(opened);
  const [card, row, first] = [opened.card()!, opened.row("more"), opened.row("card 0")].map((item) => item.getBoundingClientRect());
  const place = [card!.left - row!.right > 0, card!.left - row!.right < 12, Math.abs(first!.top - row!.top) <= 1];
  const states = [opened.state()];
  await userEvent.keyboard("{ArrowLeft}");
  states.push(opened.state());
  await userEvent.keyboard("{ArrowRight}");
  states.push(opened.state());
  await userEvent.keyboard("{Escape}");
  states.push(opened.state());
  const events = [...opened.events];
  await userEvent.keyboard("{Escape}");

  expect({ place, states, events, end: [opened.state(), opened.events] }).toEqual({ place: [true, true, true],
    states: [[true, true, "card 0"], [true, false, "more"], [true, true, "card 0"], [true, false, "more"]],
    events: [], end: [[false, false, "control"], ["close"]] });
});

it.each([["a click", ({ row }) => userEvent.click(row("card 1"))], ["Enter", () => userEvent.keyboard("{ArrowDown}{Enter}")]] as typeof ways)(
  "closes the menu and its card at a choice in the card with %s", async (_name, choose) => {
    const opened = await openCardMenu();
    await userEvent.click(opened.row("more"));
    await choose(opened);

    expect([opened.events, opened.state()]).toEqual([["card 1", "close"], [false, false, "control"]]);
  });

it("keeps the card while the pointer goes over other rows to it, and closes it when the pointer goes to another row", async () => {
  const opened = await openCardMenu();
  const move = (key: string, x: number) => {
    const row = opened.row(key);
    const box = row.getBoundingClientRect();
    return act(async () => { row.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: box.left + x, clientY: box.top + box.height / 2 })); });
  };
  await move("more", 100);
  // To a low row of the card, over the row below.
  await move("last", 150);
  const over = opened.state();
  await move("card 2", 20);
  const inside = [opened.state(), opened.row("card 2").hasAttribute("data-active")];
  await move("last", 20);

  expect({ over, inside, after: opened.state() }).toEqual({ over: [true, true, "card 0"],
    inside: [[true, true, "card 2"], true], after: [true, false, "last"] });
});

it.each(["card 2", "card 3"])("keeps the card on a slow way of 1 px steps from its row to %s, over the rows below", async (goal) => {
  const opened = await openCardMenu(undefined, 4);
  await userEvent.click(opened.row("more"));
  const [row, card] = [opened.row("more"), opened.row(goal)].map((item) => item.getBoundingClientRect());
  let [x, y] = [Math.round(row!.right) - 30, Math.round(row!.bottom) - 2];
  const [toX, toY] = [Math.round(card!.left) + 20, Math.round(card!.top + card!.height / 2)];
  const [wide, high] = [toX - x, toY - y];
  const over = new Set<string | undefined>();
  // Each step goes 1 px down or 1 px to the side, so the way has steps straight down.
  while (x < toX || y < toY) {
    if (y < toY && (x >= toX || (y - (toY - high)) * wide <= (x - (toX - wide)) * high)) y += 1;
    else x += 1;
    const at = document.elementFromPoint(x, y)!;
    over.add(at.closest<HTMLElement>("[data-menu-row]")?.dataset.menuRow);
    await act(async () => { at.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: y })); });
    if (opened.card() === null) break;
  }

  expect({ overLast: over.has("last"), end: [x, y], state: opened.state() })
    .toEqual({ overLast: true, end: [toX, toY], state: [true, true, goal] });
});

it.each([
  ["at the right edge", () => ({ ...BELOW, x: innerWidth - 220 }), "left"],
  ["at the bottom", () => ({ ...BELOW, y: innerHeight - 150 }), "right"],
] as const)("keeps a long card of a menu %s in the window, with a scroll to its last row", async (_name, place, side) => {
  const opened = await openCardMenu(place, 40);
  await userEvent.click(opened.row("more"));
  const [card, menu] = [opened.card()!, document.querySelector("[data-test-menu]")!];
  const [box, beside] = [card.getBoundingClientRect(), menu.getBoundingClientRect()];
  await userEvent.keyboard("{ArrowUp}");
  const last = opened.row("card 39").getBoundingClientRect();

  expect({ inside: box.top >= 8 && box.bottom <= innerHeight - 8 && box.left >= 8 && box.right <= innerWidth - 8,
    beside: side === "left" ? box.right <= beside.left : box.left >= beside.right,
    scrolls: card.scrollHeight > card.clientHeight, focus: opened.focus(), last: last.bottom <= box.bottom && last.top >= box.top })
    .toEqual({ inside: true, beside: true, scrolls: true, focus: "card 39", last: true });
});

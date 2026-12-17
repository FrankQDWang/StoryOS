import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { Menu, type MenuPlace } from "../../src/menu.tsx";

// The menu of docs/design/ui-standards.md ("Menu").

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/ui-base.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

let unmount = async () => {};
afterEach(async () => {
  await unmount();
  document.body.replaceChildren();
});

async function openMenu(place: MenuPlace, rows = 3) {
  const host = document.body.appendChild(document.createElement("div"));
  const control = createRef<HTMLButtonElement>();
  const outside = document.body.appendChild(Object.assign(document.createElement("button"), { textContent: "outside" }));
  const events: string[] = [];
  const root = createRoot(host);
  unmount = async () => act(async () => root.unmount());
  await act(async () => root.render([
    createElement("button", { key: "control", ref: control }, "control"),
    createElement(Menu, { key: "menu", label: "Test", marker: "data-test-menu", control,
      place: () => place, onClose: () => events.push("close"), groups: [
        { heading: "Group", rows: Array.from({ length: rows }, (_, index) => ({ key: `row-${index}`,
          label: `Row ${index}`, checked: index === 1, onChoose: () => events.push(`choose ${index}`) })) },
      ] }),
  ]));
  const menu = host.querySelector<HTMLElement>("[data-test-menu]")!;
  const focused = () => document.activeElement === control.current ? "control" : document.activeElement?.textContent;
  return { menu, control: control.current!, outside, events, focused };
}

it.each([
  ["a place left of the window", { x: -100, y: 40, width: 200, edge: "left", side: "below" }, { left: 8, top: 40 }],
  ["a place right of the window", { x: innerWidth + 50, y: 40, width: 200, edge: "right", side: "below" },
    { left: innerWidth - 208, top: 40 }],
  ["a place above the window", { x: 40, y: 20, width: 200, edge: "left", side: "above" }, { left: 40, top: 8 }],
  ["a place below the window", { x: 40, y: innerHeight + 30, width: 200, edge: "left", side: "below" },
    { left: 40, top: innerHeight - 8 - (5 + 26 + 3 * 30 + 5) }],
] as const)("keeps a menu at %s in the window", async (_case, place, expected) => {
  const { menu } = await openMenu(place);
  const box = menu.getBoundingClientRect();

  expect({ left: box.left, top: box.top, width: box.width }).toEqual({ ...expected, width: 200 });
});

it("makes a menu that is higher than the window fit in the window, with a scroll", async () => {
  const { menu } = await openMenu({ x: 40, y: 40, width: 200, edge: "left", side: "below" }, 60);
  const box = menu.getBoundingClientRect();

  expect({ top: box.top, bottom: innerHeight - box.bottom, scrolls: menu.scrollHeight > menu.clientHeight })
    .toEqual({ top: 8, bottom: 8, scrolls: true });
});

it("has the values of the standard, and the selected row has the ink colour and a check", async () => {
  const { menu } = await openMenu({ x: 40, y: 40, width: 200, edge: "left", side: "below" });
  const [first, checked] = [...menu.querySelectorAll<HTMLElement>("[data-menu-row]")];
  const style = (element: Element) => getComputedStyle(element);

  expect({
    menu: [style(menu).padding, style(menu).borderRadius, style(menu).backgroundColor],
    row: [first!.getBoundingClientRect().height, style(first!).borderRadius, style(first!).fontSize, style(first!).color],
    checked: [style(checked!).color, checked!.querySelector("svg") !== null, first!.querySelector("svg") !== null],
    heading: [style(menu.querySelector(".menu-heading")!).fontSize, style(menu.querySelector(".menu-heading")!).color],
  }).toEqual({
    menu: ["5px", "12px", "rgb(255, 255, 255)"],
    row: [30, "8px", "13px", "rgb(63, 61, 56)"],
    checked: ["rgb(35, 34, 30)", true, false],
    heading: ["12px", "rgb(119, 117, 110)"],
  });
});

it("takes the focus on the selected row, moves it with Up and Down around the ends, and Enter chooses and gives the"
  + " focus back to the control", async () => {
  const { events, focused } = await openMenu({ x: 40, y: 40, width: 200, edge: "left", side: "below" });
  const steps = [focused()];
  for (const key of ["{ArrowDown}", "{ArrowDown}", "{ArrowUp}", "{ArrowUp}"]) {
    await userEvent.keyboard(key);
    steps.push(focused());
  }
  await userEvent.keyboard("{Enter}");

  expect({ steps, events, focus: focused() }).toEqual({
    steps: ["Row 1", "Row 2", "Row 0", "Row 2", "Row 1"], events: ["choose 1", "close"], focus: "control" });
});

it("closes at Esc with the focus on the control, and at a click outside the menu and the control", async () => {
  const opened = await openMenu({ x: 40, y: 40, width: 200, edge: "left", side: "below" });
  await userEvent.keyboard("{Escape}");
  const escaped = { events: [...opened.events], focus: opened.focused() };
  await userEvent.click(opened.control);
  const control = [...opened.events];
  await userEvent.click(opened.outside);

  // The press and the focus of the click both close the menu.
  expect({ escaped, control, clicked: new Set(opened.events.slice(control.length)) }).toEqual({
    escaped: { events: ["close"], focus: "control" }, control: ["close"], clicked: new Set(["close"]) });
});

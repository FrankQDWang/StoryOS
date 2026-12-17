import { act, createElement, Fragment } from "react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { SymbolButton } from "../../src/symbol-button.tsx";
import { PlusSymbol } from "../../src/ui-symbols.tsx";
import { openPanelHost } from "./assistant-panel-harness.ts";

// The symbol button of docs/design/ui-standards.md ("Button, symbol, and symbol button").

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/ui-base.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

let close = async () => {};
afterEach(async () => {
  await close();
  document.body.replaceChildren();
});

type Shown = { name: string; menu?: boolean; panel?: boolean };

/** Shows the buttons in a row of `width` px at the left of the window, or at its right with `right`. */
async function showButtons(buttons: readonly Shown[], { right = false } = {}) {
  const panel = openPanelHost();
  close = () => panel.close();
  panel.host.style.cssText = `position: fixed; top: 40px; ${right ? "right: 0" : "left: 40px"}; display: flex;`;
  const draw = (shown: readonly Shown[]) => act(async () => {
    panel.root.render(createElement(Fragment, null, shown.map((button, index) => createElement(SymbolButton, {
      key: button.name, name: button.name, id: `button-${index}`,
      ...button.menu === undefined ? {} : { "aria-haspopup": "menu", "aria-expanded": button.menu },
      ...button.panel === undefined ? {} : { "aria-expanded": button.panel },
    }, createElement(PlusSymbol)))));
  });
  await draw(buttons);
  const button = (name: string) => panel.host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
  const tip = () => document.querySelector<HTMLElement>("[data-hover-name]");
  return { draw, button, tip,
    /** The time from the entry of the pointer to the name, or `null` when no name shows in 700 ms. */
    hover: async (name: string) => {
      const start = performance.now();
      await userEvent.hover(button(name));
      const early = tip() !== null;
      while (tip() === null && performance.now() - start < 700) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return { early, after: tip() === null ? null : Math.round(performance.now() - start) };
    } };
}

it("is 28 px with radius 8 and no border, gets the fill at hover and while its menu is open, and not for an open"
  + " panel", async () => {
  const shown = await showButtons([{ name: "新对话" }, { name: "历史对话", menu: true }, { name: "收起写作助手", panel: true }]);
  const look = (name: string) => {
    const style = getComputedStyle(shown.button(name));
    return { size: [shown.button(name).offsetWidth, shown.button(name).offsetHeight], radius: style.borderTopLeftRadius,
      border: style.borderTopStyle, fill: style.backgroundColor, ink: style.color };
  };
  const rest = look("新对话");
  await userEvent.hover(shown.button("新对话"));
  const hovered = look("新对话");

  expect({ rest, hovered, menu: look("历史对话").fill, panel: look("收起写作助手").fill,
    label: shown.button("新对话").getAttribute("aria-label") }).toEqual({
    rest: { size: [28, 28], radius: "8px", border: "none", fill: "rgba(0, 0, 0, 0)", ink: "rgb(119, 117, 110)" },
    hovered: { size: [28, 28], radius: "8px", border: "none", fill: "rgb(240, 238, 234)", ink: "rgb(35, 34, 30)" },
    menu: "rgb(240, 238, 234)", panel: "rgba(0, 0, 0, 0)", label: "新对话" });
});

it("shows its name 5 px below it after 350 ms at hover, inside the window, and hides it at leave", async () => {
  const shown = await showButtons([{ name: "新对话" }]);
  const timing = await shown.hover("新对话");
  const button = shown.button("新对话").getBoundingClientRect();
  const tip = shown.tip()!.getBoundingClientRect();
  const name = { text: shown.tip()!.textContent, hidden: shown.tip()!.getAttribute("aria-hidden"),
    gap: Math.round(tip.top - button.bottom), middle: Math.round(tip.left + tip.width / 2 - (button.left + button.width / 2)),
    fill: getComputedStyle(shown.tip()!).backgroundColor, ink: getComputedStyle(shown.tip()!).color };
  await userEvent.unhover(shown.button("新对话"));

  expect({ early: timing.early, late: timing.after !== null && timing.after >= 340, name, left: shown.tip() })
    .toEqual({ early: false, late: true, name: { text: "新对话", hidden: "true", gap: 5, middle: 0,
      fill: "rgb(63, 61, 56)", ink: "rgb(255, 255, 255)" }, left: null });
});

it("keeps the name of a button at the right edge inside the window", async () => {
  const shown = await showButtons([{ name: "收起写作助手" }], { right: true });
  await shown.hover("收起写作助手");

  expect(Math.round(innerWidth - shown.tip()!.getBoundingClientRect().right)).toBe(8);
});

it("shows no name while its menu is open, and hides the name at a press and when the button goes", async () => {
  const shown = await showButtons([{ name: "历史对话", menu: true }, { name: "新对话" }]);
  const menu = await shown.hover("历史对话");
  await userEvent.unhover(shown.button("历史对话"));
  await shown.hover("新对话");
  shown.button("新对话").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  await expect.poll(shown.tip).toBeNull();
  await userEvent.unhover(shown.button("新对话"));
  const again = await shown.hover("新对话");
  await shown.draw([{ name: "历史对话", menu: true }]);

  expect({ menu: menu.after, again: again.after !== null, gone: shown.tip() }).toEqual({ menu: null, again: true,
    gone: null });
});

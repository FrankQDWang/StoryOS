import { act, createElement, Fragment } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { ProjectSettingsLink } from "../../src/project-settings.tsx";
import { SymbolButton } from "../../src/symbol-button.tsx";
import { PlusSymbol } from "../../src/ui-symbols.tsx";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { baseColour } from "./base-colour.ts";

// The symbol button of docs/design/ui-standards.md ("Button, symbol, and symbol button").

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

let close = async () => {};
afterEach(async () => {
  await close();
  document.body.replaceChildren();
});

type Shown = { name: string; menu?: boolean; panel?: boolean; disabled?: boolean };

/**
 * Shows the buttons in a row at the left of the window, at its right with `right`, at its bottom with `bottom`, or in a
 * modal `dialog` with `dialog`.
 */
async function showButtons(buttons: readonly Shown[], { right = false, bottom = false, dialog = false } = {}) {
  const panel = openPanelHost();
  close = () => panel.close();
  panel.host.style.cssText = `position: fixed; ${bottom ? "bottom: 0" : "top: 40px"}; ${right ? "right: 0" : "left: 40px"};`
    + " display: flex;";
  const draw = (shown: readonly Shown[]) => act(async () => {
    const row = shown.map((button, index) => createElement(SymbolButton, {
      key: button.name, name: button.name, id: `button-${index}`, disabled: button.disabled === true,
      ...button.menu === undefined ? {} : { "aria-haspopup": "menu", "aria-expanded": button.menu },
      ...button.panel === undefined ? {} : { "aria-expanded": button.panel },
    }, createElement(PlusSymbol)));
    panel.root.render(dialog ? createElement("dialog", { ref: (box: HTMLDialogElement | null) => {
      if (box !== null && !box.open) box.showModal();
    } }, row) : createElement(Fragment, null, row));
  });
  await draw(buttons);
  const button = (name: string) => panel.host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
  const tip = () => document.querySelector<HTMLElement>("[data-hover-name]");
  return { draw, button, tip,
    /** Whether the name shows after the time of the name, on a clock of the test. */
    hover: (name: string) => onTestClock(async () => {
      await enter(button(name));
      await act(async () => { vi.advanceTimersByTime(NAME_DELAY); });
      return { shown: tip() !== null };
    }) };
}

/**
 * Moves the pointer away from `button` and then onto it, and ends when the page got the entry. The native `pointerenter`
 * comes after the `pointerover` in which React runs `onPointerEnter` (issue 2313).
 */
async function enter(button: HTMLElement) {
  await userEvent.unhover(button);
  const entered = new Promise<void>((resolve) => {
    button.addEventListener("pointerenter", () => { resolve(); }, { once: true });
  });
  await userEvent.hover(button);
  await entered;
}

/** The time from the entry of the pointer to the name (src/symbol-button.tsx). */
const NAME_DELAY = 350;

/** Runs `step` with a clock of the test for the timers of the page. */
async function onTestClock<T>(step: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    return await step();
  } finally {
    vi.useRealTimers();
  }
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
    rest: { size: [28, 28], radius: "8px", border: "none", fill: "rgba(0, 0, 0, 0)", ink: baseColour("--muted") },
    hovered: { size: [28, 28], radius: "8px", border: "none", fill: baseColour("--fill"), ink: baseColour("--ink") },
    menu: baseColour("--fill"), panel: "rgba(0, 0, 0, 0)", label: "新对话" });
});

it("shows its name 5 px below it 350 ms after the pointer enters, inside the window, and hides it at leave", async () => {
  const shown = await showButtons([{ name: "新对话" }]);
  const timing = await onTestClock(async () => {
    await enter(shown.button("新对话"));
    await act(async () => { vi.advanceTimersByTime(NAME_DELAY - 1); });
    const before = shown.tip() !== null;
    await act(async () => { vi.advanceTimersByTime(1); });
    return { before, at: shown.tip() !== null };
  });
  const button = shown.button("新对话").getBoundingClientRect();
  const tip = shown.tip()!.getBoundingClientRect();
  const name = { text: shown.tip()!.textContent, hidden: shown.tip()!.getAttribute("aria-hidden"),
    gap: Math.round(tip.top - button.bottom), middle: Math.round(tip.left + tip.width / 2 - (button.left + button.width / 2)),
    fill: getComputedStyle(shown.tip()!).backgroundColor, ink: getComputedStyle(shown.tip()!).color };
  await userEvent.unhover(shown.button("新对话"));
  // The name goes in a render after the leave (issue 2313).
  await expect.poll(shown.tip).toBeNull();

  expect({ timing, name, left: shown.tip() })
    .toEqual({ timing: { before: false, at: true }, name: { text: "新对话", hidden: "true", gap: 5, middle: 0,
      fill: baseColour("--ink-soft"), ink: baseColour("--surface") }, left: null });
});

it("keeps the name of a button at the right edge inside the window, and shows it 5 px above a button at the bottom",
  async () => {
    const right = await showButtons([{ name: "收起写作助手" }], { right: true });
    await right.hover("收起写作助手");
    const atRight = Math.round(innerWidth - right.tip()!.getBoundingClientRect().right);
    await close();
    const low = await showButtons([{ name: "发送" }], { right: true, bottom: true });
    await low.hover("发送");
    const tip = low.tip()!.getBoundingClientRect();

    expect({ atRight, above: Math.round(low.button("发送").getBoundingClientRect().top - tip.bottom),
      inside: tip.bottom <= innerHeight - 8 }).toEqual({ atRight: 8, above: 5, inside: true });
  });

it("shows the name only while the button is enabled, under the pointer, and has no open menu, and a scroll and Esc"
  + " remove it", async () => {
  const shown = await showButtons([{ name: "历史对话", menu: false }]);
  const ends: Record<string, boolean> = {};
  const showsAfter = async (change: () => Promise<void>) => {
    await userEvent.unhover(shown.button("历史对话"));
    await shown.hover("历史对话");
    const before = shown.tip() !== null;
    await change();
    await expect.poll(shown.tip).toBeNull();
    return before;
  };
  ends.disabled = await showsAfter(() => shown.draw([{ name: "历史对话", menu: false, disabled: true }]));
  await shown.draw([{ name: "历史对话", menu: false }]);
  ends.menu = await showsAfter(() => shown.draw([{ name: "历史对话", menu: true }]));
  await shown.draw([{ name: "历史对话", menu: false }]);
  ends.scroll = await showsAfter(async () => { document.dispatchEvent(new Event("scroll")); });
  ends.escape = await showsAfter(() => userEvent.keyboard("{Escape}"));
  // An entry of the pointer as a pointerover, from which React makes its pointerenter. On the button under the
  // pointer it shows the name. After the pointer left, as when the button moved away from the pointer, it does not.
  const entry = () => onTestClock(async () => {
    shown.button("历史对话").dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    await act(async () => { vi.advanceTimersByTime(NAME_DELAY); });
    return shown.tip() !== null;
  });
  const under = await entry();
  await userEvent.keyboard("{Escape}");
  await expect.poll(shown.tip).toBeNull();
  await userEvent.unhover(shown.button("历史对话"));
  const away = await entry();

  expect({ ends, under, away }).toEqual({ ends: { disabled: true, menu: true, scroll: true, escape: true },
    under: true, away: false });
});

it("puts the name in the modal card of its button, so that it is above the card", async () => {
  const shown = await showButtons([{ name: "关闭" }], { dialog: true });
  await shown.hover("关闭");
  // A modal card is in the top layer, and only its content is above it.
  expect(shown.tip()!.parentElement?.tagName).toBe("DIALOG");
});

it("has the colour --muted at rest in the tree and in the panel, and the name of 项目设置 at hover", async () => {
  const panel = openPanelHost();
  close = () => panel.close();
  await act(async () => {
    panel.root.render(createElement(Fragment, null,
      createElement("aside", { className: "tree-panel" }, createElement("div", { className: "tree-top" },
        createElement(SymbolButton, { name: "搜索稿件" }, createElement(PlusSymbol)))),
      createElement("aside", { className: "agent-panel" }, createElement("header", { className: "agent-header" },
        createElement(SymbolButton, { name: "新对话" }, createElement(PlusSymbol)))),
      createElement(ProjectSettingsLink, { projectId: "018f0000-0000-7001-8000-000000000002",
        onOpen: () => {} })));
  });
  const ink = (name: string) => getComputedStyle(panel.host.querySelector(`[aria-label="${name}"]`)!).color;
  await userEvent.hover(panel.host.querySelector("[data-project-settings-link]")!);
  await expect.poll(() => document.querySelector("[data-hover-name]")?.textContent).toBe("项目设置");

  expect({ tree: ink("搜索稿件"), panel: ink("新对话") })
    .toEqual({ tree: baseColour("--muted"), panel: baseColour("--muted") });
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

  expect({ menu: menu.shown, again: again.shown, gone: shown.tip() }).toEqual({ menu: false, again: true, gone: null });
});

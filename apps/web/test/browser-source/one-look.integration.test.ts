import { act, createElement, Fragment, useRef } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { Menu } from "../../src/menu.tsx";
import * as symbols from "../../src/ui-symbols.tsx";
import { WorkspaceCard } from "../../src/workspace-card.tsx";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { CHAPTER_B, CHAPTER_C, P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";

// #2343: one button, one symbol set, one disabled look, and one soft edge on each surface.

useArrivalWorkspace();

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

const FAINT = "rgb(170, 167, 160)";
const FILL = "rgb(240, 238, 234)";
const MUTED = "rgb(119, 117, 110)";
const ACCENT = "rgb(198, 98, 63)";

const look = (element: Element) => {
  const style = getComputedStyle(element);
  const box = element.getBoundingClientRect();
  return { size: [box.width, box.height], radius: style.borderRadius, symbol: element.querySelector("svg") !== null,
    text: element.textContent };
};

/** The line of each stroked part of each symbol in `root`. */
const lines = (root: ParentNode) => [...new Set([...root.querySelectorAll("svg *")]
  .filter((part) => getComputedStyle(part).stroke !== "none")
  .map((part) => `${getComputedStyle(part).strokeWidth} ${getComputedStyle(part).vectorEffect}`))];

it("gives each ⋯, 项目设置, and 导出稿件 the look of a symbol button, and each symbol one line weight", async () => {
  await page.viewport(1440, 860);
  const workspace = await openWorkspace();
  const root = workspace.root;
  const chapter = root.querySelector(`[data-chapter-menu="${CHAPTER_B}"]`)!;
  const volume = root.querySelector("[data-create-chapter-menu]")!;
  const settings = root.querySelector("[data-project-settings-link]")!;
  const control = { size: [28, 28], radius: "8px", symbol: true, text: "" };

  // Each symbol of the module, also the ones that this page does not show.
  const all = document.createElement("div");
  document.body.append(all);
  const shown = createRoot(all);
  await act(async () => {
    shown.render(createElement(Fragment, null, ...Object.entries(symbols)
      .map(([name, Symbol]) => createElement(Symbol as typeof symbols.SendSymbol, { key: name }))));
  });
  const module = { count: all.querySelectorAll("svg").length, lines: lines(all) };
  await act(async () => { shown.unmount(); });
  all.remove();

  // The open Chapter has one bar of 2 px, and the text of each Chapter starts 60 px from the edge of the tree.
  const open = root.querySelector<HTMLElement>("button[data-chapter-id][aria-current='true']")!;
  const bars = [open.parentElement!, open].map((part) => getComputedStyle(part).borderLeftWidth);
  const text = open.getBoundingClientRect().left + parseFloat(getComputedStyle(open).paddingLeft)
    + parseFloat(getComputedStyle(open).borderLeftWidth) - root.querySelector(".tree-panel")!.getBoundingClientRect().left;
  expect({ bars, text }).toEqual({ bars: ["2px", "0px"], text: 60 });
  expect({ chapter: look(chapter), volume: look(volume), settings: look(settings),
    export: getComputedStyle(root.querySelector(".export-entry")!).borderRadius,
    arrow: look(root.querySelector("[data-volume-expand]")!).text, page: lines(root), module })
    .toEqual({ chapter: control, volume: control, settings: control, export: "8px", arrow: "",
      page: ["1.3px non-scaling-stroke"], module: { count: Object.keys(symbols).length,
        lines: ["1.3px non-scaling-stroke"] } });
});

/** The symbol of each row of the open menu with `marker`: the path of the sample (docs/design/ui-standards-samples). */
const menuSymbols = async (control: Element, marker: string) => {
  (control as HTMLElement).click();
  await expect.poll(() => document.querySelector(`[${marker}] [data-menu-row]`)).not.toBeNull();
  const rows = [...document.querySelectorAll(`[${marker}] [data-menu-row]`)].map((row) => {
    const parts = [...row.querySelector("svg")?.children ?? []];
    return parts.map((part) => part.getAttribute("d") ?? part.tagName).join(" ");
  });
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector(`[${marker}]`)).toBeNull();
  return rows;
};

it("gives each row of the tree menus the line symbol of the approved sample", async () => {
  await page.viewport(1440, 860);
  const workspace = await openWorkspace();
  const root = workspace.root;
  const UP = "M8 12.5v-9M4.5 7L8 3.5 11.5 7";
  const DOWN = "M8 3.5v9M4.5 9L8 12.5 11.5 9";
  const BIN = "M3 4.5h10M6.3 4.5V3h3.4v1.5M4.4 4.5l.6 8.5h6l.6-8.5";
  const PEN = "M10.8 3.2l2 2L6 12l-2.6.6L4 10z";
  const PAGE = "M4 2.5h5l3 3v8H4zM9 2.5v3h3";

  const chapter = await menuSymbols(root.querySelector(`[data-chapter-menu="${CHAPTER_B}"]`)!, "data-tree-item-menu");
  const volume = await menuSymbols(root.querySelector("[data-create-chapter-menu]")!, "data-tree-item-menu");
  const plus = await menuSymbols(root.querySelector("[data-add-chapter]")!, "data-plus-menu");
  const project = await menuSymbols(root.querySelector("[data-project-menu]")!, "data-project-choices");

  expect({ chapter, volume, plus, project: project.slice(-2) }).toEqual({
    chapter: ["M8 9.5V3.5M5 6.5h6M3 12.8h10", "M8 12.5v-6M5 9.5h6M3 3.2h10", PEN, UP, DOWN, BIN],
    volume: [PAGE, PEN, UP, DOWN, BIN],
    plus: [PAGE, "M2.5 5.5h11v7.5h-11zM4 3h8"],
    project: ["rect rect rect rect", PEN],
  });
});

it("keeps the sentence above the manuscript at the left edge of the text, and the text in its place", async () => {
  await page.viewport(1440, 860);
  const workspace = await openWorkspace();
  const root = workspace.root;
  const title = () => root.querySelector(".editor-panel h2")!.getBoundingClientRect().top;
  const before = title();
  workspace.server.refuse.add(`DELETE ${P}/chapters/${CHAPTER_C}`);
  await beginTreeAction(root, `li[data-chapter-id="${CHAPTER_C}"]`, "[data-delete-chapter]");
  root.querySelector<HTMLButtonElement>(`[data-delete-chapter="${CHAPTER_C}"]`)!.click();
  await expect.poll(() => root.querySelector(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)).not.toBeNull();
  root.querySelector<HTMLButtonElement>(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)!.click();
  await expect.poll(() => root.querySelector(".editor-panel [role='alert']")?.textContent).toBe("无法删除章节。");
  const sentence = root.querySelector(".editor-panel [role='alert']")!;
  const editor = root.querySelector(".manuscript-editor")!;
  const textLeft = editor.getBoundingClientRect().left + parseFloat(getComputedStyle(editor).paddingLeft);

  expect({ moved: title() - before, left: sentence.getBoundingClientRect().left - textLeft,
    above: sentence.getBoundingClientRect().bottom < title(), size: getComputedStyle(sentence).fontSize,
    colour: getComputedStyle(sentence).color })
    .toEqual({ moved: 0, left: 0, above: true, size: "12px", colour: MUTED });
});

it("uses the one soft edge on the tree, a menu, and the lines card, and their scroll does not move the page",
  async () => {
    await page.viewport(1440, 860);
    const workspace = await openWorkspace();
    const root = workspace.root;
    const edge = (element: Element) => ({ common: element.classList.contains("soft-edge"),
      contain: getComputedStyle(element).overscrollBehaviorY });
    const list = root.querySelector(".tree-panel nav > ul")!;
    // 8 px stay free between the list and the foot of the tree.
    const free = getComputedStyle(list).marginBottom;
    await userEvent.click(root.querySelector(`[data-chapter-menu="${CHAPTER_B}"]`)!);
    await expect.poll(() => root.querySelector("[data-tree-item-menu]")).not.toBeNull();
    const menu = edge(root.querySelector("[data-tree-item-menu]")!);
    await userEvent.keyboard("{Escape}");
    await userEvent.hover(root.querySelector(".paragraph-rail-lines")!);
    await expect.poll(() => root.querySelector("[data-paragraph-rail-card]")).not.toBeNull();

    expect({ tree: edge(list), free, menu, lines: edge(root.querySelector("[data-paragraph-rail-card]")!) })
      .toEqual({ tree: { common: true, contain: "contain" }, free: "8px", menu: { common: true, contain: "contain" },
        lines: { common: true, contain: "contain" } });
  });

it("gives a card button, a symbol button, and each disabled control one look with no opacity", async () => {
  await page.viewport(1440, 860);
  const workspace = await openWorkspace();
  const root = workspace.root;
  await userEvent.click(root.querySelector(".export-entry")!);
  await expect.poll(() => document.querySelector(".export-card .card-cancel")).not.toBeNull();
  const cancel = document.querySelector(".export-card .card-cancel")!;
  const start = document.querySelector(".export-card .export-button")!;
  const exportCard = { cancel: [cancel.getBoundingClientRect().height, getComputedStyle(cancel).borderRadius],
    start: getComputedStyle(start).backgroundColor };
  await userEvent.keyboard("{Escape}");

  // The parts of the settings card and of a disabled control, with the style sheets of the page.
  const parts = document.createElement("div");
  parts.innerHTML = '<div class="settings-section"><button type="button">保存</button>'
    + '<button type="button" disabled>保存</button><button type="button" class="card-cancel">取消</button></div>'
    + '<button type="button" class="symbol-button" disabled>x</button>'
    + '<div class="memory-group"><h3>人物</h3><p class="memory-entry-origin">3 天前</p></div>'
    + '<div class="character-intent"></div>';
  document.body.append(parts);
  const [save, disabled, cancelOfCard] = [...parts.querySelectorAll(".settings-section button")];
  const button = (element: Element) => {
    const style = getComputedStyle(element);
    return { height: element.getBoundingClientRect().height, radius: style.borderRadius,
      ground: style.backgroundColor, colour: style.color, opacity: style.opacity };
  };
  const shown = { save: button(save!), disabled: button(disabled!), cancel: button(cancelOfCard!).ground,
    symbol: button(parts.querySelector(".symbol-button")!),
    memory: [getComputedStyle(parts.querySelector("h3")!).fontSize,
      getComputedStyle(parts.querySelector(".memory-entry-origin")!).fontSize],
    intent: getComputedStyle(parts.querySelector(".character-intent")!).backgroundColor,
    state: getComputedStyle(root.querySelector(".editor-status small[data-save-state]")!).fontSize };
  parts.remove();

  expect({ exportCard, ...shown }).toEqual({
    exportCard: { cancel: [34, "8px"], start: ACCENT },
    save: { height: 30, radius: "8px", ground: FILL, colour: "rgb(35, 34, 30)", opacity: "1" },
    disabled: { height: 30, radius: "8px", ground: FILL, colour: FAINT, opacity: "1" },
    cancel: "rgba(0, 0, 0, 0)",
    symbol: { height: 28, radius: "8px", ground: "rgba(0, 0, 0, 0)", colour: FAINT, opacity: "1" },
    memory: ["12px", "12px"], intent: FILL, state: "12px" });
});

function MenuInCard({ closed }: { closed: (what: string) => void }) {
  const control = useRef<HTMLButtonElement>(null);
  return createElement(WorkspaceCard, { title: "卡片", className: "question-card", opener: control,
    onClose: () => closed("card"), children: [createElement("button", { key: "control", ref: control, type: "button" },
      "菜单"), createElement(Menu, { key: "menu", label: "菜单", marker: "data-test-menu", control,
      onClose: () => closed("menu"), place: () => ({ x: 40, y: 40, width: 172, edge: "left" as const,
        side: "below" as const }), groups: [{ rows: [{ key: "one", label: "一", onChoose: () => {} }] }] })] });
}

it("closes only the menu at Esc, and not the card around it", async () => {
  const closed: string[] = [];
  const document_: string[] = [];
  const listen = (event: KeyboardEvent) => { document_.push(event.key); };
  document.addEventListener("keydown", listen);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(MenuInCard, { closed: (what) => closed.push(what) })); });
  // The card gives the focus to its first control, and the author then moves it into the menu.
  await expect.poll(() => document.querySelector("dialog.workspace-card-layer [data-test-menu] [data-menu-row]"))
    .not.toBeNull();
  document.querySelector<HTMLElement>("[data-test-menu] [data-menu-row]")!.focus();

  await userEvent.keyboard("{Escape}");

  await expect.poll(() => closed).toEqual(["menu"]);
  const card = document.querySelector("dialog.workspace-card-layer")?.hasAttribute("open");
  await act(async () => { root.unmount(); });
  host.remove();
  document.removeEventListener("keydown", listen);
  expect({ closed, card, document: document_ }).toEqual({ closed: ["menu"], card: true, document: [] });
});

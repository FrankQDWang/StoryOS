import { act, createElement, Fragment, useRef } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { Menu } from "../../src/menu.tsx";
import * as symbols from "../../src/ui-symbols.tsx";
import { WorkspaceCard } from "../../src/workspace-card.tsx";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { baseColour } from "./base-colour.ts";
import { CHAPTER_B, CHAPTER_C, P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";
import { SOFT_EDGE, softEdgeOf } from "./screenshot-pixels.ts";

// #2343: one button, one symbol set, one disabled look, and one soft edge on each surface.

useArrivalWorkspace();

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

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
  const module = { count: all.querySelectorAll("svg").length, lines: lines(all),
    sized: [...all.querySelectorAll("svg")].every((svg) => svg.hasAttribute("width") && svg.hasAttribute("height")) };
  await act(async () => { shown.unmount(); });
  all.remove();

  // The open Chapter has one bar of 2 px, and the text of each Chapter starts 60 px from the edge of the tree.
  const open = root.querySelector<HTMLElement>("button[data-chapter-id][aria-current='true']")!;
  const bars = [open.parentElement!, open].map((part) => getComputedStyle(part).borderLeftWidth);
  const text = open.getBoundingClientRect().left + parseFloat(getComputedStyle(open).paddingLeft)
    + parseFloat(getComputedStyle(open).borderLeftWidth) - root.querySelector(".tree-panel")!.getBoundingClientRect().left;
  // The fill of a hovered Chapter is on its whole row, with the ⋯.
  await userEvent.hover(root.querySelector(`button[data-chapter-id="${CHAPTER_B}"]`)!);
  const hovered = [root.querySelector(`li[data-chapter-id="${CHAPTER_B}"]`)!,
    root.querySelector(`button[data-chapter-id="${CHAPTER_B}"]`)!].map((part) => getComputedStyle(part).backgroundColor);
  expect({ bars, text, hovered }).toEqual({ bars: ["2px", "0px"], text: 60, hovered: [baseColour("--fill"), "rgba(0, 0, 0, 0)"] });
  expect({ chapter: look(chapter), volume: look(volume), settings: look(settings),
    export: getComputedStyle(root.querySelector(".export-entry")!).borderRadius,
    arrow: look(root.querySelector("[data-volume-expand]")!).text, page: lines(root), module })
    .toEqual({ chapter: control, volume: control, settings: control, export: "8px", arrow: "",
      page: ["1.3px non-scaling-stroke"], module: { count: Object.keys(symbols).length,
        lines: ["1.3px non-scaling-stroke"], sized: true } });
});

/** The symbol of each row of the open menu with `marker`: its shown size, its lines, and the size of its drawing. */
const menuSymbols = async (control: Element, marker: string) => {
  (control as HTMLElement).click();
  await expect.poll(() => document.querySelector(`[${marker}] [data-menu-row]`)).not.toBeNull();
  const rows = [...document.querySelectorAll(`[${marker}] [data-menu-row]:not([aria-checked])`)].map((row) => {
    const symbol = row.querySelector("svg");
    const drawing = symbol?.getBBox();
    return { size: symbol === null ? [] : [symbol.getBoundingClientRect().width, symbol.getBoundingClientRect().height],
      lines: symbol === null ? [] : lines(symbol), drawn: (drawing?.width ?? 0) > 0 && (drawing?.height ?? 0) > 0 };
  });
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector(`[${marker}]`)).toBeNull();
  return rows;
};

it("gives each row of the tree menus a line symbol of 15 px", async () => {
  await page.viewport(1440, 860);
  const workspace = await openWorkspace();
  const root = workspace.root;
  const symbol = { size: [15, 15], lines: ["1.3px non-scaling-stroke"], drawn: true };

  const shown = {
    chapter: await menuSymbols(root.querySelector(`[data-chapter-menu="${CHAPTER_B}"]`)!, "data-tree-item-menu"),
    volume: await menuSymbols(root.querySelector("[data-create-chapter-menu]")!, "data-tree-item-menu"),
    plus: await menuSymbols(root.querySelector("[data-add-chapter]")!, "data-plus-menu"),
    project: await menuSymbols(root.querySelector("[data-project-menu]")!, "data-project-choices"),
  };

  expect(shown).toEqual({ chapter: Array(7).fill(symbol), volume: Array(5).fill(symbol), plus: Array(2).fill(symbol),
    project: Array(2).fill(symbol) });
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

  const shown = { moved: title() - before, left: sentence.getBoundingClientRect().left - textLeft,
    above: sentence.getBoundingClientRect().bottom < title(), size: getComputedStyle(sentence).fontSize,
    colour: getComputedStyle(sentence).color };
  // The longest sentence, in a window of 1000 px and in the smallest column of 480 px.
  sentence.textContent = "这次改动太大，没有执行。请分几次进行，一次最多 2,000 段或约 20 万字。";
  const longest = () => ({ moved: title() - before, lines: Math.round(sentence.getBoundingClientRect().height / 18),
    above: sentence.getBoundingClientRect().bottom < title() });
  await page.viewport(1000, 860);
  const narrow = longest();
  const panel = root.querySelector<HTMLElement>(".editor-panel")!;
  panel.style.flex = "none";
  panel.style.width = "480px";
  const smallest = longest();
  panel.style.flex = "";
  panel.style.width = "";

  expect({ shown, narrow, smallest }).toEqual({ shown: { moved: 0, left: 0, above: true, size: "12px", colour: baseColour("--muted") },
    narrow: { moved: 0, lines: 2, above: true }, smallest: { moved: 0, lines: 2, above: true } });
});

it("has the soft edge at the bottom of the tree, a menu, and a card, and their scroll and the scroll of the lines card do not move the page",
  async () => {
    await page.viewport(1440, 860);
    const workspace = await openWorkspace();
    const root = workspace.root;
    const contain = (element: Element) => getComputedStyle(element).overscrollBehaviorY;
    const edge = async (element: HTMLElement) => ({ contain: contain(element), ...await softEdgeOf(element) });
    const list = root.querySelector<HTMLElement>(".tree-panel nav > ul")!;
    // 8 px stay free between the list and the foot of the tree.
    const free = getComputedStyle(list).marginBottom;
    const tree = await edge(list);
    await userEvent.click(root.querySelector(`[data-chapter-menu="${CHAPTER_B}"]`)!);
    await expect.poll(() => root.querySelector("[data-tree-item-menu]")).not.toBeNull();
    const menu = await edge(root.querySelector("[data-tree-item-menu]")!);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(root.querySelector(".export-entry")!);
    await expect.poll(() => document.querySelector(".export-card .workspace-card-content")).not.toBeNull();
    const card = await edge(document.querySelector(".export-card .workspace-card-content")!);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector(".export-card")).toBeNull();
    await userEvent.hover(root.querySelector(".paragraph-rail-lines")!);
    await expect.poll(() => root.querySelector("[data-paragraph-rail-card]")).not.toBeNull();

    const common = { contain: "contain", ...SOFT_EDGE };
    expect({ tree, free, menu, card, lines: contain(root.querySelector("[data-paragraph-rail-card]")!) })
      .toEqual({ tree: common, free: "8px", menu: common, card: common, lines: "contain" });
  });

it("gives a card button, a symbol button, and each disabled control one look with no opacity", async () => {
  await page.viewport(1440, 860);
  const workspace = await openWorkspace();
  const root = workspace.root;
  await userEvent.click(root.querySelector(".export-entry")!);
  await expect.poll(() => document.querySelector(".export-card .card-cancel")).not.toBeNull();
  const cancel = document.querySelector(".export-card .card-cancel")!;
  const start = document.querySelector(".export-card .export-button")!;
  // The card can still move up, and a box during a move is not exact. The computed height has no move.
  const exportCard = { cancel: [parseFloat(getComputedStyle(cancel).height), getComputedStyle(cancel).borderRadius],
    start: getComputedStyle(start).backgroundColor };
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector(".export-card")).toBeNull();
  // 上移 of the first Chapter, with its symbol, in the menu of the tree.
  await userEvent.click(root.querySelector(`[data-chapter-menu="${CHAPTER}"]`)!);
  await expect.poll(() => document.querySelector("[data-tree-item-menu] [data-menu-row='up']")).not.toBeNull();
  const up = document.querySelector<HTMLButtonElement>("[data-tree-item-menu] [data-menu-row='up']")!;
  const row = { disabled: up.disabled, colour: getComputedStyle(up).color, cursor: getComputedStyle(up).cursor,
    symbol: getComputedStyle(up.querySelector("svg")!).color };
  await userEvent.keyboard("{Escape}");
  // 新对话 while the assistant is not available.
  const newConversation = root.querySelector<HTMLButtonElement>("[data-assistant-new-conversation]")!;

  // The parts of the settings card, with the style sheets of the page.
  const parts = document.createElement("div");
  parts.innerHTML = '<div class="settings-section"><button type="button">保存</button>'
    + '<button type="button" class="card-cancel">取消</button></div>'
    + '<div class="settings-section"><ul><li class="memory-list-group">人物</li></ul>'
    + '<p class="memory-entry-origin">3 天前</p></div>'
    + '<div class="character-intent"></div>';
  document.body.append(parts);
  const [save, cancelOfCard] = [...parts.querySelectorAll(".settings-section button")];
  const button = (element: Element) => {
    const style = getComputedStyle(element);
    return { height: element.getBoundingClientRect().height, radius: style.borderRadius,
      ground: style.backgroundColor, colour: style.color, opacity: style.opacity };
  };
  const shown = { save: button(save!), cancel: button(cancelOfCard!).ground, row,
    symbol: { disabled: newConversation.disabled, ...button(newConversation) },
    memory: [getComputedStyle(parts.querySelector(".memory-list-group")!).fontSize,
      getComputedStyle(parts.querySelector(".memory-entry-origin")!).fontSize],
    intent: getComputedStyle(parts.querySelector(".character-intent")!).backgroundColor,
    state: getComputedStyle(root.querySelector(".editor-status small[data-save-state]")!).fontSize };
  parts.remove();

  expect({ exportCard, ...shown }).toEqual({
    exportCard: { cancel: [34, "8px"], start: baseColour("--accent") },
    save: { height: 30, radius: "8px", ground: baseColour("--fill"), colour: baseColour("--ink"), opacity: "1" },
    cancel: "rgba(0, 0, 0, 0)",
    row: { disabled: true, colour: baseColour("--faint"), cursor: "default", symbol: baseColour("--faint") },
    symbol: { disabled: true, height: 28, radius: "8px", ground: "rgba(0, 0, 0, 0)", colour: baseColour("--faint"), opacity: "1" },
    memory: ["12px", "12px"], intent: baseColour("--fill"), state: "12px" });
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

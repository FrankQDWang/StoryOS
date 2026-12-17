import { afterEach, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { BLOCK, CHAPTER } from "./scenario.ts";
import {
  CHAPTER_B, CHAPTER_C, SEARCH, openWorkspace, searchMatch, useArrivalWorkspace,
} from "./chapter-arrival-harness.ts";
import { openSearch, typeSearch } from "../support/manuscript-search.ts";

// The search of the manuscript tree (docs/design/ui-standards.md, "Manuscript tree").

useArrivalWorkspace();

beforeAll(async () => {
  await page.viewport(1440, 900);
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});
afterEach(async () => { await page.viewport(1440, 900); });

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

const field = () => document.querySelector<HTMLInputElement>('input[name="manuscript-search-query"]');
const outcome = () => document.querySelector<HTMLElement>("[data-search-outcome]");
const status = () => outcome()?.querySelector("[role=status]")?.textContent;
const nav = () => document.querySelector<HTMLElement>('nav[aria-label="稿件目录"]')!;
/** The heading and the number of matches of each group. */
const groups = () => [...document.querySelectorAll("[data-search-group]")].map((group) =>
  [group.querySelector("h3")!.textContent, group.querySelectorAll("[data-search-match]").length]);
const options = () => [...document.querySelectorAll<HTMLElement>("[data-search-match]")];
const focused = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
const frames = async (count = 5) => { for (let frame = 0; frame < count; frame += 1) await new Promise(requestAnimationFrame); };
const press = (target: Element, key: string, composing = false) => target.dispatchEvent(new KeyboardEvent("keydown",
  { key, bubbles: true, cancelable: true, isComposing: composing }));

// Two matches in the open Chapter A, after one in Chapter B in the order of the answer.
const MATCHES = [searchMatch(CHAPTER_B, BLOCK, 0, 2), searchMatch(CHAPTER, BLOCK, 0, 2),
  searchMatch(CHAPTER, BLOCK, 4, 6)];

/** Opens the search, types `text`, ends the typing pause, and waits for the answer to `text`. */
async function search(workspace: Workspace, text: string) {
  typeSearch(await openSearch(workspace.root), text);
  expect(workspace.pause()).toBe(1);
  await expect.poll(() => outcome()?.dataset.searchQuery).toBe(text.trim());
}

it("keeps the tree until the first letter, and searches the whole manuscript after the typing pause, with the open"
  + " Chapter first", async () => {
  const workspace = await openWorkspace((server) => { server.search = MATCHES; });
  workspace.holdPauses();
  await userEvent.click(document.querySelector("[data-search-toggle]")!);
  const opened = { focus: focused(), placeholder: field()?.placeholder, title: document.querySelector(".tree-top h1"),
    plus: document.querySelector("[data-add-chapter]") };
  typeSearch(field()!, "   ");
  const spaces = { pauses: workspace.pause(), tree: nav().hidden };
  typeSearch(field()!, " 星辰");
  const typed = { tree: nav().hidden, queries: [...workspace.server.searchQueries] };
  expect(workspace.pause()).toBe(1);
  await expect.poll(status).toBe("2 章，3 处");

  expect({ opened, spaces, typed, groups: groups(), tree: nav().hidden, queries: workspace.server.searchQueries,
    unexpected: workspace.server.unexpected }).toEqual({
    opened: { focus: "搜索稿件", placeholder: "搜索全书", title: null, plus: null },
    spaces: { pauses: 0, tree: false }, typed: { tree: false, queries: [] },
    groups: [["Chapter A本章", 2], ["Chapter B", 1]], tree: true, queries: ["星辰"], unexpected: [] });
});

it("starts no search during an IME composition, also one that starts during the typing pause, and keeps the search"
  + " at an Esc of the composition", async () => {
  const workspace = await openWorkspace();
  workspace.holdPauses();
  const input = await openSearch(workspace.root);
  typeSearch(input, "Be");
  input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Betaㄊ");
  input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  const during = workspace.pause();
  press(input, "Escape", true);
  const open = field() !== null;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Beta");
  input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "ta" }));
  const after = workspace.pause();
  await expect.poll(() => outcome()?.dataset.searchQuery).toBe("Beta");

  expect({ during, open, after, queries: workspace.server.searchQueries })
    .toEqual({ during: 0, open: true, after: 1, queries: ["Beta"] });
});

it("keeps the matches of the newer text when the answer of an older text comes later", async () => {
  const workspace = await openWorkspace();
  workspace.holdPauses();
  workspace.server.hold(SEARCH);
  typeSearch(await openSearch(workspace.root), "B");
  workspace.pause();
  await expect.poll(() => workspace.server.isHeld(SEARCH)).toBe(true);
  await search(workspace, "Beta");
  workspace.server.release(SEARCH);
  await expect.poll(() => workspace.server.answered.filter((name) => name === SEARCH).length).toBe(2);
  await frames();

  // The fake records the query of the held search when it answers it.
  expect({ query: outcome()?.dataset.searchQuery, queries: [...workspace.server.searchQueries].sort() })
    .toEqual({ query: "Beta", queries: ["B", "Beta"] });
});

it("says that a search failed, and searches the same text again at the next change", async () => {
  const workspace = await openWorkspace();
  workspace.holdPauses();
  workspace.server.refuse.add(SEARCH);
  await search(workspace, "Beta");
  const failed = { status: status(), tree: nav().hidden };
  workspace.server.refuse.delete(SEARCH);
  typeSearch(field()!, "Bet");
  typeSearch(field()!, "Beta");
  expect(workspace.pause()).toBe(1);
  await expect.poll(status).toBe("1 章，1 处");

  expect({ failed, queries: workspace.server.searchQueries })
    .toEqual({ failed: { status: "无法搜索稿件。", tree: true }, queries: ["Beta", "Beta"] });
});

it("gives the counts of a bounded answer and marks it, and says when nothing matches", async () => {
  const workspace = await openWorkspace((server) => { server.search = MATCHES; server.searchCompleteness = "truncated"; });
  workspace.holdPauses();
  await search(workspace, "星辰");
  const bounded = { status: status(), completeness: outcome()?.dataset.searchCompleteness };
  workspace.server.search = [];
  typeSearch(field()!, "雨夜");
  workspace.pause();
  await expect.poll(status).toBe("没有找到“雨夜”");

  expect(bounded).toEqual({ status: "2 章，3 处", completeness: "truncated" });
});

it("moves the highlighted match with Up and Down in the field, says it with aria-activedescendant, and opens it with"
  + " Enter, and the matches stay", async () => {
  const workspace = await openWorkspace((server) => { server.search = MATCHES; });
  workspace.holdPauses();
  await search(workspace, "星辰");
  const input = field()!;
  const steps: unknown[] = [];
  const step = () => steps.push({ focus: document.activeElement === input,
    active: options().findIndex((option) => option.id === input.getAttribute("aria-activedescendant")),
    selected: options().findIndex((option) => option.getAttribute("aria-selected") === "true") });
  for (const key of ["{ArrowDown}", "{ArrowDown}", "{ArrowDown}", "{ArrowDown}", "{ArrowUp}"]) {
    await userEvent.keyboard(key);
    step();
  }
  await userEvent.keyboard("{Enter}");
  await expect.poll(workspace.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });

  expect({ steps, matches: options().length, focus: document.activeElement === input }).toEqual({
    steps: [{ focus: true, active: 0, selected: 0 }, { focus: true, active: 1, selected: 1 },
      { focus: true, active: 2, selected: 2 }, { focus: true, active: 0, selected: 0 },
      { focus: true, active: 2, selected: 2 }],
    matches: 3, focus: true });
});

it("gives the tree back at Esc with its scroll place, and the focus to the search symbol", async () => {
  await openWorkspace((server) => {
    for (let index = 1; index <= 20; index += 1) {
      server.texts[`018f0000-0000-7001-8000-0000002323${(16 + index).toString(16)}`] = {
        ...server.texts[CHAPTER_C]!, title: `Chapter ${index + 3}` };
    }
  });
  await page.viewport(1440, 500);
  const list = nav().querySelector("ul")!;
  list.scrollTop = 120;
  await frames(2);
  typeSearch(await openSearch(document), "Beta");
  await expect.poll(() => nav().hidden).toBe(true);
  await userEvent.keyboard("{Escape}");

  expect({ field: field(), tree: nav().hidden, scroll: list.scrollTop,
    focus: document.activeElement?.hasAttribute("data-search-toggle") }).toEqual({
    field: null, tree: false, scroll: 120, focus: true });
});

it("gives the tree back from the cross with its closed Volumes", async () => {
  await openWorkspace();
  await userEvent.click(document.querySelector("[data-volume-expand]")!);
  typeSearch(await openSearch(document), "Beta");
  await expect.poll(() => nav().hidden).toBe(true);
  await userEvent.click(document.querySelector("[data-search-close]")!);

  expect({ field: field(), tree: nav().hidden,
    expanded: document.querySelector("[data-volume-expanded]")?.getAttribute("data-volume-expanded") })
    .toEqual({ field: null, tree: false, expanded: "false" });
});

it("names a Chapter that is not in the tree, and shows the new title and the new open Chapter after a read of the"
  + " tree", async () => {
  const gone = "018f0000-0000-7001-8000-000000232399";
  const workspace = await openWorkspace((server) => {
    server.search = [...MATCHES, searchMatch(CHAPTER_C, BLOCK, 0, 2), searchMatch(gone, BLOCK, 0, 2)];
  });
  workspace.holdPauses();
  await search(workspace, "星辰");
  const before = groups();
  // Another tab renames Chapter B and creates a Chapter. The switch to Chapter C reads the tree again.
  workspace.server.texts[CHAPTER_B] = { ...workspace.server.texts[CHAPTER_B]!, title: "Chapter B2" };
  options().find((option) => option.dataset.chapterId === CHAPTER_C)!.click();
  await expect.poll(() => workspace.ready().title).toBe("Chapter C");
  await expect.poll(groups).toEqual([["Chapter C本章", 1], ["Chapter B2", 1], ["Chapter A", 2], ["章节暂不可读", 1]]);

  expect(before).toEqual([["Chapter A本章", 2], ["Chapter B", 1], ["Chapter C", 1], ["章节暂不可读", 1]]);
});

it.each([
  { menu: "the plus menu", control: "[data-add-chapter]", marker: "[data-plus-menu]" },
  { menu: "the Project menu", control: "[data-project-menu]", marker: "[data-project-choices]" },
])("closes $menu at ⌘⇧F, and gives the top row back with the menu closed after Esc", async ({ control, marker }) => {
  await openWorkspace();
  await userEvent.click(document.querySelector(control)!);
  const opened = document.querySelector(marker) !== null;
  await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
  const searching = { field: document.activeElement === field(), menu: document.querySelector(marker) };
  await userEvent.keyboard("{Escape}");

  expect({ opened, searching, menu: document.querySelector(marker), control: document.querySelector(control) !== null })
    .toEqual({ opened: true, searching: { field: true, menu: null }, menu: null, control: true });
});

it("opens the search at ⌘⇧F from the manuscript with selected text and from the composer", async () => {
  const workspace = await openWorkspace();
  workspace.editor().focus();
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  const selection = getSelection()!.toString();
  await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
  const fromManuscript = { focus: document.activeElement === field(), text: field()?.value,
    body: workspace.shown().body };
  await userEvent.keyboard("{Escape}");
  document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!.focus();
  await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");

  expect({ selection, fromManuscript, fromComposer: document.activeElement === field() }).toEqual({
    selection: "Base", fromManuscript: { focus: true, text: "", body: "Base" }, fromComposer: true });
});

it.each([
  { place: "the rename field of the Project", open: async () => {
    await userEvent.click(document.querySelector("[data-project-menu]")!);
    await userEvent.click(document.querySelector("[data-begin-rename-project]")!);
  } },
  { place: "the rename field of a Chapter", open: async () => {
    await userEvent.click(document.querySelector("[data-chapter-menu]")!, { force: true });
    await userEvent.click(document.querySelector("[data-begin-rename-chapter]")!);
  } },
])("opens no search at ⌘⇧F in $place", async ({ open }) => {
  await openWorkspace();
  await open();
  const before = focused();
  await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");

  expect({ field: field(), focus: focused() }).toEqual({ field: null, focus: before });
});

it("opens no search at ⌘⇧F in a card", async () => {
  await openWorkspace();
  await userEvent.click(document.querySelector(".export-entry")!);
  await expect.poll(() => document.querySelector("dialog:modal")).not.toBeNull();
  await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");

  expect(field()).toBeNull();
});

it("shows each match in at most two lines with at most ten characters before it, a long match with no spaces in the"
  + " width of the tree, and a long Chapter title in one line, in a window of 1000 px", async () => {
  const TWENTY = "江上的雾一直没有散渡口的人都在等那条船";
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, title: "很长的章节标题".repeat(12) };
    server.search = [searchMatch(CHAPTER_B, BLOCK, 21, 23, { before_text: TWENTY, after_text: TWENTY })];
  });
  await page.viewport(1000, 760);
  workspace.holdPauses();
  await search(workspace, "星辰");
  const row = options()[0]!;
  const box = row.getBoundingClientRect();
  const mark = row.querySelector("mark")!.getBoundingClientRect();
  const heading = document.querySelector<HTMLElement>("[data-search-group] h3 [data-search-chapter]")!;
  const shown = { text: row.querySelector("[data-search-text]")!.textContent, lines: Math.round((box.height - 12) / 20),
    mark: mark.top >= box.top && mark.bottom <= box.bottom, title: heading.getBoundingClientRect().height,
    cut: heading.scrollWidth > heading.clientWidth };
  const long = "x".repeat(80);
  typeSearch(field()!, long);
  workspace.pause();
  await expect.poll(() => outcome()?.dataset.searchQuery).toBe(long);
  const matches = document.querySelector<HTMLElement>(".tree-search-matches")!;

  expect({ ...shown, wide: matches.scrollWidth > matches.clientWidth,
    inside: options()[0]!.getBoundingClientRect().right <= matches.getBoundingClientRect().right }).toEqual({
    text: `…${TWENTY.slice(-10)}星辰${TWENTY}`,
    lines: 2, mark: true, title: 20, cut: true, wide: false, inside: true });
});

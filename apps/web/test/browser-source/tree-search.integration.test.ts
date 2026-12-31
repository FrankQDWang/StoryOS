import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { BLOCK, CHAPTER, OWNER } from "./scenario.ts";
import {
  CHAPTER_B, CHAPTER_C, READ_B, SEARCH, journalFaults, openWorkspace, searchMatch, useArrivalWorkspace,
} from "./chapter-arrival-harness.ts";
import { openSearch, typeSearch } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";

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
const status = () => document.querySelector("[data-search-status]")?.textContent;
const nav = () => document.querySelector<HTMLElement>('nav[aria-label="稿件目录"]')!;
/** The heading and the number of matches of each group. */
const groups = () => [...document.querySelectorAll("[data-search-group]")].map((group) =>
  [group.querySelector("[data-search-heading]")!.textContent, group.querySelectorAll("[data-search-match]").length]);
const options = () => [...document.querySelectorAll<HTMLElement>("[data-search-match]")];
const focused = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
const frames = async (count = 5) => { for (let frame = 0; frame < count; frame += 1) await new Promise(requestAnimationFrame); };
/** Sends a key to `target`: in a composition, or with the key code 229 that Safari gives the key that ends one. */
const press = (target: Element, key: string, composing: "composing" | "229" | "" = "") => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, isComposing: composing === "composing" });
  if (composing === "229") Object.defineProperty(event, "keyCode", { value: 229 });
  target.dispatchEvent(event);
  return event;
};
/** The computed value of the CSS colour `value`, for a comparison with a computed colour. */
const colour = (value: string) => {
  const probe = document.body.appendChild(Object.assign(document.createElement("i"), { style: `color: ${value}` }));
  const computed = getComputedStyle(probe).color;
  probe.remove();
  return computed;
};
const visible = (selector: string) => document.querySelector(selector)?.checkVisibility() ?? null;
/** The Block of the editor that has the landing mark. */
const landed = (workspace: Workspace) => [...workspace.editor().children]
  .findIndex((block) => block.classList.contains("landing-mark"));
const shortcut = () => userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");

// Two matches in the open Chapter A, after one in Chapter B in the order of the answer.
const MATCHES = [searchMatch(CHAPTER_B, BLOCK, 0, 2), searchMatch(CHAPTER, BLOCK, 0, 2),
  searchMatch(CHAPTER, BLOCK, 4, 6)];

/** Opens the search, types `text`, ends the typing pause, and waits for the answer to `text`. */
async function search(workspace: Workspace, text: string) {
  typeSearch(await openSearch(workspace.root), text);
  expect(workspace.pause()).toBe(1);
  await expect.poll(() => outcome()?.dataset.searchQuery).toBe(text.trim());
}

it("keeps the tree until the first answer, and searches the whole manuscript after the typing pause, with the open"
  + " Chapter first", async () => {
  const workspace = await openWorkspace((server) => { server.search = MATCHES; });
  workspace.holdPauses();
  const toggle = document.querySelector<HTMLElement>("[data-search-toggle]")!;
  const names = { name: toggle.getAttribute("aria-label"), title: toggle.title,
    keys: toggle.getAttribute("aria-keyshortcuts") };
  await userEvent.click(toggle);
  const opened = { focus: focused(), placeholder: field()?.placeholder, title: visible(".tree-top h1"),
    plus: visible("[data-add-chapter]"), close: document.querySelector<HTMLElement>("[data-search-close]")!.getAttribute("aria-label"),
    symbol: getComputedStyle(document.querySelector(".tree-search-symbol")!).color };
  typeSearch(field()!, "   ");
  const spaces = { pauses: workspace.pause(), tree: nav().hidden };
  typeSearch(field()!, " 星辰");
  const typed = { tree: nav().hidden, queries: [...workspace.server.searchQueries] };
  expect(workspace.pause()).toBe(1);
  await expect.poll(status).toBe("2 章，3 处");

  const heading = document.querySelector("[data-search-heading]")!;
  const named = { role: heading.getAttribute("role"), note: getComputedStyle(heading.querySelector("small")!).color,
    group: heading.closest("[role=group]")!.getAttribute("aria-labelledby") === heading.id };
  workspace.editor().focus();
  const away = getComputedStyle(document.querySelector(".tree-search-symbol")!).color;

  expect({ names, opened, spaces, typed, groups: groups(), named, away, tree: nav().hidden,
    queries: workspace.server.searchQueries, unexpected: workspace.server.unexpected }).toEqual({
    names: { name: "搜索稿件", title: "", keys: "Meta+Shift+F Control+Shift+F" },
    opened: { focus: "搜索稿件", placeholder: "搜索全书", title: false, plus: false, close: "关闭搜索",
      symbol: colour("var(--ink)") },
    spaces: { pauses: 0, tree: false }, typed: { tree: false, queries: [] },
    groups: [["Chapter A本章", 2], ["Chapter B", 1]], named: { role: "presentation", note: colour("var(--muted)"), group: true },
    away: colour("var(--muted)"), tree: true, queries: ["星辰"], unexpected: [] });
});

it("has its field and its sentences in one box above the list, with one live region from the open to the close", async () => {
  const workspace = await openWorkspace((server) => { server.search = MATCHES; });
  workspace.holdPauses();
  await userEvent.click(document.querySelector("[data-search-toggle]")!);
  const box = document.querySelector<HTMLElement>(".tree-search-box")!;
  const region = document.querySelector("[data-search-status]")!;
  const shown = () => ({ sentence: region.textContent, height: box.offsetHeight, region: box.contains(region) && region.isConnected });
  const opened = shown();
  typeSearch(field()!, "星辰");
  workspace.pause();
  await expect.poll(status).toBe("2 章，3 处");
  const found = shown();
  const below = document.querySelector(".tree-search-place")!.getBoundingClientRect().top >= box.getBoundingClientRect().bottom;
  typeSearch(field()!, "");
  // The box with no text has only the field of 40 px and its border.
  expect({ opened, found, below, empty: shown() }).toEqual({ opened: { sentence: "", height: 42, region: true },
    found: { sentence: "2 章，3 处", height: 42 + 1 + 10 + 19, region: true }, below: true, empty: { sentence: "", height: 42, region: true } });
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
  press(input, "Escape", "composing");
  press(input, "Escape", "229");
  const open = field() !== null;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Beta");
  input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "ta" }));
  const after = workspace.pause();
  await expect.poll(() => outcome()?.dataset.searchQuery).toBe("Beta");
  // The key that ends a composition in Safari opens no match.
  press(input, "Enter", "229");
  await frames();

  expect({ during, open, after, queries: workspace.server.searchQueries, title: workspace.shown().title,
    reads: workspace.server.requests.filter((name) => name === READ_B) })
    .toEqual({ during: 0, open: true, after: 1, queries: ["Beta"], title: "Chapter A", reads: [] });
});

it("opens no match of an older text with Enter, the arrows, or a click while the answer of the newer text waits",
  async () => {
  const workspace = await openWorkspace((server) => { server.search = [searchMatch(CHAPTER_B, BLOCK, 0, 2)]; });
  workspace.holdPauses();
  await search(workspace, "Be");
  typeSearch(field()!, "Bet");
  workspace.server.hold(SEARCH);
  workspace.pause();
  await expect.poll(() => workspace.server.isHeld(SEARCH)).toBe(true);
  await userEvent.keyboard("{ArrowDown}");
  const arrow = field()!.getAttribute("aria-activedescendant");
  await userEvent.keyboard("{Enter}");
  await userEvent.click(options()[0]!);
  await frames();
  const waiting = { arrow, title: workspace.shown().title,
    reads: workspace.server.requests.filter((name) => name === READ_B).length };
  workspace.server.release(SEARCH);
  await expect.poll(() => outcome()?.dataset.searchQuery).toBe("Bet");

  expect(waiting).toEqual({ arrow: null, title: "Chapter A", reads: 0 });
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

it("says that a search failed, and searches the same text again at Enter and at the next change", async () => {
  const workspace = await openWorkspace();
  workspace.holdPauses();
  workspace.server.refuse.add(SEARCH);
  await search(workspace, "Beta");
  const failed = { status: status(), tree: nav().hidden };
  workspace.server.refuse.delete(SEARCH);
  await userEvent.keyboard("{Enter}");
  await expect.poll(status).toBe("1 章，1 处");
  workspace.server.refuse.add(SEARCH);
  typeSearch(field()!, "Bet");
  workspace.pause();
  await expect.poll(status).toBe("无法搜索稿件。");
  workspace.server.refuse.delete(SEARCH);
  typeSearch(field()!, "Beta");
  expect(workspace.pause()).toBe(1);
  await expect.poll(status).toBe("1 章，1 处");

  expect({ failed, queries: workspace.server.searchQueries })
    .toEqual({ failed: { status: "无法搜索稿件。", tree: true }, queries: ["Beta", "Beta", "Bet", "Beta"] });
});

it("gives a bounded answer as a lower limit with no count of Chapters, and says when nothing matches", async () => {
  const workspace = await openWorkspace((server) => { server.search = MATCHES; server.searchCompleteness = "truncated"; });
  workspace.holdPauses();
  await search(workspace, "星辰");
  const bounded = { status: status(), completeness: outcome()?.dataset.searchCompleteness };
  workspace.server.search = [];
  typeSearch(field()!, "雨夜");
  workspace.pause();
  await expect.poll(status).toBe("没有找到“雨夜”");

  expect(bounded).toEqual({ status: "至少 3 处", completeness: "truncated" });
});

// The letter "a" in each Chapter: A "Base", B "Beta", C "Gamma".
const LETTERS = [searchMatch(CHAPTER, BLOCK, 1, 2), searchMatch(CHAPTER_B, BLOCK, 3, 4),
  searchMatch(CHAPTER_C, BLOCK, 1, 2), searchMatch(CHAPTER_C, BLOCK, 4, 5)];
/** The highlighted match: its Chapter and its start. */
const highlighted = () => {
  const option = document.getElementById(field()?.getAttribute("aria-activedescendant") ?? "");
  return option === null ? null : [option.dataset.chapterId, option.dataset.rangeStart];
};
const place = (workspace: Workspace) => ({ title: workspace.shown().title, text: getSelection()!.toString(),
  start: getSelection()!.anchorOffset, manuscript: workspace.editor().contains(document.activeElement) });

it("moves the highlighted match with Up and Down in the field, opens it with Enter, and keeps it when the groups change"
  + " their order", async () => {
  const workspace = await openWorkspace((server) => { server.search = LETTERS; });
  workspace.holdPauses();
  await search(workspace, "a");
  const input = field()!;
  const steps: unknown[] = [];
  const step = () => steps.push({ focus: document.activeElement === input, active: highlighted(),
    selected: options().findIndex((option) => option.getAttribute("aria-selected") === "true") });
  for (const key of ["{ArrowDown}", "{ArrowDown}", "{ArrowDown}", "{ArrowDown}", "{ArrowDown}", "{ArrowUp}",
    "{ArrowUp}"]) {
    await userEvent.keyboard(key);
    step();
  }
  const fill = getComputedStyle(options()[2]!).backgroundColor;
  const markRadius = getComputedStyle(options()[2]!.querySelector("mark")!).borderTopLeftRadius;
  // The open of a match gives the focus to the manuscript with the match selected.
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => place(workspace)).toEqual({ title: "Chapter C", text: "a", start: 1, manuscript: true });
  const opened = { groups: groups(), active: highlighted() };
  // ⌘⇧F goes back to the field. The highlight stays on the same match, so Down and Enter go on from it.
  await shortcut();
  const back = { focus: document.activeElement === input, active: highlighted() };
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.poll(() => place(workspace)).toEqual({ title: "Chapter C", text: "a", start: 4, manuscript: true });

  expect({ steps, fill, markRadius, opened, back, matches: options().length }).toEqual({
    steps: [{ focus: true, active: [CHAPTER, "1"], selected: 0 }, { focus: true, active: [CHAPTER_B, "3"], selected: 1 },
      { focus: true, active: [CHAPTER_C, "1"], selected: 2 }, { focus: true, active: [CHAPTER_C, "4"], selected: 3 },
      { focus: true, active: [CHAPTER, "1"], selected: 0 }, { focus: true, active: [CHAPTER_C, "4"], selected: 3 },
      { focus: true, active: [CHAPTER_C, "1"], selected: 2 }],
    fill: colour("var(--fill)"), markRadius: "4px",
    opened: { groups: [["Chapter C本章", 2], ["Chapter A", 1], ["Chapter B", 1]], active: [CHAPTER_C, "1"] },
    back: { focus: true, active: [CHAPTER_C, "1"] }, matches: 4 });
});

it.each([
  { chapter: "the open Chapter", match: searchMatch(CHAPTER, BLOCK, 1, 2), title: "Chapter A", text: "a" },
  { chapter: "another Chapter", match: searchMatch(CHAPTER_B, BLOCK, 3, 4), title: "Chapter B", text: "a" },
  { chapter: "a Block whose text changed", match: searchMatch(CHAPTER_B, BLOCK, 0, 1), title: "Chapter B", text: "" },
])("gives the landing mark to the Block of a match in $chapter", async ({ match, title, text }) => {
  const workspace = await openWorkspace((server) => { server.search = [match]; });
  workspace.holdPauses();
  await search(workspace, "a");
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => ({ title: workspace.shown().title, landed: landed(workspace) })).toEqual({ title, landed: 0 });
  expect(getSelection()!.toString()).toBe(text);
});

it.each([
  { act: "types in the composer", typed: "x", go: async () => {
    await userEvent.click(document.querySelector('textarea[name="assistant-message"]')!);
    await userEvent.keyboard("x");
  } },
  { act: "puts the focus in the composer", typed: "", go: async () => {
    document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!.focus();
  } },
  { act: "presses a key in the search field", typed: "", go: async () => { await userEvent.keyboard("{ArrowDown}"); } },
])("opens the Chapter of a clicked match but keeps the focus and the selection when the author $act before it opens",
  async ({ typed, go }) => {
    const workspace = await openWorkspace((server) => { server.search = [searchMatch(CHAPTER_B, BLOCK, 3, 4)]; });
    workspace.holdPauses();
    await search(workspace, "a");
    workspace.server.hold(READ_B);
    await userEvent.click(options()[0]!);
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    await go();
    const focus = document.activeElement;
    workspace.server.release(READ_B);
    await expect.poll(() => ({ title: workspace.ready().title, editable: workspace.ready().editable }))
      .toEqual({ title: "Chapter B", editable: true });
    await frames(10);

    expect({ focus: document.activeElement === focus, manuscript: workspace.editor().contains(document.activeElement),
      selection: getSelection()!.toString(), landed: landed(workspace),
      composer: document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!.value })
      .toEqual({ focus: true, manuscript: false, selection: "", landed: -1, composer: typed });
  });

it.each([
  { move: "the window gives the focus back to the search field", go: () => {
    field()!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  } },
  { move: "the page takes the focus from the search field and gives it back", go: () => {
    field()!.blur();
    field()!.focus();
  } },
])("selects a clicked match at the open of its Chapter when $move before it opens", async ({ go }) => {
  const workspace = await openWorkspace((server) => { server.search = [searchMatch(CHAPTER_B, BLOCK, 3, 4)]; });
  workspace.holdPauses();
  await search(workspace, "a");
  workspace.server.hold(READ_B);
  await userEvent.click(options()[0]!);
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  go();
  workspace.server.release(READ_B);
  await expect.poll(() => ({ title: workspace.ready().title, editable: workspace.ready().editable }))
    .toEqual({ title: "Chapter B", editable: true });
  await frames(10);

  expect({ manuscript: workspace.editor().contains(document.activeElement), selected: getSelection()!.toString().length,
    landed: landed(workspace) }).toEqual({ manuscript: true, selected: 1, landed: 0 });
});

it("moves the menu of a Chapter with its ⋯ at a resize of the window, and closes the menu at the pointer", async () => {
  await openWorkspace();
  const control = document.querySelector<HTMLElement>("[data-chapter-menu]")!;
  const menu = () => document.querySelector<HTMLElement>("[data-tree-item-menu]");
  const gap = () => Math.round(menu()!.getBoundingClientRect().top - control.getBoundingClientRect().bottom);
  await userEvent.click(control, { force: true });
  const opened = gap();
  document.body.style.paddingTop = "40px";
  dispatchEvent(new Event("resize"));
  await frames();
  const resized = { gap: gap(), left: Math.round(menu()!.getBoundingClientRect().left - control.getBoundingClientRect().left) };
  await userEvent.keyboard("{Escape}");
  await userEvent.click(control, { button: "right", force: true });
  const atPointer = menu() !== null;
  document.body.style.paddingTop = "";
  dispatchEvent(new Event("resize"));
  await frames();

  expect({ opened, resized, atPointer, closed: menu() }).toEqual({ opened: 4, resized: { gap: 4, left: 0 }, atPointer: true,
    closed: null });
});

it("closes an open menu of the tree when the matches come, and keeps a field of the tree with its text", async () => {
  const workspace = await openWorkspace((server) => { server.search = MATCHES; });
  workspace.holdPauses();
  typeSearch(await openSearch(workspace.root), "星辰");
  await userEvent.click(document.querySelector("[data-chapter-menu]")!, { force: true });
  const opened = document.querySelector("[data-tree-item-menu]") !== null;
  expect(workspace.pause()).toBe(1);
  await expect.poll(() => outcome()?.dataset.searchQuery).toBe("星辰");
  await expect.poll(() => document.querySelector("[data-tree-item-menu]")).toBeNull();
  await userEvent.click(document.querySelector("[data-search-close]")!);
  // The rename field of a Chapter with text when the next matches come.
  typeSearch(await openSearch(workspace.root), "星辰");
  await userEvent.click(document.querySelector("[data-chapter-menu]")!, { force: true });
  await userEvent.click(document.querySelector("[data-begin-rename-chapter]")!);
  await userEvent.keyboard("半");
  expect(workspace.pause()).toBe(1);
  await expect.poll(() => nav().hidden).toBe(true);
  await frames();
  await userEvent.click(document.querySelector("[data-search-close]")!);

  expect({ opened, shown: visible("form[data-rename-chapter]"),
    value: document.querySelector<HTMLInputElement>('input[name="chapter-title"]')?.value,
    renames: workspace.server.requests.filter((name) => name.startsWith("PATCH")) })
    .toEqual({ opened: true, shown: true, value: "半", renames: [] });
});

it("holds the typing pause of the search in a Project with no Chapter as in a Project with Chapters", async () => {
  const workspace = await openWorkspace((server) => { server.emptyAfterSwitch = true; });
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.root.querySelector("[data-manuscript-editor]")).toBeNull();
  workspace.holdPauses();
  typeSearch(await openSearch(workspace.root), "星辰");
  await frames();
  const waits = outcome();

  expect({ waits, pauses: workspace.pause() }).toEqual({ waits: null, pauses: 1 });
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

it("gives the landing mark to the Block of a match in a read-only workspace, which selects nothing", async () => {
  // The Journal does not open, so the tab opens in read-only local recovery.
  journalFaults.opens = 1;
  const workspace = await openWorkspace((server) => { server.search = [searchMatch(CHAPTER_B, BLOCK, 3, 4)]; },
    { editable: false });
  workspace.holdPauses();
  await search(workspace, "a");
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => ({ title: workspace.shown().title, landed: landed(workspace) }))
    .toEqual({ title: "Chapter B", landed: 0 });
  expect({ text: getSelection()!.toString(), editable: workspace.shown().editable }).toEqual({ text: "", editable: false });
});

it("shows the landing mark one time, in the editor that takes the place of the arrival, while the Chapter opens slowly",
  async () => {
    const workspace = await openWorkspace((server) => {
      server.search = [searchMatch(CHAPTER_B, BLOCK, 3, 4)];
      // The copy has an open suggestion, so the Arriving Chapter accepts no input until its read answers.
      server.lists[CHAPTER_B] = "018f0000-0000-7001-8000-000000232302";
    });
    await workspace.copy(CHAPTER_B);
    // Each start of the mark: the number of the editor view and the class of the start.
    const views: Element[] = [];
    const starts: [number, boolean][] = [];
    const rounds = new WeakMap<Element, string>();
    const watch = new MutationObserver((records) => {
      for (const record of records) {
        const block = record.target as Element;
        const started = [...block.classList].find((name) => /^landing-mark-\d$/.test(name));
        // A Block can get its class in more than one step, so a start is a new round class of the Block.
        if (started === undefined || rounds.get(block) === started) continue;
        rounds.set(block, started);
        const view = block.closest("[data-manuscript-editor]")!;
        if (!views.includes(view)) views.push(view);
        starts.push([views.indexOf(view), workspace.shown().editable]);
      }
    });
    watch.observe(workspace.root, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true });
    // A click in the tree opens Chapter B from its copy, and its read waits.
    workspace.server.hold(READ_B);
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    workspace.holdPauses();
    await search(workspace, "a");
    await userEvent.keyboard("{Enter}");
    // The view of the arrival goes to the place with no mark.
    await expect.poll(() => workspace.shown().title).toBe("Chapter B");
    await frames(10);
    const arriving = { editable: workspace.shown().editable, landed: landed(workspace), starts: starts.length };
    workspace.server.release(READ_B);
    await expect.poll(() => ({ title: workspace.ready().title, editable: workspace.ready().editable }))
      .toEqual({ title: "Chapter B", editable: true });
    await expect.poll(() => starts.length).toBe(1);
    await frames(10);
    watch.disconnect();

    expect({ arriving, starts }).toEqual({ arriving: { editable: false, landed: -1, starts: 0 }, starts: [[0, true]] });
  });

it("keeps the title row mounted during a search: a rename form with an empty title comes back, and ⌘⇧F works"
  + " outside it", async () => {
  await openWorkspace();
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await userEvent.click(document.querySelector("[data-begin-rename-project]")!);
  await userEvent.clear(document.querySelector<HTMLInputElement>('input[name="rename-title"]')!);
  document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!.focus();
  await shortcut();
  const searching = { field: document.activeElement === field(), form: visible("form[data-rename]") };
  await userEvent.keyboard("{Escape}");

  expect({ searching, form: visible("form[data-rename]"),
    title: document.querySelector<HTMLInputElement>('input[name="rename-title"]')?.value }).toEqual({
    searching: { field: true, form: false }, form: true, title: "" });
});

it("keeps the Projects of the Project menu that it read when a search opened and closed", async () => {
  const workspace = await openWorkspace((server) => {
    server.otherProjects = [{ project_scope: { owner_user_id: OWNER, project_id: "018f0000-0000-7001-8000-000000232301" },
      title: "Project B", revision: "1", open: { kind: "empty" }, archived: false }];
  });
  const choices = () => [...document.querySelectorAll("[data-project-choice]")].map((row) => row.textContent);
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await expect.poll(choices).toEqual(["Project A", "Project B"]);
  await userEvent.keyboard("{Escape}");
  await shortcut();
  await userEvent.keyboard("{Escape}");
  // The next list read fails, so the menu shows the list that it read before.
  workspace.server.refuse.add("GET /api/v1/projects");
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await expect.poll(() => workspace.server.refusedLists).toBe(1);

  expect(choices()).toEqual(["Project A", "Project B"]);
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

  expect({ opened, searching, menu: document.querySelector(marker), control: visible(control) })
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

/** Each field of the tree, with the name of its input and the steps that open it. */
const TREE_FIELDS = [
  { place: "the rename field of the Project", name: "rename-title", open: async () => {
    await userEvent.click(document.querySelector("[data-project-menu]")!);
    await userEvent.click(document.querySelector("[data-begin-rename-project]")!);
  } },
  { place: "the rename field of a Chapter", name: "chapter-title", open: async () => {
    await userEvent.click(document.querySelector("[data-chapter-menu]")!, { force: true });
    await userEvent.click(document.querySelector("[data-begin-rename-chapter]")!);
  } },
  { place: "the rename field of a Volume", name: "volume-title", open: async () => {
    await userEvent.click(document.querySelector("[data-create-chapter-menu]")!, { force: true });
    await userEvent.click(document.querySelector("[data-begin-rename-volume]")!);
  } },
  { place: "the field of a new Chapter", name: "chapter-title", open: async () => {
    await userEvent.click(document.querySelector("[data-add-chapter]")!);
    await userEvent.click(document.querySelector('[data-plus-menu] [data-chapter-placement="append"]')!);
  } },
  { place: "the field of a new Volume", name: "volume-title", open: async () => {
    await userEvent.click(document.querySelector("[data-add-chapter]")!);
    await userEvent.click(document.querySelector("[data-create-volume-action]")!);
  } },
];

it.each(TREE_FIELDS)("opens no search at ⌘⇧F in $place, and creates nothing", async ({ open }) => {
  const workspace = await openWorkspace();
  await open();
  await userEvent.keyboard("半");
  const before = focused();
  await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
  await frames();

  expect({ field: field(), focus: focused(), creates: workspace.server.requests.filter((name) => name.startsWith("POST")
    && /\/(chapters|volumes)$/.test(name)) }).toEqual({ field: null, focus: before, creates: [] });
});

it.each(TREE_FIELDS)("gives Esc and Enter of an IME composition to the composition in $place",
  async ({ name, open }) => {
    await openWorkspace();
    await open();
    const input = () => document.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    await userEvent.keyboard("半");
    const typed = input()!.value;
    const keys = (["composing", "229"] as const).flatMap((how) =>
      ["Escape", "Enter"].map((key) => press(input()!, key, how).defaultPrevented));
    await frames();

    expect({ field: input()?.value, keys }).toEqual({ field: typed, keys: [false, true, false, true] });
  });

it("opens no search at ⌘⇧F while a card is open, also when the focus is on the page", async () => {
  await openWorkspace();
  await userEvent.click(document.querySelector(".export-entry")!);
  await expect.poll(() => document.querySelector("dialog:modal")).not.toBeNull();
  const card = document.querySelector<HTMLDialogElement>("dialog:modal")!;
  await shortcut();
  const inCard = field();
  // A press on plain text of the card puts the focus on the card in Chromium.
  await userEvent.click([...card.querySelectorAll<HTMLElement>("p, h2, h3")].find((text) => text.checkVisibility())!);
  const pressed = document.activeElement?.tagName;
  await shortcut();
  const afterPress = field();
  // When the control with the focus goes, the focus is on the page, and the key comes from body.
  card.querySelector<HTMLElement>("button")!.focus();
  (document.activeElement as HTMLElement).blur();
  const page = document.activeElement?.tagName;
  await shortcut();

  expect({ inCard, pressed, afterPress, page, field: field() })
    .toEqual({ inCard: null, pressed: "DIALOG", afterPress: null, page: "BODY", field: null });
});

it("shows each match in at most two lines with at most ten characters before it, each space of the text, a long"
  + " match with no spaces in the width of the tree, and a long Chapter title in one line, in a window of 1000 px",
async () => {
  const TWENTY = "江上的雾一直没有散渡口的人都在等那条船";
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, title: "很长的章节标题".repeat(12) };
    server.search = [searchMatch(CHAPTER_B, BLOCK, 21, 23, { before_text: TWENTY, after_text: TWENTY }),
      searchMatch(CHAPTER_C, BLOCK, 4, 6, { before_text: "江上  雾", after_text: "  船" })];
  });
  await page.viewport(1000, 760);
  workspace.holdPauses();
  await search(workspace, "星辰");
  const row = options()[0]!;
  const box = row.getBoundingClientRect();
  const mark = row.querySelector("mark")!.getBoundingClientRect();
  const heading = document.querySelector<HTMLElement>("[data-search-group] [data-search-chapter]")!;
  const shown = { text: row.querySelector("[data-search-text]")!.textContent, lines: Math.round((box.height - 12) / 20),
    spaces: options()[1]!.querySelector<HTMLElement>("[data-search-text]")!.innerText,
    mark: mark.top >= box.top && mark.bottom <= box.bottom, title: heading.getBoundingClientRect().height,
    cut: heading.scrollWidth > heading.clientWidth };
  const long = "x".repeat(80);
  typeSearch(field()!, long);
  workspace.pause();
  await expect.poll(() => outcome()?.dataset.searchQuery).toBe(long);
  const matches = document.querySelector<HTMLElement>(".tree-search-matches")!;

  expect({ ...shown, wide: matches.scrollWidth > matches.clientWidth,
    inside: options()[0]!.getBoundingClientRect().right <= matches.getBoundingClientRect().right }).toEqual({
    text: `…${TWENTY.slice(-10)}星辰${TWENTY}`, spaces: "江上  雾星辰  船",
    lines: 2, mark: true, title: 20, cut: true, wide: false, inside: true });
});

it("starts each new answer at the top of the list, and keeps 8 px free above the foot with a soft edge only while"
  + " more matches follow", async () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => searchMatch(CHAPTER_B, BLOCK, index, index + 1));
  const workspace = await openWorkspace((server) => { server.search = many(40); });
  workspace.holdPauses();
  await search(workspace, "a");
  const place = () => document.querySelector<HTMLElement>(".tree-search-place")!;
  const list = () => document.querySelector<HTMLElement>(".tree-search-matches")!;
  const edge = () => getComputedStyle(list(), "::after").opacity;
  const free = place().getBoundingClientRect().bottom - list().getBoundingClientRect().bottom;
  await expect.poll(edge).toBe("1");
  list().scrollTop = list().scrollHeight;
  await expect.poll(edge).toBe("0");
  workspace.server.search = many(30);
  typeSearch(field()!, "b");
  workspace.pause();
  await expect.poll(() => outcome()?.dataset.searchQuery).toBe("b");

  await expect.poll(edge).toBe("1");
  expect({ free, scroll: list().scrollTop, common: list().classList.contains("soft-edge") })
    .toEqual({ free: 8, scroll: 0, common: true });
});

// #2653: the list has the matches of its read, and a save after it can move them.
describe("the matches when the author comes back to them", () => {
  const many = (count: number, from = 0) => Array.from({ length: count }, (_, index) =>
    searchMatch(CHAPTER_B, BLOCK, from + index * 2, from + index * 2 + 1));
  const list = () => document.querySelector<HTMLElement>(".tree-search-matches")!;
  const starts = () => options().map((option) => option.dataset.rangeStart);
  const highlighted = () => options().find((option) => option.getAttribute("aria-selected") === "true")?.dataset.rangeStart;
  const editorPanel = () => document.querySelector<HTMLElement>(".editor-panel h2")!;
  /** The search of "a" with 40 matches, scrolled, with the highlight on the match 2, and a save after it. */
  const saved = async () => {
    const workspace = await openWorkspace((server) => {
      Object.assign(server, { search: many(40), acceptEdits: true, sessionBases: true });
    });
    workspace.holdPauses();
    await search(workspace, "a");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    list().scrollTop = 50;
    await userEvent.click(workspace.editor());
    const revision = () => document.querySelector<HTMLElement>("[data-authoritative-revision-id]")!.dataset;
    const before = revision().authoritativeRevisionId;
    await userEvent.keyboard("x");
    await expect.poll(() => revision().authoritativeRevisionId !== before && revision().saveState === "saved").toBe(true);
    workspace.server.search = many(39, 1);
    return workspace;
  };

  it.each([
    ["the pointer over the list", () => userEvent.hover(list())], ["the focus in the field", () => userEvent.click(field()!)],
  ])("reads them again one time at %s after a save, and keeps the highlight and the scroll place", async (_, comes) => {
    const workspace = await saved();
    const away = { queries: workspace.server.searchQueries.length, first: starts()[0] };
    await comes();
    await expect.poll(() => starts().length).toBe(39);
    const back = { first: starts()[0], highlighted: highlighted(), scroll: list().scrollTop };
    await userEvent.hover(editorPanel());
    await comes();
    await frames();
    expect({ away, back, queries: workspace.server.searchQueries }).toEqual({ away: { queries: 1, first: "0" },
      back: { first: "1", highlighted: "1", scroll: 50 }, queries: ["a", "a"] });
  });

  it("keeps the earlier matches when that read fails, and reads them again at the next return", async () => {
    const workspace = await saved();
    workspace.server.refuse.add(SEARCH);
    await userEvent.hover(list());
    await expect.poll(() => workspace.server.searchQueries.length).toBe(2);
    await frames();
    const failed = { matches: starts().length, status: status() };
    workspace.server.refuse.delete(SEARCH);
    await userEvent.hover(editorPanel());
    await userEvent.hover(list());
    await expect.poll(() => starts().length).toBe(39);
    expect(failed).toEqual({ matches: 40, status: "1 章，40 处" });
  });

  it("shows the matches of a text that the author types during that read", async () => {
    const workspace = await saved();
    workspace.server.hold(SEARCH);
    await userEvent.click(field()!);
    await expect.poll(() => workspace.server.isHeld(SEARCH)).toBe(true);
    workspace.server.search = many(3);
    typeSearch(field()!, "b");
    workspace.pause();
    await expect.poll(() => starts().length).toBe(3);
    workspace.server.release(SEARCH);
    await frames();
    expect([starts().length, outcome()?.dataset.searchQuery]).toEqual([3, "b"]);
  });
});

import { beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { CHAPTER, OWNER } from "./scenario.ts";
import { CHAPTER_B, CHAPTER_C, P, VOLUME, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// The top row of the manuscript tree and the menus of the tree (docs/design/ui-standards.md, "Manuscript tree").

useArrivalWorkspace();

beforeAll(async () => {
  await page.viewport(1440, 900);
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

const LATER = ["018f0000-0000-7001-8000-000000264701", "018f0000-0000-7001-8000-000000264702"] as const;
const LIST = "GET /api/v1/projects";
const other = (id: string, title: string, archived = false) => ({
  project_scope: { owner_user_id: OWNER, project_id: `018f0000-0000-7001-8000-00000023220${id}` }, title,
  revision: "1", open: { kind: "empty" as const }, archived });

/** The rows of the open menu: the text, the check, and the address of a link, by group. */
const rows = (marker: string) => [...document.querySelectorAll(`[${marker}] .menu-group`)].map((group) =>
  [...group.querySelectorAll<HTMLElement>("[data-menu-row]")].map((row) => [row.textContent,
    row.getAttribute("href") ?? row.getAttribute("aria-checked") ?? ((row as HTMLButtonElement).disabled ? "off" : "")]));
const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
const focused = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;

it("has one top row of 40 px with the Project title, the search symbol, and the plus symbol, and no word 目录",
  async () => {
    const workspace = await openWorkspace();
    const top = document.querySelector<HTMLElement>(".tree-top")!;
    const parts = [...top.querySelectorAll("[data-project-menu], [data-search-toggle], [data-add-chapter]")];

    expect({ height: top.getBoundingClientRect().height, line: getComputedStyle(top).borderBottomWidth,
      parts: parts.map((part) => part.getAttribute("aria-label") ?? part.textContent),
      title: getComputedStyle(top.querySelector("[data-project-menu]")!).fontWeight,
      words: document.body.innerText.includes("目录"),
      nav: document.querySelector("nav")?.getAttribute("aria-label"), unexpected: workspace.server.unexpected })
      .toEqual({ height: 40, line: "1px", parts: ["Project A", "搜索稿件", "新建"], title: "600", words: false,
        nav: "稿件目录", unexpected: [] });
  });

it("shows the open Project, 全部项目, and 重命名 at the click, and the other Projects that are not archived after"
  + " the list read", async () => {
  const workspace = await openWorkspace((server) => {
    server.otherProjects = [other("1", "Project B"), other("2", "Old Project", true)];
  });
  workspace.server.hold(LIST);
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await expect.poll(() => workspace.server.isHeld(LIST)).toBe(true);
  const clicked = rows("data-project-choices");
  workspace.server.release(LIST);
  await expect.poll(() => rows("data-project-choices")[0]!.length).toBe(2);

  expect({ clicked, read: rows("data-project-choices"), place: box("[data-project-choices]").left
    - box("[data-project-menu]").left,
    hover: document.querySelector("[data-project-choices] [data-menu-row] .menu-label")?.getAttribute("title"),
  }).toEqual({
    clicked: [[["Project A", "true"]], [["全部项目", "/"], ["重命名", ""]]],
    read: [[["Project A", "true"], ["Project B", `/projects/${other("1", "").project_scope.project_id}`]],
      [["全部项目", "/"], ["重命名", ""]]],
    place: 0, hover: "Project A" });
});

it("shows the last list at the next click, and the answer of the new read replaces it", async () => {
  const workspace = await openWorkspace((server) => { server.otherProjects = [other("1", "Project B")]; });
  const titles = () => rows("data-project-choices")[0]!.map(([title]) => title);
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await expect.poll(titles).toEqual(["Project A", "Project B"]);
  await userEvent.keyboard("{Escape}");
  workspace.server.otherProjects = [other("3", "Project C")];
  workspace.server.hold(LIST);
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await expect.poll(() => workspace.server.isHeld(LIST)).toBe(true);
  const clicked = titles();
  workspace.server.release(LIST);

  await expect.poll(titles).toEqual(["Project A", "Project C"]);
  expect(clicked).toEqual(["Project A", "Project B"]);
});

it("closes the Project menu when a failed rename opens the form again, and keeps it closed after the form", async () => {
  const workspace = await openWorkspace();
  workspace.server.hold(`PATCH ${P}`);
  workspace.server.routes.set(`PATCH ${P}`, () => { throw new TypeError("Failed to fetch"); });
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await userEvent.click(document.querySelector("[data-begin-rename-project]")!);
  await userEvent.fill(document.querySelector<HTMLInputElement>("form[data-rename] input")!, "Project Z");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => workspace.server.isHeld(`PATCH ${P}`)).toBe(true);
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  const waiting = document.querySelector("[data-project-choices]") !== null;
  workspace.server.release(`PATCH ${P}`);
  await expect.poll(() => document.querySelector("form[data-rename]")).not.toBeNull();
  const failed = document.querySelector("[data-project-choices]") !== null;
  await userEvent.click(document.querySelector("form[data-rename] input")!);
  await userEvent.keyboard("{Escape}");

  expect({ waiting, failed, after: document.querySelector("[data-project-choices]") !== null,
    title: document.querySelector(".project-heading h1")?.textContent }).toEqual({
    waiting: true, failed: false, after: false, title: "Project A" });
});

it("keeps the rename at an Esc of an IME composition, and gives it up at an Esc after it", async () => {
  await openWorkspace();
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await userEvent.click(document.querySelector("[data-begin-rename-project]")!);
  const input = document.querySelector<HTMLInputElement>("form[data-rename] input")!;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true }));
  await new Promise(requestAnimationFrame);
  const composing = document.querySelector("form[data-rename]") !== null;
  await userEvent.keyboard("{Escape}");

  expect({ composing, after: document.querySelector("form[data-rename]") !== null })
    .toEqual({ composing: true, after: false });
});

it("gives a menu with no other Project when the list read fails", async () => {
  const workspace = await openWorkspace((server) => { server.otherProjects = [other("1", "Project B")]; });
  workspace.server.refuse.add(LIST);
  const reads = () => workspace.server.requests.filter((name) => name === LIST).length;
  const before = reads();
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await expect.poll(reads).toBe(before + 1);
  await expect.poll(() => workspace.server.refusedLists).toBe(1);

  expect(rows("data-project-choices")).toEqual([[["Project A", "true"]], [["全部项目", "/"], ["重命名", ""]]]);
});

it("edits the title in its place from 重命名, with the focus in the field, and Esc gives the title back", async () => {
  await openWorkspace();
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await userEvent.click(document.querySelector("[data-begin-rename-project]")!);
  const editing = { menu: document.querySelector("[data-project-choices]") === null, focus: focused(),
    value: document.querySelector<HTMLInputElement>("form[data-rename] input")?.value };
  await userEvent.keyboard("{Escape}");

  expect({ editing, title: document.querySelector(".project-heading h1")?.textContent }).toEqual({
    editing: { menu: true, focus: "项目标题", value: "Project A" }, title: "Project A" });
});

it("keeps the label 创建章 in full and cuts a long Volume title in its note, with 末尾 shown", async () => {
  await openWorkspace((server) => { server.volumeTitle = "第一卷 长长的卷标题".repeat(8); });
  await userEvent.click(document.querySelector("[data-add-chapter]")!);
  const row = document.querySelector<HTMLElement>("[data-plus-menu] [data-chapter-placement]")!;
  const label = row.querySelector<HTMLElement>(".menu-label")!;
  const note = row.querySelector<HTMLElement>("small")!;
  const cut = note.querySelector<HTMLElement>(".menu-note-cut")!;

  expect({ label: label.scrollWidth <= label.clientWidth, cut: cut.scrollWidth > cut.clientWidth,
    end: note.lastChild?.textContent, inside: note.getBoundingClientRect().right <= row.getBoundingClientRect().right })
    .toEqual({ label: true, cut: true, end: "末尾", inside: true });
});

it.each([
  { open: "the ⋯ button", pointer: false },
  { open: "a right click", pointer: true },
])("opens the menu of the last Chapter at the bottom of the window above its place, from $open", async ({
  pointer }) => {
  await openWorkspace();
  const row = [...document.querySelectorAll<HTMLElement>("li[data-chapter-id]")].at(-1)!;
  const button = row.querySelector<HTMLElement>("[data-chapter-menu]")!;
  await page.viewport(1440, Math.ceil(row.getBoundingClientRect().bottom) + 8);
  try {
    let pointed = 0;
    row.addEventListener("contextmenu", (event) => { pointed = event.clientY; });
    if (pointer) await userEvent.click(row, { button: "right", position: { x: 30, y: 10 } });
    else await userEvent.click(button, { force: true });
    const menu = document.querySelector<HTMLElement>("[data-tree-item-menu]")!;
    const at = pointer ? pointed : button.getBoundingClientRect().top - 4;

    expect({ bottom: Math.round(menu.getBoundingClientRect().bottom - at), height: menu.clientHeight > 100 })
      .toEqual({ bottom: 0, height: true });
  } finally {
    await page.viewport(1440, 900);
  }
});

// #2354: a long Chapter title is on one line with an ellipsis, as the title of a Project.
it("cuts a long Chapter title on one line at a window of 1000 px, shows it in full at hover, and keeps the ⋯ in place",
  async () => {
    const long = "第2章 雨夜里那封只有一行字的旧信".repeat(3);
    await page.viewport(1000, 700);
    try {
      await openWorkspace((server) => { server.texts[CHAPTER_B]!.title = long; });
      const row = (id: string) => document.querySelector<HTMLElement>(`li[data-chapter-id="${id}"]`)!;
      const more = (id: string) => {
        const at = row(id).querySelector("[data-chapter-menu]")!.getBoundingClientRect();
        return [at.left, at.top - row(id).getBoundingClientRect().top];
      };
      const title = row(CHAPTER_B).querySelector<HTMLButtonElement>("button[data-chapter-id]")!;
      const volume = document.querySelector<HTMLElement>("[data-volume-title]")!;
      expect({ height: row(CHAPTER_B).getBoundingClientRect().height, cut: title.scrollWidth > title.clientWidth,
        ellipsis: getComputedStyle(title).textOverflow, hover: title.title, more: more(CHAPTER_B),
        volume: volume.title === volume.textContent && volume.title !== "" })
        .toEqual({ height: 36, cut: true, ellipsis: "ellipsis", hover: long, more: more(CHAPTER), volume: true });
    } finally {
      await page.viewport(1440, 900);
    }
  });

it("opens 创建章 with its place in grey and 创建卷 from the plus symbol, and gives the focus to the new field",
  async () => {
    await openWorkspace();
    const volume = document.querySelector("[data-volume-title]")!.textContent;
    await userEvent.click(document.querySelector("[data-add-chapter]")!);
    const shown = { rows: rows("data-plus-menu"), right: box("[data-plus-menu]").right - box("[data-add-chapter]").right,
      grey: getComputedStyle(document.querySelector("[data-plus-menu] small")!).color
        !== getComputedStyle(document.querySelector("[data-plus-menu] .menu-label")!).color };
    await userEvent.click(document.querySelector("[data-create-volume-action]")!);

    expect({ ...shown, focus: focused() }).toEqual({
      rows: [[[`创建章${volume}末尾`, ""], ["创建卷", ""]]], right: 0, grey: true, focus: "卷标题" });
  });

it.each([
  { open: "the ⋯ button", pointer: false },
  { open: "a right click", pointer: true },
])("opens the menu of a Chapter from $open, 172 px wide, with the row marked and the delete row last", async ({
  pointer }) => {
  await openWorkspace();
  // The second Chapter is not the open Chapter, so only its menu marks it.
  const row = document.querySelectorAll<HTMLElement>("li[data-chapter-id]")[1]!;
  const button = row.querySelector<HTMLElement>("[data-chapter-menu]")!;
  let pointed = { x: 0, y: 0 };
  row.addEventListener("contextmenu", (event) => { pointed = { x: event.clientX, y: event.clientY }; });
  if (pointer) await userEvent.click(row, { button: "right", position: { x: 30, y: 10 } });
  else await userEvent.click(button, { force: true });
  const menu = box("[data-tree-item-menu]");
  const at = pointer ? pointed
    : { x: button.getBoundingClientRect().left, y: button.getBoundingClientRect().bottom + 4 };

  expect({ name: button.getAttribute("aria-label"), rows: rows("data-tree-item-menu"), width: menu.width,
    left: Math.round(menu.left - at.x), top: Math.round(menu.top - at.y),
    marked: getComputedStyle(row).backgroundColor !== getComputedStyle(document.querySelector("nav")!).backgroundColor,
  }).toEqual({
    rows: [[["在上方创建章", ""], ["在下方创建章", ""]], [["重命名", ""], ["移到其他卷", "off"]], [["删除章节", ""]]],
    name: "章菜单", width: 172, left: 0, top: 0, marked: true });
});

it("shows the other Volumes with their counts in the card of 移到其他卷, and at the choice opens the closed Volume and"
  + " gives the focus to the ⋯ of the Chapter in it", async () => {
  await openWorkspace((server) => {
    server.undoEdits = true;
    server.laterVolumes.push({ id: LATER[0], title: "Volume B" }, { id: LATER[1], title: "Volume C" });
    server.volumeOf[CHAPTER_C] = LATER[1];
  });
  const volume = (id: string) => document.querySelector<HTMLElement>(`li[data-volume-id="${id}"]`)!;
  const outline = () => [...document.querySelectorAll<HTMLElement>("li[data-volume-id]")].map((item) =>
    [...item.querySelectorAll("[data-chapter-title]")].filter((title) => title.checkVisibility()).map((title) => withoutNumber(title.textContent)));
  const card = async (chapter: string) => {
    await userEvent.click(document.querySelector(`[data-chapter-menu="${chapter}"]`)!, { force: true });
    await userEvent.click(document.querySelector('[data-chapter-move="volume"]')!);
    return rows("data-menu-card");
  };
  const first = await card(CHAPTER_B);
  const heading = document.querySelector("[data-menu-card] .menu-heading")!.textContent;
  await userEvent.keyboard("{Escape}{Escape}");
  const last = await card(CHAPTER_C);
  await userEvent.keyboard("{Escape}{Escape}");
  await userEvent.click(volume(LATER[1]).querySelector("[aria-expanded]")!);
  const closed = outline();
  await card(CHAPTER_B);
  await userEvent.click(document.querySelector(`[data-move-to-volume="${LATER[1]}"]`)!);
  const more = document.querySelector(`[data-chapter-menu="${CHAPTER_B}"]`);

  expect({ heading, first, last, closed, moved: outline(), focus: document.activeElement === more,
    menus: document.querySelectorAll(".menu").length }).toEqual({ heading: "移到",
    first: [[["Volume B还没有章", ""], ["Volume C1 章", ""]]], last: [[["Volume A2 章", ""], ["Volume B还没有章", ""]]],
    closed: [["Chapter A", "Chapter B"], [], []], moved: [["Chapter A"], [], ["Chapter C", "Chapter B"]], focus: true, menus: 0 });
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  expect([outline(), document.activeElement === more]).toEqual([[["Chapter A"], [], ["Chapter C", "Chapter B"]], true]);
});

it("has 上移 and 下移 for a Volume, which no drag moves, and greys them at the two ends", async () => {
  await openWorkspace((server) => { server.laterVolumes.push({ id: LATER[0], title: "Volume B" }); });
  const moves = async (volume: string) => {
    await userEvent.click(document.querySelector(`[data-create-chapter-menu="${volume}"]`)!, { force: true });
    const shown = rows("data-tree-item-menu")[1];
    await userEvent.keyboard("{Escape}");
    return shown;
  };

  expect([await moves(VOLUME), await moves(LATER[0])]).toEqual([
    [["重命名", ""], ["上移", "off"], ["下移", ""]],
    [["重命名", ""], ["上移", ""], ["下移", "off"]]]);
});

import { beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { OWNER } from "./scenario.ts";
import { openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";

// The top row of the manuscript tree and the menus of the tree (docs/design/ui-standards.md, "Manuscript tree").

useArrivalWorkspace();

beforeAll(async () => {
  await page.viewport(1440, 900);
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

const LIST = "GET /api/v1/projects";
const other = (id: string, title: string, archived = false) => ({
  project_scope: { owner_user_id: OWNER, project_id: `018f0000-0000-7001-8000-00000023220${id}` }, title,
  revision: "1", open: { kind: "empty" as const }, ...(archived ? { archived } : {}) });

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
    - box("[data-project-menu]").left }).toEqual({
    clicked: [[["Project A", "true"]], [["全部项目", "/"], ["重命名", ""]]],
    read: [[["Project A", "true"], ["Project B", `/projects/${other("1", "").project_scope.project_id}`]],
      [["全部项目", "/"], ["重命名", ""]]],
    place: 0 });
});

it("gives a menu with no other Project when the list read fails", async () => {
  const workspace = await openWorkspace((server) => { server.otherProjects = [other("1", "Project B")]; });
  workspace.server.refuse.add(LIST);
  const reads = () => workspace.server.requests.filter((name) => name === LIST).length;
  const before = reads();
  await userEvent.click(document.querySelector("[data-project-menu]")!);
  await expect.poll(reads).toBe(before + 1);
  await new Promise((resolve) => { setTimeout(resolve, 100); });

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

  expect({ rows: rows("data-tree-item-menu"), width: menu.width, left: Math.round(menu.left - at.x),
    top: Math.round(menu.top - at.y),
    marked: getComputedStyle(row).backgroundColor !== getComputedStyle(document.querySelector("nav")!).backgroundColor,
  }).toEqual({
    rows: [[["在上方创建章", ""], ["在下方创建章", ""]], [["重命名", ""], ["上移", ""], ["下移", ""]], [["删除章节", ""]]],
    width: 172, left: 0, top: 0, marked: true });
});

it("greys 上移 of the first Chapter and 下移 of the last Chapter", async () => {
  await openWorkspace();
  const chapters = document.querySelectorAll<HTMLElement>("li[data-chapter-id]");
  const moves = async (row: HTMLElement) => {
    await userEvent.click(row.querySelector("[data-chapter-menu]")!, { force: true });
    const shown = rows("data-tree-item-menu")[1];
    await userEvent.keyboard("{Escape}");
    return shown;
  };

  expect([await moves(chapters[0]!), await moves(chapters[chapters.length - 1]!)]).toEqual([
    [["重命名", ""], ["上移", "off"], ["下移", ""]], [["重命名", ""], ["上移", ""], ["下移", "off"]]]);
});

it("shows the present search below the top row from the search symbol, and hides it again", async () => {
  await openWorkspace();
  const field = () => document.querySelector('input[name="manuscript-search-query"]') !== null;
  const steps = [field()];
  await userEvent.click(document.querySelector("[data-search-toggle]")!);
  steps.push(field());
  await userEvent.click(document.querySelector("[data-search-toggle]")!);
  steps.push(field());

  expect(steps).toEqual([false, true, false]);
});

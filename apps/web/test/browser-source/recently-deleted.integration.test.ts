import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, SWITCH, VOLUME, openWorkspace, restoreOf } from "./chapter-arrival-harness.ts";
import { click, element, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { editsProject } from "../../src/project-edit-lock.ts";
import { CHAPTER, PROJECT } from "./scenario.ts";
import { rename } from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// The way back for a deleted Chapter: the row with 撤销 after a delete, and 最近删除 at the end of the contents.
useDecisionPage();

const VOLUME_B = "018f0000-0000-7001-8000-000000264711";
const NAMES = ["Chapter A", "Chapter B", "Chapter C"];
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
/** The titles of the Chapters, with the Volume before each Chapter that is not in the first one. */
const titles = () => all("[data-chapter-title]").map((item) => {
  const volume = item.closest<HTMLElement>("li[data-volume-id]")!;
  return volume.dataset.volumeId === VOLUME ? withoutNumber(item.textContent)
    : `${volume.querySelector("[data-volume-title]")!.textContent}: ${withoutNumber(item.textContent)}`;
});
const volumes = () => all("[data-volume-title]").map((item) => item.textContent);
/** The row below the tree. */
const row = () => element("[data-last-delete]")?.textContent;
const expander = () => element("[data-recently-deleted-expand]")?.textContent;
const listed = () => all("[data-deleted-chapter]").map((item) => [item.querySelector("span")!.textContent, item.querySelector("small")!.textContent]);
const sentence = () => element('.editor-panel [role="alert"], .tree-panel [role="alert"]')?.textContent;
const seen = () => ({ titles: titles(), row: row(), list: expander() });
const quiet = async () => {
  await expect.poll(() => element("[aria-busy]")).toBeNull();
  await frames(3);
};
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
const deletes = async (chapter: string) => {
  await click(`[data-chapter-menu="${chapter}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
};
const expand = () => click("[data-recently-deleted-expand]");
const restore = (chapter: string) => click(`[data-restore-chapter="${chapter}"]`);
const restores = ({ server }: Workspace) => server.requests.filter((name) => name.endsWith("/restorations"));
const page = (prepare: (server: Workspace["server"]) => void = () => {}) => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true });
  prepare(server);
});
/** A Project with the one Chapter C. */
const onlyC = (server: Workspace["server"]) => {
  for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
  server.moveTo(CHAPTER_C);
};
const withVolumeB = (server: Workspace["server"]) => {
  server.laterVolumes.push({ id: VOLUME_B, title: "Volume B" });
  server.volumeOf[CHAPTER_C] = VOLUME_B;
};
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

it("shows the row at the click of a delete, and 撤销 gives the Chapter back at its place", async () => {
  const workspace = await page();
  expect(seen()).toEqual({ titles: NAMES, row: undefined, list: undefined });
  const remove = `DELETE ${P}/chapters/${CHAPTER_B}`;
  workspace.server.hold(remove);
  await deletes(CHAPTER_B);
  await expect.poll(seen).toEqual({ titles: ["Chapter A", "Chapter C"], row: "已删除“第2章 Chapter B”。撤销", list: "最近删除 · 1" });
  await expect.poll(() => element("[data-last-delete-status]")!.textContent).toBe("已删除“第2章 Chapter B”。");
  // The list is closed at first. Until the answer it has no count.
  expect(listed()).toEqual([]);
  await expand();
  expect(listed()).toEqual([["Chapter B", "刚刚"]]);
  workspace.server.release(remove);
  await expect.poll(listed).toEqual([["Chapter B", "4 字 · 刚刚"]]);

  // Text is no command of the tree.
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.saveState).toBe("saved");
  expect(row()).toBe("已删除“第2章 Chapter B”。撤销");
  workspace.server.hold(restoreOf(CHAPTER_B));
  await click("[data-undo-delete]");
  await expect.poll(seen).toEqual({ titles: NAMES, row: undefined, list: undefined });
  workspace.server.release(restoreOf(CHAPTER_B));
  await quiet();
  expect([seen(), restores(workspace), workspace.shown().title, sentence()])
    .toEqual([{ titles: NAMES, row: undefined, list: undefined }, [restoreOf(CHAPTER_B)], "Chapter A", undefined]);
});

const NEXT_ACTS: Record<string, readonly [(workspace: Workspace) => Promise<unknown>, string | undefined]> = {
  "a rename": [() => rename(), undefined],
  "a new Chapter": [async () => {
    await click("[data-add-chapter]");
    await click('[data-chapter-placement="append"]');
    await userEvent.keyboard("New{Enter}");
  }, undefined],
  "the open of another Chapter": [(workspace) => userEvent.click(workspace.button(CHAPTER_B)), undefined],
  "the open Chapter": [(workspace) => userEvent.click(workspace.button(CHAPTER)), "已删除“第3章 Chapter C”。撤销"],
  "a reload": [(workspace) => workspace.reload(), undefined],
  "a second delete": [() => deletes(CHAPTER_B), "已删除“第2章 Chapter B”。撤销"],
};
it.each(Object.keys(NEXT_ACTS))("shows or ends the row at %s", async (name) => {
  const [does, expected] = NEXT_ACTS[name]!;
  const workspace = await page();
  await deletes(CHAPTER_C);
  await expect.poll(row).toBe("已删除“第3章 Chapter C”。撤销");
  await quiet();
  await does(workspace);
  await expect.poll(row).toBe(expected);
  await quiet();
  expect([row(), expander()]).toEqual([expected, name === "a second delete" ? "最近删除 · 2" : "最近删除 · 1"]);
});

it("lists the deleted Chapters after a reload, the latest delete first, and restores the first one", async () => {
  const workspace = await page((server) => {
    server.deletedAt = { [CHAPTER_B]: minutesAgo(12), [CHAPTER_C]: minutesAgo(2) };
  });
  await deletes(CHAPTER_B);
  await deletes(CHAPTER_C);
  await quiet();
  await workspace.reload();
  await expect.poll(expander).toBe("最近删除 · 2");
  await expand();
  expect(listed()).toEqual([["Chapter C", "5 字 · 2 分钟前"], ["Chapter B", "4 字 · 12 分钟前"]]);

  workspace.server.hold(restoreOf(CHAPTER_B));
  await restore(CHAPTER_B);
  await expect.poll(titles).toEqual(["Chapter A", "Chapter B"]);
  expect(listed()).toEqual([["Chapter C", "5 字 · 2 分钟前"]]);
  workspace.server.release(restoreOf(CHAPTER_B));
  await quiet();
  await restore(CHAPTER_C);
  await expect.poll(seen).toEqual({ titles: NAMES, row: undefined, list: undefined });
  await quiet();
  expect([seen(), workspace.shown().title]).toEqual([{ titles: NAMES, row: undefined, list: undefined }, "Chapter A"]);
  // The text comes back with it.
  await userEvent.click(workspace.button(CHAPTER_C));
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter C", body: "Gamma", editable: true });
});

it.each(["after its answer", "before its answer"])("takes a restore back at ⌘Z %s", async (time) => {
  const workspace = await page((server) => { server.deletedAt = { [CHAPTER_B]: minutesAgo(12), [CHAPTER_C]: minutesAgo(2) }; });
  await deletes(CHAPTER_B);
  await deletes(CHAPTER_C);
  await quiet();
  await expand();
  const before = listed();
  if (time === "before its answer") workspace.server.hold(restoreOf(CHAPTER_B));
  await restore(CHAPTER_B);
  await expect.poll(titles).toEqual(["Chapter A", "Chapter B"]);
  if (time === "after its answer") await quiet();
  await undo();
  await expect.poll(() => [titles(), listed()]).toEqual([["Chapter A"], before]);
  workspace.server.release(restoreOf(CHAPTER_B));
  await quiet();
  expect([titles(), listed(), sentence()]).toEqual([["Chapter A"], before, undefined]);
  // The next one takes the delete of C back.
  await undo();
  await expect.poll(titles).toEqual(["Chapter A", "Chapter C"]);
  await quiet();
  expect(listed()).toEqual([before[1]]);
});

it("lets ⇧⌘Z take away a ⌘Z of a restore that did not go out", async () => {
  const workspace = await page();
  await deletes(CHAPTER_B);
  await quiet();
  workspace.server.hold(restoreOf(CHAPTER_B));
  await click("[data-undo-delete]");
  await undo();
  await expect.poll(titles).toEqual(["Chapter A", "Chapter C"]);
  await userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
  await expect.poll(titles).toEqual(NAMES);
  workspace.server.release(restoreOf(CHAPTER_B));
  await quiet();
  expect([titles(), expander()]).toEqual([NAMES, undefined]);
});

it("takes an earlier letter back after a delete and its restore", async () => {
  const workspace = await page();
  await workspace.typeAtEnd("!");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Base!", "saved"]);
  await deletes(CHAPTER_C);
  await quiet();
  await click("[data-undo-delete]");
  await quiet();
  for (const expected of [["Chapter A", "Chapter B"], NAMES]) {
    await undo();
    await expect.poll(titles).toEqual(expected);
    await quiet();
  }
  await undo();
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), titles()]).toEqual(["Base", "saved", NAMES]);
});

it("keeps the next Chapter open after the restore of the open one, and opens the restored one at a click", async () => {
  const workspace = await page();
  await workspace.typeAtEnd("!");
  await deletes(CHAPTER);
  await expect.poll(() => [row(), titles()]).toEqual(["已删除“第1章 Chapter A”。撤销", ["Chapter B", "Chapter C"]]);
  await quiet();
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter B", editable: true });
  // The open of the next Chapter is not the author's, so the row stays.
  expect(row()).toBe("已删除“第1章 Chapter A”。撤销");
  workspace.server.hold(restoreOf(CHAPTER));
  await click("[data-undo-delete]");
  await expect.poll(titles).toEqual(NAMES);
  // A click before the answer waits for it.
  await userEvent.click(workspace.button(CHAPTER));
  await frames(5);
  workspace.server.release(restoreOf(CHAPTER));
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter A", body: "Base!", editable: true });
  await quiet();
  expect(sentence()).toBeUndefined();
});

it.each(["撤销", "a reload and 恢复"])("opens the only Chapter again with %s", async (way) => {
  const workspace = await page(onlyC);
  await deletes(CHAPTER_C);
  await expect.poll(() => element(".no-chapter-line")).not.toBeNull();
  await quiet();
  expect(seen()).toEqual({ titles: [], row: "已删除“第1章 Chapter C”。撤销", list: "最近删除 · 1" });
  if (way === "撤销") await click("[data-undo-delete]");
  else {
    await workspace.reload();
    await expect.poll(seen).toEqual({ titles: [], row: undefined, list: "最近删除 · 1" });
    await expand();
    await restore(CHAPTER_C);
  }
  await expect.poll(titles).toEqual(["Chapter C"]);
  await expect.poll(() => element("[data-manuscript-editor]")).not.toBeNull();
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter C", body: "Gamma", editable: true });
  await quiet();
  expect([seen(), sentence()]).toEqual([{ titles: ["Chapter C"], row: undefined, list: undefined }, undefined]);
  // ⌘Z goes back to the Project with no Chapter.
  await undo();
  await expect.poll(() => element(".no-chapter-line")).not.toBeNull();
  await quiet();
  expect(seen()).toEqual({ titles: [], row: undefined, list: "最近删除 · 1" });
});

it("gives an empty Volume back, and a Volume with its Chapter", async () => {
  const workspace = await page(withVolumeB);
  const removeVolume = async () => {
    await click(`[data-create-chapter-menu="${VOLUME_B}"]`);
    await click('[data-menu-row="delete"]');
    await click("[data-confirm-delete-volume]");
  };
  await deletes(CHAPTER_C);
  await removeVolume();
  await expect.poll(() => [volumes(), row(), expander()]).toEqual([["Volume A"], "已删除“Volume B”。撤销", "最近删除 · 1"]);
  await quiet();
  await click("[data-undo-delete]");
  await expect.poll(() => [volumes(), row(), expander()]).toEqual([["Volume A", "Volume B"], undefined, "最近删除 · 1"]);
  expect(document.activeElement).toBe(element(`[data-volume-expand="${VOLUME_B}"]`));
  await quiet();
  expect([volumes(), titles()]).toEqual([["Volume A", "Volume B"], ["Chapter A", "Chapter B"]]);

  await removeVolume();
  await quiet();
  await expand();
  await restore(CHAPTER_C);
  await expect.poll(titles).toEqual(["Chapter A", "Chapter B", "Volume B: Chapter C"]);
  await quiet();
  expect([titles(), expander()]).toEqual([["Chapter A", "Chapter B", "Volume B: Chapter C"], undefined]);
  await undo();
  await expect.poll(() => [volumes(), expander()]).toEqual([["Volume A"], "最近删除 · 1"]);
  await quiet();
  expect([volumes(), restores(workspace).length, sentence()]).toEqual([["Volume A"], 2, undefined]);
});

it("has a deleted Chapter by its name with no number, and one with no name as 未命名章节", async () => {
  await page((server) => {
    server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, title: "第九章 渡口" };
    server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, title: "第3章" };
  });
  await deletes(CHAPTER_B);
  await deletes(CHAPTER_C);
  await quiet();
  expect(row()).toBe("已删除“第2章”。撤销");
  await expand();
  expect(listed().map(([title]) => title)).toEqual(["未命名章节", "渡口"]);
});

it("restores one Chapter at a double click", async () => {
  const workspace = await page();
  await deletes(CHAPTER_B);
  await deletes(CHAPTER_C);
  await quiet();
  await expand();
  await userEvent.dblClick(element(`[data-restore-chapter="${CHAPTER_C}"]`)!);
  await quiet();
  expect([titles(), restores(workspace)]).toEqual([["Chapter A", "Chapter C"], [restoreOf(CHAPTER_C)]]);
});

it.each(["the restore of another tab", "another change of the tree", "a refusal"])("ends a restore after %s", async (before) => {
  const workspace = await page();
  await deletes(CHAPTER_C);
  await quiet();
  await expand();
  if (before === "a refusal") workspace.server.refuse.add(restoreOf(CHAPTER_C));
  else if (before === "another change of the tree") workspace.server.treeElsewhere();
  else workspace.server.undoElsewhere();
  workspace.server.hold(restoreOf(CHAPTER_C));
  await restore(CHAPTER_C);
  await expect.poll(titles).toEqual(NAMES);
  workspace.server.release(restoreOf(CHAPTER_C));
  const isBack = before === "the restore of another tab";
  await expect.poll(() => [titles(), expander(), sentence()]).toEqual(isBack ? [NAMES, undefined, undefined]
    : [["Chapter A", "Chapter B"], "最近删除 · 1", "无法恢复章节。"]);
  if (before !== "another change of the tree") return;
  // The page read the tree of now, so the next press applies. The sentence ends at that press.
  await quiet();
  workspace.server.hold(restoreOf(CHAPTER_C));
  await restore(CHAPTER_C);
  await expect.poll(() => [titles(), sentence()]).toEqual([NAMES, undefined]);
  workspace.server.release(restoreOf(CHAPTER_C));
  await quiet();
  expect([titles(), sentence()]).toEqual([NAMES, undefined]);
});

it.each(["after", "during"])("opens another Chapter at a click during a restore, and the restored one at a click %s that open", async (time) => {
  const workspace = await page();
  await deletes(CHAPTER_C);
  await quiet();
  workspace.server.hold(restoreOf(CHAPTER_C));
  await click("[data-undo-delete]");
  await expect.poll(() => workspace.server.isHeld(restoreOf(CHAPTER_C))).toBe(true);
  if (time === "during") workspace.server.hold(SWITCH);
  await userEvent.click(workspace.button(CHAPTER_B));
  if (time === "during") {
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    // The switch in progress goes to no Chapter that the Server does not have.
    await userEvent.click(workspace.button(CHAPTER_C));
    workspace.server.release(SWITCH);
  }
  await expect.poll(workspace.ready).toMatchObject({ title: "Chapter B", body: "Beta", editable: true });
  if (time === "after") await userEvent.click(workspace.button(CHAPTER_C));
  await frames(5);
  expect([workspace.shown().title, workspace.server.isHeld(restoreOf(CHAPTER_C)), sentence()]).toEqual(["Chapter B", true, undefined]);
  workspace.server.release(restoreOf(CHAPTER_C));
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter C", body: "Gamma", editable: true });
  await quiet();
  expect([titles(), sentence()]).toEqual([NAMES, undefined]);
});

it("opens a new Chapter that came back only after the answer of its restore", async () => {
  const workspace = await page();
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  workspace.server.hold(create);
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("New{Enter}");
  await expect.poll(titles).toEqual([...NAMES, "New"]);
  const id = all("[data-chapter-title]").at(-1)!.dataset.chapterId!;
  await deletes(id);
  workspace.server.hold(restoreOf(id));
  await click("[data-undo-delete]");
  // The page made the Chapter, so it shows it at the click.
  await userEvent.click(workspace.button(id));
  await expect.poll(() => workspace.shown().title).toBe("New");
  const before = workspace.server.requests.filter((name) => name === SWITCH).length;
  workspace.server.release(create);
  await expect.poll(() => workspace.server.isHeld(restoreOf(id))).toBe(true);
  await frames(5);
  expect(workspace.server.requests.filter((name) => name === SWITCH).length).toBe(before);
  workspace.server.release(restoreOf(id));
  await expect.poll(workspace.ready).toMatchObject({ title: "New", editable: true });
  await quiet();
  expect([titles(), sentence()]).toEqual([[...NAMES, "New"], undefined]);
});

it("reads the later text of another tab during a restore", async () => {
  const workspace = await page((server) => { server.sessionBases = true; });
  await deletes(CHAPTER_C);
  await quiet();
  workspace.server.editElsewhere(CHAPTER);
  workspace.server.hold(restoreOf(CHAPTER_C));
  await workspace.typeAtEnd("!");
  // The save of the letter goes before the restore, and it finds the later text.
  await click("[data-undo-delete]");
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter A", body: "Base~!", editable: true });
  expect(workspace.server.isHeld(restoreOf(CHAPTER_C))).toBe(true);
  workspace.server.release(restoreOf(CHAPTER_C));
  await quiet();
  expect([titles(), sentence()]).toEqual([NAMES, undefined]);
});

it.each(["撤销", "恢复"])("gives the focus to the row of the Chapter that %s gives back", async (name) => {
  const workspace = await page();
  await deletes(CHAPTER_B);
  await deletes(CHAPTER_C);
  await quiet();
  const list = element(".tree-list")!;
  if (name === "恢复") {
    await expand();
    list.style.maxHeight = "60px";
    list.scrollTop = list.scrollHeight;
    await restore(CHAPTER_B);
  } else await click("[data-undo-delete]");
  const back = workspace.button(name === "恢复" ? CHAPTER_B : CHAPTER_C);
  expect(document.activeElement).toBe(back);
  // The next 恢复 stays in view.
  if (name === "恢复") expect(back.getBoundingClientRect().bottom).toBeLessThan(list.getBoundingClientRect().top);
  await quiet();
  expect([document.activeElement, workspace.shown().title]).toEqual([back, "Chapter A"]);
});

it("keeps the text of a late save in 本地恢复内容 after the Chapter came back", async () => {
  const workspace = await page((server) => { server.sessionBases = true; });
  workspace.server.hold(AUTHOR_EDITS);
  await workspace.typeAtEnd("!");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  // Another tab deletes the Chapter while the save is on its way.
  workspace.server.deleteAsAction(CHAPTER);
  workspace.server.release(AUTHOR_EDITS);
  const kept = () => all("[data-local-recovery-text]").map((item) => item.textContent);
  await expect.poll(kept).toEqual(["Base!"]);
  await expect.poll(expander).toBe("最近删除 · 1");
  await quiet();
  await expand();
  await restore(CHAPTER);
  await expect.poll(titles).toEqual(NAMES);
  await quiet();
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter A", body: "Base", editable: true });
  expect(kept()).toEqual(["Base!"]);
});

it("shows the list with no 恢复 and no row in a tab that does not edit", async () => {
  const closeOtherTab = await editInOtherTab(PROJECT);
  await openWorkspace((server) => {
    Object.assign(server, { undoEdits: true, deleteChapter: true });
    server.deletedAt = { [CHAPTER_B]: minutesAgo(2) };
    server.deleteAsAction(CHAPTER_B);
  }, { editable: false });
  await expect.poll(expander).toBe("最近删除 · 1");
  await expand();
  expect([listed(), element("[data-restore-chapter]"), row()]).toEqual([[["Chapter B", "4 字 · 2 分钟前"]], null, undefined]);
  closeOtherTab();
  window.dispatchEvent(new Event("focus"));
  await expect.poll(() => editsProject(PROJECT)).toBe(true);
});

it("cuts a long title, and the two controls keep their place", async () => {
  const title = "很长的章节标题".repeat(20);
  await page((server) => { server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, title }; });
  await deletes(CHAPTER_C);
  await quiet();
  await expand();
  const panel = element(".tree-panel")!.getBoundingClientRect();
  for (const [text, control, full] of [["[data-last-delete] > span > span", "[data-undo-delete]", `第3章 ${title}`],
    ["[data-deleted-chapter] > span", "[data-restore-chapter]", title]] as const) {
    const [cut, button] = [element(text)!, element(control)!];
    const box = button.getBoundingClientRect();
    expect([cut.title, cut.scrollWidth > cut.clientWidth, getComputedStyle(cut).textOverflow]).toEqual([full, true, "ellipsis"]);
    expect([box.height, box.right < panel.right, cut.getBoundingClientRect().right <= box.left]).toEqual([28, true, true]);
  }
});

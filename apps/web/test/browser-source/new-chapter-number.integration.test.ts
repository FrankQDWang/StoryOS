import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, openWorkspace, P, useArrivalWorkspace, VOLUME } from "./chapter-arrival-harness.ts";
import { click, element } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";

// docs/design/ui-standards.md, "Manuscript tree": the number of a Chapter is its place in the book (#2767).
useArrivalWorkspace();

const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
const LATER = "018f0000-0000-7001-8000-000000275301";
const start = (titles = ["第1章", "第2章 雨夜来客", "第3章 三月来信"]) => openWorkspace((server) => {
  Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true, sessionBases: true });
  [CHAPTER, CHAPTER_B, CHAPTER_C].forEach((id, index) => { server.texts[id] = { ...server.texts[id]!, title: titles[index]! }; });
  server.laterVolumes.push({ id: LATER, title: "Volume B" });
});
const field = () => element<HTMLInputElement>("form[data-create-chapter] input");
const shown = () => [field()?.previousElementSibling?.textContent, field()?.value, document.activeElement === field()];
const rows = () => [...document.querySelectorAll("[data-chapter-title]")].map((row) => row.textContent);
const opens = async (menu: string, placement = "append") => {
  await click(menu);
  await click(`[data-chapter-placement="${placement}"]`);
  await expect.poll(field).not.toBeNull();
};
const atEnd = () => opens(`[data-create-chapter-menu="${VOLUME}"]`);

it.each<[string, string, string, string]>([
  ["at the end of its Volume", `[data-create-chapter-menu="${VOLUME}"]`, "append", "第4章"],
  ["below the last Chapter", `[data-chapter-menu="${CHAPTER_C}"]`, "after", "第4章"],
  ["in an empty Volume after it", `[data-create-chapter-menu="${LATER}"]`, "append", "第4章"],
  ["before a Chapter", `[data-chapter-menu="${CHAPTER_B}"]`, "before", "第2章"],
  ["before the first Chapter", `[data-chapter-menu="${CHAPTER}"]`, "before", "第1章"],
])("has the number of a new Chapter %s before its empty field", async (_name, menu, placement, number) => {
  await start();
  await opens(menu, placement);
  expect([shown(), field()!.placeholder]).toEqual([[number, "", true], "章节名"]);
});

it("makes one Chapter with its name, and the next field goes on from it while its create waits", async () => {
  const page = await start();
  page.server.hold(CREATE);
  await atEnd();
  await userEvent.keyboard("鹤鸣观{Enter}");
  await expect.poll(() => page.server.isHeld(CREATE)).toBe(true);
  await atEnd();
  expect(shown()).toEqual(["第5章", "", true]);
  await userEvent.keyboard("{Enter}");
  page.server.release(CREATE);
  await expect.poll(() => page.server.created.map((id) => page.server.texts[id]!.title)).toEqual(["鹤鸣观", "第5章"]);
  expect([rows().slice(3), element(".editor-panel h2")!.textContent]).toEqual([["第4章 鹤鸣观", "第5章"], "第5章 章节名"]);
});

it("counts the Chapters over a 楔子 and a 番外, and shows no typed number", async () => {
  await start(["楔子", "第九章 雨夜来客", "番外一 旧事"]);
  await atEnd();
  expect([rows(), shown()]).toEqual([["楔子", "第1章 雨夜来客", "番外一 旧事"], ["第2章", "", true]]);
});

it("gives each later Chapter its new number at the press of a new one, a delete, a move, and each ⌘Z", async () => {
  const page = await start();
  const heading = () => element(".editor-panel h2")!.textContent;
  await userEvent.click(element(`[data-chapter-title][data-chapter-id="${CHAPTER_C}"]`)!);
  await page.opened("三月来信");
  const tree = () => [rows(), heading()];
  const BEFORE = [["第1章", "第2章 雨夜来客", "第3章 三月来信"], "第3章 三月来信"];
  const undo = async () => {
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(tree()).toEqual(BEFORE);
  };
  expect(tree()).toEqual(BEFORE);
  page.server.hold(`PATCH ${P}/chapters/${CHAPTER_B}`);
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="volume"]');
  await click(`[data-move-to-volume="${LATER}"]`);
  expect(tree()).toEqual([["第1章", "第2章 三月来信", "第3章 雨夜来客"], "第2章 三月来信"]);
  await userEvent.click(page.editor());
  await undo();
  page.server.releaseAll();
  await expect.poll(() => element("nav[aria-busy]")).toBeNull();
  page.server.hold(`DELETE ${P}/chapters/${CHAPTER_B}`);
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  expect([...tree(), element("[data-last-delete]")?.textContent])
    .toEqual([["第1章", "第2章 三月来信"], "第2章 三月来信", "已删除“第2章 雨夜来客”。撤销"]);
  await userEvent.click(page.editor());
  await undo();
  page.server.releaseAll();
});

const newVolume = async () => {
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await expect.poll(() => element("form[data-create-volume] input")).not.toBeNull();
};

it.each<[string, () => Promise<void>, string]>([
  ["with no text", atEnd, ""],
  ["with a space", atEnd, " "],
  ["of a new Volume", newVolume, ""],
])("closes a field %s at a blur and at Esc, and makes nothing", async (_name, opensField, keys) => {
  const page = await start();
  const forms = () => document.querySelectorAll("form:is([data-create-chapter], [data-create-volume])").length;
  for (const leaves of [() => userEvent.click(page.editor()), () => userEvent.keyboard("{Tab}"), () => userEvent.keyboard("{Escape}")]) {
    await opensField();
    if (keys !== "") await userEvent.keyboard(keys);
    // The window loses the focus, and the field stays the active element.
    document.activeElement!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await frames(3);
    expect(forms()).toBe(1);
    await leaves();
    await expect.poll(forms).toBe(0);
  }
  expect([rows().length, page.server.requests.filter((name) => name.startsWith("POST") && /volumes|chapters$/u.test(name))]).toEqual([3, []]);
});

it("opens the Chapter below an unused field at one click on its row", async () => {
  await start();
  await opens(`[data-chapter-menu="${CHAPTER}"]`, "before");
  await userEvent.click(element(`[data-chapter-title][data-chapter-id="${CHAPTER_B}"]`)!);
  await expect.poll(() => [element(".editor-panel h2")!.textContent, field()]).toEqual(["第2章 雨夜来客", null]);
});

it.each([["楔子", "楔子", "楔子"], ["第九章 鹤鸣观", "第九章 鹤鸣观", "第4章 鹤鸣观"]])(
  "makes a Chapter with the typed name %s at a blur", async (typed, stored, row) => {
    const page = await start();
    await atEnd();
    await userEvent.keyboard(typed);
    await userEvent.click(page.editor());
    expect(rows().at(-1)).toBe(row);
    await expect.poll(() => page.server.created.map((id) => page.server.texts[id]!.title)).toEqual([stored]);
  });

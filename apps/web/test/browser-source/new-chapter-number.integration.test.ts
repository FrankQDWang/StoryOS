import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, openWorkspace, P, useArrivalWorkspace, VOLUME } from "./chapter-arrival-harness.ts";
import { click, element } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";

// docs/design/ui-standards.md, "Manuscript tree": the field of a new Chapter starts with the next number (#2753).
useArrivalWorkspace();

const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
const LATER = "018f0000-0000-7001-8000-000000275301";
const start = (titles = ["第1章", "第2章 雨夜来客", "第3章 三月来信"]) => openWorkspace((server) => {
  Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true, sessionBases: true });
  [CHAPTER, CHAPTER_B, CHAPTER_C].forEach((id, index) => { server.texts[id] = { ...server.texts[id]!, title: titles[index]! }; });
  server.laterVolumes.push({ id: LATER, title: "Volume B" });
});
const field = () => element<HTMLInputElement>("form[data-create-chapter] input");
const shown = () => [field()?.value, field()?.selectionStart, field()?.selectionEnd, document.activeElement === field()];
const rows = () => [...document.querySelectorAll("[data-chapter-title]")].map((row) => row.textContent);
const opens = async (menu: string, placement = "append") => {
  await click(menu);
  await click(`[data-chapter-placement="${placement}"]`);
  await expect.poll(field).not.toBeNull();
};
const atEnd = () => opens(`[data-create-chapter-menu="${VOLUME}"]`);
const FOURTH = ["第4章 ", 4, 4, true];

it.each<[string, string, string, unknown[]]>([
  ["at the end of its Volume", `[data-create-chapter-menu="${VOLUME}"]`, "append", FOURTH],
  ["below the last Chapter", `[data-chapter-menu="${CHAPTER_C}"]`, "after", FOURTH],
  ["in an empty Volume after it", `[data-create-chapter-menu="${LATER}"]`, "append", FOURTH],
  ["before a Chapter that has the next number", `[data-chapter-menu="${CHAPTER_B}"]`, "before", ["", 0, 0, true]],
  ["before the first Chapter", `[data-chapter-menu="${CHAPTER}"]`, "before", ["", 0, 0, true]],
])("starts the field with the number for a new Chapter %s, with the caret after it", async (_name, menu, placement, expected) => {
  await start();
  await opens(menu, placement);
  expect(shown()).toEqual(expected);
});

it("makes one Chapter with its name, and the next field goes on from it while its create waits", async () => {
  const page = await start();
  page.server.hold(CREATE);
  await atEnd();
  await userEvent.keyboard("鹤鸣观{Enter}");
  await expect.poll(() => page.server.isHeld(CREATE)).toBe(true);
  await atEnd();
  expect(shown()).toEqual(["第5章 ", 4, 4, true]);
  await userEvent.keyboard("{Enter}");
  page.server.release(CREATE);
  await expect.poll(() => page.server.created.map((id) => page.server.texts[id]!.title)).toEqual(["第4章 鹤鸣观", "第5章"]);
  expect([rows().slice(3), element(".editor-panel h2")!.textContent]).toEqual([["第4章 鹤鸣观", "第5章"], "第5章 章节名"]);
});

const newVolume = async () => {
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await expect.poll(() => element("form[data-create-volume] input")).not.toBeNull();
};

it.each<[string, () => Promise<void>, string]>([
  ["with only its number", atEnd, ""],
  ["with no text", atEnd, "{Meta>}a{/Meta}{Backspace}"],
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

it("makes a Chapter with the typed title at a blur after the number went", async () => {
  const page = await start();
  await atEnd();
  await userEvent.keyboard("{Meta>}a{/Meta}{Backspace}");
  expect(field()!.placeholder).toBe("章标题");
  await userEvent.keyboard("楔子");
  await userEvent.click(page.editor());
  await expect.poll(() => page.server.created.map((id) => page.server.texts[id]!.title)).toEqual(["楔子"]);
});

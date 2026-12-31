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
type Page = Awaited<ReturnType<typeof openWorkspace>>;
const start = (titles = ["第1章", "第2章 雨夜来客", "第3章 三月来信"]) => openWorkspace((server) => {
  Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true, sessionBases: true });
  [CHAPTER, CHAPTER_B, CHAPTER_C].forEach((id, index) => { server.texts[id] = { ...server.texts[id]!, title: titles[index]! }; });
  server.laterVolumes.push({ id: LATER, title: "Volume B" });
});
const field = () => element<HTMLInputElement>("form[data-create-chapter] input");
const shown = () => [field()?.value, field()?.selectionStart, field()?.selectionEnd, document.activeElement === field()];
const rows = () => [...document.querySelectorAll("[data-chapter-title]")].map((row) => row.textContent);
const creates = ({ server }: Page) => server.requests.filter((name) => name === CREATE).length;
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

it("makes no Chapter at a blur or at Esc with only the number, and works with an empty field after the number went", async () => {
  const page = await start();
  await atEnd();
  await userEvent.click(page.editor());
  await frames(3);
  expect([field()?.value, rows().length]).toEqual(["第4章 ", 3]);
  await userEvent.click(field()!);
  await userEvent.keyboard("{Escape}");
  expect(field()).toBeNull();
  await atEnd();
  await userEvent.keyboard("{Meta>}a{/Meta}{Backspace}");
  await userEvent.click(page.editor());
  await frames(3);
  expect([field()?.value, field()?.placeholder, rows().length, creates(page)]).toEqual(["", "章标题", 3, 0]);
  await userEvent.click(field()!);
  await userEvent.keyboard("楔子");
  await userEvent.click(page.editor());
  await expect.poll(() => page.server.created.map((id) => page.server.texts[id]!.title)).toEqual(["楔子"]);
});

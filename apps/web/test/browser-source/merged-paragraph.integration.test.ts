import { expect, it } from "vitest";

import "../support/short-poll.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { openWorkspace } from "./chapter-arrival-harness.ts";
import { SECOND, element, useDecisionPage, type Workspace } from "./decision-page.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";
import { redo, undo } from "./undo-decision-page.ts";

// Issue 2631: this browser and another one changed one paragraph (ADR 0107).
useDecisionPage();

const [RAIN, FERRY] = ["雨夜。", "渡口。"];
const start = () => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, sessionBases: true });
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: `${RAIN}\n${FERRY}`,
    blocks: [{ manuscript_block_id: BLOCK, text: RAIN }, { manuscript_block_id: SECOND, text: FERRY }] };
});
const paragraphs = () => [...document.querySelectorAll("[data-manuscript-editor] > p")].map((item) => item.textContent);
/** The page and the Server have these paragraphs. */
const rests = (workspace: Workspace, expected: readonly string[]) => expect.poll(() => [paragraphs(),
  workspace.server.texts[CHAPTER]!.body.split("\n"), workspace.saveState(), workspace.shown().editable, workspace.shown().alert],
{ timeout: 10_000 }).toEqual([expected, expected, "saved", true, undefined]);
/** Selects these letters of a paragraph and puts `text` in their place. */
async function types(paragraph: number, [from, to]: readonly [number, number], text: string) {
  element("[data-manuscript-editor]")!.focus();
  const letters = document.querySelectorAll("[data-manuscript-editor] > p")[paragraph]!.firstChild!;
  getSelection()!.setBaseAndExtent(letters, from, letters, to);
  await applyTrustedInput({ operation: "insert_text", text });
}
/** The other browser saves `other` as the first paragraph before the save of this page, and this page finds it. */
async function meets(workspace: Workspace, other: string, input: () => Promise<unknown>) {
  await input();
  const { server } = workspace;
  server.editElsewhere(CHAPTER, [other, ...server.texts[CHAPTER]!.body.split("\n").slice(1)]);
  document.dispatchEvent(new Event("visibilitychange"));
}

// Each row: the letters that the input replaces, the input, the first paragraph of the other browser, the paragraphs before
// `渡口。`, and the place of the caret in the first one.
const SENTENCE = "船来了，灯也亮了，人都醒了";
it.each<[string, readonly [number, number], string, string, readonly string[], number]>([
  ["a letter at another place", [3, 3], "舟", "雨夜，风起。", ["雨夜，风起。舟"], 7],
  ["a letter at the same place", [3, 3], "舟", "雨夜。灯。", ["雨夜。灯。舟"], 6],
  ["the same words rewritten", [0, 2], "雪", "风夜。", ["雪。", "风夜。"], 1],
])("has the changes of the two browsers and a next sentence of an input method after a load, with %s", async (_name, letters, text, other, after, caret) => {
  const workspace = await start();
  await meets(workspace, other, () => types(0, letters, text));
  await rests(workspace, [...after, FERRY]);
  const { anchorNode, anchorOffset, isCollapsed } = getSelection()!;
  expect([SENTENCE.length, document.activeElement === workspace.editor(), anchorNode?.textContent, anchorOffset, isCollapsed])
    .toEqual([13, true, after[0], caret, true]);
  await applyImeComposition({ text: "chuan", replacementStart: caret, replacementEnd: caret, selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => paragraphs()[0]).toContain("chuan");
  await applyTrustedInput({ operation: "insert_text", text: SENTENCE });
  const whole = [`${after[0]!.slice(0, caret)}${SENTENCE}${after[0]!.slice(caret)}`, ...after.slice(1), FERRY];
  await rests(workspace, whole);
  await workspace.reload();
  await rests(workspace, whole);
});

it("takes only the letters of this page back with ⌘Z after the merge, and then the act before them", async () => {
  const workspace = await start();
  await types(1, [3, 3], "人");
  await rests(workspace, [RAIN, "渡口。人"]);
  // Two steps, because the caret moved between them.
  await meets(workspace, "雨夜。灯", async () => {
    await types(0, [3, 3], "船");
    await types(0, [0, 0], "大");
  });
  await rests(workspace, ["大雨夜。船灯", "渡口。人"]);
  await undo();
  await rests(workspace, ["雨夜。灯", "渡口。人"]);
  await undo();
  await rests(workspace, ["雨夜。灯", FERRY]);
  await redo();
  await redo();
  await rests(workspace, ["大雨夜。船灯", "渡口。人"]);
});

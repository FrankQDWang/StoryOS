import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { searchManuscriptFor } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, REPLACE, UNDO } from "./chapter-arrival-harness.ts";
import { ONE, SCOPE, click, element, useDecisionPage, type Workspace } from "./decision-page.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { CHANGED, CHOOSE, DONE, READY, REFUSE, TEXT, WAITING_LINE, controls, drawer, foot, line, places, presses, rows, startCard, suggestReplacement } from "./replacement-page.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";
import { body, count, end, opens, rests, serverText, start, undo } from "./undo-decision-page.ts";

// The card of a replacement that the assistant suggests (issue 2744, ADR 0170).
useDecisionPage();

const press = () => click("[data-replacement-press]");
const refuse = () => click("[data-replacement-refuse]");
const seen = (workspace: Workspace) => [body(workspace), line(), controls()];
const DONE_CONTROLS = [["撤销", true]];
const waits = (workspace: Workspace) => expect.poll(() => seen(workspace)).toEqual([TEXT, WAITING_LINE, READY]);

it("shows each name with its count, and one press changes each Chapter", async () => {
  const workspace = await startCard();
  await waits(workspace);
  expect(rows()).toEqual(["林舟林晚2 处", "小舟小晚1 处"]);
  // The rule for each button of the panel does not take the space in the buttons of the card.
  expect(["press", "refuse"].map((name) => getComputedStyle(element(`[data-replacement-${name}]`)!).paddingLeft)).toEqual(["12px", "12px"]);
  workspace.server.hold(REPLACE);
  await press();
  // The page shows the change before the Server has it.
  await expect.poll(() => workspace.server.isHeld(REPLACE)).toBe(true);
  expect([...seen(workspace).slice(0, 2), serverText(workspace)]).toEqual([CHANGED, DONE, TEXT]);
  workspace.server.release(REPLACE);
  await expect.poll(() => [seen(workspace), serverText(workspace), workspace.server.texts[CHAPTER_B]!.body])
    .toEqual([[CHANGED, DONE, DONE_CONTROLS], CHANGED, "林晚和小舟。"]);
  expect(rows()).toEqual(["林舟林晚2 处", "小舟小晚1 处"]);
  // The line stands in the foot, with 撤销 at the right.
  const [sentence, back] = ["p", "[data-replacement-undo]"].map((part) => element(`[data-replacement-card] ${part}`)!.getBoundingClientRect());
  expect([sentence!.top + sentence!.height / 2 - back!.top - back!.height / 2, sentence!.right <= back!.left]).toEqual([0, true]);
  await rests(workspace);
});

it("takes 不换 and 替换 back in turn, and the card has the choice of the author again (case 12)", async () => {
  const workspace = await startCard();
  await waits(workspace);
  await click("[data-replacement-each]");
  await presses(1, "换");
  await expect.poll(() => count(workspace, CHOOSE)).toBe(1);
  await userEvent.keyboard("{Escape}");
  const chosen = [TEXT, "2 章，要换 4 处。1 处拿不准。", [["逐处查看", true], ["不换", true], ["替换 4 处", true]]];
  await expect.poll(() => seen(workspace)).toEqual(chosen);
  await refuse();
  await expect.poll(() => [seen(workspace), count(workspace, REFUSE)]).toEqual([[TEXT, "没有替换。", []], 1]);
  await undo();
  await expect.poll(() => seen(workspace)).toEqual(chosen);
  await press();
  await expect.poll(() => [seen(workspace), serverText(workspace)]).toEqual([["林晚来了。\n小晚说，小晚靠岸了。\n雨停了。", "已替换 4 处。", DONE_CONTROLS],
    "林晚来了。\n小晚说，小晚靠岸了。\n雨停了。"]);
  await undo();
  await expect.poll(() => [seen(workspace), serverText(workspace)]).toEqual([chosen, TEXT]);
  await press();
  await expect.poll(() => controls()).toEqual(DONE_CONTROLS);
  await click("[data-replacement-undo]");
  await expect.poll(() => [seen(workspace), serverText(workspace)]).toEqual([chosen, TEXT]);
});

it("takes only 不换 back when ⌘Z comes before its answer, and not the letter before it", async () => {
  const workspace = await startCard();
  await end(2);
  await userEvent.keyboard("又");
  await rests(workspace);
  workspace.server.hold(REFUSE);
  await refuse();
  await expect.poll(() => workspace.server.isHeld(REFUSE)).toBe(true);
  await undo();
  await expect.poll(line).toBe(WAITING_LINE);
  workspace.server.release(REFUSE);
  await expect.poll(() => [count(workspace, UNDO), body(workspace), controls()]).toEqual([1, `${TEXT}又`, READY]);
  await rests(workspace);
  expect(body(workspace)).toBe(`${TEXT}又`);
});

it("takes the letter of after the press back first, and then the replacement (case 13)", async () => {
  const workspace = await startCard();
  await waits(workspace);
  await press();
  await end(2);
  await userEvent.keyboard("又");
  await expect.poll(() => [body(workspace), serverText(workspace), controls()]).toEqual([`${CHANGED}又`, `${CHANGED}又`, []]);
  await undo();
  await expect.poll(() => [body(workspace), line()]).toEqual([CHANGED, DONE]);
  await undo();
  await expect.poll(() => [seen(workspace), serverText(workspace)]).toEqual([[TEXT, WAITING_LINE, READY], TEXT]);
});

it("leaves a paragraph with an open suggestion, and changes it when the author decided that one (case 11)", async () => {
  const workspace = await start({ ...ONE, base_text: "林舟来了。" }, (server) => { suggestReplacement(server, { held: [BLOCK] }); });
  await expect.poll(controls).toEqual(READY);
  await press();
  const rest = "还有 1 处没换：那一段有待处理的建议，接受或拒绝之后可以再换。";
  await expect.poll(() => [line(), controls(), serverText(workspace)]).toEqual([`已替换 2 处。${rest}`,
    [["逐处查看", true], ["撤销", true], ["替换剩下的 1 处", false]], "林舟来了。\n小晚说，小舟靠岸了。\n雨停了。"]);
  await click("[data-proposal-reject]");
  await rests(workspace);
  await userEvent.hover(element("[data-replacement-card]")!);
  await expect.poll(controls).toEqual([["逐处查看", true], ["替换剩下的 1 处", true]]);
  await press();
  await expect.poll(() => [line(), controls(), serverText(workspace)]).toEqual([DONE, DONE_CONTROLS, CHANGED]);
});

it("shows the same card after a reload, with no 撤销 (case 14)", async () => {
  const workspace = await startCard();
  await waits(workspace);
  await workspace.reload();
  await waits(workspace);
  await press();
  await expect.poll(() => [line(), serverText(workspace)]).toEqual([DONE, CHANGED]);
  await rests(workspace);
  await workspace.reload();
  await expect.poll(() => [line(), controls()]).toEqual([DONE, []]);
});

it("says that no word is left when the author did the change with the search (cases 16 and 17)", async () => {
  const workspace = await startCard();
  await waits(workspace);
  for (const [old, next] of [["林舟", "林晚"], ["小舟", "小晚"]] as const) {
    await searchManuscriptFor(workspace.root, old);
    if (element("[data-replace-open]") !== null) await click("[data-replace-open]");
    await userEvent.fill(element('[name="manuscript-replacement"]')!, next);
    await click("[data-replace-all]");
    await expect.poll(() => serverText(workspace).includes(old)).toBe(false);
    await rests(workspace);
  }
  await userEvent.hover(element("[data-replacement-card]")!);
  await expect.poll(() => [line(), controls()]).toEqual(["全书已经没有这些词。", []]);
});

it("shows the card and the drawer in a tab that does not edit, with no act (case 19)", async () => {
  const close = await editInOtherTab(SCOPE.project_id);
  try {
    const { openWorkspace } = await import("./chapter-arrival-harness.ts");
    await openWorkspace((server) => { suggestReplacement(server); }, { editable: false });
    await expect.poll(() => [line(), controls()]).toEqual([WAITING_LINE, [["逐处查看", true]]]);
    await click("[data-replacement-each]");
    await expect.poll(() => places().length).toBe(4);
    expect([foot(), drawer()!.querySelectorAll("button:not(:disabled):not(.replacement-sentence):not(.replacement-chapter)").length]).toEqual(["要换 3 处，2 处不动", 1]);
  } finally { close(); }
});

it("gives the card back when the Server does not do the press (case 20)", async () => {
  const workspace = await startCard();
  await waits(workspace);
  workspace.server.refuse.add(REPLACE);
  await press();
  await expect.poll(() => workspace.shown().alert).toBe("无法替换。");
  await waits(workspace);
  workspace.server.refuse.clear();
  await press();
  await expect.poll(() => [line(), serverText(workspace), workspace.shown().alert]).toEqual([DONE, CHANGED, undefined]);
});

it("changes the text that the author wrote after the card came (case 7)", async () => {
  const workspace = await startCard();
  await waits(workspace);
  await end(2);
  await userEvent.keyboard("林舟走了。");
  await expect.poll(() => count(workspace, AUTHOR_EDITS)).toBeGreaterThan(0);
  await rests(workspace);
  await userEvent.hover(element("[data-replacement-card]")!);
  await expect.poll(controls).toEqual([["逐处查看", true], ["不换", true], ["替换 4 处", true]]);
  await press();
  await expect.poll(() => [body(workspace), serverText(workspace)]).toEqual([`${CHANGED}林晚走了。`, `${CHANGED}林晚走了。`]);
  await opens(workspace, "Chapter B");
  expect([body(workspace), workspace.server.currentChapter() === CHAPTER]).toEqual(["林晚和小舟。", false]);
});

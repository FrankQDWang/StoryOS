import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, SWITCH, UNDO, openProposals } from "./chapter-arrival-harness.ts";
import { OTHER_PART, ROUTES, TWO, cards, click, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { NEW, OLD, READY, TWO_PARTS, body, buttons, count, eachFrame, end, frameOfUndo, fromRun, heldUndo, opens, redo, rename, serverText,
  start, undo } from "./undo-decision-page.ts";

// Issue 2659, part 2: ⌘Z ⌘Z shows each result at its press while the Server takes the first one back (ADR 0153).
useDecisionPage();

const UNCHANGED = "这次没有撤销，请稍后再试。";
const UNDOING = "正在撤销…";
const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const EXPORT = `POST ${P}/manuscript/exports`;
const SECOND_CARD = [OTHER_PART.operation_id];
const seen = (workspace: Workspace) => [body(workspace), cards()];
type Decision = "accept" | "reject";

/** Two parts of one answer, with a decision on each one, and the letter `letter` in the paragraph `block` between them. */
async function decided([first, second]: readonly [Decision, Decision], letter = "", prepare?: Parameters<typeof start>[1],
  block = 2) {
  const workspace = await start({ ...TWO, bundle_policy: "independent" }, prepare);
  const rests = () => expect.poll(() => [workspace.saveState(), workspace.shown().editable, body(workspace) === serverText(workspace)])
    .toEqual(["saved", true, true]);
  await click(`[data-proposal-${first}]`);
  await expect.poll(cards).toEqual(SECOND_CARD);
  await rests();
  if (letter !== "") {
    await end(block);
    await userEvent.keyboard(letter);
    await rests();
  }
  await expect.poll(buttons).toEqual(READY);
  await click(`[data-proposal-${second}]`);
  await expect.poll(cards).toEqual([]);
  await rests();
  return workspace;
}
/** Presses ⌘Z `presses` times, with the first Author Undo held at the Server. */
async function pressed(workspace: Workspace, presses: number) {
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  for (let press = 1; press < presses; press += 1) await undo();
}
/** Lets the held Author Undo go, and waits until the next one is there. */
async function nextUndo(workspace: Workspace) {
  const before = count(workspace, UNDO);
  workspace.server.hold(UNDO);
  workspace.server.release(UNDO);
  await expect.poll(() => [count(workspace, UNDO), workspace.server.isHeld(UNDO)]).toEqual([before + 1, true]);
}
const page = (workspace: Workspace) => [...seen(workspace), serverText(workspace), workspace.saveState(), workspace.shown().editable,
  workspace.footer(), workspace.shown().alert];
const RESTS = (text: string, open: readonly string[]) => [text, open, text, "saved", true, "", undefined];
const answers = ({ server }: Workspace, names: readonly string[]) => server.answered.filter((name) => names.includes(name));

it.each<[string, readonly [Decision, Decision], string]>([
  ["拒绝 拒绝", ["reject", "reject"], OLD],
  ["接受 接受", ["accept", "accept"], NEW],
  ["接受 拒绝", ["accept", "reject"], NEW],
  ["拒绝 接受", ["reject", "accept"], OLD],
])("shows each result of ⌘Z ⌘Z after %s in the frame of its press", async (_name, decisions, between) => {
  const workspace = await decided(decisions);
  const last = serverText(workspace);
  const shows = () => [...seen(workspace), workspace.footer(), workspace.saveState(), workspace.shown().editable];
  workspace.server.hold(UNDO);
  expect((await frameOfUndo(shows)).slice(0, 3)).toEqual([between, SECOND_CARD, ""]);
  await heldUndo(workspace);
  expect(await frameOfUndo(shows)).toEqual([OLD, TWO_PARTS, "", "saving", false]);
  expect([count(workspace, UNDO), serverText(workspace)]).toEqual([1, last]);
  const kinds = eachFrame(() => seen(workspace));
  await nextUndo(workspace);
  expect(serverText(workspace)).toBe(between);
  workspace.server.release(UNDO);
  await expect.poll(() => [...page(workspace), buttons()]).toEqual([...RESTS(OLD, TWO_PARTS), [...READY, ...READY]]);
  expect([kinds(), count(workspace, UNDO), count(workspace, AUTHOR_EDITS)]).toEqual([[[OLD, TWO_PARTS]], 2, 0]);
});

it("shows a letter between two decisions at its press, and the Server gets the three in the order of the presses", async () => {
  const workspace = await decided(["accept", "accept"], "p");
  const from = workspace.server.answered.length;
  await pressed(workspace, 1);
  expect(await frameOfUndo(() => seen(workspace))).toEqual([NEW, SECOND_CARD]);
  expect(await frameOfUndo(() => seen(workspace))).toEqual([OLD, TWO_PARTS]);
  const kinds = eachFrame(() => seen(workspace));
  await nextUndo(workspace);
  // The save has the text of the Server, and not the one of the page.
  expect([serverText(workspace), ...seen(workspace), workspace.shown().editable]).toEqual([NEW, OLD, TWO_PARTS, false]);
  workspace.server.release(UNDO);
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, TWO_PARTS));
  expect([workspace.server.answered.slice(from).filter((name) => [UNDO, AUTHOR_EDITS].includes(name)), kinds()])
    .toEqual([[UNDO, AUTHOR_EDITS, UNDO], [[OLD, TWO_PARTS]]]);
  // The letter comes back with ⇧⌘Z, as each step of the text.
  await redo();
  await expect.poll(() => page(workspace)).toEqual(RESTS(`${OLD}p`, TWO_PARTS));
});

it("shows a letter as the last press, and takes input at the answer before it", async () => {
  const workspace = await decided(["reject", "reject"], "p");
  await click("[data-manuscript-editor]");
  await pressed(workspace, 2);
  expect(seen(workspace)).toEqual([OLD, SECOND_CARD]);
  workspace.server.release(UNDO);
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, SECOND_CARD));
  await userEvent.keyboard("t");
  await expect.poll(() => serverText(workspace)).toBe(`${OLD}t`);
});

it("shows a press during the reads after the first answer, and takes no input before the last answer", async () => {
  const workspace = await decided(["reject", "reject"]);
  const list = openProposals(CHAPTER);
  await pressed(workspace, 1);
  workspace.server.hold(list);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.server.isHeld(list), workspace.shown().editable]).toEqual([true, true]);
  expect(await frameOfUndo(() => [...seen(workspace), workspace.shown().editable, workspace.footer()])).toEqual([OLD, TWO_PARTS, false, ""]);
  await end(2);
  await userEvent.keyboard("t");
  expect([body(workspace), count(workspace, UNDO)]).toEqual([OLD, 1]);
  workspace.server.release(list);
  await expect.poll(() => [...page(workspace), buttons()]).toEqual([...RESTS(OLD, TWO_PARTS), [...READY, ...READY]]);
  expect(count(workspace, UNDO)).toBe(2);
});

it.each<[string, string, string, readonly string[]]>([["a decision", "", OLD, SECOND_CARD], ["a letter", "p", `${OLD}p`, SECOND_CARD]])(
  "takes %s that shows back again with ⇧⌘Z", async (_name, letter, text, open) => {
  const workspace = await decided(["reject", "reject"], letter);
  await pressed(workspace, 2);
  expect(seen(workspace)).toEqual(letter === "" ? [OLD, TWO_PARTS] : [OLD, SECOND_CARD]);
  await redo();
  await expect.poll(() => seen(workspace)).toEqual([text, open]);
  workspace.server.release(UNDO);
  await expect.poll(() => page(workspace)).toEqual(RESTS(text, open));
  await frames(5);
  expect([count(workspace, UNDO), seen(workspace)]).toEqual([1, [text, open]]);
});

it.each(["has no answer", "waits after a rate limit"])("shows the second press while the first Undo %s", async (state) => {
  const workspace = await decided(["reject", "reject"]);
  const limited = state !== "has no answer";
  if (limited) workspace.server.limited = true;
  else workspace.server.refuse.add(UNDO);
  await undo();
  if (limited) await expect.poll(() => workspace.waits.length).toBe(1);
  await expect.poll(() => count(workspace, UNDO)).toBeGreaterThan(0);
  expect(await frameOfUndo(() => seen(workspace))).toEqual([OLD, TWO_PARTS]);
  expect(new Set(workspace.server.undoKeys).size).toBe(1);
  workspace.server.refuse.clear();
  if (limited) workspace.waits[0]!();
  else dispatchEvent(new Event("online"));
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, TWO_PARTS));
  expect(new Set(workspace.server.undoKeys).size).toBe(2);
});

it("shows the two presses of the time of a 接受 together at its result", async () => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  await click("[data-proposal-accept]");
  await expect.poll(() => [...seen(workspace), buttons()]).toEqual([NEW, SECOND_CARD, READY]);
  workspace.server.holdAnswer(ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  await undo();
  await undo();
  expect([workspace.footer(), count(workspace, UNDO)]).toEqual([UNDOING, 0]);
  workspace.server.hold(UNDO);
  workspace.server.release(ROUTES.accept);
  await heldUndo(workspace);
  expect(seen(workspace)).toEqual([OLD, TWO_PARTS]);
  workspace.server.release(UNDO);
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, TWO_PARTS));
  expect(count(workspace, UNDO)).toBe(2);
});

it.each<[string, number, string, readonly string[]]>([
  ["the first Undo", 1, "First new.\nSecond new.\nThirdp", []],
  ["the second Undo", 2, NEW, SECOND_CARD],
])("shows the changes from the failure of %s on again in one frame, with one sentence", async (_name, fails, text, open) => {
  const workspace = await decided(["accept", "accept"], "p");
  const edits = count(workspace, AUTHOR_EDITS);
  await pressed(workspace, 3);
  if (fails === 2) await nextUndo(workspace);
  const kinds = eachFrame(() => [...seen(workspace), workspace.shown().alert ?? null]);
  await frames(2);
  workspace.server.act("barrier");
  workspace.server.release(UNDO);
  await expect.poll(() => [...seen(workspace), workspace.shown().alert, workspace.saveState(), workspace.shown().editable])
    .toEqual([text, open, UNCHANGED, "saved", true]);
  await frames(5);
  expect(kinds()).toEqual([[OLD, TWO_PARTS, null], [text, open, UNCHANGED]]);
  expect([serverText(workspace), count(workspace, UNDO), count(workspace, AUTHOR_EDITS) - edits]).toEqual([text, fails, fails - 1]);
  // The caret is at the end of the change that came back.
  expect(getSelection()!.anchorNode?.textContent).toBe(fails === 1 ? "Thirdp" : "First new.");
});

it("goes on with the later presses when the card of the first one cannot come back", async () => {
  const workspace = await decided(["reject", "reject"]);
  await pressed(workspace, 2);
  workspace.server.reserved = true;
  workspace.server.release(UNDO);
  await expect.poll(() => [count(workspace, UNDO), workspace.saveState(), workspace.shown().editable, body(workspace),
    workspace.footer()]).toEqual([2, "saved", true, OLD, ""]);
  await frames(5);
  expect(count(workspace, UNDO)).toBe(2);
});

it("opens the later text of another tab with the text of the Server, and not with the one of the presses that show", async () => {
  const workspace = await decided(["accept", "accept"], "p", undefined, 0);
  await pressed(workspace, 3);
  workspace.server.hold(AUTHOR_EDITS);
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  expect(seen(workspace)).toEqual([OLD, TWO_PARTS]);
  workspace.server.editElsewhere(CHAPTER);
  workspace.server.release(AUTHOR_EDITS);
  // The page took the letter back. The first 接受 stays, and the sentence tells it. The save of this fake needs the author then.
  await expect.poll(() => [...seen(workspace), workspace.saveState(), workspace.shown().alert])
    .toEqual([`${NEW}~`, SECOND_CARD, "needs_attention", UNCHANGED]);
  expect(count(workspace, UNDO)).toBe(1);
});

it("ends a switch that waits for the presses when a save of one of them is late", async () => {
  const workspace = await decided(["accept", "accept"], "p", undefined, 0);
  await pressed(workspace, 3);
  // The reads after the first Undo do not end before the save, so the third press shows and is not sent.
  const list = openProposals(CHAPTER);
  for (const name of [AUTHOR_EDITS, list]) workspace.server.hold(name);
  await userEvent.click(workspace.button(CHAPTER_B));
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.editElsewhere(CHAPTER);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => answers(workspace, [AUTHOR_EDITS]).length).toBe(2);
  await frames(5);
  workspace.server.release(list);
  await expect.poll(() => ["arriving" in workspace.ready(), workspace.shown().editable]).toEqual([false, true]);
  expect([workspace.ready().title, ...seen(workspace), workspace.saveState(), workspace.shown().alert, serverText(workspace)])
    .toEqual(["Chapter A", `${NEW}~`, SECOND_CARD, "needs_attention", "无法切换章节：请先完成当前输入。", "First new.p\nSecond\nThird~"]);
});

it("exports after the last press", async () => {
  const workspace = await decided(["accept", "accept"]);
  const exported: string[] = [];
  workspace.server.routes.set(EXPORT, () => {
    exported.push(serverText(workspace));
    return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." }, 404);
  });
  await pressed(workspace, 2);
  await click("[data-export-entry]");
  await click("[data-export-start]");
  await nextUndo(workspace);
  await frames(5);
  expect(exported).toEqual([]);
  workspace.server.release(UNDO);
  await expect.poll(() => exported[0]).toBe(OLD);
});

it("sends a message after the last press", async () => {
  const workspace = await decided(["accept", "accept"], "", (server) => {
    fromRun(server);
    server.acceptRuns = true;
  });
  await pressed(workspace, 2);
  await click('textarea[name="assistant-message"]');
  await userEvent.keyboard("Help.{Enter}");
  await nextUndo(workspace);
  await frames(5);
  const { runRequests } = workspace.server;
  expect(runRequests.length).toBe(0);
  workspace.server.release(UNDO);
  await expect.poll(() => runRequests.map(({ answered }) => answered.filter((name) => name === UNDO).length)).toEqual([2]);
});

it("sends a rename after the last press that shows, and keeps the presses", async () => {
  const workspace = await decided(["reject", "reject"]);
  await pressed(workspace, 2);
  await rename();
  await frames(5);
  expect([...seen(workspace), workspace.shown().alert]).toEqual([OLD, TWO_PARTS, undefined]);
  workspace.server.release(UNDO);
  await expect.poll(() => answers(workspace, [UNDO, RENAME_B])).toEqual([UNDO, UNDO, RENAME_B]);
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, TWO_PARTS));
});

it("shows no result at a press after a rename, and takes the rename back", async () => {
  const workspace = await decided(["reject", "reject"]);
  await pressed(workspace, 1);
  await rename();
  expect(await frameOfUndo(() => [...seen(workspace), workspace.footer()])).toEqual([OLD, SECOND_CARD, UNDOING]);
  workspace.server.release(UNDO);
  await expect.poll(() => answers(workspace, [UNDO, RENAME_B])).toEqual([UNDO, RENAME_B, UNDO]);
  await expect.poll(() => [...page(workspace), workspace.button(CHAPTER_B).textContent]).toEqual([...RESTS(OLD, SECOND_CARD), "Chapter B"]);
});

it("does each press that shows before a switch, also with no editor of the Chapter", async () => {
  const workspace = await decided(["accept", "accept"], "p");
  const from = workspace.server.answered.length;
  await pressed(workspace, 3);
  workspace.pointer(CHAPTER_B, true);
  workspace.stay();
  await expect.poll(() => workspace.stayTimers(CHAPTER_B)).toBe(0);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable, workspace.shown().alert])
    .toEqual(["Chapter B", false, true, undefined]);
  expect([workspace.server.answered.slice(from).filter((name) => [UNDO, AUTHOR_EDITS, SWITCH].includes(name)), serverText(workspace)])
    .toEqual([[UNDO, AUTHOR_EDITS, UNDO, SWITCH], OLD]);
  await opens(workspace, "Chapter A");
  await expect.poll(() => seen(workspace)).toEqual([OLD, TWO_PARTS]);
});

it("shows a decision again after a reload when its Undo did not go out", async () => {
  const workspace = await decided(["reject", "reject"]);
  await pressed(workspace, 2);
  workspace.server.release(UNDO);
  await workspace.reload();
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, SECOND_CARD));
  expect(count(workspace, UNDO)).toBe(1);
  await undo();
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, TWO_PARTS));
});

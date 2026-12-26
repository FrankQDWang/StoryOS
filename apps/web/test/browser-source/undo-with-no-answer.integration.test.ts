import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyImeComposition } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHALLENGE, CHAPTER_B, CHAPTER_C, P, READ_B, READ_C, RETURN_C, SESSION_READ, SWITCH, UNDO, openWorkspace, seedRun,
  useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { click } from "./decision-page.ts";
import { holdJournalStore } from "./local-edit-journal-append-fixture.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { count, end, opens, rename, undo } from "./undo-decision-page.ts";

// ADR 0160: an Author Undo has no Command Challenge request. The page sends it again with the same key until an answer
// tells what it did, and the editor does not stop.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
const UNDOING = "正在撤销…";
const open = () => openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true }); });
const page = (workspace: Workspace) => {
  const { body, editable, alert } = workspace.shown();
  return { body, editable, alert, footer: workspace.footer(), renamed: workspace.button(CHAPTER_B).textContent === "Chapter B!" };
};
const shows = (workspace: Workspace, expected: object) => expect.poll(() => page(workspace))
  .toEqual({ body: "Base", editable: true, alert: undefined, footer: "", renamed: false, ...expected });
const keys = ({ server }: Workspace) => new Set(server.undoKeys).size;
const comesBack = ({ server }: Workspace) => {
  server.refuse.clear();
  dispatchEvent(new Event("online"));
};

/** The saved letter `x` from before the load of the page. The editor takes no input during its Undo. */
async function oldLetter() {
  const workspace = await open();
  await workspace.typeAtEnd("x");
  await expect.poll(() => [count(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  await workspace.reload();
  await shows(workspace, { body: "Basex" });
  return workspace;
}
/** A rename as the latest act. The author can type during its Undo. */
async function renamed() {
  const workspace = await open();
  await rename();
  await shows(workspace, { renamed: true });
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  return workspace;
}

it.each([["old text", oldLetter], ["a rename", renamed]])("sends a read, the Undo, and a read for the Undo of %s", async (_name, prepare) => {
  const workspace = await prepare();
  const before = workspace.server.requests.length;
  await undo();
  await shows(workspace, {});
  expect(workspace.server.requests.slice(before).filter((name) => [CHALLENGE, SESSION_READ, UNDO].includes(name)))
    .toEqual([SESSION_READ, UNDO, SESSION_READ]);
});

const lost = () => { throw new TypeError("Failed to fetch"); };
const problem = (status: number, code: string) => () =>
  jsonResponse({ schema_id: "storyos.problem.v1", code, message: "No." }, status);
const proxy = (status: number, body: string) => () => new Response(body, { status });
it.each<[string, ...(() => Response)[]]>([
  ["no network after the first read", lost],
  ["a 503", problem(503, "project_store_unavailable")],
  ["an answer that is no JSON", proxy(200, "<html></html>")],
  ["a refusal with no problem", proxy(400, "Bad request")],
  ["a refusal with a code that is not of StoryOS", proxy(408, '{"code":"timeout"}')],
  // Only the Retry-After of a StoryOS rate limit counts.
  ["a rate limit of another sender", () => new Response("Slow down", { status: 429, headers: { "retry-after": "60" } })],
])("sends the Undo again with its key until an answer tells its result: %s", async (_name, ...answers) => {
  const workspace = await oldLetter();
  const { server } = workspace;
  server.undoEdits = false;
  server.routes.set(UNDO, () => answers[Math.min(server.undoKeys.length, answers.length) - 1]!());
  await undo();
  await expect.poll(() => server.undoKeys.length, { timeout: 10_000 }).toBeGreaterThan(2);
  await shows(workspace, { body: "Basex", editable: false, footer: UNDOING });
  server.undoEdits = true;
  comesBack(workspace);
  await shows(workspace, {});
  expect(keys(workspace)).toBe(1);
});

it("sends the Undo again at once when the network comes back", async () => {
  const workspace = await oldLetter();
  // No pause ends by itself now.
  workspace.stopIdle();
  workspace.server.refuse.add(UNDO);
  await undo();
  await expect.poll(() => workspace.server.undoKeys.length).toBe(1);
  await expect.poll(() => { comesBack(workspace); return page(workspace).body; }).toBe("Base");
  expect([workspace.server.undoKeys.length, keys(workspace)]).toEqual([2, 1]);
});

it("reads the Editor Session again, and does not send the Undo again, when the read after the Undo gets no answer", async () => {
  const workspace = await oldLetter();
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  workspace.server.refuse.add(SESSION_READ);
  const reads = count(workspace, SESSION_READ);
  workspace.server.release(UNDO);
  await expect.poll(() => count(workspace, SESSION_READ), { timeout: 10_000 }).toBeGreaterThan(reads + 2);
  await shows(workspace, { body: "Basex", editable: false, footer: UNDOING });
  comesBack(workspace);
  await shows(workspace, {});
  expect(workspace.server.undoKeys.length).toBe(1);
});

// Input after the request ends only the wait for the Undo. The page still tells what the answer tells.
it.each([
  ["a historical acknowledgement", problem(409, "historical_acknowledgement_unavailable"),
    { alert: "原始回复无法恢复。请刷新后查看当前结果。" }, "saved"],
  ["JSON that the page does not know", () => jsonResponse({ status: "ok" }), { editable: false, footer: "需要处理" }, "needs_attention"],
  ["an effect that the page does not know", () => jsonResponse({ ...undoFixture, effect: { kind: "later" } }),
    { editable: false, footer: "需要处理" }, "needs_attention"],
] as const)("does not say after new input that %s changed nothing", async (_name, answer, end, save) => {
  const workspace = await renamed();
  workspace.server.routes.set(UNDO, answer);
  workspace.server.undoEdits = false;
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await workspace.typeAtEnd("q");
  await expect.poll(workspace.saveState).toBe("saved");
  workspace.server.release(UNDO);
  await shows(workspace, { body: "Baseq", renamed: true, ...end });
  expect(workspace.saveState()).toBe(save);
});

// A cancelled composition has no text, so no save shows the state after the wait of the Undo.
it.each(["the wait after a rate limit", "the second request", "the answer of the second request"])(
  "shows the save state again after a composition with no text during %s", async (time) => {
  const workspace = await renamed();
  const { server } = workspace;
  server.limited = true;
  const again = time !== "the wait after a rate limit";
  await undo();
  await expect.poll(() => workspace.waits.length).toBe(1);
  if (again) {
    server.hold(UNDO);
    workspace.waits[0]!();
    await expect.poll(() => server.isHeld(UNDO)).toBe(true);
    server.routes.set(UNDO, problem(404, "resource_unavailable"));
    server.undoEdits = false;
  }
  await end(0);
  await applyImeComposition({ text: "ni", replacementStart: 4, replacementEnd: 4, selectionStart: 2, selectionEnd: 2 });
  if (time === "the answer of the second request") {
    server.release(UNDO);
    await expect.poll(() => workspace.shown().alert).toBe("这次没有撤销，请稍后再试。");
    expect(workspace.saveState()).toBe("saving");
  }
  await applyImeComposition({ operation: "cancel" });
  if (time === "the second request") server.release(UNDO);
  await expect.poll(() => [workspace.saveState(), workspace.footer(), page(workspace).body]).toEqual(["saved", "", "Base"]);
  // The press that was not sent goes on after the composition.
  expect([server.undoKeys.length, keys(workspace)]).toEqual([2, again ? 1 : 2]);
});

it("reads the tree and shows no sentence when the lost answer after new input was of an Undo that applied", async () => {
  const workspace = await renamed();
  workspace.stopIdle();
  workspace.server.lostUndo = 1;
  await undo();
  await expect.poll(() => workspace.server.undoKeys.length).toBe(1);
  await workspace.typeAtEnd("q");
  await shows(workspace, { body: "Baseq", renamed: true });
  await expect.poll(() => { workspace.runIdle(); return [workspace.server.undoKeys.length, workspace.saveState()]; })
    .toEqual([2, "saved"]);
  await shows(workspace, { body: "Baseq" });
  expect(keys(workspace)).toBe(1);
});

it("ends an Undo that waits after a rate limit at new input, and then does each press", async () => {
  const workspace = await renamed();
  workspace.server.limited = true;
  await undo();
  await expect.poll(() => workspace.waits.length).toBe(1);
  expect(page(workspace).footer).toBe(UNDOING);
  await workspace.typeAtEnd("q");
  await shows(workspace, { body: "Baseq", renamed: true, alert: "这次没有撤销，请稍后再试。" });
  await undo();
  await shows(workspace, { renamed: true });
  await undo();
  await shows(workspace, {});
  expect([workspace.server.undoKeys.length, keys(workspace)]).toEqual([2, 2]);
});

it("ends an Undo with no result when the page of the Project ends", async () => {
  const workspace = await oldLetter();
  workspace.stopIdle();
  workspace.server.refuse.add(UNDO);
  await undo();
  await expect.poll(() => workspace.server.undoKeys.length).toBe(1);
  await workspace.reload();
  // The network comes back, and each timer of the earlier page that still waits runs.
  comesBack(workspace);
  workspace.runIdle();
  await shows(workspace, { body: "Basex" });
  expect(workspace.server.undoKeys.length).toBe(1);
});

/** Time for a request that must not go out yet. */
const moment = () => new Promise((resolve) => { setTimeout(resolve, 300); });
const order = ({ server }: Workspace) => server.requests.filter((name) => name === UNDO || name === SWITCH);

it.each([["old text", oldLetter], ["a rename with a letter after it", renamed]])("opens another Chapter only after the result of a lost Undo: %s", async (name, prepare) => {
  const workspace = await prepare();
  workspace.stopIdle();
  // The Undo applied, and only its answer is lost.
  workspace.server.lostUndo = 1;
  await undo();
  await expect.poll(() => workspace.server.undoKeys.length).toBe(1);
  const typed = name !== "old text";
  if (typed) await workspace.typeAtEnd("q");
  await userEvent.click(workspace.button(CHAPTER_B));
  await moment();
  expect(order(workspace)).toEqual([UNDO]);
  comesBack(workspace);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable,
    workspace.button(CHAPTER_B).textContent]).toEqual(["Chapter B", false, true, "Chapter B"]);
  expect([order(workspace), workspace.server.texts[CHAPTER]!.body, workspace.shown().alert, workspace.footer()])
    .toEqual([[UNDO, UNDO, SWITCH], typed ? "Baseq" : "Base", undefined, ""]);
  await opens(workspace, "Chapter A");
  await shows(workspace, { body: typed ? "Baseq" : "Base" });
});

it("does the press of an Undo that waits after a rate limit in the Chapter that the author opens", async () => {
  const workspace = await renamed();
  workspace.server.limited = true;
  await undo();
  await expect.poll(() => workspace.waits.length).toBe(1);
  workspace.server.hold(SWITCH);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  // The end of the Retry-After sends no Undo beside the switch.
  workspace.waits[0]!();
  await moment();
  expect(order(workspace)).toEqual([UNDO, SWITCH]);
  workspace.server.release(SWITCH);
  await expect.poll(() => [order(workspace), workspace.ready().title, workspace.button(CHAPTER_B).textContent, workspace.footer(),
    workspace.shown().alert]).toEqual([[UNDO, SWITCH, UNDO], "Chapter B", "Chapter B", "", undefined]);
  expect(keys(workspace)).toBe(2);
});

it("waits again for an Undo that goes out during the last read before a switch", async () => {
  const workspace = await renamed();
  const { server } = workspace;
  server.limited = true;
  await undo();
  await expect.poll(() => workspace.waits.length).toBe(1);
  const journal = await holdJournalStore(workspace.journal, "intents");
  await userEvent.click(workspace.button(CHAPTER_B));
  await moment();
  server.hold(UNDO);
  workspace.waits[0]!();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  await journal.release();
  await moment();
  expect(order(workspace)).toEqual([UNDO, UNDO]);
  server.release(UNDO);
  await expect.poll(() => [order(workspace), workspace.ready().title, workspace.button(CHAPTER_B).textContent])
    .toEqual([[UNDO, UNDO, SWITCH], "Chapter B", "Chapter B"]);
});

const deletesC = async () => {
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
};
const REMOVE = `DELETE ${P}/chapters/${CHAPTER_C}`;
const DELETE_WAITS = "无法删除章节：请等当前的章节操作完成。";
const CHAPTER_WAITS = "现在不能打开这个章节，请等当前的章节操作完成。";
const opensOf = (chapter: string) => ({ button }: Workspace) => userEvent.click(button(chapter));
const [opensA, opensB, opensC] = [CHAPTER, CHAPTER_B, CHAPTER_C].map(opensOf) as [Act, Act, Act];
type Act = (workspace: Workspace) => Promise<unknown>;
it.each<[string, Act, Act, string | undefined, string]>([
  ["refuses a deletion while a switch waits", opensB, deletesC, DELETE_WAITS, SWITCH],
  ["drops the click on another Chapter while a deletion waits", deletesC, opensB, CHAPTER_WAITS, REMOVE],
  ["drops the click on another Chapter while a switch waits", opensB, opensC, CHAPTER_WAITS, SWITCH],
  ["shows no sentence at the open Chapter while a deletion waits", deletesC, opensA, undefined, REMOVE],
  ["shows no sentence at a second click on the Chapter of a switch that waits", opensB, opensB, undefined, SWITCH],
])("%s for a lost Undo", async (_name, first, later, sentence, sent) => {
  const workspace = await renamed();
  const { server } = workspace;
  workspace.stopIdle();
  server.refuse.add(UNDO);
  await undo();
  await expect.poll(() => server.undoKeys.length).toBe(1);
  await first(workspace);
  await later(workspace);
  await moment();
  expect(workspace.shown().alert).toBe(sentence);
  comesBack(workspace);
  const commands = () => server.requests.filter((name) => [UNDO, SWITCH, REMOVE].includes(name));
  await expect.poll(commands).toContain(sent);
  await moment();
  expect([commands(), server.switches.map(([, to]) => to)]).toEqual([[UNDO, UNDO, sent], sent === SWITCH ? [CHAPTER_B] : []]);
});

it("takes a deletion back with the press from after it when a rate limit stopped the Undo before it", async () => {
  const workspace = await renamed();
  const { server } = workspace;
  server.limited = true;
  server.hold(UNDO);
  await undo();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  await deletesC();
  await undo();
  expect(count(workspace, REMOVE)).toBe(0);
  server.release(UNDO);
  await expect.poll(() => [count(workspace, REMOVE), server.undoKeys.length, keys(workspace)]).toEqual([1, 2, 2]);
  await expect.poll(() => [workspace.button(CHAPTER_C)?.textContent, workspace.button(CHAPTER_B).textContent, workspace.footer()])
    .toEqual(["Chapter C", "Chapter B!", ""]);
});

it.each([["the selected Chapter", "Chapter B"], ["the Chapter that the author selects after the answer", "Chapter C"],
  ["the next Chapter and no candidate", "Chapter A"]])("opens %s after a lost Undo that took the open one away", async (_name, title) => {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true });
    seedRun(server, CHAPTER_C, [RETURN_C]);
  });
  await userEvent.click(document.querySelector("[data-add-chapter]")!);
  await userEvent.click(document.querySelector('[data-chapter-placement="append"]')!);
  await userEvent.keyboard("Chapter D{Enter}");
  await expect.poll(() => [workspace.ready().title, workspace.shown().editable, workspace.footer()]).toEqual(["Chapter D", true, ""]);
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  workspace.stopIdle();
  workspace.server.refuse.add(UNDO);
  await undo();
  await expect.poll(() => workspace.server.undoKeys.length).toBe(1);
  await (title === "Chapter A" ? click("[data-proposal-return]") : opensB(workspace));
  await moment();
  workspace.server.hold(`GET ${P}`);
  // The last read of the switch ends after the later selection.
  const journal = await holdJournalStore(workspace.journal, "intents");
  comesBack(workspace);
  await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);
  if (title === "Chapter C") await opensC(workspace);
  await journal.release();
  await moment();
  // Nothing goes on beside the open of the next Chapter.
  expect([count(workspace, READ_B), count(workspace, READ_C)]).toEqual([0, 0]);
  workspace.server.release(`GET ${P}`);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable, workspace.shown().alert])
    .toEqual([title, false, true, undefined]);
  await moment();
  // The first switch is the open of the new Chapter.
  expect([keys(workspace), order(workspace)]).toEqual([1, [SWITCH, UNDO, UNDO, ...title === "Chapter A" ? [] : [SWITCH]]]);
});

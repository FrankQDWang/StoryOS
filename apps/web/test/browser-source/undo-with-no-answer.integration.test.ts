import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyImeComposition } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, READ_B, READ_C, RETURN_C, SESSION_READ, SWITCH, UNDO, openWorkspace, seedRun,
  useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { click } from "./decision-page.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { REMOVE, UNCHANGED, count, deletesC, eachFrame, end, losesFirst, opens, rename, shortLimits, undo } from "./undo-decision-page.ts";

// ADR 0164: an Author Undo with no answer goes again with the same key. When no answer comes, the Author Undo
// Frontier of the Server tells if it applied.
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
const comesBack = ({ server }: Workspace) => { server.refuse.clear(); };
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

it.each([["old text", oldLetter], ["a rename", renamed]])("sends one request for the Undo of %s", async (_name, prepare) => {
  const workspace = await prepare();
  const before = workspace.server.requests.length;
  await undo();
  await shows(workspace, {});
  expect(workspace.server.requests.slice(before).filter((name) => [SESSION_READ, UNDO].includes(name)))
    .toEqual([UNDO]);
});

const lost = () => { throw new TypeError("Failed to fetch"); };
const problem = (status: number, code: string) => () =>
  jsonResponse({ schema_id: "storyos.problem.v1", code, message: "No." }, status);
const proxy = (status: number, body: string) => () => new Response(body, { status });
it.each<[string, () => Response]>([
  ["no network", lost],
  ["a 503", problem(503, "project_store_unavailable")],
  ["an answer that is no JSON", proxy(200, "<html></html>")],
  ["a rate limit of another sender", () => new Response("Slow down", { status: 429, headers: { "retry-after": "60" } })],
])("sends the Undo again with its key after %s, and the next answer tells its result", async (_name, answer) => {
  const workspace = await oldLetter();
  const { server } = workspace;
  server.hold(UNDO);
  server.undoEdits = false;
  server.routes.set(UNDO, answer);
  await undo();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  await shows(workspace, { body: "Basex", editable: false, footer: UNDOING });
  server.hold(UNDO);
  server.release(UNDO);
  await expect.poll(() => [server.undoKeys.length, server.isHeld(UNDO)]).toEqual([2, true]);
  server.routes.delete(UNDO);
  server.undoEdits = true;
  server.release(UNDO);
  await shows(workspace, {});
  expect([server.undoKeys.length, keys(workspace)]).toEqual([2, 1]);
});

it.each<[string, () => Response]>([
  ["no problem", proxy(400, "Bad request")],
  ["a code that is not of StoryOS", proxy(408, '{"code":"timeout"}')],
])("ends the Undo with the sentence after a refusal with %s, and the next press has its key", async (_name, answer) => {
  const workspace = await oldLetter();
  workspace.server.undoEdits = false;
  workspace.server.routes.set(UNDO, answer);
  await undo();
  await shows(workspace, { body: "Basex", alert: UNCHANGED });
  workspace.server.undoEdits = true;
  await undo();
  await shows(workspace, {});
  expect([workspace.server.undoKeys.length, keys(workspace)]).toEqual([2, 1]);
});

it("shows the result of an Undo that applied when the Server refuses the request after the lost answer", async () => {
  const workspace = await oldLetter();
  const { server } = workspace;
  // With a route, the fake keeps no answer for the repeat.
  server.routes.set(UNDO, problem(404, "resource_unavailable"));
  const goesOn = await losesFirst(workspace, true, undo);
  server.undoEdits = false;
  await goesOn();
  await shows(workspace, {});
  expect([server.undoKeys.length, server.texts[CHAPTER]!.body]).toEqual([2, "Base"]);
});

it.each([["old text", oldLetter, { body: "Basex" }], ["a rename", renamed, { renamed: true }]] as const)(
  "ends the Undo of %s with the sentence when the Server never answers, and the next press has its key", async (_name, prepare, before) => {
  const workspace = await prepare();
  const { server } = workspace;
  shortLimits();
  // The Server never gets the Undo.
  server.routes.set(UNDO, lost);
  server.silent = (name) => name === UNDO;
  await undo();
  // ⌘Z of a rename shows the earlier title until the page knows that no answer comes.
  await shows(workspace, _name === "a rename" ? {} : { ...before, editable: false, footer: UNDOING });
  await shows(workspace, { ...before, alert: UNCHANGED });
  // Two tries, the read, and the third try.
  expect(count(workspace, UNDO)).toBe(3);
  server.silent = undefined;
  server.routes.delete(UNDO);
  await undo();
  await shows(workspace, {});
  expect([count(workspace, UNDO), keys(workspace)]).toEqual([4, 1]);
});

it.each([["old text", oldLetter], ["a rename", renamed]] as const)(
  "shows the result of the Undo of %s that applied when no answer comes, with no sentence", async (_name, prepare) => {
  const workspace = await prepare();
  workspace.server.lostUndo = 3;
  await undo();
  await expect.poll(() => workspace.server.undoKeys.length).toBe(3);
  await shows(workspace, {});
  expect(keys(workspace)).toBe(1);
  await workspace.typeAtEnd("z");
  await expect.poll(() => [workspace.saveState(), workspace.server.texts[CHAPTER]!.body]).toEqual(["saved", "Basez"]);
});

it("shows the result of an Undo that applied when no answer comes, and keeps the letter after it", async () => {
  const workspace = await renamed();
  workspace.server.lostUndo = 3;
  workspace.server.holdAnswer(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await workspace.typeAtEnd("q");
  workspace.server.release(UNDO);
  await shows(workspace, { body: "Baseq" });
  await expect.poll(() => [workspace.saveState(), workspace.server.texts[CHAPTER]!.body]).toEqual(["saved", "Baseq"]);
});

it("shows the result with no sentence when only the first read after an Undo with no answer fails", async () => {
  const workspace = await oldLetter();
  const { server } = workspace;
  server.lostUndo = 3;
  server.refuse.add(SESSION_READ);
  const reads = count(workspace, SESSION_READ);
  const alerts = eachFrame(() => workspace.shown().alert ?? "none");
  await undo();
  await expect.poll(() => count(workspace, SESSION_READ)).toBe(reads + 1);
  comesBack(workspace);
  await expect.poll(() => page(workspace).body, { timeout: 5_000 }).toBe("Base");
  await shows(workspace, {});
  expect(alerts()).toEqual(["none"]);
});

it("finds the result at the next press when the Undo applied, and the network was away for each request after it", async () => {
  const workspace = await oldLetter();
  const { server } = workspace;
  server.lostUndo = 1;
  server.refuse.add(SESSION_READ);
  await undo();
  // The page tries the read three times.
  await expect.poll(() => page(workspace).alert, { timeout: 5_000 }).toBe(UNCHANGED);
  await shows(workspace, { body: "Basex", alert: UNCHANGED });
  comesBack(workspace);
  await undo();
  await shows(workspace, {});
  expect(keys(workspace)).toBe(1);
});

// Input after the request ends only the wait for the Undo. The page still tells what the answer tells.
it.each([
  ["a historical acknowledgement", problem(409, "historical_acknowledgement_unavailable"),
    { alert: "原始回复无法恢复。请刷新后查看当前结果。" }, "saved"],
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
  workspace.server.release(UNDO);
  await shows(workspace, { body: "Baseq", renamed: true, ...end });
  await expect.poll(workspace.saveState).toBe(save);
});

// A cancelled composition has no text, so no save shows the state after the wait of the Undo.
it.each(["the request", "the answer"])(
  "shows the save state again after a composition with no text during %s", async (time) => {
  const workspace = await renamed();
  const { server } = workspace;
  server.hold(UNDO);
  await undo();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  server.routes.set(UNDO, problem(404, "resource_unavailable"));
  server.undoEdits = false;
  await end(0);
  await applyImeComposition({ text: "ni", replacementStart: 4, replacementEnd: 4, selectionStart: 2, selectionEnd: 2 });
  if (time === "the answer") {
    server.release(UNDO);
    await expect.poll(() => workspace.shown().alert).toBe("这次没有撤销，请稍后再试。");
    expect(workspace.saveState()).toBe("saving");
  }
  await applyImeComposition({ operation: "cancel" });
  if (time === "the request") server.release(UNDO);
  await expect.poll(() => [workspace.saveState(), workspace.footer(), page(workspace).body]).toEqual(["saved", "", "Base"]);
  expect(server.undoKeys.length).toBe(1);
});

// Issue 2572: no save and no Undo comes before the composition.
it("shows the save state again after a composition with no text", async () => {
  const workspace = await open();
  await end(0);
  await applyImeComposition({ text: "ni", replacementStart: 4, replacementEnd: 4, selectionStart: 2, selectionEnd: 2 });
  await expect.poll(() => [workspace.saveState(), page(workspace).body]).toEqual(["saving", "Baseni"]);
  await applyImeComposition({ operation: "cancel" });
  await expect.poll(() => [workspace.saveState(), workspace.footer(), page(workspace).body]).toEqual(["saved", "", "Base"]);
  expect(count(workspace, AUTHOR_EDITS)).toBe(0);
});

it("reads the tree and shows no sentence when the lost answer after new input was of an Undo that applied", async () => {
  const workspace = await renamed();
  const goesOn = await losesFirst(workspace, true);
  await workspace.typeAtEnd("q");
  await shows(workspace, { body: "Baseq" });
  await goesOn();
  await shows(workspace, { body: "Baseq" });
  await expect.poll(workspace.saveState).toBe("saved");
  expect(keys(workspace)).toBe(1);
});

it("ends an Undo with no result when the page of the Project ends", async () => {
  const workspace = await oldLetter();
  workspace.server.lostUndo = 1;
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await workspace.reload();
  workspace.server.release(UNDO);
  await moment();
  await shows(workspace, { body: "Basex" });
  expect(workspace.server.undoKeys.length).toBe(1);
});

/** Time for a request that must not go out yet. */
const moment = () => new Promise((resolve) => { setTimeout(resolve, 300); });
const order = ({ server }: Workspace) => server.requests.filter((name) => name === UNDO || name === SWITCH);

it.each([["old text", oldLetter], ["a rename with a letter after it", renamed]])("opens another Chapter only after the result of a lost Undo: %s", async (name, prepare) => {
  const workspace = await prepare();
  const goesOn = await losesFirst(workspace, true);
  const typed = name !== "old text";
  if (typed) await workspace.typeAtEnd("q");
  await userEvent.click(workspace.button(CHAPTER_B));
  await moment();
  expect(order(workspace)).toEqual([UNDO]);
  await goesOn();
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable,
    workspace.button(CHAPTER_B).textContent]).toEqual(["Chapter B", false, true, "Chapter B"]);
  expect([order(workspace), workspace.server.texts[CHAPTER]!.body, workspace.shown().alert, workspace.footer()])
    .toEqual([[UNDO, UNDO, SWITCH], typed ? "Baseq" : "Base", undefined, ""]);
  await opens(workspace, "Chapter A");
  await shows(workspace, { body: typed ? "Baseq" : "Base" });
});

const opensOf = (chapter: string) => ({ button }: Workspace) => userEvent.click(button(chapter));
const [opensA, opensB, opensC] = [CHAPTER, CHAPTER_B, CHAPTER_C].map(opensOf) as [Act, Act, Act];
type Act = (workspace: Workspace) => Promise<unknown>;
it.each<[string, Act, Act, string[], string?]>([
  ["drops the click on another Chapter at a later deletion", opensB, deletesC, [REMOVE]],
  ["opens the clicked Chapter after a deletion that waits", deletesC, opensB, [REMOVE, SWITCH], CHAPTER_B],
  ["opens the Chapter of the last click", opensB, opensC, [SWITCH], CHAPTER_C],
  ["shows no sentence at the open Chapter while a deletion waits", deletesC, opensA, [REMOVE]],
  ["opens the Chapter of two clicks one time", opensB, opensB, [SWITCH], CHAPTER_B],
])("%s after a lost Undo", async (_name, first, later, sent, opened) => {
  const workspace = await renamed();
  const { server } = workspace;
  const goesOn = await losesFirst(workspace, false);
  await first(workspace);
  await later(workspace);
  await moment();
  expect(workspace.shown().alert).toBeUndefined();
  await goesOn();
  const commands = () => server.requests.filter((name) => [UNDO, SWITCH, REMOVE].includes(name));
  await expect.poll(commands).toEqual([UNDO, UNDO, ...sent]);
  await moment();
  expect([commands(), server.switches.map(([, to]) => to)]).toEqual([[UNDO, UNDO, ...sent], opened === undefined ? [] : [opened]]);
});

// Issue 2576: a read of an open that gets no answer ends as a failed one.
/** Only the first request with this name gets no answer. */
const once = (name: string) => {
  let left = 1;
  return (each: string) => each === name && left-- > 0;
};
describe("a read with no answer", () => {
  const laterText = async (silent: (name: string) => boolean) => {
    const workspace = await open();
    shortLimits();
    workspace.server.editElsewhere(CHAPTER);
    workspace.server.silent = silent;
    document.dispatchEvent(new Event("visibilitychange"));
    return workspace;
  };
  it("ends the open of a later text without the Project", async () => {
    const { root } = await laterText((name) => name === `GET ${P}`);
    await expect.poll(() => root.querySelector('section[role="alert"] h1')?.textContent).toBe("StoryOS 无法打开项目");
  });
  it("shows the later text with 需要处理 without the Editor Session", async () => {
    const workspace = await laterText((name) => name === SESSION_READ);
    await shows(workspace, { body: "Base~", editable: false, footer: "需要处理" });
  });
  it.each([["the Project", `GET ${P}`], ["the Editor Session", SESSION_READ]])(
    "shows the later text when the first read of %s has no answer", async (_name, read) => {
      await shows(await laterText(once(read)), { body: "Base~" });
    });
  it("keeps the input when the check at the front gets no Chapter, and the next check takes the later text", async () => {
    const workspace = await laterText((name) => name === `GET ${P}/chapters/${CHAPTER}`);
    await expect.poll(() => count(workspace, `GET ${P}/chapters/${CHAPTER}`)).toBeGreaterThan(1);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    expect(page(workspace)).toMatchObject({ body: "Base", editable: true, footer: "" });
    workspace.server.silent = undefined;
    document.dispatchEvent(new Event("visibilitychange"));
    await shows(workspace, { body: "Base~" });
  });
});

describe("a jump to another Chapter with no answer", () => {
  const jumps = [["a row of the contents", (workspace: Workspace) => userEvent.click(workspace.button(CHAPTER_C))],
    ["the return to a Chapter", () => click("[data-proposal-return]")]] as const;
  const rows = jumps.flatMap(([name, jump]) => [READ_C, SWITCH].map((request) => [name, request, jump] as const));
  const opened = async () => {
    const workspace = await openWorkspace((server) => {
      server.acceptEdits = true;
      seedRun(server, CHAPTER_C, [RETURN_C]);
    });
    await expect.poll(() => document.querySelector("[data-proposal-return]")).not.toBeNull();
    shortLimits();
    return workspace;
  };
  const at = (workspace: Workspace) => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable];
  it.each(rows)("opens the Chapter by %s after one silent %s", async (_name, request, jump) => {
    const workspace = await opened();
    workspace.server.silent = once(request);
    await jump(workspace);
    await expect.poll(() => at(workspace)).toEqual(["Chapter C", false, true]);
    expect(count(workspace, SWITCH)).toBe(request === SWITCH ? 2 : 1);
  });
  // The Server did a switch whose answers were lost. A selection in the contents then reads the Project, and a return keeps the
  // end of a result that is not known: no input until the next selection.
  it.each([[...rows[0]!, "Chapter A", true], [...rows[1]!, "Chapter C", true], [...rows[2]!, "Chapter A", true], [...rows[3]!, "Chapter A", false]] as const)(
    "ends a jump by %s with a silent %s, and the next click opens the Chapter", async (_name, request, jump, title, editable) => {
      const workspace = await opened();
      workspace.server.silent = (name) => name === request;
      await jump(workspace);
      await expect.poll(() => count(workspace, request)).toBe(2);
      await expect.poll(() => at(workspace)).toEqual([title, false, editable]);
      workspace.server.silent = undefined;
      await userEvent.click(workspace.button(CHAPTER_C));
      await expect.poll(() => at(workspace)).toEqual(["Chapter C", false, true]);
    });
});

it("goes on after an Undo whose tree read never answers", async () => {
  const workspace = await renamed();
  const { server } = workspace;
  shortLimits();
  server.silent = (name) => name === `GET ${P}/manuscript/tree`;
  await undo();
  await expect.poll(() => count(workspace, UNDO)).toBe(1);
  await deletesC();
  await expect.poll(() => count(workspace, REMOVE), { timeout: 8_000 }).toBe(1);
  await expect.poll(async () => { await opensB(workspace); return workspace.shown().title; }, { timeout: 8_000 }).toMatch(/^Chapter B/);
});

it.each<[string, Act, Act | undefined, string]>([["the selected Chapter", opensB, undefined, "Chapter B"],
  ["the Chapter that the author selects after the answer", opensB, opensC, "Chapter C"],
  ["the candidate that the author returns to", () => click("[data-proposal-return]"), undefined, "Chapter C"],
])("opens %s after a lost Undo that took the open one away", async (_name, first, later, title) => {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true });
    seedRun(server, CHAPTER_C, [RETURN_C]);
  });
  await userEvent.click(document.querySelector("[data-add-chapter]")!);
  await userEvent.click(document.querySelector('[data-chapter-placement="append"]')!);
  await userEvent.keyboard("Chapter D{Enter}");
  await expect.poll(() => [workspace.ready().title, workspace.shown().editable, workspace.footer()]).toEqual(["Chapter D", true, ""]);
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  const goesOn = await losesFirst(workspace, false);
  await first(workspace);
  await moment();
  workspace.server.hold(`GET ${P}`);
  await goesOn();
  await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);
  await later?.(workspace);
  await moment();
  // Nothing goes on beside the open of the next Chapter.
  expect([count(workspace, READ_B), count(workspace, READ_C)]).toEqual([0, 0]);
  workspace.server.release(`GET ${P}`);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable, workspace.shown().alert])
    .toEqual([title, false, true, undefined]);
  await moment();
  // The first switch is the open of the new Chapter.
  expect([keys(workspace), order(workspace)]).toEqual([1, [SWITCH, UNDO, UNDO, SWITCH]]);
});

import { expect, it } from "vitest";

import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHALLENGE, CHAPTER_B, SESSION_READ, UNDO, openWorkspace, useArrivalWorkspace }
  from "./chapter-arrival-harness.ts";
import { jsonResponse } from "./scenario.ts";
import { count, rename, undo } from "./undo-decision-page.ts";

// ADR 0160: an Author Undo has no Command Challenge request. The page sends it again with the same key until an answer
// tells what it did, and the editor does not stop.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
const UNDOING = "正在撤销…";
const open = () => openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true }); });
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
  ["a lost answer, and then a refusal of StoryOS", lost, problem(404, "resource_unavailable")],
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
  workspace.server.refuse.add(UNDO);
  await undo();
  await expect.poll(() => workspace.server.undoKeys.length).toBe(1);
  await workspace.reload();
  const sent = workspace.server.undoKeys.length;
  // Longer than the next pause.
  await new Promise((resolve) => { setTimeout(resolve, 700); });
  expect(workspace.server.undoKeys.length).toBe(sent);
});

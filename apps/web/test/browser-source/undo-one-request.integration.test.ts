import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { ACTIVITY, CHAPTER_B, CHAPTER_C, P, SESSION_READ, UNDO, VOLUME } from "./chapter-arrival-harness.ts";
import { ONE, PROPOSAL_READ, RECOVERY, ROUTES, cards, click, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";
import { OLD, PART, RENAME_B, UNCHANGED, accepted, body, end, heldUndo, noCardOnce, opens, rename, rests, start, undo } from "./undo-decision-page.ts";

// Issue 2676: each ⌘Z that goes to the Server is one request, and its answer has the state of the Editor Session.
useDecisionPage();

const rejected = async (workspace: Workspace) => {
  await click("[data-proposal-reject]");
  await expect.poll(cards).toEqual([]);
  await rests(workspace);
};
const laterIn = (title: string) => `无法撤销：最近的修改在《${title}》里，请先到那一章撤销。`;
/** An act that this page did not make, for example of another tab, in the Chapter `chapterId`. */
const elsewhere = (workspace: Workspace, chapterId = CHAPTER) => {
  const act = { back: false };
  workspace.server.moveTo(chapterId);
  workspace.server.act("plain", () => { act.back = true; });
  workspace.server.moveTo(CHAPTER);
  return act;
};
/** The requests of one press that ask about the Frontier or change it, and what the page then shows. */
async function press(workspace: Workspace) {
  const before = workspace.server.requests.length;
  await undo();
  await frames(5);
  await expect.poll(() => [workspace.saveState(), workspace.shown().editable, workspace.footer()]).toEqual(["saved", true, ""]);
  const names = [UNDO, SESSION_READ];
  return { requests: workspace.server.requests.slice(before).filter((name) => names.includes(name)),
    alert: workspace.shown().alert };
}
const APPLIED = { requests: [UNDO], alert: undefined };

it.each<[string, (workspace: Workspace) => Promise<unknown>]>([
  ["接受", (workspace) => accepted(workspace)],
  ["拒绝", rejected],
])("sends one request for the Undo of %s", async (_name, decide) => {
  const workspace = await start();
  await decide(workspace);
  expect(await press(workspace)).toEqual(APPLIED);
  expect([cards(), body(workspace)]).toEqual([PART, OLD]);
});

const [TREE, STATISTICS, CARDS] = [`GET ${P}/manuscript/tree`, `GET ${P}/manuscript/statistics`, `GET ${P}/chapters/${CHAPTER}/open-proposals`];
/** The open of the Project again, with its first reads. */
const OPEN = ["GET /api/v1/projects", `GET ${P}`, `GET ${P}/chapters/${CHAPTER}`, SESSION_READ, TREE, STATISTICS, CARDS, PROPOSAL_READ];
const inMenuOf = async (chapterId: string, row: string) => {
  await click(`[data-chapter-menu="${chapterId}"]`);
  await click(row);
};
const REMOVE = `DELETE ${P}/chapters/${CHAPTER_C}`;
it.each<{ act: string; fields?: object; acts: () => Promise<unknown>; sent: string[] }>([
  { act: "a rename", acts: () => rename(), sent: [RENAME_B, TREE, STATISTICS] },
  { act: "a move", acts: () => inMenuOf(CHAPTER_B, '[data-chapter-move="down"]'), sent: [RENAME_B, TREE, STATISTICS] },
  { act: "a delete of another Chapter", acts: async () => {
    await inMenuOf(CHAPTER_C, '[data-menu-row="delete"]');
    await click("[data-confirm-delete-chapter]");
  }, sent: [REMOVE, STATISTICS, ...OPEN] },
  { act: "a 拒绝", acts: () => click("[data-proposal-reject]"), sent: [ROUTES.reject, CARDS, PROPOSAL_READ] },
  { act: "a 撤回", fields: { ...ONE, ...RECOVERY }, acts: () => click("[data-proposal-withdraw]"),
    sent: [ROUTES.withdraw, "GET /api/v1/protocol", ...OPEN] },
])("sends one time each request of $act, and the next ⌘Z needs no read before it", async ({ fields, acts, sent }) => {
  const workspace = await start(fields, (server) => { server.deleteChapter = true; });
  await frames(5);
  const before = workspace.server.requests.length;
  // The time gives the reads of the Activity.
  const requests = () => workspace.server.requests.slice(before).filter((name) => name !== ACTIVITY).sort();
  await acts();
  await expect.poll(requests).toEqual([...sent].sort());
  await rests(workspace);
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  await frames(20);
  expect(requests()).toEqual([...sent].sort());
  expect(await press(workspace)).toEqual(APPLIED);
});

it("sends one request for each act of a press that goes on below a card that cannot come back", async () => {
  const act = { back: false };
  const workspace = await start(ONE, (server) => { server.act("plain", () => { act.back = true; }); });
  await rejected(workspace);
  noCardOnce(workspace.server);
  expect(await press(workspace)).toEqual({ requests: [UNDO, UNDO], alert: undefined });
  expect(act.back).toBe(true);
});

it("sends no request when the latest action is a 拒绝 of another Chapter", async () => {
  const workspace = await start();
  await rejected(workspace);
  await opens(workspace, "Chapter B");
  expect(await press(workspace)).toEqual({ requests: [], alert: laterIn("Chapter A") });
});

it("tells at the first press that an act of another tab is later, and takes it back at the second one", async () => {
  const workspace = await start(ONE, (server) => { server.act("plain"); });
  const act = elsewhere(workspace);
  await end(0);
  expect(await press(workspace)).toEqual({ requests: [UNDO], alert: UNCHANGED });
  expect(act.back).toBe(false);
  expect(await press(workspace)).toEqual(APPLIED);
  expect(act.back).toBe(true);
});

it("sends no second request for an act of another Chapter that the answer of the first one names", async () => {
  const workspace = await start();
  await accepted(workspace);
  const act = elsewhere(workspace, CHAPTER_B);
  expect(await press(workspace)).toEqual({ requests: [UNDO], alert: UNCHANGED });
  expect(await press(workspace)).toEqual({ requests: [], alert: laterIn("Chapter B") });
  expect(act.back).toBe(false);
});

const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
const createD = async () => {
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("Chapter D{Enter}");
};
const names = (workspace: Workspace) => Object.values(workspace.server.texts).map(({ title }) => title);
const [ALL, A_ONLY] = [["Chapter A", "Chapter B", "Chapter C"], "Chapter A"];

it.each([
  { name: "a rename", command: () => rename(), sent: RENAME_B, after: [A_ONLY, "Chapter B!", "Chapter C"] },
  { name: "a new Chapter", command: createD, sent: CREATE, after: [...ALL, "Chapter D"] },
])("keeps $name that comes during the Undo of a card that cannot come back", async ({ command, sent, after }) => {
  const act = { back: false };
  const workspace = await start(ONE, (server) => {
    server.deleteChapter = true;
    server.act("plain", () => { act.back = true; });
  });
  await rejected(workspace);
  await workspace.reload();
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await end(0);
  noCardOnce(workspace.server);
  workspace.server.hold(UNDO);
  const before = workspace.server.requests.length;
  const asked = () => workspace.server.requests.slice(before).filter((name) => [UNDO, sent].includes(name));
  await undo();
  await heldUndo(workspace);
  await command();
  await frames(5);
  // The command waits for the Undo that went out.
  expect(asked()).toEqual([UNDO]);
  workspace.server.release(UNDO);
  await expect.poll(() => names(workspace)).toEqual(after);
  await expect.poll(() => [workspace.shown().editable, workspace.saveState(), document.querySelector("[aria-busy]")]).toEqual([true, "saved", null]);
  expect(asked()).toEqual([UNDO, sent]);
  // The press does not go on after the later command.
  expect(act.back).toBe(false);
  // The page knows the number of the command, so the next press takes the command back with one request.
  await undo();
  await expect.poll(() => names(workspace)).toEqual(ALL);
  expect([asked(), act.back]).toEqual([[UNDO, sent, UNDO], false]);
});

it("sends no Undo with no network, and the author can type on", async () => {
  const workspace = await start(ONE, (server) => { server.act("plain"); });
  await end(2);
  const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    expect(await press(workspace)).toEqual({ requests: [], alert: UNCHANGED });
  } finally {
    network.mockRestore();
  }
  await userEvent.keyboard("!");
  await expect.poll(() => body(workspace)).toBe("Base\nSecond\nThird!");
});

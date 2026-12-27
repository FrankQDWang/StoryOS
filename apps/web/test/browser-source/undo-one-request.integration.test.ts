import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, SESSION_READ, UNDO } from "./chapter-arrival-harness.ts";
import { ONE, cards, click, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";
import { OLD, PART, UNCHANGED, accepted, body, end, noCardOnce, opens, rests, start, undo } from "./undo-decision-page.ts";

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

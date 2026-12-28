import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, P, RETURN_C, RUN, SWITCH, UNDO, seedRun } from "./chapter-arrival-harness.ts";
import { ONE, cards, click, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { jsonResponse } from "./scenario.ts";
import { NEW, OLD, PART, RENAME_B, UNCHANGED, accepted, answers, body, buttons, count, end, heldUndo, page, READY, rename, rests, serverText, start, undo }
  from "./undo-decision-page.ts";

// ADR 0164: an Author Undo is an entry of the queue of the page, so each later act goes after its result.
useDecisionPage();

const EXPORT = `POST ${P}/manuscript/exports`;
const MESSAGE = `POST ${P}/agent-runs`;
const title = ({ button }: Workspace) => button(CHAPTER_B).textContent;

/** A candidate of Chapter C, so that its Run has the return to it. The Run is not the one of the card in Chapter A. */
const withReturn = (server: Workspace["server"]) => {
  seedRun(server, CHAPTER_C, [RETURN_C]);
  const run = "018f0000-0000-7001-8000-000000000472";
  for (const [key, value] of Object.entries({ ...sessionStorage })) sessionStorage.setItem(key, String(value).replaceAll(RUN, run));
  server.run = { ...server.run!, run_id: run };
  server.acceptRuns = true;
  server.routes.set(EXPORT, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." }, 404));
};

// The letter ends the state 正在撤销…, and the Undo of the rename still has no answer.
it.each<[string, (workspace: Workspace) => Promise<unknown>, string]>([
  ["导出", async () => {
    await click("[data-export-entry]");
    await click("[data-export-start]");
  }, EXPORT],
  ["a message", async () => {
    await click('textarea[name="assistant-message"]');
    await userEvent.keyboard("Help.{Enter}");
  }, MESSAGE],
  ["a click on another Chapter", ({ button }) => userEvent.click(button(CHAPTER_B)), SWITCH],
  ["the return to a candidate in another Chapter", () => click("[data-proposal-return]"), SWITCH],
  ["a command of the tree", async () => {
    await click(`[data-chapter-menu="${CHAPTER_C}"]`);
    await click('[data-menu-row="rename"]');
    await userEvent.keyboard("{End}?{Enter}");
  }, `PATCH ${P}/chapters/${CHAPTER_C}`],
])("does %s after an Author Undo and the letter after it", async (_name, act, command) => {
  const workspace = await start(ONE, withReturn);
  await rename();
  await expect.poll(() => answers(workspace, [RENAME_B]).length).toBe(1);
  await rests(workspace);
  // The Server took the rename back, and only its answer is late.
  workspace.server.holdAnswer(UNDO);
  await undo();
  await heldUndo(workspace);
  await end(2);
  await userEvent.keyboard("q");
  await expect.poll(() => serverText(workspace)).toBe(`${OLD}q`);
  const before = count(workspace, command);
  await act(workspace);
  await frames(10);
  expect([count(workspace, command) - before, title(workspace), workspace.shown().alert])
    .toEqual([0, "Chapter B!", undefined]);
  workspace.server.release(UNDO);
  await expect.poll(() => count(workspace, command) - before).toBeGreaterThan(0);
  await expect.poll(() => title(workspace)).toBe("Chapter B");
  expect(serverText(workspace)).toBe(`${OLD}q`);
});

/** The decision, and the page after it. */
const DECISIONS = {
  接受: { decide: accepted, text: NEW },
  拒绝: { decide: async (workspace: Workspace) => {
    await click("[data-proposal-reject]");
    await expect.poll(cards).toEqual([]);
    await rests(workspace);
  }, text: OLD },
};
const orders = (Object.keys(DECISIONS) as (keyof typeof DECISIONS)[]).flatMap((decision) => [[decision, true], [decision, false]] as const);

it.each(orders)("shows what the Server has after the Undo of %s with no answer at all: it applied is %s", async (decision, applied) => {
  const { decide, text } = DECISIONS[decision];
  const workspace = await start();
  const { server } = workspace;
  await decide(workspace);
  if (applied) server.lostUndo = 3;
  else server.refuse.add(UNDO);
  await undo();
  await expect.poll(() => server.undoKeys.length).toBe(3);
  if (applied) {
    await expect.poll(() => [...page(workspace), buttons()]).toEqual([OLD, PART, OLD, "saved", true, "", undefined, READY]);
  } else {
    await expect.poll(() => page(workspace)).toEqual([text, [], text, "saved", true, "", UNCHANGED]);
    // The next press is the same command.
    server.refuse.clear();
    await undo();
    await expect.poll(() => [...page(workspace), buttons()]).toEqual([OLD, PART, OLD, "saved", true, "", undefined, READY]);
  }
  expect(new Set(server.undoKeys).size).toBe(1);
  // The page goes on from the text of the Server.
  await end(2);
  await userEvent.keyboard("z");
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([`${OLD}z`, "saved"]);
});

it("ends each press behind an Undo whose result came with no answer, with a sentence", async () => {
  const workspace = await start();
  await rename();
  await expect.poll(() => answers(workspace, [RENAME_B]).length).toBe(1);
  await accepted(workspace);
  workspace.server.lostUndo = 3;
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await undo();
  workspace.server.release(UNDO);
  await expect.poll(() => page(workspace)).toEqual([OLD, PART, OLD, "saved", true, "", UNCHANGED]);
  expect([title(workspace), new Set(workspace.server.undoKeys).size]).toEqual(["Chapter B!", 1]);
});

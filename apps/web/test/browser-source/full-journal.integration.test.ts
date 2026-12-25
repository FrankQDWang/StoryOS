import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { readJournalSnapshot } from "../../src/local-edit-journal.ts";
import { INPUT_BOUND_STOP_MESSAGE } from "../../src/stage1-view.tsx";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { ACTIVITY, AUTHOR_EDITS, CHALLENGE, CHAPTER_B, asksToStay, journalFaults, openWorkspace, refusedActivity,
  refusedChallenge } from "./chapter-arrival-harness.ts";
import { ONE, open as openPage, useDecisionPage } from "./decision-page.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2579: the Local Edit Journal is full while a save gets no answer. The product limit is 2,400 inputs. This file
// has a limit of 12, because the page needs minutes to write 2,400.
const LIMIT = 12;
vi.mock("../../src/journal-working-set.ts", async (original) => ({ ...await original<object>(), MAX_WORKING_JOURNAL_ITEMS: 12 }));
useDecisionPage();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const letters = (from: number, count: number) => Array.from({ length: count }, (_, index) => LETTERS[(from + index) % 26]).join("");
const page = (workspace: Workspace) => [workspace.shown().body, workspace.shown().editable, workspace.saveState(),
  workspace.shown().alert, asksToStay(), workspace.failure()];
/** Types each letter as one input. */
const type = async (workspace: Workspace, text: string) => {
  focusManuscriptEnd(workspace.editor(), window);
  for (const letter of text) {
    document.execCommand("insertText", false, letter);
    // The editor reads the letter before the next one.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
};
const records = async (workspace: Workspace) => (await readJournalSnapshot(workspace.workspace())).records.length;
/** Fills the Journal while the Challenge gets no answer. */
async function openFull() {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true, keepsOutcomes: true }); });
  workspace.server.refuse.add(CHALLENGE);
  await type(workspace, letters(0, 1));
  await expect.poll(() => workspace.server.saveKeys.length).toBeGreaterThan(0);
  await type(workspace, letters(1, LIMIT - 1));
  await expect.poll(() => page(workspace)).toEqual([`Base${letters(0, LIMIT)}`, true, "saving", undefined, false, ""]);
  expect(await records(workspace)).toBe(LIMIT);
  return workspace;
}
async function saves(workspace: Workspace, body: string) {
  workspace.server.refuse.delete(CHALLENGE);
  await expect.poll(() => page(workspace), { timeout: 30_000 }).toEqual([body, true, "saved", undefined, false, ""]);
  expect(workspace.server.texts[CHAPTER]!.body).toBe(body);
}

it("keeps the input after a full Journal in memory, stops after 240 more, and goes on with no load when the input of the Journal is saved", async () => {
  const workspace = await openFull();
  await type(workspace, letters(LIMIT, 1));
  // The letter shows, and the browser asks before the tab closes.
  await expect.poll(() => page(workspace)).toEqual([`Base${letters(0, LIMIT + 1)}`, true, "saving", undefined, true, ""]);
  await type(workspace, letters(LIMIT + 1, 239));
  await expect.poll(() => page(workspace)).toEqual([`Base${letters(0, LIMIT + 240)}`, true, "saving", undefined, true, ""]);
  await type(workspace, letters(LIMIT + 240, 1));
  const body = `Base${letters(0, LIMIT + 241)}`;
  await expect.poll(() => page(workspace)).toEqual([body, false, "needs_attention", INPUT_BOUND_STOP_MESSAGE, true, ""]);
  expect(await records(workspace)).toBe(LIMIT);
  // A click on another Chapter tries one time and is refused. Its sentence does not come back after the stop.
  const tries = workspace.server.requests.length;
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.requests.length).toBeGreaterThan(tries);
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  await expect.poll(() => workspace.shown()).toEqual({ title: "Chapter A", body, editable: false, alert: INPUT_BOUND_STOP_MESSAGE });
  // The first save has its answer, and the Journal has no room yet. The sentence stays with the stop.
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  server.refuse.delete(CHALLENGE);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS), { timeout: 5_000 }).toBe(true);
  server.release(AUTHOR_EDITS);
  server.hold(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS), { timeout: 5_000 }).toBe(true);
  expect([server.texts[CHAPTER]!.body, ...page(workspace)]).toEqual(["Basea", body, false, "needs_attention", INPUT_BOUND_STOP_MESSAGE, true, ""]);
  server.release(AUTHOR_EDITS);
  // No letter is lost, and the author types on.
  await saves(workspace, body);
  await type(workspace, "!");
  await saves(workspace, `${body}!`);
}, 60_000);

it("shows the text of a full Journal after a load, and takes a letter before the first save has its answer", async () => {
  const workspace = await openFull();
  await workspace.reload(true);
  const body = `Base${letters(0, LIMIT)}`;
  await expect.poll(() => page(workspace)).toEqual([body, true, "saving", undefined, false, ""]);
  await type(workspace, "!");
  await expect.poll(() => page(workspace)).toEqual([`${body}!`, true, "saving", undefined, true, ""]);
  await saves(workspace, `${body}!`);
}, 60_000);

it.each([["the Server refuses the save", "StoryOS command failed with HTTP 422"],
  ["the Journal does not read", "The read of the Journal failed."],
  ["the Journal does not write", "The write of the Journal failed."]])(
  "ends the sentence of the input bound when no save goes again: %s", async (end, failure) => {
    const workspace = await openFull();
    await type(workspace, letters(LIMIT, 241));
    await expect.poll(() => workspace.shown().alert).toBe(INPUT_BOUND_STOP_MESSAGE);
    if (end.startsWith("the Server")) workspace.server.challengeAnswer = refusedChallenge;
    else journalFaults[end.endsWith("read") ? "snapshotRead" : "appendWrite"] = true;
    workspace.server.refuse.delete(CHALLENGE);
    await expect.poll(() => page(workspace), { timeout: 10_000 })
      .toEqual([`Base${letters(0, LIMIT + 241)}`, false, "needs_attention", undefined, true, failure]);
  }, 60_000);

it("stays stopped after the end of the input bound when a refused Activity read also stopped the editor", async () => {
  const workspace = await openFull();
  await type(workspace, letters(LIMIT, 241));
  await expect.poll(() => workspace.shown().alert).toBe(INPUT_BOUND_STOP_MESSAGE);
  // The Activity read after the first save gets a refusal, and each later one an answer. The saves go on.
  workspace.server.routes.set(ACTIVITY, () => {
    workspace.server.routes.delete(ACTIVITY);
    return refusedActivity();
  });
  workspace.server.refuse.delete(CHALLENGE);
  const body = `Base${letters(0, LIMIT + 241)}`;
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, asksToStay()], { timeout: 30_000 }).toEqual([body, false]);
  await expect.poll(() => [...page(workspace), workspace.activity()]).toEqual([body, false, "needs_attention", undefined, false,
    "活动流无法同步", "活动流无法同步"]);
}, 60_000);

it("takes a letter after a load that settled the last save of a full Journal", async () => {
  const workspace = await openFull();
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  server.refuse.delete(CHALLENGE);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  // The Server does the second save, and no answer of it arrives before the load.
  server.release(AUTHOR_EDITS);
  server.hold(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS), { timeout: 5_000 }).toBe(true);
  Object.assign(server, { lostEdits: 1, hidesOutcomes: true });
  server.release(AUTHOR_EDITS);
  const body = `Base${letters(0, LIMIT)}`;
  await expect.poll(() => server.texts[CHAPTER]!.body).toBe(body);
  await workspace.reload(true);
  server.hidesOutcomes = false;
  await workspace.reload(true);
  await expect.poll(() => page(workspace)).toEqual([body, true, "saved", undefined, false, ""]);
  expect(await records(workspace)).toBe(LIMIT);
  await type(workspace, "!");
  await saves(workspace, `${body}!`);
}, 60_000);

it("does not try the input in memory again at each letter, and keeps the time of the next try when the tab comes to the front", async () => {
  const workspace = await openFull();
  await type(workspace, letters(LIMIT, 1));
  await expect.poll(asksToStay).toBe(true);
  // The next try is two seconds away.
  const tries = workspace.server.saveKeys.length;
  await expect.poll(() => workspace.server.saveKeys.length, { timeout: 10_000 }).toBeGreaterThan(Math.max(tries, 3));
  const before = workspace.server.saveKeys.length;
  // A read of the Journal would stop the editor.
  journalFaults.snapshotRead = true;
  await type(workspace, letters(LIMIT + 1, 3));
  document.dispatchEvent(new Event("visibilitychange"));
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  journalFaults.snapshotRead = false;
  const body = `Base${letters(0, LIMIT + 4)}`;
  expect([...page(workspace), workspace.server.saveKeys.length]).toEqual([body, true, "saving", undefined, true, "", before]);
  await saves(workspace, body);
}, 60_000);

it.each(["conflicts", "is refused", "finds that another tab deleted the Chapter"])("puts the letters in a candidate that are only in memory into the list when a save %s", async (end) => {
  const workspace = await openPage(ONE, (server) => { Object.assign(server, { sessionBases: true, keepsOutcomes: true }); });
  const { server } = workspace;
  server.refuse.add(CHALLENGE);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}");
  const text = letters(0, LIMIT + 3);
  for (const letter of text) await userEvent.keyboard(letter);
  const card = () => document.querySelector(".block-proposal-text")?.textContent;
  await expect.poll(() => [card(), asksToStay()]).toEqual([`First new.${text}`, true]);
  await expect.poll(() => records(workspace)).toBe(LIMIT);
  const deleted = end.includes("deleted");
  if (deleted) server.deleteElsewhere(CHAPTER);
  else Object.assign(server, end === "conflicts" ? { editConflict: "proposal_head_present" } : { editRefusal: "invalid_selection" });
  server.refuse.delete(CHALLENGE);
  await expect.poll(() => [...document.querySelectorAll("[data-local-recovery-text]")].map((row) => row.textContent), { timeout: 10_000 })
    .toEqual([`First new.${text}`]);
  await expect.poll(() => [card(), workspace.shown().editable, asksToStay()]).toEqual([deleted ? undefined : "First new.", true, false]);
}, 60_000);

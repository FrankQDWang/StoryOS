import { expect, it, vi } from "vitest";

import { readJournalSnapshot } from "../../src/local-edit-journal.ts";
import { INPUT_BOUND_STOP_MESSAGE } from "../../src/stage1-view.tsx";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { CHALLENGE, asksToStay, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2579: the Local Edit Journal is full while a save gets no answer. The product limit is 2,400 inputs. This file
// has a limit of 12, because the page needs minutes to write 2,400.
const LIMIT = 12;
vi.mock("../../src/journal-working-set.ts", async (original) => ({ ...await original<object>(), MAX_WORKING_JOURNAL_ITEMS: 12 }));
useArrivalWorkspace();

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
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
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

it("keeps the input after a full Journal in memory, stops after 240 more, and goes on with no load when the save has its answer", async () => {
  const workspace = await openFull();
  await type(workspace, letters(LIMIT, 1));
  // The letter shows, and the browser asks before the tab closes.
  await expect.poll(() => page(workspace)).toEqual([`Base${letters(0, LIMIT + 1)}`, true, "saving", undefined, true, ""]);
  await type(workspace, letters(LIMIT + 1, 239));
  await expect.poll(() => page(workspace)).toEqual([`Base${letters(0, LIMIT + 240)}`, true, "saving", undefined, true, ""]);
  await type(workspace, letters(LIMIT + 240, 1));
  const body = `Base${letters(0, LIMIT + 241)}`;
  await expect.poll(() => page(workspace)).toEqual([body, false, "needs_attention", INPUT_BOUND_STOP_MESSAGE, true, "Manual input queue limit failed"]);
  expect(await records(workspace)).toBe(LIMIT);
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

import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { AUTHOR_EDITS, UNDO } from "./chapter-arrival-harness.ts";
import { ONE, RECOVERY, cards, click, open, useDecisionPage } from "./decision-page.ts";

// Issue 2603: with no Author Undo Frontier at the load and no act that the page knows, ⌘Z sends nothing. An act of this
// page that the Server answered counts as an act, also when the Project does not open again after it.
useDecisionPage();

const undoKey = () => userEvent.keyboard("{Meta>}z{/Meta}");
const candidate = () => document.querySelector<HTMLElement>(".block-proposal-text")?.textContent;
const openWithNoAct = async (fields: object = ONE) => {
  const workspace = await open(fields, (server) => { server.undoEdits = true; });
  await undoKey();
  const sends = (name: string) => workspace.server.requests.filter((request) => request === name).length;
  expect([sends(UNDO), sends(AUTHOR_EDITS)]).toEqual([0, 0]);
  return { workspace, sends };
};

it("gives the candidate back at ⌘Z after 撤回 as the first act", async () => {
  const { workspace, sends } = await openWithNoAct({ ...ONE, ...RECOVERY });
  await click("[data-proposal-withdraw]");
  await expect.poll(() => [cards().length, workspace.saveState(), workspace.shown().editable]).toEqual([0, "saved", true]);
  await undoKey();
  await expect.poll(() => [cards().length, candidate(), sends(UNDO)]).toEqual([1, "First new.", 1]);
});

it("takes a letter in a candidate back at ⌘Z when it is the first act", async () => {
  const { workspace, sends } = await openWithNoAct();
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}!");
  await expect.poll(() => [candidate(), workspace.saveState(), sends(AUTHOR_EDITS)]).toEqual(["First new.!", "saved", 1]);
  await undoKey();
  await expect.poll(() => [candidate(), workspace.saveState(), sends(AUTHOR_EDITS)]).toEqual(["First new.", "saved", 2]);
  await workspace.reload();
  await expect.poll(candidate).toBe("First new.");
});

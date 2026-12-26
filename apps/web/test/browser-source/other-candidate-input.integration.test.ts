import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { AUTHOR_EDITS, asksToStay, refusedSave } from "./chapter-arrival-harness.ts";
import { FIRST_PART, OTHER_PART, PROPOSAL_READ, THIRD_PART, TWO, open as openPage, suggestOther, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2597: the save of one candidate does not stop the input in another open candidate.
useDecisionPage();

const parts = () => [...document.querySelectorAll<HTMLElement>(".block-proposal-text")];
const texts = () => parts().map((part) => part.textContent);
/** Two parts of one Proposal, and one part of another Proposal. */
async function open(fields: object = {}) {
  const workspace = await openPage({ ...TWO, bundle_policy: "none" }, (server) => {
    Object.assign(server, { undoEdits: true }, fields);
    suggestOther(server);
  });
  await saves(workspace, ["First new.", "Second new.", "Third new."]);
  return workspace;
}
const typeIn = async (part: number, text: string) => {
  const editor = () => document.querySelector<HTMLElement>("[data-manuscript-editor]");
  await expect.poll(() => [parts().length, editor()?.isContentEditable]).toEqual([3, true]);
  // The caret goes there with no click: the editor takes fast clicks at one place as a double click, which selects text.
  // For 50 ms after a new card, the editor library puts back a caret that a script moved.
  await expect.poll(async () => {
    editor()!.focus();
    getSelection()!.selectAllChildren(parts()[part]!);
    getSelection()!.collapseToEnd();
    await frames(2);
    // A card takes no input until the page has read its Proposal.
    return [parts()[part]!.isContentEditable, parts()[part]!.contains(getSelection()!.anchorNode)];
  }).toEqual([true, true]);
  await userEvent.keyboard(text);
};
const isHeld = ({ server }: Workspace, name = AUTHOR_EDITS) => expect.poll(() => server.isHeld(name)).toBe(true);
/** The page gets to the texts `expected`, with each of them saved. */
const saves = (workspace: Workspace, expected: string[], timing = {}) => expect.poll(() => [texts(), workspace.saveState(),
  workspace.shown().editable, workspace.failure()], timing).toEqual([expected, "saved", true, ""]);
/** The Server does not give the result of the save back, and the author keeps the text. */
async function keeps({ server }: Workspace) {
  await expect.poll(() => document.querySelector("[data-local-recovery-continue]")).not.toBeNull();
  server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
}

it.each([["another part", 1, OTHER_PART], ["another Proposal", 2, THIRD_PART]] as const)(
  "shows and saves the letters in %s from the time of the save of the first candidate", async (_name, part, { operation_id: other }) => {
    const workspace = await open();
    const { server } = workspace;
    const heads = () => [server.lists[CHAPTER], server.derived[0]![1]];
    const [first, second] = [FIRST_PART.operation_id, other];
    const before = heads();
    server.hold(AUTHOR_EDITS);
    await typeIn(0, "a");
    await isHeld(workspace);
    await typeIn(part, "bc");
    await typeIn(0, "d");
    const all = ["First new.ad", "Second new.", "Third new."];
    all[part] += "bc";
    expect([texts(), server.editRequests.length]).toEqual([all, 0]);
    server.release(AUTHOR_EDITS);
    await saves(workspace, all);
    // Each save names the Revision that the save before it made, in the order of the input.
    const targets = server.editRequests.map((request) => request.proposal_target as { operation_id: string; revision_id: string });
    expect(targets.map((target) => target.operation_id)).toEqual([first, second, first]);
    const own = part === 1 ? targets : [targets[0]!, targets[2]!];
    expect([own[0]!.revision_id, new Set([...own.map((target) => target.revision_id), heads()[0]]).size]).toEqual([before[0], own.length + 1]);
    expect(heads()[1] === before[1]).toBe(part === 1);
    await workspace.reload();
    await saves(workspace, all);
  });

it("keeps the letters in the second part over a reload when the save of the first one stops the editor", async () => {
  const workspace = await open();
  workspace.server.hold(AUTHOR_EDITS);
  await typeIn(0, "a");
  await isHeld(workspace, AUTHOR_EDITS);
  await typeIn(1, "bc");
  workspace.server.saveAnswer = refusedSave;
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(workspace.footer).toBe("需要处理");
  expect(texts()).toEqual(["First new.a", "Second new.bc", "Third new."]);
  await expect.poll(asksToStay).toBe(false);
  workspace.server.saveAnswer = undefined;
  await workspace.reload();
  await saves(workspace, ["First new.a", "Second new.bc", "Third new."]);
});

it("puts the letters of each candidate into its own row when the Server refuses the save of the first one", async () => {
  const workspace = await open({ sessionBases: true });
  const { server } = workspace;
  server.editRefusal = "invalid_selection";
  server.holdAnswer(AUTHOR_EDITS);
  await typeIn(0, "a");
  await isHeld(workspace);
  await typeIn(1, "b");
  await typeIn(2, "c");
  server.editRefusal = undefined;
  server.release(AUTHOR_EDITS);
  const rows = () => [...document.querySelectorAll("[data-local-recovery-text]")].map((row) => row.textContent).sort();
  await expect.poll(rows).toEqual(["First new.a", "Second new.b", "Third new.c"]);
  await saves(workspace, ["First new.", "Second new.", "Third new."]);
});

/** The author kept the text `First new.k`, and then saved the letter `a`. */
async function savedBesideKeptText(workspace: Workspace) {
  await keptBefore(workspace);
  await saves(workspace, ["First new.", "Second new.", "Third new."]);
  await typeIn(0, "a");
  await saves(workspace, ["First new.a", "Second new.", "Third new."]);
  await workspace.reload();
  await saves(workspace, ["First new.a", "Second new.", "Third new."]);
}
async function keptBefore(workspace: Workspace) {
  workspace.server.reconfirmEdits = true;
  await typeIn(0, "k");
  await keeps(workspace);
}
// What came before the letter `n` in the first candidate, with the texts of the page after it. The Journal still has an
// earlier record of that candidate, and its text is not always the text before the letter.
const EARLIER: Record<string, readonly [(workspace: Workspace) => Promise<void>, string, string]> = {
  "the author kept an earlier letter": [keptBefore, "First new.", "Second new."],
  "another tab changed the candidate": [async (workspace) => {
    await savedBesideKeptText(workspace);
    await workspace.server.editCandidateElsewhere(FIRST_PART.operation_id, "X");
    await workspace.reload();
  }, "XFirst new.a", "Second new."],
  "⌘Z after a load took a saved letter back": [async (workspace) => {
    await savedBesideKeptText(workspace);
    document.querySelector<HTMLElement>("[data-manuscript-editor]")!.focus();
    await userEvent.keyboard("{Meta>}z{/Meta}");
  }, "First new.", "Second new."],
  "the author kept letters from before and after a letter in another part": [async (workspace) => {
    const { server } = workspace;
    server.holdAnswer(AUTHOR_EDITS);
    await typeIn(0, "a");
    await isHeld(workspace);
    for (const [part, letter] of [[0, "b"], [1, "c"], [0, "d"]] as const) await typeIn(part, letter);
    server.reconfirmEdits = true;
    server.release(AUTHOR_EDITS);
    await keeps(workspace);
  }, "First new.a", "Second new."],
  "a load came between the save of another part and that of an earlier letter": [async (workspace) => {
    const { server } = workspace;
    server.hold(AUTHOR_EDITS);
    await typeIn(1, "p");
    await isHeld(workspace);
    await typeIn(0, "a");
    server.hold(AUTHOR_EDITS);
    server.release(AUTHOR_EDITS);
    await isHeld(workspace, AUTHOR_EDITS);
    await workspace.reload();
    server.holdAnswer(AUTHOR_EDITS);
    server.release(AUTHOR_EDITS);
    await isHeld(workspace);
  }, "First new.a", "Second new.p"],
};
it.each(Object.keys(EARLIER))("takes and saves a letter in a candidate during a save after %s", async (name) => {
  const workspace = await open();
  const { server } = workspace;
  const [earlier, first, second] = EARLIER[name]!;
  await earlier(workspace);
  await expect.poll(texts).toEqual([first, second, "Third new."]);
  if (!server.isHeld(AUTHOR_EDITS)) {
    await saves(workspace, [first, second, "Third new."]);
    server.hold(AUTHOR_EDITS);
    await typeIn(2, "f");
    await isHeld(workspace);
  }
  const all = [`${first}n`, second, texts()[2]!];
  await typeIn(0, "n");
  expect(texts()).toEqual(all);
  server.release(AUTHOR_EDITS);
  await saves(workspace, all);
  await workspace.reload();
  await saves(workspace, all);
});

// The Server applied the save of the first candidate, and the page does not know it. The card of each part of that Proposal
// has the new Revision, so it shows the text of the Server with no `b`.
it.each([["the same part", 0], ["another part", 1]] as const)(
  "takes no letter in %s after a load until the result of the save of the first candidate arrives", async (_name, part) => {
    const workspace = await open();
    const { server } = workspace;
    server.holdAnswer(AUTHOR_EDITS);
    await typeIn(0, "a");
    await isHeld(workspace);
    await typeIn(part, "b");
    await expect.poll(asksToStay).toBe(false);
    server.hidesOutcomes = true;
    await workspace.reload();
    const all = ["First new.a", "Second new.", "Third new."];
    await expect.poll(texts).toEqual(all);
    await typeIn(part, "c");
    await typeIn(2, "n");
    all[2] += "n";
    expect([texts(), workspace.shown().editable]).toEqual([all, true]);
    server.hidesOutcomes = false;
    all[part] += "b";
    // Two steps, each with the typing pause before it: the result of the first save, and then the save of `b`.
    await saves(workspace, all, { timeout: 10_000 });
    await typeIn(part, "d");
    all[part] += "d";
    await saves(workspace, all);
    await workspace.reload();
    await saves(workspace, all);
  });

it("takes no letter in a candidate after a load at a save that needs a reconfirmation", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.reconfirmEdits = true;
  await workspace.typeAtEnd("x");
  await expect.poll(workspace.footer).toBe("需要处理");
  server.reconfirmEdits = false;
  await workspace.reload();
  const page = () => [texts(), workspace.footer(), workspace.shown().editable, workspace.failure()];
  const stopped = [["First new.", "Second new.", "Third new.x"], "需要处理", true, ""];
  await expect.poll(page).toEqual(stopped);
  await typeIn(0, "a");
  await typeIn(2, "n");
  await expect.poll(asksToStay).toBe(false);
  expect([page(), server.requests.filter((name) => name === AUTHOR_EDITS).length]).toEqual([stopped, 1]);
});

// The end of a save reads the Proposal again. This read is slow, so it comes with the next save in it, before the answer of
// that save. The author types all the time, also in one candidate only.
it.each([["the same part", 0], ["another part", 1]] as const)(
  "keeps each letter in %s when a read of the Proposal comes before the answer of the save that it has", async (_name, part) => {
    const workspace = await open();
    const { server } = workspace;
    server.holdAnswer(AUTHOR_EDITS);
    await typeIn(0, "a");
    await isHeld(workspace);
    await typeIn(part, "b");
    server.hold(PROPOSAL_READ);
    server.release(AUTHOR_EDITS);
    server.holdAnswer(AUTHOR_EDITS);
    await isHeld(workspace, PROPOSAL_READ);
    await isHeld(workspace);
    await typeIn(part, "c");
    await expect.poll(asksToStay).toBe(false);
    server.release(PROPOSAL_READ);
    await frames(5);
    await typeIn(part, "d");
    const all = ["First new.a", "Second new.", "Third new."];
    all[part] += "bcd";
    expect([texts(), workspace.shown().editable]).toEqual([all, true]);
    server.release(AUTHOR_EDITS);
    await saves(workspace, all);
    await workspace.reload();
    await saves(workspace, all);
  });

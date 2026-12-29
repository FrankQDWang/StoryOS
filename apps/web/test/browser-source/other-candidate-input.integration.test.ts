import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { AUTHOR_EDITS, P, asksToStay, refusedSave } from "./chapter-arrival-harness.ts";
import { FIRST_PART, OTHER_PART, PROPOSAL_READ, ROUTES, THIRD_PART, TWO, click, open as openPage, suggestOther, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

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
const typeIn = async (part: number, text: string, shown = 3) => {
  const editor = () => document.querySelector<HTMLElement>("[data-manuscript-editor]");
  await expect.poll(() => [parts().length, editor()?.isContentEditable]).toEqual([shown, true]);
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

// The page reads the other Proposal with no end, or its read fails for good. A letter does not wait for that read. Only the decisions need that read.
it.each(["has no answer", "fails"])("saves a letter in a candidate while the read of another Proposal %s", async (end) => {
  const workspace = await openPage({ ...TWO, bundle_policy: "none" }, (server) => { Object.assign(server, { undoEdits: true }); });
  const { server } = workspace;
  await expect.poll(texts).toEqual(["First new.", "Second new."]);
  // The other suggestion comes after the first cards, and the save of a letter starts the read of the list.
  suggestOther(server);
  const read = `GET ${P}/proposals/${server.derived[0]![0]}`;
  if (end === "fails") server.routes.set(read, () => jsonResponse({}, 404));
  else server.hold(read);
  await typeIn(0, "a", 2);
  await expect.poll(() => server.requests.includes(read)).toBe(true);
  const accept = () => document.querySelector("[data-proposal-accept]:not(:disabled)");
  await typeIn(0, "b", 2);
  await saves(workspace, ["First new.ab", "Second new."]);
  expect([accept(), server.unexpected]).toEqual([null, []]);
  if (end === "fails") return;
  server.release(read);
  await saves(workspace, ["First new.ab", "Second new.", "Third new."]);
  await expect.poll(accept).not.toBeNull();
});

// The Server answers the decision after the letter. `part-decision-letters` has the letters in the Proposal of the decision.
it.each(["accept", "reject"] as const)("saves a letter in the candidate of another Proposal between the press of %s and its answer", async (way) => {
  const workspace = await open({ undoEdits: true });
  const { server } = workspace;
  server.hold(ROUTES[way]);
  await click(`[data-proposal-operation-id="${FIRST_PART.operation_id}"] [data-proposal-${way}]`);
  await expect.poll(() => server.isHeld(ROUTES[way])).toBe(true);
  const takes = () => parts().map((part) => part.isContentEditable);
  await expect.poll(() => [texts(), takes()]).toEqual([["Second new.", "Third new."], [true, true]]);
  await typeIn(1, "b", 2);
  expect([texts(), server.editRequests.length]).toEqual([["Second new.", "Third new.b"], 0]);
  server.release(ROUTES[way]);
  await saves(workspace, ["Second new.", "Third new.b"]);
  await expect.poll(takes).toEqual([true, true]);
  await workspace.reload();
  await saves(workspace, ["Second new.", "Third new.b"]);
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

it("puts the letters of one candidate into the list when the Server refuses its save, and saves the ones of the others", async () => {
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
  await expect.poll(rows).toEqual(["First new.a"]);
  await saves(workspace, ["First new.", "Second new.b", "Third new.c"]);
});

async function savedLetter(workspace: Workspace) {
  await typeIn(0, "a");
  await saves(workspace, ["First new.a", "Second new.", "Third new."]);
  await workspace.reload();
  await saves(workspace, ["First new.a", "Second new.", "Third new."]);
}
// What came before the letter `n` in the first candidate, with the texts of the page after it.
const EARLIER: Record<string, readonly [(workspace: Workspace) => Promise<void>, string, string]> = {
  "another tab changed the candidate": [async (workspace) => {
    await savedLetter(workspace);
    await workspace.server.editCandidateElsewhere(FIRST_PART.operation_id, "X");
    await workspace.reload();
  }, "XFirst new.a", "Second new."],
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

// The Server applied the save of the first candidate, and the page does not know it. The card of that part has the new
// Revision, so it shows the text of the Server with no `b`, and it takes no letter. The text of another part did not change,
// so its `b` shows, and it takes the next letter.
it.each([["the same part", 0], ["another part", 1]] as const)(
  "loses no letter that shows in %s after a load before the result of the save of the first candidate", async (_name, part) => {
    const workspace = await open();
    const { server } = workspace;
    server.holdAnswer(AUTHOR_EDITS);
    await typeIn(0, "a");
    await isHeld(workspace);
    await typeIn(part, "b");
    await expect.poll(asksToStay).toBe(false);
    server.hidesOutcomes = true;
    await workspace.reload();
    const all = ["First new.a", part === 0 ? "Second new." : "Second new.b", "Third new."];
    await expect.poll(texts).toEqual(all);
    await typeIn(part, "c");
    if (part === 1) all[part] += "c";
    await typeIn(2, "n");
    all[2] += "n";
    expect([texts(), workspace.shown().editable]).toEqual([all, true]);
    server.hidesOutcomes = false;
    if (part === 0) all[part] += "b";
    // Two steps, each with the typing pause before it: the result of the first save, and then the save of `b`.
    await saves(workspace, all, { timeout: 10_000 });
    await typeIn(part, "d");
    all[part] += "d";
    await saves(workspace, all);
    await workspace.reload();
    await saves(workspace, all);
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

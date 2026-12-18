import { act } from "react";
import { expect, it } from "vitest";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import { recordPages } from "./at-click-support.ts";
import { CHALLENGE, CHAPTER_B, READ_B, UNDO, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";

// The sentence `正在撤销…` of an Author Undo shows in the save state line from the key to the end of the Undo
// (ADR 0123, #2303). Each end shows the page of `main`.

useArrivalWorkspace();

const UNDOING = "正在撤销…";
const compensated = { ...undoFixture, project: { ...undoFixture.project,
  open: { kind: "current_chapter", current_chapter_id: CHAPTER } } };
// An Undo with no effect has the receipt that the Server gives it (`refused`, with no Author Action and no Revision).
const refused = { ...undoFixture.receipt, result: "refused", author_action_sequence: null, authoritative_commit_ids: [],
  authoritative_revision_ids: [] };
const unavailable = { ...undoFixture, receipt: refused, effect: { kind: "unavailable", reason: "no_frontier" } };
const conflicted = { ...undoFixture, receipt: { ...refused, result: "conflicted" },
  effect: { kind: "conflicted", reason: "frontier_mismatch", current_author_undo_frontier_sequence: null } };
// A reversal makes a Proposal Revision of the Accepted Proposal.
const reversal = { ...undoFixture, receipt: { ...refused, result: "proposal_revised", author_action_sequence: "2",
  proposal_revision_ids: ["018f0000-0000-7001-8000-000000000472"] },
effect: { kind: "reversal_required", proposal_id: "018f0000-0000-7001-8000-000000000471",
  proposal_revision_id: "018f0000-0000-7001-8000-000000000472", author_action_sequence: "2", source_sequence: "1" } };

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
/** The save state line, the failure of the editor, and its alert. */
const line = (workspace: Workspace) => ({ line: workspace.footer(), failure: workspace.failure(),
  alert: workspace.shown().alert });

/** Presses the Undo key in the editor while the Command Challenge of the Undo waits. */
async function undoWithHeldChallenge(workspace: Workspace) {
  workspace.server.hold(CHALLENGE);
  focusManuscriptEnd(workspace.editor(), window);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => workspace.server.isHeld(CHALLENGE)).toBe(true);
}

// A saved state has no text in the status line.
const SAVED = { line: "", failure: "" };
it.each([
  { name: "compensated", answer: compensated as unknown, undos: 1, end: SAVED as object },
  { name: "unavailable", answer: unavailable, undos: 1, end: { ...SAVED, alert: "没有可以撤销的操作。" } },
  { name: "reversal_required", answer: reversal, undos: 1, end: SAVED },
  // The end of the Undo state keeps the failure and the read-only editor of the answer.
  { name: "conflicted", answer: conflicted, undos: 1,
    end: { line: "需要处理", failure: "Author Undo did not compensate" } },
  { name: "a refused request", answer: undefined, undos: 2,
    end: { line: "需要处理", failure: "StoryOS command failed with HTTP 404" } },
])("shows 正在撤销… from the key until the end $name, and then the page of main", async ({ answer, undos, end }) => {
  const workspace = await openWorkspace((server) => { server.undo = true; server.undoAnswer = answer; });
  const before = line(workspace);
  const sent = workspace.server.requests.length;
  const pages = recordPages(() => line(workspace));
  await undoWithHeldChallenge(workspace);
  expect(line(workspace)).toEqual({ ...before, line: UNDOING });
  workspace.server.release(CHALLENGE);
  await expect.poll(() => workspace.server.answered.filter((name) => name === UNDO).length).toBe(undos);
  await expect.poll(() => workspace.footer()).not.toBe(UNDOING);
  expect({ pages: pages.stop(), challenges: workspace.server.requests.slice(sent)
    .filter((name) => name === CHALLENGE).length }).toEqual({ pages: [before, { ...before, line: UNDOING }, end],
    challenges: 1 });
});

// ADR 0123 and ADR 0126: the click of an Undo of a first-line change shows 正在撤销…, and the paragraph keeps its
// first line until the answer. The Revision after the Undo gives the earlier first line.
it("shows 正在撤销… at the key of an Undo of a first-line change, and then the earlier first line of the paragraph",
  async () => {
    const workspace = await openWorkspace((server) => {
      server.undo = true;
      server.undoAnswer = compensated;
      server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, firstLine: "flush" };
    });
    const look = () => workspace.editor().querySelector("p")!.getAttribute("data-first-line");
    const before = look();
    await undoWithHeldChallenge(workspace);
    const clicked = { line: workspace.footer(), look: look() };
    // The Server state after the Undo: the paragraph has no value of its own.
    const { firstLine: _flush, ...text } = workspace.server.texts[CHAPTER]!;
    workspace.server.texts[CHAPTER] = { ...text, revision: "018f0000-0000-7001-8000-0000002365f1" };
    workspace.server.release(CHALLENGE);
    await expect.poll(() => workspace.footer()).not.toBe(UNDOING);
    await expect.poll(look).toBe(null);
    expect({ before, clicked }).toEqual({ before: "flush", clicked: { line: UNDOING, look: "flush" } });
  });

it("sends no second Undo for a second key during the wait, and keeps 正在撤销… until the end", async () => {
  const workspace = await openWorkspace((server) => { server.undo = true; server.undoAnswer = compensated; });
  const sent = workspace.server.requests.length;
  await undoWithHeldChallenge(workspace);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  expect(workspace.footer()).toBe(UNDOING);
  workspace.server.release(CHALLENGE);
  await expect.poll(() => [workspace.footer(), workspace.saveState()]).toEqual(["", "saved"]);
  expect(workspace.server.requests.slice(sent).filter((name) => name === CHALLENGE || name === UNDO))
    .toEqual([CHALLENGE, UNDO]);
});

// Undo A waits, new input abandons it, and Undo B starts. The late end of A does not end the sentence of B.
it("keeps 正在撤销… of a later Undo at the late end of an abandoned one", async () => {
  const workspace = await openWorkspace((server) => { server.undo = true; server.undoAnswer = compensated;
    server.acceptEdits = true; });
  await undoWithHeldChallenge(workspace);
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await expect.poll(() => [workspace.footer(), workspace.saveState()]).toEqual(["", "saved"]);
  workspace.server.hold(CHALLENGE);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => workspace.footer()).toBe(UNDOING);
  const before = workspace.server.answered.length;
  // The release lets the Challenge of A go first. A then ends with no Undo request.
  workspace.server.release(CHALLENGE);
  await expect.poll(() => workspace.server.answered.length).toBeGreaterThan(before);
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
  expect(workspace.footer()).toBe(UNDOING);
  workspace.server.release(CHALLENGE);
  await expect.poll(() => [workspace.footer(), workspace.saveState()]).toEqual(["", "saved"]);
  expect(workspace.server.requests.filter((name) => name === UNDO)).toEqual([UNDO]);
});

it("ends 正在撤销… at new input, which abandons the Undo", async () => {
  const workspace = await openWorkspace((server) => { server.undo = true; server.undoAnswer = compensated;
    server.acceptEdits = true; });
  await undoWithHeldChallenge(workspace);
  expect(workspace.footer()).toBe(UNDOING);
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await expect.poll(() => workspace.footer()).not.toBe(UNDOING);
  workspace.server.release(CHALLENGE);
  await expect.poll(() => [workspace.footer(), workspace.saveState()]).toEqual(["", "saved"]);
  expect(workspace.server.requests.filter((name) => name === UNDO)).toEqual([]);
});

it("shows 正在撤销… during the wait of a Challenge rate limit", async () => {
  const workspace = await openWorkspace((server) => { server.undo = true; server.undoAnswer = compensated; });
  workspace.server.limited = true;
  focusManuscriptEnd(workspace.editor(), window);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => workspace.waits.length).toBe(1);
  expect(workspace.footer()).toBe(UNDOING);
  workspace.waits[0]!();
  await expect.poll(() => workspace.server.answered.filter((name) => name === UNDO).length).toBe(1);
  await expect.poll(() => workspace.footer()).not.toBe(UNDOING);
});

// A switch during an Undo waits for its end, so Chapter A keeps `正在撤销…`, and Chapter B shows no Undo sentence.
it("keeps 正在撤销… on Chapter A while a switch waits for the Undo, and shows Chapter B with no Undo sentence", async () => {
  const workspace = await openWorkspace((server) => { server.undo = true; server.undoAnswer = compensated; });
  workspace.server.hold(READ_B);
  await undoWithHeldChallenge(workspace);
  const pages = recordPages(() => ({ title: workspace.shown().title, line: workspace.footer() }));
  const clicked = workspace.server.requests.length;
  workspace.button(CHAPTER_B).click();
  // The switch reads Chapter B, and sends no switch command while the Undo waits.
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 200); }); });
  expect({ sent: workspace.server.requests.slice(clicked), title: workspace.shown().title, line: workspace.footer() })
    .toEqual({ sent: [READ_B], title: "Chapter A", line: UNDOING });
  workspace.server.release(CHALLENGE);
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  expect(pages.stop()).toEqual([{ title: "Chapter A", line: UNDOING }, { title: "Chapter A", line: "" },
    { title: "Chapter B", line: "" }]);
});

// The Undo key in an Arriving Chapter starts no Undo, as on `main`.
it("shows no 正在撤销… and sends no Undo for the key in an Arriving Chapter", async () => {
  const workspace = await openWorkspace((server) => { server.undo = true; server.undoAnswer = compensated; });
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => (workspace.ready() as { arriving?: string }).arriving).toBe("true");
  const pages = recordPages(() => workspace.footer());
  focusManuscriptEnd(workspace.editor(), window);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  workspace.server.release(READ_B);
  await expect.poll(() => (workspace.ready() as { arriving?: string }).arriving).toBeUndefined();
  expect({ pages: pages.stop(), undos: workspace.server.requests.filter((name) => name === UNDO) })
    .toEqual({ pages: [""], undos: [] });
});

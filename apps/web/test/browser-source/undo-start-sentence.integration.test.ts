import { act } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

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
  { name: "conflicted", answer: conflicted, undos: 1, end: { ...SAVED, alert: "这次没有撤销，请稍后再试。" } },
  { name: "a refused request", answer: undefined, undos: 2, end: { ...SAVED, alert: "这次没有撤销，请稍后再试。" } },
  // The end of the Undo state keeps the failure and the read-only editor of an answer that the page does not know.
  { name: "with no known effect", answer: { ...conflicted, effect: { kind: "later" } }, undos: 1,
    end: { line: "需要处理", failure: "Author Undo did not compensate" } },
])("shows 正在撤销… from the key until the end $name, and then the page of that end", async ({ answer, undos, end }) => {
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

it("sends the Undo of a second key after the end of the first, and keeps 正在撤销… until then", async () => {
  const workspace = await openWorkspace((server) => { server.undo = true; server.undoAnswer = compensated; });
  const sent = workspace.server.requests.length;
  await undoWithHeldChallenge(workspace);
  // The editor is read-only during the first Undo, so the focus is on the page.
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect(workspace.footer()).toBe(UNDOING);
  workspace.server.release(CHALLENGE);
  await expect.poll(() => [workspace.footer(), workspace.saveState()]).toEqual(["", "saved"]);
  expect(workspace.server.requests.slice(sent).filter((name) => name === CHALLENGE || name === UNDO))
    .toEqual([CHALLENGE, UNDO, CHALLENGE, UNDO]);
});

/** The latest act of the page is a rename, so new input ends its Undo while the command of the Undo is not out yet. */
async function renameFirst() {
  const workspace = await openWorkspace((server) => { Object.assign(server, { undoEdits: true, acceptEdits: true }); });
  await userEvent.click(document.querySelector(`[data-chapter-menu="${CHAPTER_B}"]`)!);
  await userEvent.click(document.querySelector('[data-menu-row="rename"]')!);
  await userEvent.keyboard("{End}!{Enter}");
  await expect.poll(() => [workspace.button(CHAPTER_B).textContent, document.querySelector("[aria-busy]")])
    .toEqual(["Chapter B!", null]);
  return workspace;
}

// Undo A waits, new input abandons it, and Undo B starts. The late end of A does not end the sentence of B.
it("keeps 正在撤销… of a later Undo at the late end of an abandoned one", async () => {
  const workspace = await renameFirst();
  await undoWithHeldChallenge(workspace);
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await expect.poll(() => [workspace.footer(), workspace.saveState()]).toEqual(["", "saved"]);
  // The page takes the letter back itself, so the next key gives Undo B.
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Base", "saved"]);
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

it("ends 正在撤销… at new input, which abandons the Undo of a command of the tree, and says so", async () => {
  const workspace = await renameFirst();
  await undoWithHeldChallenge(workspace);
  expect(workspace.footer()).toBe(UNDOING);
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await expect.poll(() => [workspace.footer(), workspace.shown().alert]).toEqual(["", "这次没有撤销，请稍后再试。"]);
  workspace.server.release(CHALLENGE);
  await expect.poll(() => [workspace.shown().body, workspace.footer(), workspace.saveState()]).toEqual(["Base!", "", "saved"]);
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

it("shows 正在撤销… for the key in an Arriving Chapter, and sends one Undo after the arrival", async () => {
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
  await expect.poll(() => [workspace.footer(), workspace.server.answered.filter((name) => name === UNDO)]).toEqual(["", [UNDO]]);
  expect(pages.stop()).toEqual(["", UNDOING, ""]);
});

import { act } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import { recordPages } from "./at-click-support.ts";
import { AUTHOR_EDITS, CHAPTER_B, READ_B, UNDO, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";
import { createsD, rename, undo } from "./undo-decision-page.ts";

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

/** The new Chapter D. The Undo of it gets `answer`, and no text of its result shows before that. */
async function withNewChapter(answer: unknown) {
  const workspace = await openWorkspace((server) => { Object.assign(server, { undoEdits: true, deleteChapter: true }); });
  await createsD(workspace);
  Object.assign(workspace.server, { undoEdits: false, undo: true, undoAnswer: answer });
  return workspace;
}

/** Presses the Undo key in the editor while the request `name` of the Undo waits. */
async function undoWithHeld(workspace: Workspace, name = UNDO) {
  workspace.server.hold(name);
  focusManuscriptEnd(workspace.editor(), window);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => workspace.server.isHeld(name)).toBe(true);
}

// A saved state has no text in the status line.
const SAVED = { line: "", failure: "" };
it.each([
  { name: "compensated", answer: compensated as unknown, end: SAVED as object },
  { name: "unavailable", answer: unavailable, end: { ...SAVED, alert: "没有可以撤销的操作。" } },
  { name: "reversal_required", answer: reversal, end: SAVED },
  { name: "conflicted", answer: conflicted, end: { ...SAVED, alert: "这次没有撤销，请稍后再试。" } },
  { name: "a refused request", answer: undefined, end: { ...SAVED, alert: "这次没有撤销，请稍后再试。" } },
  // The end of the Undo state keeps the failure and the read-only editor of an answer that the page does not know.
  { name: "with no known effect", answer: { ...conflicted, effect: { kind: "later" } },
    end: { line: "需要处理", failure: "Author Undo did not compensate" } },
])("shows 正在撤销… from the key until the end $name, and then the page of that end", async ({ answer, end }) => {
  const workspace = await withNewChapter(answer);
  const before = line(workspace);
  const pages = recordPages(() => line(workspace));
  await undoWithHeld(workspace);
  expect(line(workspace)).toEqual({ ...before, line: UNDOING });
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.footer()).not.toBe(UNDOING);
  expect({ pages: pages.stop(), undos: workspace.server.answered.filter((name) => name === UNDO).length })
    .toEqual({ pages: [before, { ...before, line: UNDOING }, end], undos: 1 });
});

it("sends the Undo of a second key after the end of the first, and keeps 正在撤销… until then", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { undoEdits: true, deleteChapter: true }); });
  await rename();
  await createsD(workspace);
  await undoWithHeld(workspace);
  // The editor is read-only during the first Undo, so the focus is on the page.
  await undo();
  expect(workspace.footer()).toBe(UNDOING);
  expect(workspace.server.requests.filter((name) => name === UNDO)).toEqual([UNDO]);
  workspace.server.release(UNDO);
  await expect.poll(() => [new Set(workspace.server.undoKeys).size, workspace.footer(), workspace.saveState(),
    workspace.button(CHAPTER_B).textContent]).toEqual([2, "", "saved", "Chapter B"]);
});

// A switch during an Undo waits for its end, so Chapter D keeps `正在撤销…`, and Chapter B shows no Undo sentence.
it("keeps 正在撤销… on Chapter D while a switch waits for the Undo, and shows Chapter B with no Undo sentence", async () => {
  const workspace = await withNewChapter(compensated);
  workspace.server.hold(READ_B);
  await undoWithHeld(workspace);
  const pages = recordPages(() => ({ title: workspace.shown().title, line: workspace.footer() }));
  const clicked = workspace.server.requests.length;
  workspace.button(CHAPTER_B).click();
  // The switch sends nothing while the Undo waits.
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 200); }); });
  expect({ sent: workspace.server.requests.slice(clicked), title: workspace.shown().title, line: workspace.footer() })
    .toEqual({ sent: [], title: "Chapter D", line: UNDOING });
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  expect(pages.stop()).toEqual([{ title: "Chapter D", line: UNDOING },
    { title: "Chapter D", line: "" }, { title: "Chapter D", line: "正在打开本章…" }, { title: "Chapter B", line: "" }]);
});

it.each([["a rename", true], ["no act", false]])("does the key in an Arriving Chapter after the arrival with %s of this page", async (_name, acts) => {
  const workspace = await openWorkspace((server) => { server.undoEdits = true; });
  if (acts) await rename();
  // An act of another tab.
  else workspace.server.act("tree", () => {});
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
  await expect.poll(() => [workspace.footer(), workspace.server.answered.filter((name) => name === UNDO)]).toEqual(["", acts ? [UNDO] : []]);
  expect(pages.stop()).toEqual(acts ? ["", UNDOING, ""] : [""]);
});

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
const unavailable = { ...undoFixture, effect: { kind: "unavailable", reason: "no_frontier" } };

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

const SAVED = { line: "已保存", failure: "" };
it.each([
  { name: "compensated", answer: compensated as unknown, undos: 1, end: SAVED as object },
  { name: "unavailable", answer: unavailable, undos: 1, end: { ...SAVED, alert: "没有可以撤销的操作。" } },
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

it("ends 正在撤销… at new input, which abandons the Undo", async () => {
  const workspace = await openWorkspace((server) => { server.undo = true; server.undoAnswer = compensated;
    server.acceptEdits = true; });
  await undoWithHeldChallenge(workspace);
  expect(workspace.footer()).toBe(UNDOING);
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await expect.poll(() => workspace.footer()).not.toBe(UNDOING);
  workspace.server.release(CHALLENGE);
  await expect.poll(() => workspace.footer()).toBe("已保存");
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
  workspace.button(CHAPTER_B).click();
  workspace.server.release(CHALLENGE);
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  expect(pages.stop()).toEqual([{ title: "Chapter A", line: UNDOING }, { title: "Chapter A", line: "已保存" },
    { title: "Chapter B", line: "已保存" }]);
});

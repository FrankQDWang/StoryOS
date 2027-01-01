import { expect, it } from "vitest";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, openWorkspace } from "./chapter-arrival-harness.ts";
import { ONE, click, open, useDecisionPage } from "./decision-page.ts";
import { startTreeRead } from "../../src/manuscript-tree-read.ts";
import { startProjectReads } from "../../src/project-reads.ts";
import { CHAPTER } from "./scenario.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// A tree read of an earlier open never takes the place of a later open, and each open gets its tree revision (#2294).

useDecisionPage();

const TREE = `GET ${P}/manuscript/tree`;
const STATISTICS = `GET ${P}/manuscript/statistics`;
type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

const count = (workspace: Workspace, name: string) => workspace.server.requests.filter((each) => each === name).length;
const titleB = (workspace: Workspace) =>
  withoutNumber(workspace.root.querySelector(`li[data-chapter-id="${CHAPTER_B}"] [data-chapter-title]`)?.textContent);
const frames = () => new Promise((resolve) => { setTimeout(resolve, 200); });

/** Renames the Chapter B. The tree read after the answer waits until the test releases it. */
async function rename(workspace: Workspace) {
  const reads = count(workspace, TREE);
  workspace.server.hold(TREE);
  workspace.root.querySelector<HTMLButtonElement>(`li[data-chapter-id="${CHAPTER_B}"] [data-chapter-menu]`)!.click();
  await expect.poll(() => document.querySelector("[data-begin-rename-chapter]") != null).toBe(true);
  document.querySelector<HTMLButtonElement>("[data-begin-rename-chapter]")!.click();
  const input = () => workspace.root.querySelector<HTMLInputElement>('nav[aria-label="稿件目录"] form input');
  await expect.poll(() => input() != null).toBe(true);
  input()!.value = "Renamed";
  input()!.form!.requestSubmit();
  await expect.poll(() => count(workspace, TREE)).toBe(reads + 1);
}

/** Renames the Chapter B after an open whose tree read waits: the 接受 of a candidate finds the text of another tab. */
async function renameAfterOpen() {
  const workspace = await open(ONE, (server) => { server.sessionBases = true; });
  workspace.server.editElsewhere(CHAPTER);
  const reads = count(workspace, TREE);
  workspace.server.hold(TREE);
  const statistics = count(workspace, STATISTICS);
  await click("[data-proposal-accept]");
  await expect.poll(() => [count(workspace, TREE), workspace.shown().body.endsWith("~"), workspace.shown().editable])
    .toEqual([reads + 1, true, true]);
  await rename(workspace);
  return { workspace, statistics };
}

it("keeps the title of a rename when the tree read of the open before it arrives first", async () => {
  const { workspace, statistics } = await renameAfterOpen();
  workspace.server.release(TREE);
  await frames();
  workspace.server.release(TREE);
  await expect.poll(() => titleB(workspace)).toBe("Renamed");
  await frames();
  // The open reads the statistics, and the answer of the rename changes its tree.
  expect(count(workspace, STATISTICS) - statistics).toBe(2);
});

it("gives the open a tree revision when its tree read arrives after a later read, and keeps the title of the rename",
  async () => {
    const { workspace, statistics } = await renameAfterOpen();
    workspace.server.releaseLast(TREE);
    await expect.poll(() => titleB(workspace)).toBe("Renamed");
    await frames();
    workspace.server.release(TREE);
    await frames();
    // As above.
    expect([titleB(workspace), count(workspace, STATISTICS) - statistics]).toEqual(["Renamed", 2]);
  });

it("reads the statistics one time for a switch when the tree read of a rename before it arrives first", async () => {
  const workspace = await openWorkspace();
  await rename(workspace);
  const statistics = count(workspace, STATISTICS);
  const reads = count(workspace, TREE);
  workspace.server.hold(TREE);
  workspace.button(CHAPTER_C).click();
  await expect.poll(() => count(workspace, TREE)).toBe(reads + 1);
  workspace.server.release(TREE);
  await expect.poll(() => titleB(workspace)).toBe("Renamed");
  await frames();
  workspace.server.release(TREE);
  await expect.poll(workspace.ready).toEqual({ title: "Chapter C", body: "Gamma", editable: true, alert: undefined });
  await frames();
  expect(count(workspace, STATISTICS) - statistics).toBe(1);
});

it("numbers the tree read of an open when it starts, not when the view takes it", () => {
  const options = { baseUrl: location.origin, projectId: "p", fetchImpl: (() => new Promise(() => {})) as typeof fetch };
  const early = startProjectReads(options);
  const later = startTreeRead(options);
  expect(early.takeTree()!.sequence).toBeLessThan(later.sequence);
});

it("saves a letter after the answer of the rename before it", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  const RENAME = `PATCH ${P}/chapters/${CHAPTER_B}`;
  workspace.server.holdAnswer(RENAME);
  workspace.root.querySelector<HTMLButtonElement>(`li[data-chapter-id="${CHAPTER_B}"] [data-chapter-menu]`)!.click();
  await expect.poll(() => document.querySelector("[data-begin-rename-chapter]") != null).toBe(true);
  document.querySelector<HTMLButtonElement>("[data-begin-rename-chapter]")!.click();
  const input = () => workspace.root.querySelector<HTMLInputElement>('nav[aria-label="稿件目录"] form input');
  await expect.poll(() => input() != null).toBe(true);
  input()!.value = "Renamed";
  input()!.form!.requestSubmit();
  await expect.poll(() => workspace.server.isHeld(RENAME)).toBe(true);
  await workspace.typeAtEnd("!");
  await frames();
  expect([count(workspace, AUTHOR_EDITS), workspace.shown().body]).toEqual([0, "Base!"]);
  workspace.server.release(RENAME);
  await expect.poll(() => [count(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  await expect.poll(() => titleB(workspace)).toBe("Renamed");
});

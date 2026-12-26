import { expect, it } from "vitest";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { startTreeRead } from "../../src/manuscript-tree-read.ts";
import { startProjectReads } from "../../src/project-reads.ts";
import { CHAPTER } from "./scenario.ts";

// A tree read of an earlier open never takes the place of a later open, and each open gets its tree revision (#2294).

useArrivalWorkspace();

const TREE = `GET ${P}/manuscript/tree`;
const STATISTICS = `GET ${P}/manuscript/statistics`;
const READ_A = `GET ${P}/chapters/${CHAPTER}`;
type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

const count = (workspace: Workspace, name: string) => workspace.server.requests.filter((each) => each === name).length;
const titleB = (workspace: Workspace) =>
  workspace.root.querySelector(`li[data-chapter-id="${CHAPTER_B}"] [data-chapter-title]`)?.textContent;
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

/** Renames the Chapter B during an open (a continue after a local recovery). The open ends, and its tree reads wait. */
async function renameDuringOpen() {
  const workspace = await openWorkspace((server) => { server.reconfirmEdits = true; });
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.saveState).toBe("needs_attention");
  workspace.server.reconfirmEdits = false;
  await expect.poll(() => workspace.root.querySelector("[data-local-recovery-continue]")).not.toBeNull();
  const reads = count(workspace, TREE);
  workspace.server.hold(TREE);
  workspace.server.hold(READ_A);
  const statistics = count(workspace, STATISTICS);
  workspace.root.querySelector<HTMLButtonElement>("[data-local-recovery-continue]")!.click();
  await expect.poll(() => [count(workspace, TREE), workspace.server.isHeld(READ_A)]).toEqual([reads + 1, true]);
  await rename(workspace);
  workspace.server.release(READ_A);
  await expect.poll(workspace.saveState).toBe("saved");
  return { workspace, statistics };
}

it("keeps the open when a tree read of the earlier open arrives after the tree read of the open", async () => {
  const { workspace, statistics } = await renameDuringOpen();
  workspace.server.release(TREE);
  await frames();
  workspace.server.release(TREE);
  await expect.poll(() => titleB(workspace)).toBe("Renamed");
  await frames();
  // The answer of the rename changes the tree of the earlier open, the open reads its own, and its tree is from the answer.
  expect(count(workspace, STATISTICS) - statistics).toBe(3);
});

it("gives the open a tree revision when its tree read arrives after a later read, and reads the statistics again",
  async () => {
    const { workspace, statistics } = await renameDuringOpen();
    workspace.server.releaseLast(TREE);
    await expect.poll(() => titleB(workspace)).toBe("Renamed");
    await frames();
    workspace.server.release(TREE);
    await frames();
    // As above: the tree of the open is later than its statistics read.
    expect([titleB(workspace), count(workspace, STATISTICS) - statistics]).toEqual(["Renamed", 3]);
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

it("saves a letter while a rename waits for its answer", async () => {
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
  await expect.poll(() => count(workspace, AUTHOR_EDITS)).toBe(1);
  await expect.poll(workspace.saveState).toBe("saved");
  expect(workspace.server.isHeld(RENAME)).toBe(true);
  workspace.server.release(RENAME);
  await expect.poll(() => titleB(workspace)).toBe("Renamed");
});

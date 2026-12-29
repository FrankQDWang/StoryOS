import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, P, SWITCH, UNDO } from "./chapter-arrival-harness.ts";
import { cards, click, useDecisionPage, type Workspace } from "./decision-page.ts";
import { accepted, body, buttons, count, createsD, deletesC, end, letter, READY, rename, REMOVE, start, UNCHANGED, undo } from "./undo-decision-page.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2632 (ADR 0151): ⌘Z takes back only the acts of this page since its load. With no such act it does nothing.
useDecisionPage();

const tree = () => [...document.querySelectorAll("button[data-chapter-id]")].map((button) => button.textContent);
const page = (workspace: Workspace) => ({ tree: tree(), title: workspace.shown().title, body: body(workspace), cards: cards(),
  alert: workspace.shown().alert, footer: workspace.footer() });
const settled = async (workspace: Workspace) => {
  await expect.poll(() => [workspace.saveState(), workspace.shown().editable, "arriving" in workspace.ready(), workspace.footer(),
    document.querySelector("[aria-busy]")]).toEqual(["saved", true, false, "", null]);
};
const undoRow = () => document.querySelector<HTMLButtonElement>('[data-manuscript-menu] [data-menu-row="undo"]');
/** True when 撤销 in the ⋯ is disabled. */
async function isDisabled() {
  await click("[data-manuscript-more]");
  await expect.poll(undoRow).not.toBeNull();
  const { disabled } = undoRow()!;
  await userEvent.keyboard("{Escape}");
  await expect.poll(undoRow).toBeNull();
  return disabled;
}

const ACTS: [string, (workspace: Workspace) => Promise<unknown>][] = [
  ["a saved text", (workspace) => letter(workspace, "x")],
  ["接受", (workspace) => accepted(workspace)],
  ["拒绝", async () => {
    await click("[data-proposal-reject]");
    await expect.poll(cards).toEqual([]);
  }],
  ["a new Chapter", createsD],
  ["the rename of a Chapter", () => rename()],
  ["the move of a Chapter", async () => {
    await click(`[data-chapter-menu="${CHAPTER_B}"]`);
    await click('[data-menu-row="up"]');
    await expect.poll(tree).toEqual(["Chapter B", "Chapter A", "Chapter C"]);
  }],
  ["the delete of a Chapter", async () => {
    await deletesC();
    await expect.poll(tree).toEqual(["Chapter A", "Chapter B"]);
  }],
];
it.each(ACTS)("takes %s from before the load not back, and takes the acts after it back", async (name, act) => {
  const workspace = await start(undefined, (server) => { server.deleteChapter = true; });
  await act(workspace);
  await settled(workspace);
  await workspace.reload();
  await settled(workspace);
  // A new Chapter has one paragraph.
  const last = body(workspace).split("\n").length - 1;
  // A decision ends the card, and a new Chapter has none.
  const card = ["接受", "拒绝", "a new Chapter"].includes(name) ? [] : READY;
  await expect.poll(buttons).toEqual(card);
  const before = page(workspace);
  const { length } = workspace.server.editRequests;
  await end(last);
  const nothing = async () => {
    for (const _press of ["first", "second"]) {
      await undo();
      expect(page(workspace)).toEqual(before);
    }
    expect(await isDisabled()).toBe(true);
    expect([page(workspace), count(workspace, UNDO)]).toEqual([before, 0]);
  };
  await nothing();
  expect(workspace.server.editRequests).toHaveLength(length);
  await end(last);
  await userEvent.keyboard("q");
  await expect.poll(() => [body(workspace), workspace.saveState()]).toEqual([`${before.body}q`, "saved"]);
  await undo();
  await expect.poll(() => [body(workspace), workspace.saveState()]).toEqual([before.body, "saved"]);
  await nothing();
});

it("does nothing for a press while the first Chapter opens after a load", async () => {
  const workspace = await start();
  await rename();
  await settled(workspace);
  const read = `GET ${P}/chapters/${CHAPTER}`;
  workspace.server.hold(read);
  const loads = workspace.reload();
  await expect.poll(() => workspace.server.isHeld(read)).toBe(true);
  await undo();
  expect(document.body.textContent).not.toContain("正在撤销…");
  workspace.server.release(read);
  await loads;
  await settled(workspace);
  expect([tree(), workspace.shown().alert, count(workspace, UNDO)]).toEqual([["Chapter A", "Chapter B!", "Chapter C"], undefined, 0]);
});

it("takes no act of another tab back, also after a switch of the Chapter", async () => {
  const workspace = await start();
  workspace.server.act("tree", () => {});
  await userEvent.click(workspace.button(CHAPTER_C));
  await expect.poll(() => [workspace.ready().title, workspace.server.answered.includes(SWITCH)]).toEqual(["Chapter C", true]);
  await settled(workspace);
  await undo();
  expect(await isDisabled()).toBe(true);
  expect([workspace.shown().alert, workspace.footer(), count(workspace, UNDO)]).toEqual([undefined, "", 0]);
});

// The page cannot name a command whose answers did not come, and the Server takes back only its latest open action.
it("takes no earlier act back after a command that applied and whose answers were lost", async () => {
  const workspace = await start();
  await rename();
  await settled(workspace);
  const { server } = workspace;
  server.routes.set(REMOVE, () => {
    if (server.texts[CHAPTER_C] !== undefined) server.deleteAsAction(CHAPTER_C);
    throw new TypeError("Failed to fetch");
  });
  await deletesC();
  await expect.poll(() => [server.requests.filter((name) => name === REMOVE).length, document.querySelector("[aria-busy]")],
    { timeout: 8_000 }).toEqual([3, null]);
  const after = ["Chapter A", "Chapter B!"];
  expect(tree()).toEqual(after);
  await undo();
  await expect.poll(() => [tree(), workspace.shown().alert, workspace.footer()]).toEqual([after, UNCHANGED, ""]);
  await undo();
  expect([tree(), workspace.shown().alert, server.texts[CHAPTER_B]!.title]).toEqual([after, undefined, "Chapter B!"]);
});

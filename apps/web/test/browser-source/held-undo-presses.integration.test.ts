import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { CHAPTER_B, P, UNDO, VOLUME, openProposals } from "./chapter-arrival-harness.ts";
import { ONE, PROPOSAL_READ, RECOVERY, ROUTES, cards, click, useDecisionPage, type Workspace } from "./decision-page.ts";
import { CHAPTER } from "./scenario.ts";
import { NEW, OLD, PART, READY, WAITING, body, buttons, count, end, fromRun, heldUndo, redo, serverText, start, undo }
  from "./undo-decision-page.ts";

// ADR 0152: a press of ⌘Z during an open step of the page waits for the end of that step, and 正在撤销… shows.
useDecisionPage();

const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const VOLUMES = `POST ${P}/volumes`;
const UNDOING = "正在撤销…";
const UNCHANGED = "这次没有撤销，请稍后再试。";
const titles = () => [...document.querySelectorAll(".tree-panel [data-volume-title], .tree-panel [data-chapter-title]")]
  .map((item) => item.textContent);
const TREE = ["Volume A", "Chapter A", "Chapter B", "Chapter C"];
const RENAMED = ["Volume A", "Chapter A", "Chapter B!", "Chapter C"];
const treeRests = () => expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
const rests = (workspace: Workspace, expected: object) => expect.poll(() => ({ text: serverText(workspace), tree: titles(),
  save: workspace.saveState(), footer: workspace.footer(), undos: count(workspace, UNDO), alert: workspace.shown().alert }))
  .toEqual({ text: OLD, tree: TREE, save: "saved", footer: "", undos: 0, alert: undefined, ...expected });
const letter = async (workspace: Workspace, block: number, text: string) => {
  await end(block);
  await userEvent.keyboard(text);
  await expect.poll(workspace.saveState).toBe("saved");
};
const held = ({ server }: Workspace, name: string) => expect.poll(() => server.isHeld(name)).toBe(true);
const rename = async (keys = "{End}!") => {
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard(`${keys}{Enter}`);
};
const createVolume = async () => {
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await userEvent.keyboard("New{Enter}");
};
/** A letter in the third paragraph, and then a rename whose answer waits. */
const heldRename = async (keys?: string) => {
  const workspace = await start();
  await letter(workspace, 2, "x");
  workspace.server.holdAnswer(RENAME_B);
  await rename(keys);
  await held(workspace, RENAME_B);
  return workspace;
};

it("takes a rename back that is on its way at the press, and shows 正在撤销… from the press", async () => {
  const workspace = await heldRename();
  await undo();
  expect([workspace.footer(), titles(), count(workspace, UNDO)]).toEqual([UNDOING, RENAMED, 0]);
  // No decision comes between the press and its undo.
  await expect.poll(buttons).toEqual(WAITING);
  workspace.server.release(RENAME_B);
  await rests(workspace, { text: `${OLD}x`, undos: 1 });
  await expect.poll(buttons).toEqual(READY);
});

it("counts each press during a rename, and a ⇧⌘Z takes the last one away", async () => {
  const workspace = await heldRename();
  for (const key of [undo, undo, undo, redo]) await key();
  workspace.server.release(RENAME_B);
  await rests(workspace, { undos: 1 });
});

it("keeps a rename when ⇧⌘Z takes the press during it away", async () => {
  const workspace = await heldRename();
  await undo();
  await redo();
  expect(workspace.footer()).not.toBe(UNDOING);
  workspace.server.release(RENAME_B);
  await treeRests();
  await rests(workspace, { text: `${OLD}x`, tree: RENAMED });
});

it("takes the letter from after the click on a rename back, and keeps the rename", async () => {
  const workspace = await heldRename();
  await end(1);
  await userEvent.keyboard("y");
  await undo();
  workspace.server.release(RENAME_B);
  await expect.poll(() => body(workspace)).toBe(`${OLD}x`);
  await rests(workspace, { text: `${OLD}x`, tree: RENAMED });
});

it("does a ⇧⌘Z that came during a rename which changes nothing", async () => {
  const workspace = await start();
  await letter(workspace, 2, "x");
  await undo();
  await rests(workspace, {});
  workspace.server.holdAnswer(RENAME_B);
  await rename("{End}");
  await held(workspace, RENAME_B);
  await redo();
  expect([body(workspace), workspace.footer()]).toEqual([OLD, ""]);
  workspace.server.release(RENAME_B);
  await expect.poll(() => body(workspace)).toBe(`${OLD}x`);
  await rests(workspace, { text: `${OLD}x` });
});

it("does a press of a held key during a rename no time", async () => {
  const workspace = await heldRename();
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: true, repeat: true,
    bubbles: true, cancelable: true }));
  expect(workspace.footer()).toBe("");
  workspace.server.release(RENAME_B);
  await treeRests();
  await rests(workspace, { text: `${OLD}x`, tree: RENAMED });
});

it("takes a new Volume that waits for a rename back after its command, and keeps the rename", async () => {
  const workspace = await heldRename();
  await createVolume();
  await expect.poll(titles).toEqual([...RENAMED, "New"]);
  await undo();
  expect([workspace.footer(), count(workspace, VOLUMES)]).toEqual([UNDOING, 0]);
  workspace.server.release(RENAME_B);
  await rests(workspace, { text: `${OLD}x`, tree: RENAMED, undos: 1 });
  expect(count(workspace, VOLUMES)).toBe(1);
});

it("does no press after a command of the tree that the Server refused", async () => {
  const workspace = await start();
  await letter(workspace, 2, "x");
  workspace.server.hold(VOLUMES);
  await createVolume();
  await held(workspace, VOLUMES);
  await undo();
  expect(workspace.footer()).toBe(UNDOING);
  workspace.server.treeElsewhere();
  workspace.server.release(VOLUMES);
  await expect.poll(() => document.querySelector("[data-create-volume-error]")).not.toBeNull();
  await treeRests();
  await rests(workspace, { text: `${OLD}x` });
});

const sentences = () => [...document.querySelectorAll('[role="alert"]')].filter((item) => item.textContent === UNCHANGED);
// Part 3 of #2659 removes these two ends: the page cannot yet send a later command or a later letter after the undo.
it.each<[string, () => Promise<unknown>, object]>([
  ["a letter", async () => { await end(1); await userEvent.keyboard("q"); }, { text: `Base\nSecondq\nThirdx`, tree: RENAMED }],
  ["a new Volume", createVolume, { text: `${OLD}x`, tree: [...RENAMED, "New"] }],
])("ends a press during a rename at %s, with a sentence", async (_name, act, expected) => {
  const workspace = await heldRename();
  await undo();
  expect(workspace.footer()).toBe(UNDOING);
  await act();
  await expect.poll(() => [workspace.footer(), sentences().length]).toEqual(["", 1]);
  workspace.server.release(RENAME_B);
  await treeRests();
  await rests(workspace, { ...expected, alert: UNCHANGED });
  // The press that the page ended does not run after all.
  for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
  await rests(workspace, { ...expected, alert: UNCHANGED });
  expect(sentences()).toHaveLength(1);
});

/** Opens a composition in the last paragraph, and gives the text of the page with it. */
const mark = async (workspace: Workspace, text: string) => {
  await end(2);
  const selection = getSelection()!;
  const { focusNode, focusOffset } = selection;
  selection.setBaseAndExtent(workspace.editor(), 0, focusNode!, focusOffset);
  const from = selection.toString().length;
  selection.collapse(focusNode, focusOffset);
  await applyImeComposition({ text, replacementStart: from, replacementEnd: from, selectionStart: text.length,
    selectionEnd: text.length });
  await expect.poll(() => body(workspace)).toMatch(/^Base\nSecond\n.*ni/);
  return body(workspace);
};
/** A press waits for a rename. The author opens a composition, and then the rename ends: no undo cuts the composition. */
const composesInWait = async () => {
  const workspace = await heldRename();
  await undo();
  const composed = await mark(workspace, "ni");
  workspace.server.release(RENAME_B);
  await treeRests();
  expect([body(workspace), workspace.shown().editable, workspace.footer(), count(workspace, UNDO)])
    .toEqual([composed, true, UNDOING, 0]);
  return { workspace, composed };
};
it("does a press that waits when the author cancels a composition", async () => {
  const { workspace } = await composesInWait();
  await applyImeComposition({ operation: "cancel" });
  await rests(workspace, { text: `${OLD}x`, undos: 1 });
});
it("ends a press that waits with the sentence when a composition gives text", async () => {
  const { workspace, composed } = await composesInWait();
  await applyTrustedInput({ operation: "insert_text", text: "你" });
  await expect.poll(() => sentences().length).toBe(1);
  await rests(workspace, { text: composed.replace("ni", "你"), tree: RENAMED, alert: UNCHANGED });
});

it.each([["接受", "accept", ONE], ["拒绝", "reject", ONE], ["撤回", "withdraw", { ...ONE, ...RECOVERY }]] as const)(
  "shows 正在撤销… from a press while %s runs, and gives the card back one time", async (_name, control, fields) => {
  const workspace = await start(fields);
  workspace.server.holdAnswer(ROUTES[control]);
  await click(`[data-proposal-${control}]`);
  await held(workspace, ROUTES[control]);
  await undo();
  expect([workspace.footer(), count(workspace, UNDO)]).toEqual([UNDOING, 0]);
  workspace.server.release(ROUTES[control]);
  await expect.poll(cards).toEqual(PART);
  await rests(workspace, { undos: 1 });
  await expect.poll(() => buttons().every(([, disabled]) => !disabled)).toBe(true);
});

const list = openProposals(CHAPTER);
/** The page shows the undo of a 接受, and the read of the card, which has the next step, waits. */
const heldCardRead = async () => {
  const workspace = await start();
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await expect.poll(workspace.saveState).toBe("saved");
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace), workspace.saveState()]).toEqual([[], NEW.replace("new.", "new.y"), "saved"]);
  await expect.poll(() => count(workspace, list) - workspace.server.answered.filter((name) => name === list).length).toBe(0);
  workspace.server.hold(list);
  await undo();
  await held(workspace, list);
  await undo();
  expect([body(workspace), workspace.footer()]).toEqual([OLD, UNDOING]);
  return workspace;
};
const candidate = () => document.querySelector(".block-proposal-text")?.textContent;

it("does a press that waits for the read of the card with the next step", async () => {
  const workspace = await heldCardRead();
  workspace.server.release(list);
  await expect.poll(() => [candidate(), workspace.footer(), workspace.saveState()]).toEqual(["First new.", "", "saved"]);
  await rests(workspace, { undos: 1 });
});

it("ends a press with a sentence when the read of the card with the next step fails", async () => {
  const workspace = await heldCardRead();
  workspace.server.refuse.add(list);
  workspace.server.release(list);
  await expect.poll(() => [workspace.footer(), workspace.shown().alert]).toEqual(["", UNCHANGED]);
  expect(count(workspace, UNDO)).toBe(1);
});

it("does a press while the page opens a later text of another tab", async () => {
  const workspace = await start();
  await letter(workspace, 0, "x");
  const { server } = workspace;
  server.editElsewhere(CHAPTER);
  server.hold(`GET ${P}`);
  document.dispatchEvent(new Event("visibilitychange"));
  await held(workspace, `GET ${P}`);
  expect(workspace.shown().editable).toBe(false);
  await undo();
  expect(workspace.footer()).toBe(UNDOING);
  server.release(`GET ${P}`);
  await expect.poll(() => body(workspace)).toBe(`${OLD}~`);
  await rests(workspace, { text: `${OLD}~` });
});

it("does a press during the first checks of a Chapter that opened", async () => {
  // The page knows the Proposal from its Run, so the editor waits for its read.
  const workspace = await start(ONE, fromRun);
  await letter(workspace, 2, "x");
  const opens = async (chapterId: string, title: string, editable: boolean) => {
    await userEvent.click(workspace.button(chapterId));
    await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable])
      .toEqual([title, false, editable]);
  };
  await opens(CHAPTER_B, "Chapter B", true);
  workspace.server.hold(PROPOSAL_READ);
  await opens(CHAPTER, "Chapter A", false);
  await undo();
  expect([body(workspace), workspace.footer()]).toEqual([`${OLD}x`, UNDOING]);
  workspace.server.release(PROPOSAL_READ);
  await expect.poll(() => body(workspace)).toBe(OLD);
  await rests(workspace, {});
});

/** The latest action is a 拒绝 from before the load, so the page cannot show its undo. */
const beforeLoad = async () => {
  const workspace = await start();
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.shown().editable, workspace.saveState()]).toEqual([[], true, "saved"]);
  await workspace.reload();
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await end(2);
  return workspace;
};
it("takes no letter from ⌘Z of an old change until the change is back, and then types on", async () => {
  const workspace = await beforeLoad();
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await expect.poll(() => [workspace.shown().editable, workspace.footer()]).toEqual([false, UNDOING]);
  await userEvent.keyboard("q");
  expect(body(workspace)).toBe(OLD);
  workspace.server.release(UNDO);
  await expect.poll(() => [cards(), workspace.shown().editable, workspace.footer()]).toEqual([PART, true, ""]);
  await userEvent.keyboard("q");
  await rests(workspace, { text: `${OLD}q`, undos: 1 });
});

it("leaves ⌘Z to the input method in an open composition, also when an old change is next", async () => {
  const workspace = await beforeLoad();
  const composed = await mark(workspace, "ni");
  await undo();
  expect([body(workspace), workspace.shown().editable, workspace.footer()]).toEqual([composed, true, ""]);
  await applyTrustedInput({ operation: "insert_text", text: "你" });
  await rests(workspace, { text: composed.replace("ni", "你") });
});

it("takes input again after an undo of an old change that changed nothing", async () => {
  const workspace = await beforeLoad();
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  workspace.server.undoElsewhere();
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.shown().editable, workspace.shown().alert, workspace.footer()]).toEqual([true, UNCHANGED, ""]);
});

it("goes on in the Chapter that an Undo opened", async () => {
  const workspace = await start(ONE, (server) => { server.deleteChapter = true; });
  await letter(workspace, 2, "x");
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("Chapter D{Enter}");
  await expect.poll(() => [workspace.ready().title, workspace.shown().editable, workspace.footer()]).toEqual(["Chapter D", true, ""]);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await undo();
  expect(workspace.footer()).toBe(UNDOING);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.ready().title, workspace.shown().editable]).toEqual(["Chapter A", true]);
  await rests(workspace, { undos: 1 });
});

it("does each press from before the end of a new Chapter, which opens by itself", async () => {
  const workspace = await start(ONE, (server) => { server.deleteChapter = true; });
  await letter(workspace, 2, "x");
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  workspace.server.holdAnswer(create);
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("Chapter D{Enter}");
  await held(workspace, create);
  await undo();
  await undo();
  workspace.server.release(create);
  await rests(workspace, { undos: 1 });
  expect(workspace.ready().title).toBe("Chapter A");
});

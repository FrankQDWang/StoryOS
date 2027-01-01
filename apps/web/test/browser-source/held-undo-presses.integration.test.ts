import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { searchManuscriptFor } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, READ_B, SWITCH, UNDO, VOLUME, openProposals }
  from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { ONE, PROPOSAL_READ, RECOVERY, ROUTES, SESSION, cards, click, keyOf, reroute, useDecisionPage, type Workspace }
  from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { NEW, OLD, PART, READY, body, buttons, count, end, fromRun, heldUndo, opens, redo, rename, serverText, start, undo }
  from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// ADR 0164: a press of ⌘Z for an act with no answer goes after it, and 正在撤销… shows.
useDecisionPage();

const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const VOLUMES = `POST ${P}/volumes`;
const UNDOING = "正在撤销…";
const UNCHANGED = "这次没有撤销，请稍后再试。";
const titles = () => [...document.querySelectorAll(".tree-panel [data-volume-title], .tree-panel [data-chapter-title]")]
  .map((item) => withoutNumber(item.textContent));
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
const renameEnds = async (workspace: Workspace) => {
  workspace.server.release(RENAME_B);
  await treeRests();
};
const createVolume = async () => {
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await userEvent.keyboard("New{Enter}");
};
/** A letter in the third paragraph. */
const typed = async (prepare?: (server: Workspace["server"]) => void) => {
  const workspace = await start(ONE, prepare);
  await letter(workspace, 2, "x");
  return workspace;
};
/** A rename whose answer waits. */
const renameWaits = async (workspace: Workspace, keys?: string) => {
  workspace.server.holdAnswer(RENAME_B);
  await rename(keys);
  await held(workspace, RENAME_B);
  return workspace;
};
const heldRename = async () => renameWaits(await typed());
/** The Author Undo of a press goes out, and its request waits. */
const undoGoes = async (workspace: Workspace) => {
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
};
/** A press of ⌘Z for a command of the tree. The tree shows `tree` at once, with no 正在撤销…. */
const pressShows = async (workspace: Workspace) => {
  await undo();
  expect([workspace.footer(), titles()]).toEqual(["", TREE]);
};
const pressWaits = async (workspace: Workspace) => {
  await undo();
  expect(workspace.footer()).toBe(UNDOING);
};
const createChapter = async () => {
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("Chapter D{Enter}");
};

it("takes a rename back that is on its way at the press, and shows the title of before it", async () => {
  const workspace = await heldRename();
  await undo();
  expect([workspace.footer(), titles(), count(workspace, UNDO)]).toEqual(["", TREE, 0]);
  workspace.server.release(RENAME_B);
  await rests(workspace, { text: `${OLD}x`, undos: 1 });
});

it("takes the rename and the letter back at the presses during it, and a ⇧⌘Z does the letter again", async () => {
  const workspace = await heldRename();
  // The third press has no act.
  for (const key of [undo, undo, undo, redo]) await key();
  workspace.server.release(RENAME_B);
  await rests(workspace, { text: `${OLD}x`, undos: 1 });
});

it("keeps a rename when ⇧⌘Z takes the press during it away", async () => {
  const workspace = await heldRename();
  await undo();
  await redo();
  expect(workspace.footer()).not.toBe(UNDOING);
  await renameEnds(workspace);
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

it("does a ⇧⌘Z after a rename to the same name, which sends no command", async () => {
  const workspace = await typed();
  await undo();
  await rests(workspace, {});
  await rename("{ArrowRight}");
  await redo();
  await expect.poll(() => body(workspace)).toBe(`${OLD}x`);
  await rests(workspace, { text: `${OLD}x` });
  expect(count(workspace, RENAME_B)).toBe(0);
});

it("does a press of a held key during a rename no time", async () => {
  const workspace = await heldRename();
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: true, repeat: true,
    bubbles: true, cancelable: true }));
  expect(workspace.footer()).toBe("");
  await renameEnds(workspace);
  await rests(workspace, { text: `${OLD}x`, tree: RENAMED });
});

it("takes a new Volume that waits for a rename back after its command, and keeps the rename", async () => {
  const workspace = await heldRename();
  await createVolume();
  await expect.poll(titles).toEqual([...RENAMED, "New"]);
  await undo();
  expect([workspace.footer(), titles(), count(workspace, VOLUMES)]).toEqual(["", RENAMED, 0]);
  workspace.server.release(RENAME_B);
  await rests(workspace, { text: `${OLD}x`, tree: RENAMED, undos: 1 });
  expect(count(workspace, VOLUMES)).toBe(1);
});

it("ends a press with no sentence of its own when the Server refuses the command", async () => {
  const workspace = await typed();
  workspace.server.hold(VOLUMES);
  await createVolume();
  await held(workspace, VOLUMES);
  await pressShows(workspace);
  workspace.server.treeElsewhere();
  workspace.server.release(VOLUMES);
  await expect.poll(() => document.querySelector("[data-create-volume-error]")).not.toBeNull();
  await treeRests();
  await rests(workspace, { text: `${OLD}x` });
});

it.each<[string, () => Promise<unknown>, object]>([
  ["a letter", async () => { await end(1); await userEvent.keyboard("q"); }, { text: `Base\nSecondq\nThirdx` }],
  ["a new Volume", createVolume, { text: `${OLD}x`, tree: [...TREE, "New"] }],
])("does a press during a rename, and then %s", async (_name, act, expected) => {
  const workspace = await heldRename();
  await pressShows(workspace);
  await act();
  workspace.server.release(RENAME_B);
  await rests(workspace, { ...expected, undos: 1 });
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
it.each([["cancels it", ""], ["confirms it", "你"]])("cuts no composition with the end of an Undo, when the author %s", async (_name, text) => {
  const workspace = await heldRename();
  await undo();
  const composed = await mark(workspace, "ni");
  workspace.server.release(RENAME_B);
  await expect.poll(() => count(workspace, UNDO)).toBe(1);
  expect([titles(), body(workspace), workspace.shown().editable, workspace.footer()]).toEqual([TREE, composed, true, ""]);
  if (text === "") await applyImeComposition({ operation: "cancel" });
  else await applyTrustedInput({ operation: "insert_text", text });
  await rests(workspace, { text: text === "" ? `${OLD}x` : composed.replace("ni", text), undos: 1 });
});

it("shows 正在撤销… from a press while 撤回 runs, and gives the card back one time", async () => {
  const workspace = await start({ ...ONE, ...RECOVERY });
  workspace.server.holdAnswer(ROUTES.withdraw);
  await click("[data-proposal-withdraw]");
  await held(workspace, ROUTES.withdraw);
  await undo();
  expect([workspace.footer(), count(workspace, UNDO)]).toEqual([UNDOING, 0]);
  workspace.server.release(ROUTES.withdraw);
  await expect.poll(cards).toEqual(PART);
  await rests(workspace, { undos: 1 });
  await expect.poll(() => buttons().every(([, disabled]) => !disabled)).toBe(true);
});

const list = openProposals(CHAPTER);
const typedInCard = async () => {
  const workspace = await start();
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await expect.poll(workspace.saveState).toBe("saved");
  return workspace;
};
/** The page shows the undo of a 接受, and the read of the card, which has the next step, waits. */
const heldCardRead = async () => {
  const workspace = await typedInCard();
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace), workspace.saveState()]).toEqual([[], NEW.replace("new.", "new.y"), "saved"]);
  await frames(10);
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
  // The next press shows the sentence too, so its row is active, also while the save of a letter runs.
  workspace.server.hold(AUTHOR_EDITS);
  await end(1);
  await userEvent.keyboard("q");
  await held(workspace, AUTHOR_EDITS);
  await undo();
  await expect.poll(() => [body(workspace), workspace.shown().alert]).toEqual([OLD, undefined]);
  await click("[data-manuscript-more]");
  await click('[data-manuscript-menu] [data-menu-row="undo"]');
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
});

it("does a press while the page opens a later text of another tab", async () => {
  const workspace = await start();
  await letter(workspace, 1, "x");
  const { server } = workspace;
  server.editElsewhere(CHAPTER);
  server.hold(`GET ${P}`);
  document.dispatchEvent(new Event("visibilitychange"));
  await held(workspace, `GET ${P}`);
  expect(workspace.shown().editable).toBe(false);
  await pressWaits(workspace);
  server.release(`GET ${P}`);
  await expect.poll(() => body(workspace)).toBe(`${OLD}~`);
  await rests(workspace, { text: `${OLD}~` });
});

const rejected = async () => {
  const workspace = await start();
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.shown().editable, workspace.saveState()]).toEqual([[], true, "saved"]);
  await end(2);
  return workspace;
};
it("leaves ⌘Z to the input method in an open composition, also when a decision is next", async () => {
  const workspace = await rejected();
  const composed = await mark(workspace, "ni");
  await undo();
  expect([body(workspace), workspace.shown().editable, workspace.footer()]).toEqual([composed, true, ""]);
  await applyTrustedInput({ operation: "insert_text", text: "你" });
  await rests(workspace, { text: composed.replace("ni", "你") });
});

it("takes input again after an undo of a new Chapter that changed nothing", async () => {
  const workspace = await typed((server) => { server.deleteChapter = true; });
  await createChapter();
  await expect.poll(() => [workspace.ready().title, workspace.shown().editable, workspace.footer()]).toEqual(["Chapter D", true, ""]);
  await undoGoes(workspace);
  workspace.server.act("plain");
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.shown().editable, workspace.shown().alert, workspace.footer()]).toEqual([true, UNCHANGED, ""]);
});

it("goes on in the Chapter that an Undo opened", async () => {
  const workspace = await typed((server) => { server.deleteChapter = true; });
  await createChapter();
  await expect.poll(() => [workspace.ready().title, workspace.shown().editable, workspace.footer()]).toEqual(["Chapter D", true, ""]);
  await undoGoes(workspace);
  // The Chapter goes away with this undo, so it takes no letter.
  await expect.poll(() => workspace.shown().editable).toBe(false);
  await pressWaits(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.ready().title, workspace.shown().editable]).toEqual(["Chapter A", true]);
  await rests(workspace, { undos: 1 });
});

const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
/** Two presses while the answer of a new Chapter waits. */
const pressesInCreate = async (opened = typed) => {
  const workspace = await opened((server) => { server.deleteChapter = true; });
  workspace.server.holdAnswer(CREATE);
  await createChapter();
  await held(workspace, CREATE);
  for (const press of [undo, undo]) await press();
  return workspace;
};
it("does each press from before the end of a new Chapter, which opens by itself", async () => {
  const workspace = await pressesInCreate();
  workspace.server.release(CREATE);
  await rests(workspace, { undos: 1 });
  expect(workspace.ready().title).toBe("Chapter A");
});

const renamed = async () => {
  const workspace = await typed();
  await rename();
  await rests(workspace, { text: `${OLD}x`, tree: RENAMED });
  return workspace;
};
it("shows the sentence of a delete that failed, and no second one, for a press during it", async () => {
  const workspace = await typed();
  const remove = `DELETE ${P}/chapters/${CHAPTER_C}`;
  workspace.server.refuse.add(remove);
  workspace.server.hold(remove);
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await held(workspace, remove);
  await pressShows(workspace);
  workspace.server.release(remove);
  await treeRests();
  await rests(workspace, { text: `${OLD}x`, alert: "无法删除章节。" });
});

it("does a command of the tree after an Undo that did not go out before it", async () => {
  const workspace = await renamed();
  // The Undo waits for the save of a letter and its deletion, which leave no step in the page.
  workspace.server.hold(AUTHOR_EDITS);
  await end(2);
  await userEvent.keyboard("q");
  await held(workspace, AUTHOR_EDITS);
  await userEvent.keyboard("{Backspace}");
  await pressShows(workspace);
  await createVolume();
  expect(count(workspace, UNDO)).toBe(0);
  workspace.server.release(AUTHOR_EDITS);
  await rests(workspace, { text: `${OLD}x`, tree: [...TREE, "New"], undos: 1 });
});

it("takes a letter back at the press while the undo from before it still runs", async () => {
  const workspace = await renamed();
  await undoGoes(workspace);
  await end(2);
  await userEvent.keyboard("q");
  expect(body(workspace)).toBe(`${OLD}xq`);
  await undo();
  expect([body(workspace), workspace.footer(), count(workspace, UNDO)]).toEqual([`${OLD}x`, "", 1]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), workspace.saveState()]).toEqual([`${OLD}x`, "saved"]);
});

it("shows the undo of a decision that went out before a command of the tree", async () => {
  const workspace = await rejected();
  workspace.server.holdAnswer(UNDO);
  await undo();
  await heldUndo(workspace);
  await createVolume();
  workspace.server.release(UNDO);
  await expect.poll(cards).toEqual(PART);
  await rests(workspace, { tree: [...TREE, "New"], undos: 1 });
});

it.each(["another tab was first", "no answer comes"])(
  "tells the author after a letter that the undo before it changed nothing: %s", async (cause) => {
  const workspace = await renamed();
  await undoGoes(workspace);
  if (cause === "no answer comes") workspace.server.refuse.add(UNDO);
  else workspace.server.undoElsewhere();
  await end(2);
  await userEvent.keyboard("q");
  expect(body(workspace)).toBe(`${OLD}xq`);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.shown().alert, workspace.footer(), workspace.saveState()], { timeout: 10_000 })
    .toEqual([UNCHANGED, "", "saved"]);
  workspace.server.refuse.clear();
  await undo();
  await expect.poll(() => [body(workspace), workspace.footer()]).toEqual([`${OLD}x`, ""]);
});

it.each([
  ["the name field of another Chapter", [`[data-chapter-menu="${CHAPTER}"]`, '[data-menu-row="rename"]'],
    TREE.filter((title) => title !== "Chapter A")],
  ["the assistant input", ['textarea[name="assistant-message"]'], TREE],
])("does the presses that wait, and leaves the focus in %s", async (_name, clicks, tree) => {
  const workspace = await renameWaits(await typed((server) => { server.assistance = true; }));
  await undo();
  await undo();
  for (const selector of clicks) await click(selector);
  const field = document.activeElement;
  expect(field?.matches("input, textarea")).toBe(true);
  workspace.server.release(RENAME_B);
  await rests(workspace, { tree, undos: 1 });
  expect(document.activeElement).toBe(field);
});

const LEFT = "无法撤销：最近的修改在《第1章 Chapter A》里，请先到那一章撤销。";
/** Chapter B has a step, and Chapter A shows. */
const stepInB = async (prepare?: (server: Workspace["server"]) => void) => {
  const workspace = await start(ONE, prepare);
  await opens(workspace, "Chapter B");
  await letter(workspace, 0, "b");
  await opens(workspace, "Chapter A");
  return workspace;
};
const inB = (workspace: Workspace) => [workspace.ready().title, body(workspace), workspace.footer(), workspace.shown().alert,
  workspace.saveState()];

it("does the presses in their Chapter, and then opens the Chapter that the author clicked after them", async () => {
  const workspace = await stepInB();
  await letter(workspace, 2, "x");
  await renameWaits(workspace);
  for (const press of [undo, undo]) await press();
  await userEvent.click(workspace.button(CHAPTER_B));
  workspace.server.release(RENAME_B);
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Betab", "", undefined, "saved"]);
  expect([titles(), serverText(workspace), count(workspace, UNDO)]).toEqual([TREE, OLD, 1]);
});

/** The author opens a search result in Chapter B, and the request `name` of the open waits. */
const resultWaits = async (workspace: Workspace, name: string) => {
  await searchManuscriptFor(document, "Beta");
  workspace.server.hold(name);
  await click('[data-search-query="Beta"] [data-search-each]');
  await click("[data-search-match]");
  await held(workspace, name);
  (document.activeElement as HTMLElement).blur();
};

it("does a ⇧⌘Z from the open of a search result in the Chapter of the result", async () => {
  const workspace = await stepInB();
  await opens(workspace, "Chapter B");
  await undo();
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Beta", "", undefined, "saved"]);
  await opens(workspace, "Chapter A");
  await resultWaits(workspace, SWITCH);
  await redo();
  workspace.server.release(SWITCH);
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Betab", "", undefined, "saved"]);
});

// The letter of Chapter B is only a ⇧⌘Z then, so the page has no act that ⌘Z takes back.
it.each(["the key", "the ⋯"])("takes a ⇧⌘Z away with a ⌘Z after it while a Chapter opens: %s", async (way) => {
  const workspace = await stepInB();
  await opens(workspace, "Chapter B");
  await undo();
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Beta", "", undefined, "saved"]);
  await opens(workspace, "Chapter A");
  await resultWaits(workspace, SWITCH);
  await redo();
  if (way === "the key") await undo();
  else {
    await click("[data-manuscript-more]");
    await click('[data-manuscript-menu] [data-menu-row="undo"]:not(:disabled)');
  }
  const edits = count(workspace, AUTHOR_EDITS);
  workspace.server.release(SWITCH);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable]).toEqual(["Chapter B", false, true]);
  await frames(10);
  expect([inB(workspace), count(workspace, AUTHOR_EDITS)]).toEqual([["Chapter B", "Beta", "", undefined, "saved"], edits]);
});

it("keeps a press through a switch whose two answers do not come", async () => {
  const workspace = await typed();
  workspace.server.lostSwitch = 2;
  await resultWaits(workspace, `GET ${P}`);
  expect(count(workspace, SWITCH)).toBe(2);
  await pressWaits(workspace);
  workspace.server.release(`GET ${P}`);
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Beta", "", LEFT, "saved"]);
});

it("gives the presses from before a new Chapter to no Chapter that the author opens then", async () => {
  const workspace = await pressesInCreate(async (prepare) => {
    const opened = await stepInB(prepare);
    await letter(opened, 2, "x");
    return opened;
  });
  workspace.server.hold(READ_B);
  await userEvent.click(workspace.button(CHAPTER_B));
  await held(workspace, READ_B);
  workspace.server.release(CREATE);
  // The click on Chapter B is later than the Enter, so the new Chapter shows in the tree and does not open.
  await expect.poll(titles).toContain("Chapter D");
  workspace.server.release(READ_B);
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Betab", "", UNCHANGED, "saved"]);
  expect([titles(), serverText(workspace), count(workspace, UNDO)]).toEqual([[...TREE, "Chapter D"], `${OLD}x`, 0]);
});

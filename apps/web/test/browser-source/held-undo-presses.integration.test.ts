import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { searchManuscriptFor } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, READ_B, SESSION_READ, SWITCH, UNDO, VOLUME, openProposals }
  from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { ONE, PROPOSAL_READ, RECOVERY, ROUTES, SESSION, cards, click, keyOf, reroute, useDecisionPage, type Workspace }
  from "./decision-page.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { NEW, OLD, PART, READY, WAITING, body, buttons, count, end, fromRun, heldUndo, opens, redo, rename, serverText, start, undo }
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
const pressWaits = async (workspace: Workspace) => {
  await undo();
  expect(workspace.footer()).toBe(UNDOING);
};
const createChapter = async () => {
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("Chapter D{Enter}");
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

it("does a ⇧⌘Z that came during a rename which changes nothing", async () => {
  const workspace = await typed();
  await undo();
  await rests(workspace, {});
  await renameWaits(workspace, "{End}");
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
  await renameEnds(workspace);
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

it.each([["⌘Z", ""], ["⇧⌘Z and ⌘Z", "y"]])("ends %s with the sentence when the Server refuses the command", async (_name, undone) => {
  const workspace = await typed();
  if (undone !== "") {
    await letter(workspace, 1, undone);
    await undo();
    await rests(workspace, { text: `${OLD}x` });
  }
  workspace.server.hold(VOLUMES);
  await createVolume();
  await held(workspace, VOLUMES);
  if (undone !== "") await redo();
  await pressWaits(workspace);
  workspace.server.treeElsewhere();
  workspace.server.release(VOLUMES);
  await expect.poll(() => document.querySelector("[data-create-volume-error]")).not.toBeNull();
  await treeRests();
  await rests(workspace, { text: `${OLD}x`, alert: UNCHANGED });
});

const sentences = () => [...document.querySelectorAll('[role="alert"]')].filter((item) => item.textContent === UNCHANGED);
// Part 3 of #2659 removes these two ends: the page cannot yet send a later command or a later letter after the undo.
it.each<[string, () => Promise<unknown>, object]>([
  ["a letter", async () => { await end(1); await userEvent.keyboard("q"); }, { text: `Base\nSecondq\nThirdx`, tree: RENAMED }],
  ["a new Volume", createVolume, { text: `${OLD}x`, tree: [...RENAMED, "New"] }],
])("ends a press during a rename at %s, with a sentence", async (_name, act, expected) => {
  const workspace = await heldRename();
  await pressWaits(workspace);
  await act();
  await expect.poll(() => [workspace.footer(), sentences().length]).toEqual(["", 1]);
  await renameEnds(workspace);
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
it.each([["does a press that waits when the author cancels a composition", ""],
  ["ends a press that waits with the sentence when a composition gives text", "你"]])("%s", async (_name, text) => {
  const workspace = await heldRename();
  await undo();
  const composed = await mark(workspace, "ni");
  await renameEnds(workspace);
  // No undo cuts the composition.
  expect([body(workspace), workspace.shown().editable, workspace.footer(), count(workspace, UNDO)])
    .toEqual([composed, true, UNDOING, 0]);
  if (text === "") await applyImeComposition({ operation: "cancel" });
  else await applyTrustedInput({ operation: "insert_text", text });
  await expect.poll(() => sentences().length).toBe(text === "" ? 0 : 1);
  await rests(workspace, text === "" ? { text: `${OLD}x`, undos: 1 }
    : { text: composed.replace("ni", text), tree: RENAMED, alert: UNCHANGED });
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

it("keeps a press while the page looks in the Journal after a 拒绝 that the Server refused", async () => {
  const workspace = await typedInCard();
  reroute(workspace.server, ROUTES.reject, async (_before, init) => jsonResponse(await rejectionAnswer(String(init?.body),
    keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "operation_not_pending" })));
  workspace.server.holdAnswer(ROUTES.reject);
  await click("[data-proposal-reject]");
  await held(workspace, ROUTES.reject);
  expect(cards()).toEqual([]);
  // The editor takes input again, and the buttons of the card still wait for that look.
  const atPress: unknown[] = [];
  const shows = new MutationObserver(() => {
    if (!workspace.shown().editable) return;
    shows.disconnect();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }));
    atPress.push(buttons(), candidate());
  });
  shows.observe(document.body, { attributes: true, subtree: true });
  workspace.server.release(ROUTES.reject);
  await expect.poll(() => [candidate(), workspace.footer(), workspace.saveState()]).toEqual(["First new.", "", "saved"]);
  expect([atPress, workspace.shown().alert]).toEqual([[WAITING, "First new.y"], undefined]);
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

it("does a press whose first read waits when the page finds a later text of another tab", async () => {
  const workspace = await renamed();
  const { server } = workspace;
  const read = `GET ${P}/chapters/${CHAPTER}`;
  server.hold(read);
  document.dispatchEvent(new Event("visibilitychange"));
  await held(workspace, read);
  server.editElsewhere(CHAPTER);
  server.hold(SESSION_READ);
  await undo();
  await held(workspace, SESSION_READ);
  server.release(read);
  await expect.poll(() => count(workspace, SESSION_READ)).toBeGreaterThan(1);
  server.release(SESSION_READ);
  await expect.poll(() => body(workspace)).toBe(`${OLD}x~`);
  await rests(workspace, { text: `${OLD}x~`, undos: 1 });
});

it("does a press during the first checks of a Chapter that opened", async () => {
  // The page knows the Proposal from its Run, so the editor waits for its read.
  const workspace = await typed(fromRun);
  await opens(workspace, "Chapter B");
  workspace.server.hold(PROPOSAL_READ);
  await opens(workspace, "Chapter A", false);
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
  await undoGoes(workspace);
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
  await undoGoes(workspace);
  workspace.server.undoElsewhere();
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
  await pressWaits(workspace);
  workspace.server.release(remove);
  await treeRests();
  await rests(workspace, { text: `${OLD}x`, alert: "无法删除章节。" });
});

it.each(["before its request", "in its wait after a rate limit"])("sends no undo when a command of the tree comes %s", async (time) => {
  const workspace = await renamed();
  const limited = time !== "before its request";
  if (limited) workspace.server.limited = true;
  else workspace.server.hold(SESSION_READ);
  await undo();
  if (limited) await expect.poll(() => workspace.waits.length).toBe(1);
  else await held(workspace, SESSION_READ);
  await createVolume();
  const expected = { text: `${OLD}x`, tree: [...RENAMED, "New"], alert: UNCHANGED, undos: limited ? 1 : 0 };
  await rests(workspace, expected);
  if (limited) workspace.waits[0]!();
  else workspace.server.release(SESSION_READ);
  await treeRests();
  await rests(workspace, expected);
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

// A 接受 opens the page again, and the undo needs its editor part until its result (ADR 0160).
it("keeps 接受 disabled after a letter until the undo from before it has its result", async () => {
  const workspace = await renamed();
  workspace.server.holdAnswer(UNDO);
  await undo();
  await held(workspace, UNDO);
  await letter(workspace, 2, "q");
  expect(buttons()).toEqual(WAITING);
  workspace.server.release(UNDO);
  await expect.poll(buttons).toEqual(READY);
  await rests(workspace, { text: `${OLD}xq`, undos: 1 });
});

it("shows the undo of an old change that went out before a command of the tree", async () => {
  const workspace = await beforeLoad();
  workspace.server.holdAnswer(UNDO);
  await undo();
  await heldUndo(workspace);
  await createVolume();
  workspace.server.release(UNDO);
  await expect.poll(cards).toEqual(PART);
  await rests(workspace, { tree: [...TREE, "New"], undos: 1 });
});

it("starts no second undo beside the one that a cancelled composition left", async () => {
  const workspace = await renamed();
  await undoGoes(workspace);
  await mark(workspace, "ni");
  await applyImeComposition({ operation: "cancel" });
  await undo();
  expect([workspace.footer(), body(workspace), count(workspace, UNDO)]).toEqual([UNDOING, `${OLD}x`, 1]);
  workspace.server.release(UNDO);
  await rests(workspace, { undos: 1 });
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
  if (cause === "no answer comes") {
    await expect.poll(() => [count(workspace, UNDO) > 1, workspace.saveState()]).toEqual([true, "saved"]);
    expect(workspace.shown().alert).toBeUndefined();
    workspace.server.refuse.clear();
  }
  await expect.poll(() => [workspace.shown().alert, workspace.footer(), workspace.saveState()], { timeout: 10_000 })
    .toEqual([UNCHANGED, "", "saved"]);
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

const LEFT = "无法撤销：最近的修改在《Chapter A》里，请先到那一章撤销。";
const arrives = async (workspace: Workspace) => {
  workspace.server.hold(READ_B);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready()]).toEqual(["Chapter B!", true]);
};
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

it.each([["names the Chapter of a press", "x", LEFT], ["names no Chapter with no change", "", UNCHANGED]])(
  "%s that the author left, and takes nothing back in the next one", async (_name, text, alert) => {
  const workspace = await stepInB();
  if (text !== "") await letter(workspace, 2, text);
  await renameWaits(workspace);
  for (const press of [undo, undo]) await press();
  await arrives(workspace);
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  expect(body(workspace)).toBe("Betab");
  for (const name of [RENAME_B, READ_B]) workspace.server.release(name);
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Betab", "", alert, "saved"]);
  await expect.poll(titles).toEqual(TREE);
  expect([serverText(workspace), count(workspace, UNDO)]).toEqual([`${OLD}${text}`, 1]);
});

it("keeps the sentence of a letter in an arriving Chapter when its editor takes the letter", async () => {
  const workspace = await stepInB();
  await renameWaits(workspace);
  await undo();
  await arrives(workspace);
  await end(0);
  await userEvent.keyboard("q");
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  for (const name of [RENAME_B, READ_B]) workspace.server.release(name);
  await expect.poll(() => [...inB(workspace), workspace.server.texts[CHAPTER_B]!.body])
    .toEqual(["Chapter B!", "Betabq", "", UNCHANGED, "saved", "Betabq"]);
});

it("does the press in a Chapter after a press of the Chapter that the author left", async () => {
  const workspace = await stepInB();
  // The page cannot show the undo of a letter in a candidate before the Undo of the 拒绝 has its answer.
  await click(".block-proposal-text");
  await userEvent.keyboard("{End}y");
  await expect.poll(() => [workspace.saveState(), buttons()]).toEqual(["saved", READY]);
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "saved", true]);
  await undoGoes(workspace);
  await undo();
  await userEvent.click(workspace.button(CHAPTER_B));
  await undo();
  workspace.server.release(UNDO);
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Beta", "", LEFT, "saved"]);
  expect([serverText(workspace), count(workspace, UNDO)]).toEqual([OLD, 1]);
});

it("keeps a press of the Chapter that the author left before a press in the arriving one", async () => {
  const workspace = await typed(fromRun);
  await opens(workspace, "Chapter B");
  await letter(workspace, 0, "b");
  workspace.server.hold(PROPOSAL_READ);
  await opens(workspace, "Chapter A", false);
  await undo();
  workspace.server.hold(READ_B);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [body(workspace), workspace.shown().editable]).toEqual(["Betab", true]);
  await undo();
  expect([body(workspace), "arriving" in workspace.ready()]).toEqual(["Betab", true]);
  for (const name of [PROPOSAL_READ, READ_B]) workspace.server.release(name);
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Beta", "", LEFT, "saved"]);
});

/** The author opens a search result in Chapter B, and the request `name` of the open waits. */
const resultWaits = async (workspace: Workspace, name: string) => {
  await searchManuscriptFor(document, "Beta");
  workspace.server.hold(name);
  await click('[data-search-query="Beta"] [data-search-match]');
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
  // The new Chapter takes the place of Chapter B in the open switch, and then the author chooses Chapter B again.
  await expect.poll(titles).toContain("Chapter D");
  await userEvent.click(workspace.button(CHAPTER_B));
  workspace.server.release(READ_B);
  await expect.poll(() => inB(workspace)).toEqual(["Chapter B", "Betab", "", LEFT, "saved"]);
  expect([titles(), serverText(workspace), count(workspace, UNDO)]).toEqual([TREE, `${OLD}x`, 1]);
});

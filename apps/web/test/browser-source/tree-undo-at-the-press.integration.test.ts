import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, P, SWITCH, UNDO, VOLUME } from "./chapter-arrival-harness.ts";
import { movesChapter } from "./chapter-move.ts";
import { cards, click, element, ONE, ROUTES, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";
import { body, count, end, OLD, redo, rename, RENAME_B, rests, serverText, start, UNCHANGED, undo } from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// Issue 2596: ⌘Z of a command of the tree shows at the press, and its answer changes nothing on the page.
useDecisionPage();

const TREE = `GET ${P}/manuscript/tree`;
const CHAPTERS = `POST ${P}/volumes/${VOLUME}/chapters`;
const RENAME_VOLUME = `PATCH ${P}/volumes/${VOLUME}`;
const REMOVE_C = `DELETE ${P}/chapters/${CHAPTER_C}`;
const VOLUME_B = "018f0000-0000-7001-8000-000000264701";
/** The titles of the Chapters, with the Volume before the title of a Chapter that is not in the first one. */
const titles = () => [...document.querySelectorAll("[data-chapter-title]")].map((item) => {
  const volume = item.closest<HTMLElement>("li[data-volume-id]")!;
  return volume.dataset.volumeId === VOLUME ? withoutNumber(item.textContent)
    : `${volume.querySelector("[data-volume-title]")!.textContent}: ${withoutNumber(item.textContent)}`;
});
const sentence = () => element('.editor-panel [role="alert"]')?.textContent;
const undoing = () => document.body.textContent.includes("正在撤销");
const seen = () => [titles(), undoing()];
/** What the frames show until the call of the result: each change in its order, also one that goes back. */
const eachChange = (look: () => unknown) => {
  const changes: unknown[] = [];
  let watches = true;
  const watch = () => {
    if (!watches) return;
    const now = look();
    if (JSON.stringify(changes.at(-1)) !== JSON.stringify(now)) changes.push(now);
    requestAnimationFrame(watch);
  };
  watch();
  return () => { watches = false; return changes; };
};
const quiet = () => expect.poll(() => element("[aria-busy]")).toBeNull();
const menu = async (chapter: string, row: string) => {
  await click(`[data-chapter-menu="${chapter}"]`);
  await click(`[data-menu-row="${row}"]`);
};
const deletes = async (chapter: string) => {
  await menu(chapter, "delete");
  await click("[data-confirm-delete-chapter]");
};
const moveToVolume = async (chapter: string) => {
  await menu(chapter, "volume");
  await click(`[data-move-to-volume="${VOLUME_B}"]`);
};
const NAMES = ["Chapter A", "Chapter B", "Chapter C"];
/** Each command, the tree with it, and the request. The open Chapter is A. */
const COMMANDS: Record<string, readonly [() => Promise<unknown>, string, readonly string[]]> = {
  "a rename": [() => rename(), RENAME_B, ["Chapter A", "Chapter B!", "Chapter C"]],
  "a move": [() => movesChapter(CHAPTER_B, "after", CHAPTER_C), RENAME_B, ["Chapter A", "Chapter C", "Chapter B"]],
  "a move to another Volume": [() => moveToVolume(CHAPTER_B), RENAME_B, ["Chapter A", "Chapter C", "Volume B: Chapter B"]],
  "a delete": [() => deletes(CHAPTER_C), REMOVE_C, ["Chapter A", "Chapter B"]],
};
const page = (prepare: Parameters<typeof start>[1] = () => {}) => start(ONE, (server) => {
  server.deleteChapter = true;
  server.laterVolumes.push({ id: VOLUME_B, title: "Volume B" });
  prepare?.(server);
});
/** Does the command `name`, and waits for its answer. */
async function done(workspace: Workspace, name: string) {
  const [act, request, tree] = COMMANDS[name]!;
  await act();
  await expect.poll(titles).toEqual(tree);
  await expect.poll(() => workspace.server.answered.filter((item) => item === request).length).toBe(1);
  await quiet();
  await rests(workspace);
}
const held = async (workspace: Workspace) => { await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true); };

it.each(Object.keys(COMMANDS))("shows the tree of before %s at the press, and keeps it over the answer", async (name) => {
  const workspace = await page();
  await done(workspace, name);
  await end(2);
  const switches = count(workspace, SWITCH);
  workspace.server.hold(UNDO);
  const all = eachChange(seen);
  await undo();
  await held(workspace);
  await frames(5);
  expect(seen()).toEqual([NAMES, false]);
  workspace.server.release(UNDO);
  await quiet();
  await rests(workspace);
  await frames(10);
  // One change in all the frames, and no 正在撤销….
  expect(all()).toEqual([[COMMANDS[name]![2], false], [NAMES, false]]);
  expect([count(workspace, UNDO), count(workspace, SWITCH) - switches, sentence(), workspace.shown().title]).toEqual([1, 0, undefined, "Chapter A"]);
});

it.each(Object.keys(COMMANDS))("takes %s back before its answer, and sends the two in their order", async (name) => {
  const [act, request, tree] = COMMANDS[name]!;
  const workspace = await page();
  workspace.server.hold(request);
  await act();
  await expect.poll(titles).toEqual(tree);
  await expect.poll(() => workspace.server.isHeld(request)).toBe(true);
  const all = eachChange(seen);
  await undo();
  await expect.poll(seen).toEqual([NAMES, false]);
  expect(count(workspace, UNDO)).toBe(0);
  workspace.server.release(request);
  await expect.poll(() => count(workspace, UNDO)).toBe(1);
  await quiet();
  await rests(workspace);
  await frames(10);
  expect(all()).toEqual([[tree, false], [NAMES, false]]);
  expect(workspace.server.texts[CHAPTER_B]!.title).toBe("Chapter B");
});

it.each(Object.keys(COMMANDS))("shows %s again with the sentence when its Undo fails", async (name) => {
  const workspace = await page((server) => { server.undo = true; });
  await done(workspace, name);
  workspace.server.refuse.add(UNDO);
  workspace.server.routes.set(UNDO, async () => new Response("{}", { status: 400 }));
  workspace.server.undoEdits = false;
  await undo();
  await expect.poll(() => [titles(), sentence()]).toEqual([COMMANDS[name]![2], UNCHANGED]);
});

it("takes two renames back at two quick presses", async () => {
  const workspace = await page();
  await rename();
  await rename("{ArrowRight}?");
  await expect.poll(() => workspace.server.answered.filter((item) => item === RENAME_B).length).toBe(2);
  await quiet();
  workspace.server.hold(UNDO);
  const all = eachChange(titles);
  await undo();
  await expect.poll(titles).toEqual(["Chapter A", "Chapter B!", "Chapter C"]);
  await undo();
  await expect.poll(titles).toEqual(NAMES);
  await held(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => count(workspace, UNDO)).toBe(2);
  await quiet();
  await rests(workspace);
  await frames(10);
  expect([all(), workspace.server.texts[CHAPTER_B]!.title]).toEqual(
    [[["Chapter A", "Chapter B!?", "Chapter C"], ["Chapter A", "Chapter B!", "Chapter C"], NAMES], "Chapter B"]);
});

it("takes a rename and a 接受 back at two presses, each at its press", async () => {
  const workspace = await page();
  await click("[data-proposal-accept]");
  await expect.poll(cards).toEqual([]);
  await rests(workspace);
  await done(workspace, "a rename");
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => [titles(), body(workspace)]).toEqual([NAMES, "First new.\nSecond\nThird"]);
  await undo();
  await expect.poll(() => [titles(), document.querySelector(".block-proposal") !== null, undoing()]).toEqual([NAMES, true, false]);
  await held(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [count(workspace, UNDO), serverText(workspace)]).toEqual([2, OLD]);
  await rests(workspace);
  expect(titles()).toEqual(NAMES);
});

it("shows the rename again at ⇧⌘Z before the request of its ⌘Z", async () => {
  const workspace = await page();
  workspace.server.hold(RENAME_B);
  await rename();
  await undo();
  await expect.poll(titles).toEqual(NAMES);
  await redo();
  await expect.poll(titles).toEqual(["Chapter A", "Chapter B!", "Chapter C"]);
  workspace.server.release(RENAME_B);
  await quiet();
  await rests(workspace);
  expect([titles()[1], count(workspace, UNDO)]).toEqual(["Chapter B!", 0]);
});

it.each(["a rename", "a move", "a move to another Volume"].flatMap((name) => [[name, "comes"], [name, "fails"]] as const))(
  "shows no frame of %s from a tree read of before ⌘Z, when the read after the Undo %s", async (name, after) => {
    const [act, request, tree] = COMMANDS[name]!;
    const workspace = await page();
    workspace.server.holdAnswer(TREE);
    await act();
    await expect.poll(() => [titles(), workspace.server.answered.includes(request), workspace.server.isHeld(TREE)]).toEqual([tree, true, true]);
    await rests(workspace);
    if (after === "fails") workspace.server.refuse.add(TREE);
    const all = eachChange(titles);
    await undo();
    await expect.poll(() => workspace.server.answered.includes(UNDO)).toBe(true);
    // A read that fails goes two more times, after 500 ms and 1000 ms.
    await expect.poll(workspace.saveState, { timeout: 4_000 }).toBe("saved");
    await frames(10);
    workspace.server.release(TREE);
    await frames(20);
    expect(all()).toEqual([tree, NAMES]);
  });

it("keeps the tree of the Server at ⌘Z of a move whose neighbour another tab deleted", async () => {
  const workspace = await page();
  // The tree read after the move finds the later tree.
  workspace.server.hold(TREE);
  await movesChapter(CHAPTER_B, "after", CHAPTER_C);
  await expect.poll(() => workspace.server.isHeld(TREE)).toBe(true);
  workspace.server.deleteAsAction(CHAPTER_C);
  workspace.server.release(TREE);
  await expect.poll(titles).toEqual(["Chapter A", "Chapter B"]);
  const all = eachChange(titles);
  await undo();
  await expect.poll(() => workspace.server.answered.includes(UNDO)).toBe(true);
  await rests(workspace);
  await frames(10);
  // The delete of the other tab is the latest act, so the Server takes nothing back.
  expect([all(), sentence()]).toEqual([[["Chapter A", "Chapter B"]], UNCHANGED]);
});

it.each(["applies", "fails"])("keeps the page after ⌘Z and ⇧⌘Z of a rename whose command waits for its answer and %s", async (way) => {
  const workspace = await page();
  const errors: unknown[] = [];
  const caught = (event: ErrorEvent | PromiseRejectionEvent) => { errors.push("reason" in event ? event.reason : event.error); };
  window.addEventListener("error", caught);
  window.addEventListener("unhandledrejection", caught);
  const volume = () => element(`li[data-volume-id="${VOLUME}"] [data-volume-title]`)?.textContent;
  workspace.server.hold(RENAME_VOLUME);
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("{ArrowRight}!{Enter}");
  await expect.poll(() => workspace.server.isHeld(RENAME_VOLUME)).toBe(true);
  await undo();
  await expect.poll(volume).toBe("Volume A");
  await redo();
  await expect.poll(volume).toBe("Volume A!");
  if (way === "fails") workspace.server.treeElsewhere();
  workspace.server.release(RENAME_VOLUME);
  await quiet();
  await rests(workspace);
  await frames(5);
  window.removeEventListener("error", caught);
  window.removeEventListener("unhandledrejection", caught);
  // A command that failed gives the typed title back to its field.
  expect([errors, count(workspace, RENAME_VOLUME), count(workspace, UNDO), workspace.server.volumeTitle,
    volume() ?? element<HTMLInputElement>('[name="volume-title"]')?.value])
    .toEqual([[], 1, 0, way === "fails" ? "Volume A" : "Volume A!", "Volume A!"]);
});

it("keeps the open Chapter, its caret, and its text over a move of it to another Volume, and takes back a later letter first", async () => {
  const workspace = await page();
  await userEvent.click(workspace.button(CHAPTER_B));
  await workspace.opened("Chapter B");
  await quiet();
  await end(0);
  const editor = element("[data-manuscript-editor]");
  const [before, text] = [caret(), body(workspace)];
  const switches = count(workspace, SWITCH);
  workspace.server.hold(RENAME_B);
  await moveToVolume(CHAPTER_B);
  await expect.poll(() => workspace.server.isHeld(RENAME_B)).toBe(true);
  const tree = COMMANDS["a move to another Volume"]![2];
  const saved = () => expect.poll(() => [workspace.saveState(), workspace.server.texts[CHAPTER_B]!.body]).toEqual(["saved", body(workspace)]);
  const shownPage = () => [titles(), workspace.shown().title, withoutNumber(element("[aria-current=true]")?.textContent), body(workspace),
    element("[data-manuscript-editor]") === editor];
  expect([shownPage(), caret()]).toEqual([[tree, "Chapter B", "Chapter B", text, true], before]);
  workspace.server.release(RENAME_B);
  await quiet();
  await end(0);
  await userEvent.keyboard("x");
  await saved();
  expect(shownPage()).toEqual([tree, "Chapter B", "Chapter B", `${text}x`, true]);
  await undo();
  await expect.poll(shownPage).toEqual([tree, "Chapter B", "Chapter B", text, true]);
  await undo();
  await expect.poll(shownPage).toEqual([NAMES, "Chapter B", "Chapter B", text, true]);
  await expect.poll(() => count(workspace, UNDO)).toBeGreaterThan(0);
  await quiet();
  await saved();
  await frames(10);
  expect([shownPage(), workspace.server.volumeOf, count(workspace, SWITCH) - switches, sentence()])
    .toEqual([[NAMES, "Chapter B", "Chapter B", text, true], {}, 0, undefined]);
});

it.each([["a move to another Volume", CHAPTER_B], ["a delete", CHAPTER_C]] as const)(
  "opens the closed Volume at ⌘Z of %s, and leaves it closed at the answer when the author closes it after that", async (name, chapter) => {
    const workspace = await page();
    const seen = () => element(`li[data-volume-id="${VOLUME}"] li[data-chapter-id="${chapter}"]`)?.checkVisibility();
    const expanded = () => element(`[data-volume-expand="${VOLUME}"]`)?.getAttribute("aria-expanded");
    const fold = () => click(`[data-volume-expand="${VOLUME}"]`);
    await done(workspace, name);
    await fold();
    expect([seen(), expanded()]).toEqual([undefined, "false"]);
    await end(2);
    workspace.server.hold(UNDO);
    await undo();
    await held(workspace);
    expect([seen(), expanded()]).toEqual([true, "true"]);
    await fold();
    workspace.server.release(UNDO);
    await quiet();
    await rests(workspace);
    await frames(10);
    expect([seen(), expanded(), titles()]).toEqual([false, "false", NAMES]);
  });

it("opens the closed Volume again at a second move of the Chapter that ⌘Z took out of it", async () => {
  const workspace = await page();
  const expanded = () => [VOLUME, VOLUME_B].map((id) => element(`[data-volume-expand="${id}"]`)?.getAttribute("aria-expanded"));
  await done(workspace, "a move to another Volume");
  await click(`[data-volume-expand="${VOLUME_B}"]`);
  expect(expanded()).toEqual(["true", "false"]);
  await undo();
  await expect.poll(() => count(workspace, UNDO)).toBe(1);
  await quiet();
  await rests(workspace);
  expect([titles(), expanded()]).toEqual([NAMES, ["true", "false"]]);
  await moveToVolume(CHAPTER_B);
  await expect.poll(() => [titles(), expanded()]).toEqual([COMMANDS["a move to another Volume"]![2], ["true", "true"]]);
});

it("goes on typing over ⌘Z of a rename", async () => {
  const workspace = await page();
  await done(workspace, "a rename");
  await end(2);
  workspace.server.hold(UNDO);
  await undo();
  await held(workspace);
  await userEvent.keyboard("ab");
  expect([titles(), body(workspace)]).toEqual([NAMES, `${OLD}ab`]);
  workspace.server.release(UNDO);
  await userEvent.keyboard("cd");
  await rests(workspace);
  expect([titles(), body(workspace), serverText(workspace), document.activeElement === element("[data-manuscript-editor]"),
    count(workspace, UNDO)]).toEqual([NAMES, `${OLD}abcd`, `${OLD}abcd`, true, 1]);
});

it.each([["the same row", CHAPTER_B], ["another row", CHAPTER_C]])("keeps the typed title in the open field of %s over the answer", async (_name, chapter) => {
  const workspace = await page();
  await done(workspace, "a rename");
  workspace.server.hold(UNDO);
  await undo();
  await held(workspace);
  await menu(chapter, "rename");
  await userEvent.keyboard("{ArrowRight} typed");
  const field = element<HTMLInputElement>('[name="chapter-title"]')!;
  const typed = `${chapter === CHAPTER_B ? "Chapter B" : "Chapter C"} typed`;
  expect(field.value).toBe(typed);
  workspace.server.release(UNDO);
  await quiet();
  await frames(10);
  expect([element('[name="chapter-title"]') === field, field.value, document.activeElement === field]).toEqual([true, typed, true]);
  await userEvent.keyboard("{Escape}");
  await expect.poll(titles).toEqual(NAMES);
});

it("shows the row of the open Chapter that a move back keeps in its place in the view, and opens no Chapter", async () => {
  const workspace = await page();
  await userEvent.click(workspace.button(CHAPTER_B));
  await workspace.opened("Chapter B");
  await quiet();
  await movesChapter(CHAPTER_B, "after", CHAPTER_C);
  await expect.poll(titles).toEqual(["Chapter A", "Chapter C", "Chapter B"]);
  await expect.poll(() => workspace.server.answered.includes(RENAME_B)).toBe(true);
  await quiet();
  const list = element(".tree-list")!;
  // A short list that scrolls, with the open row in the view.
  list.style.height = "70px";
  list.style.overflowY = "auto";
  element(`li[data-chapter-id="${CHAPTER_B}"]`)!.scrollIntoView({ block: "nearest" });
  await frames(2);
  const switches = count(workspace, SWITCH);
  await undo();
  await expect.poll(titles).toEqual(NAMES);
  await quiet();
  await frames(5);
  const [row, box] = [element(`li[data-chapter-id="${CHAPTER_B}"]`)!.getBoundingClientRect(), list.getBoundingClientRect()];
  expect([row.top >= box.top - 1 && row.bottom <= box.bottom + 1, count(workspace, SWITCH) - switches, workspace.shown().title,
    withoutNumber(element("[aria-current=true]")?.textContent)]).toEqual([true, 0, "Chapter B", "Chapter B"]);
});

it("removes the row of the open new Chapter at the press, and shows Chapter A, which takes no letter before its suggestion shows", async () => {
  const workspace = await page();
  await menu(CHAPTER, "after");
  await userEvent.keyboard("New{Enter}");
  await expect.poll(() => workspace.server.answered.includes(CHAPTERS)).toBe(true);
  await workspace.opened("New");
  await quiet();
  workspace.server.hold(UNDO);
  await undo();
  await held(workspace);
  const text = body(workspace);
  await userEvent.keyboard("!");
  expect([...seen(), workspace.shown().title, workspace.shown().editable, body(workspace)]).toEqual([NAMES, false, "Chapter A", false, text]);
  workspace.server.release(UNDO);
  await workspace.opened("Chapter A");
  await quiet();
  await expect.poll(() => cards().length).toBe(1);
  expect(seen()).toEqual([NAMES, false]);
});

it("shows the row of the deleted open Chapter at the press, and the Chapter, and reads no copy of it", async () => {
  const workspace = await page();
  await deletes(CHAPTER);
  await workspace.opened("Chapter B");
  await quiet();
  workspace.server.hold(UNDO);
  await undo();
  await held(workspace);
  expect([...seen(), workspace.shown().title]).toEqual([NAMES, false, "Chapter A"]);
  const reads = count(workspace, `GET ${P}/chapters/${CHAPTER}`);
  workspace.pointer(CHAPTER, true);
  workspace.stay();
  await frames(5);
  expect(count(workspace, `GET ${P}/chapters/${CHAPTER}`)).toBe(reads);
  workspace.server.release(UNDO);
  await workspace.opened("Chapter A");
  await quiet();
  expect(seen()).toEqual([NAMES, false]);
});

it("opens a Chapter that came back after the answer when the author clicks it before", async () => {
  const workspace = await page();
  await done(workspace, "a delete");
  workspace.server.hold(UNDO);
  await undo();
  await held(workspace);
  await userEvent.click(workspace.button(CHAPTER_C));
  await frames(5);
  expect([count(workspace, SWITCH), workspace.shown().title]).toEqual([0, "Chapter A"]);
  workspace.server.release(UNDO);
  await workspace.opened("Chapter C");
});

const caret = () => { const { anchorNode, anchorOffset } = getSelection()!; return [anchorNode?.textContent, anchorOffset]; };
it("keeps the caret in a candidate over ⌘Z of a rename", async () => {
  const workspace = await page();
  await done(workspace, "a rename");
  await userEvent.click(element(".block-proposal-text")!);
  const before = caret();
  expect(before[0]).toBe("First new.");
  workspace.server.hold(UNDO);
  await undo();
  await held(workspace);
  expect([titles(), caret()]).toEqual([NAMES, before]);
  workspace.server.release(UNDO);
  await quiet();
  await rests(workspace);
  await frames(10);
  expect([titles(), caret()]).toEqual([NAMES, before]);
});

it("keeps the caret at the accepted text over a rename and its ⌘Z before the answer of 接受", async () => {
  const workspace = await page();
  await userEvent.click(element(".block-proposal-text")!);
  workspace.server.hold(ROUTES.accept);
  await applyTrustedInput({ operation: "pointer_down", selector: "[data-proposal-accept]" });
  await applyTrustedInput({ operation: "pointer_up" });
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  await rename();
  await expect.poll(titles).toEqual(COMMANDS["a rename"]![2]);
  element("[data-manuscript-editor]")!.focus();
  await undo();
  await expect.poll(titles).toEqual(NAMES);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => count(workspace, UNDO)).toBe(1);
  await quiet();
  await rests(workspace);
  await frames(10);
  await userEvent.keyboard("x");
  await rests(workspace);
  expect([titles(), serverText(workspace)]).toEqual([NAMES, "First new.x\nSecond\nThird"]);
});

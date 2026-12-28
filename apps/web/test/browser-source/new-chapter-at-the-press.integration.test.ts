import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { REMOVED_CHAPTER_SENTENCE } from "../../src/local-recovery-panel.tsx";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, authorWaits, CHAPTER_B, CHAPTER_C, openWorkspace, P, RETURN_C, seedRun, SWITCH, UNDO, VOLUME }
  from "./chapter-arrival-harness.ts";
import { answer, decide, element, ONE, open as openDecision, useDecisionPage, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";

// #2676: a new Chapter opens at the press and takes the letters. For the wait the page has two Chapters: the open one, which
// still saves, and the new one, which the Server can still refuse.
useDecisionPage();

const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
const TREE = ["Chapter A", "Chapter B", "Chapter C"];
const text = (selector: string) => [...document.querySelectorAll(selector)].map((item) => item.textContent?.trim());
const click = async (selector: string) => {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector)!);
};
const all = (server: Server) => Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true, sessionBases: true });
const open = (prepare: (server: Server) => void = () => {}) => openWorkspace((server) => { prepare(all(server)); });
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
const held = ({ server }: Workspace, name: string) => expect.poll(() => server.isHeld(name)).toBe(true);
const count = ({ server }: Workspace, name: string) => server.requests.filter((each) => each === name).length;
const chapters = () => text("[data-chapter-title]");
/** The title, the text, and the focus of the editor that shows. */
const seen = (workspace: Workspace) => {
  const { title, body, editable } = workspace.shown();
  return [title, body, editable, document.activeElement === workspace.editor()];
};
const recovery = () => ({ texts: text("[data-local-recovery-text]"),
  removed: element("[data-local-recovery]")?.textContent?.includes(REMOVED_CHAPTER_SENTENCE) === true });
const NONE = { texts: [], removed: false };
const field = () => element<HTMLInputElement>("form[data-create-chapter] input");
const presses = async (title = "New") => {
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await expect.poll(field).not.toBeNull();
  await userEvent.keyboard(`${title}{Enter}`);
};
/** The new Chapter shows, and its request waits. */
const creates = async (workspace: Workspace) => {
  workspace.server.hold(CREATE);
  await presses();
  expect(seen(workspace)).toEqual(["New", "", true, true]);
  await held(workspace, CREATE);
};
const newText = ({ server }: Workspace) => server.texts[server.created.at(-1)!]?.body;
/** The page has the Editor Session of the new Chapter, and the Server has its text. */
const opens = async (workspace: Workspace, body: string) => {
  await expect.poll(() => [workspace.ready(), newText(workspace), workspace.saveState()], { timeout: 5_000 })
    .toEqual([{ title: "New", body, editable: true, alert: undefined }, body, "saved"]);
  expect(recovery()).toEqual(NONE);
};

it("saves the letters of the open Chapter during the wait, and the ones of the new Chapter after its open", async () => {
  const workspace = await open();
  const { server } = workspace;
  workspace.stopIdle();
  await workspace.typeAtEnd("!");
  await creates(workspace);
  await userEvent.keyboard("new");
  workspace.stopIdle(false);
  workspace.runIdle();
  await expect.poll(() => server.texts[CHAPTER]!.body).toBe("Base!");
  await frames(20);
  expect([server.editRequests.length, seen(workspace), workspace.saveState(), recovery()])
    .toEqual([1, ["New", "new", true, true], "saving", NONE]);
  server.release(CREATE);
  await opens(workspace, "new");
  expect([server.editRequests.length, server.texts[CHAPTER]!.body]).toEqual([2, "Base!"]);
});

it("shows only the new Chapter from the press to its open, and types on over the open with no click", async () => {
  const workspace = await open();
  const titles = new Set<string | null | undefined>();
  const keep = () => { titles.add(element(".editor-panel h2")?.textContent); };
  await creates(workspace);
  const watch = new MutationObserver(keep);
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  await userEvent.keyboard("one two{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  workspace.server.release(CREATE);
  await opens(workspace, "one two");
  await userEvent.keyboard("x");
  await opens(workspace, "one xtwo");
  watch.disconnect();
  expect([[...titles], workspace.server.switches.length]).toEqual([["New"], 1]);
});

it("changes the editor of the new Chapter only after the end of a composition", async () => {
  const workspace = await open();
  await creates(workspace);
  const editor = workspace.editor();
  await userEvent.keyboard("a");
  await applyImeComposition({ text: "zhong", selectionStart: 5, selectionEnd: 5 });
  workspace.server.release(CREATE);
  await expect.poll(() => workspace.server.switches.length).toBe(1);
  await frames(30);
  expect([workspace.editor() === editor, workspace.shown().body]).toEqual([true, "azhong"]);
  await applyTrustedInput({ operation: "insert_text", text: "中文" });
  await expect.poll(() => workspace.editor() === editor).toBe(false);
  await userEvent.keyboard("q");
  await opens(workspace, "a中文q");
});

it.each(["the state of the Session", "a new editor part"])("shows the text of a decision that landed under a new Chapter that is refused, with %s", async (way) => {
  const workspace = await openDecision(ONE, (server) => { all(server).noSessionState = way === "a new editor part"; });
  const { server } = workspace;
  await decide(workspace, "accept");
  await presses();
  await userEvent.keyboard("ne");
  server.hold(CREATE);
  await answer(workspace, "accept");
  await held(workspace, CREATE);
  expect(seen(workspace)).toEqual(["New", "ne", true, true]);
  await userEvent.keyboard("w");
  server.treeElsewhere();
  server.release(CREATE);
  await expect.poll(() => [workspace.shown().title, workspace.shown().body]).toEqual(["Chapter A", "First new.\nSecond\nThird"]);
  await expect.poll(recovery).toEqual({ texts: ["new"], removed: false });
});

it("keeps the new Chapter with its letters and its caret when the open one opens again on a later text", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("ac{ArrowLeft}");
  const editor = workspace.editor();
  workspace.server.editElsewhere(CHAPTER);
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => workspace.editor() === editor, { timeout: 5_000 }).toBe(false);
  await userEvent.keyboard("b");
  expect(seen(workspace)).toEqual(["New", "abc", true, true]);
  workspace.server.release(CREATE);
  await opens(workspace, "abc");
  expect(workspace.server.texts[CHAPTER]!.body).toBe("Base~");
});

it.each([["with letters", "new"], ["with no letter", ""]])("gives the form back when the Server refuses the create: %s", async (_name, letters) => {
  const workspace = await open();
  await creates(workspace);
  if (letters !== "") await userEvent.keyboard(letters);
  workspace.server.treeElsewhere();
  workspace.server.release(CREATE);
  await expect.poll(field).not.toBeNull();
  await expect.poll(recovery).toEqual(letters === "" ? NONE : { texts: [letters], removed: false });
  // A letter on its way to the new Chapter must not go into the title.
  expect([workspace.shown().title, workspace.shown().body, field()!.value, document.activeElement === field(), chapters()])
    .toEqual(["Chapter A", "Base", "New", letters === "", TREE]);
});

it("goes back to the open Chapter at a click while the new one has no letter, and stays there", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.click(workspace.button(CHAPTER));
  expect(workspace.ready()).toMatchObject({ title: "Chapter A", body: "Base", editable: true });
  workspace.server.release(CREATE);
  await expect.poll(() => element("[aria-busy]")).toBeNull();
  await frames(20);
  expect([workspace.shown().title, workspace.server.switches, chapters()]).toEqual(["Chapter A", [], [...TREE, "New"]]);
});

it.each([["the open Chapter", CHAPTER, "Chapter A"], ["another Chapter", CHAPTER_B, "Chapter B"]])(
  "goes to %s after the save of the letters of the new one", async (_name, id, title) => {
    const workspace = await open();
    await creates(workspace);
    await userEvent.keyboard("new");
    await userEvent.click(workspace.button(id));
    await frames(5);
    expect(workspace.shown()).toMatchObject({ title: "New", body: "new" });
    workspace.server.release(CREATE);
    await expect.poll(() => workspace.ready(), { timeout: 5_000 }).toMatchObject({ title, editable: true });
    expect([newText(workspace), workspace.server.switches.length, recovery()]).toEqual(["new", 2, NONE]);
  });

it("goes to a clicked Chapter when the create of the new one with letters is refused", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("new");
  await userEvent.click(workspace.button(CHAPTER_B));
  workspace.server.treeElsewhere();
  workspace.server.release(CREATE);
  await expect.poll(() => workspace.ready(), { timeout: 5_000 }).toMatchObject({ title: "Chapter B", editable: true });
  await expect.poll(recovery).toEqual({ texts: ["new"], removed: false });
});

it("takes a letter of the new Chapter back at the press, before its open and after it, and none of the open Chapter", async () => {
  const workspace = await open();
  await workspace.typeAtEnd("x");
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Basex", "saved"]);
  await creates(workspace);
  await userEvent.keyboard("ab");
  authorWaits();
  await userEvent.keyboard("c");
  authorWaits();
  await userEvent.keyboard("d");
  await undo();
  expect(seen(workspace)).toEqual(["New", "abc", true, true]);
  workspace.server.release(CREATE);
  await opens(workspace, "abc");
  await userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
  await opens(workspace, "abcd");
  for (const body of ["abc", "ab", ""]) {
    await undo();
    await opens(workspace, body);
  }
  await undo();
  await expect.poll(() => [seen(workspace).slice(0, 3), chapters()]).toEqual([["Chapter A", "Basex", true], TREE]);
});

it("takes the new Chapter back after its answer when no letter is left in it", async () => {
  const workspace = await open();
  await workspace.typeAtEnd("x");
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Basex", "saved"]);
  await creates(workspace);
  await userEvent.keyboard("a");
  await undo();
  await undo();
  expect(seen(workspace)).toEqual(["New", "", true, true]);
  workspace.server.release(CREATE);
  await expect.poll(() => [workspace.shown(), chapters()], { timeout: 5_000 })
    .toEqual([{ title: "Chapter A", body: "Basex", editable: true, alert: undefined }, TREE]);
  await frames(20);
  expect([count(workspace, UNDO), workspace.server.texts[CHAPTER]!.body, recovery()]).toEqual([1, "Basex", NONE]);
});

it("puts the letters into the list, and shows the open Chapter at once, when the author deletes the new Chapter", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("new");
  const id = element("li[data-chapter-id]:last-child")!.getAttribute("data-chapter-id")!;
  for (const row of [`[data-chapter-menu="${id}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) await click(row);
  expect([workspace.shown().title, chapters()]).toEqual(["Chapter A", TREE]);
  workspace.server.release(CREATE);
  await expect.poll(recovery).toEqual({ texts: ["new"], removed: true });
  expect([workspace.server.switches, workspace.server.editRequests]).toEqual([[], []]);
});

it("opens the second of two new Chapters after the first one has its letters, and takes letters in it at once", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("new");
  await presses("Second");
  expect([workspace.shown().title, chapters()]).toEqual(["New", [...TREE, "New", "Second"]]);
  workspace.server.release(CREATE);
  await expect.poll(() => workspace.shown().title, { timeout: 5_000 }).toBe("Second");
  await userEvent.keyboard("two");
  await expect.poll(() => [workspace.ready(), workspace.saveState()], { timeout: 5_000 })
    .toEqual([{ title: "Second", body: "two", editable: true, alert: undefined }, "saved"]);
  expect([workspace.server.created.map((id) => workspace.server.texts[id]!.body), recovery()]).toEqual([["new", "two"], NONE]);
});

it("opens the new Chapter after a delete that the author pressed after it", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("ne");
  for (const row of [`[data-chapter-menu="${CHAPTER_C}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) await click(row);
  await workspace.typeAtEnd("w");
  workspace.server.release(CREATE);
  await opens(workspace, "new");
  expect(chapters()).toEqual(["Chapter A", "Chapter B", "New"]);
});

it("does not leave the letters of the new Chapter for a candidate in another Chapter", async () => {
  const workspace = await open((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); });
  await creates(workspace);
  await userEvent.keyboard("new");
  await click("[data-proposal-return]");
  expect(workspace.shown()).toMatchObject({ title: "New", body: "new", alert: "无法切换章节：请等这次操作完成。" });
  workspace.server.release(CREATE);
  await expect.poll(() => [workspace.ready().title, newText(workspace), workspace.saveState()], { timeout: 5_000 }).toEqual(["New", "new", "saved"]);
});

/** A Project with no Chapter. */
const openEmpty = async () => {
  const workspace = await open((server) => {
    for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
    server.moveTo(CHAPTER_C);
  });
  for (const row of [`[data-chapter-menu="${CHAPTER_C}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) await click(row);
  await expect.poll(() => element(".no-chapter-line")).not.toBeNull();
  await expect.poll(() => element("[aria-busy]")).toBeNull();
  return workspace;
};

it("takes letters and ⌘Z in the first Chapter of a Project before its answer, and saves them after its open", async () => {
  const workspace = await openEmpty();
  await creates(workspace);
  expect(element(".no-chapter-line")).toBeNull();
  await userEvent.keyboard("ab");
  authorWaits();
  await userEvent.keyboard("c");
  await undo();
  expect(seen(workspace)).toEqual(["New", "ab", true, true]);
  authorWaits();
  await userEvent.keyboard("d");
  workspace.server.release(CREATE);
  await opens(workspace, "abd");
  await userEvent.keyboard("e");
  await opens(workspace, "abde");
  for (const body of ["abd", "ab"]) {
    authorWaits();
    await undo();
    await opens(workspace, body);
  }
});

it("does one ⌘Z for each press in the first Chapter of a Project, also with the focus out of the text", async () => {
  const workspace = await openEmpty();
  await creates(workspace);
  await userEvent.keyboard("ab");
  authorWaits();
  await userEvent.keyboard("c");
  element("[data-manuscript-more]")!.focus();
  await undo();
  expect(workspace.shown()).toMatchObject({ title: "New", body: "ab" });
  workspace.server.release(CREATE);
  await opens(workspace, "ab");
  await frames(20);
  expect([count(workspace, UNDO), workspace.shown().body]).toEqual([0, "ab"]);
});

it("takes the first Chapter of a Project back after its answer when no letter is left in it", async () => {
  const workspace = await openEmpty();
  await creates(workspace);
  await userEvent.keyboard("a");
  await undo();
  await undo();
  workspace.server.release(CREATE);
  await expect.poll(() => [element(".no-chapter-line") !== null, chapters(), count(workspace, UNDO)], { timeout: 5_000 }).toEqual([true, [], 1]);
  expect(recovery()).toEqual(NONE);
});

it.each(["a Project with no Chapter", "a Project with Chapters"])("has the letters in the list after a reload before the answer: %s", async (project) => {
  const workspace = await (project === "a Project with no Chapter" ? openEmpty() : open());
  await creates(workspace);
  await userEvent.keyboard("new");
  await workspace.reload(true);
  await expect.poll(() => recovery().texts, { timeout: 5_000 }).toEqual(["new"]);
  expect(count(workspace, AUTHOR_EDITS)).toBe(0);
});

it("shows the form and the line of no Chapter again when the Server refuses the first Chapter", async () => {
  const workspace = await openEmpty();
  await creates(workspace);
  await userEvent.keyboard("new");
  workspace.server.treeElsewhere();
  workspace.server.release(CREATE);
  await expect.poll(field).not.toBeNull();
  await expect.poll(recovery).toEqual({ texts: ["new"], removed: false });
  expect([element(".no-chapter-line") !== null, field()!.value, document.activeElement === field()]).toEqual([true, "New", false]);
});

it("keeps the new Chapter when its open fails as each other Chapter: the open one shows with the sentence, and the letters are in the list", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("new");
  workspace.server.conflicts.add(element("li[data-chapter-id]:last-child")!.getAttribute("data-chapter-id")!);
  workspace.server.release(CREATE);
  await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: "无法打开这一章。" });
  await expect.poll(recovery).toEqual({ texts: ["new"], removed: false });
  expect([count(workspace, SWITCH), chapters()]).toEqual([1, [...TREE, "New"]]);
});

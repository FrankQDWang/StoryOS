import { expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { REMOVED_CHAPTER_SENTENCE } from "../../src/local-recovery-panel.tsx";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { asksToStay, AUTHOR_EDITS, authorWaits, CHAPTER_B, CHAPTER_C, openWorkspace, P, JUMP, suggestFromRun, SWITCH, UNDO, VOLUME }
  from "./chapter-arrival-harness.ts";
import { answer, decide, element, ONE, open as openDecision, useDecisionPage, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// #2676: a new Chapter opens at the press and takes the letters. For the wait the page has two Chapters: the open one, which
// still saves, and the new one, which the Server can still refuse.
useDecisionPage();

const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
const TREE = ["Chapter A", "Chapter B", "Chapter C"];
const text = (selector: string) => [...document.querySelectorAll(selector)].map((item) => withoutNumber(item.textContent.trim()));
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

/** The composition is open, and the page goes on. */
const composes = async () => {
  await applyImeComposition({ text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => element("[data-manuscript-editor]")!.innerText).toContain("zhong");
};
const confirms = (text: string) => applyTrustedInput({ operation: "insert_text", text });
/** The browser moves the caret of an arrow key after the answer to the key, and only in a text with the focus. */
const caretMoved = () => expect.poll(() => ({ offset: document.getSelection()?.anchorOffset,
  inText: document.activeElement === element("[data-manuscript-editor]"), window: document.hasFocus() }))
  .toEqual({ offset: 1, inText: true, window: true });
/** The browser moved the caret and did not tell it yet. */
const late = (event: Event) => { event.stopImmediatePropagation(); };
const lastRow = () => element("li[data-chapter-id]:last-child")!.getAttribute("data-chapter-id")!;
const deletes = async (chapterId: string) => {
  for (const row of [`[data-chapter-menu="${chapterId}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) await click(row);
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
  const keep = () => { titles.add(withoutNumber(element(".editor-panel h2")?.textContent)); };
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
  expect(workspace.shown()).toMatchObject({ title: "Chapter A", body: "Base", editable: true });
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
    await workspace.opened(title);
    expect([newText(workspace), workspace.server.switches.length, recovery()]).toEqual(["new", 2, NONE]);
  });

it("goes to a clicked Chapter when the create of the new one with letters is refused", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("new");
  await userEvent.click(workspace.button(CHAPTER_B));
  workspace.server.treeElsewhere();
  workspace.server.release(CREATE);
  await workspace.opened("Chapter B");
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

it("puts the letters into the list, and shows the next Chapter at once, when the author deletes the new Chapter", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("new");
  await deletes(lastRow());
  expect([workspace.shown().title, chapters()]).toEqual(["Chapter C", TREE]);
  workspace.server.release(CREATE);
  await expect.poll(recovery).toEqual({ texts: ["new"], removed: true });
  await workspace.opened("Chapter C");
  expect([workspace.server.switches, workspace.server.editRequests]).toEqual([[[CHAPTER, CHAPTER_C]], []]);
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
  await deletes(CHAPTER_C);
  await workspace.typeAtEnd("w");
  workspace.server.release(CREATE);
  await opens(workspace, "new");
  expect(chapters()).toEqual(["Chapter A", "Chapter B", "New"]);
});

it("saves the letters of the new Chapter before the jump to a candidate in another Chapter", async () => {
  const workspace = await open((server) => { suggestFromRun(server); });
  await creates(workspace);
  await userEvent.keyboard("new");
  await click(JUMP);
  await frames(20);
  expect([seen(workspace).slice(0, 3), workspace.shown().alert, workspace.server.switches]).toEqual([["New", "new", true], undefined, []]);
  workspace.server.release(CREATE);
  await expect.poll(() => [workspace.ready().title, newText(workspace), workspace.saveState()], { timeout: 5_000 }).toEqual(["Chapter C", "new", "saved"]);
  expect([workspace.server.switches.map(([, to]) => to), recovery()]).toEqual([[workspace.server.created[0], CHAPTER_C], NONE]);
});

it.each(["a clicked Chapter", "an earlier new Chapter"])("cuts no composition of a new Chapter at the open of %s", async (first) => {
  const workspace = await open();
  const { server } = workspace;
  server.hold(SWITCH);
  if (first === "a clicked Chapter") await userEvent.click(workspace.button(CHAPTER_B));
  else await presses("First");
  await held(workspace, SWITCH);
  await presses();
  await userEvent.keyboard("a");
  const editor = workspace.editor();
  await composes();
  const before = count(workspace, `GET ${P}`);
  server.release(SWITCH);
  await expect.poll(() => count(workspace, `GET ${P}`)).toBe(before + 1);
  await frames(40);
  expect([workspace.editor() === editor, workspace.shown().body]).toEqual([true, "azhong"]);
  await confirms("中文");
  await opens(workspace, "a中文");
});

it("puts a composition over a refused create into the list, and not a part of it", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("a");
  const editor = workspace.editor();
  await composes();
  workspace.server.treeElsewhere();
  workspace.server.release(CREATE);
  await expect.poll(field).not.toBeNull();
  await frames(20);
  expect([workspace.editor() === editor, workspace.shown().title]).toEqual([true, "New"]);
  await confirms("中文");
  await expect.poll(recovery).toEqual({ texts: ["a中文"], removed: false });
  expect(workspace.shown()).toMatchObject({ title: "Chapter A", body: "Base" });
});

it.each(["a Project with no Chapter", "a Project with Chapters"])("keeps the caret when the author is at another window: %s", async (project) => {
  const workspace = await (project === "a Project with no Chapter" ? openEmpty() : open());
  await creates(workspace);
  await userEvent.keyboard("ac{ArrowLeft}");
  await caretMoved();
  // The browser gives the blur, and the editor stays the active element of the page.
  workspace.editor().dispatchEvent(new FocusEvent("blur"));
  workspace.server.release(CREATE);
  await opens(workspace, "ac");
  expect(document.activeElement).toBe(workspace.editor());
  await userEvent.keyboard("b");
  await opens(workspace, "abc");
});

it("keeps the caret when the delete of the open Chapter opens the new one", async () => {
  const workspace = await open((server) => { server.moveTo(CHAPTER_C); });
  await creates(workspace);
  await userEvent.keyboard("ac{ArrowLeft}");
  await deletes(CHAPTER_C);
  workspace.server.release(CREATE);
  await opens(workspace, "ac");
  await expect.poll(() => document.activeElement === workspace.editor()).toBe(true);
  await userEvent.keyboard("b");
  await opens(workspace, "abc");
  expect(workspace.server.switches).toEqual([]);
});

it("keeps the caret of an arrow key when the editor of the new Chapter changes before the browser tells the page", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("ac");
  window.addEventListener("selectionchange", late, true);
  onTestFinished(() => { window.removeEventListener("selectionchange", late, true); });
  await userEvent.keyboard("{ArrowLeft}");
  await caretMoved();
  workspace.server.release(CREATE);
  await opens(workspace, "ac");
  window.removeEventListener("selectionchange", late, true);
  await userEvent.keyboard("b");
  await opens(workspace, "abc");
});

// Each step of 20 ms after the focus is a task of its own, so a key can come between two of them.
it.each([0, 1])("keeps the caret of an arrow key that comes after %i of the steps after the focus of the text", async (count) => {
  const workspace = await open();
  const steps: (() => void)[] = [];
  const own = window.setTimeout;
  window.setTimeout = ((run: () => void, time?: number, ...values: []) => time === 20 && window.event?.type === "focus"
    ? steps.push(() => { run(...values); }) : own(run, time, ...values)) as typeof window.setTimeout;
  onTestFinished(() => { window.setTimeout = own; });
  await creates(workspace);
  await userEvent.keyboard("ac");
  window.addEventListener("selectionchange", late, true);
  onTestFinished(() => { window.removeEventListener("selectionchange", late, true); });
  for (const step of steps.splice(0, count)) step();
  await userEvent.keyboard("{ArrowLeft}");
  await caretMoved();
  for (const step of steps.splice(0)) step();
  window.removeEventListener("selectionchange", late, true);
  await userEvent.keyboard("b");
  expect(seen(workspace)).toEqual(["New", "abc", true, true]);
});

// The keys from the end of "ac", and then the ones from the end of "bac".
it.each([
  ["Home", "{Home}", "{Home}"],
  ["⌘←", "{Meta>}{ArrowLeft}{/Meta}", "{Meta>}{ArrowLeft}{/Meta}"],
  ["← for each letter", "{ArrowLeft}{ArrowLeft}", "{ArrowLeft}{ArrowLeft}{ArrowLeft}"],
])(
  "goes to the start of the text with %s directly after the new Chapter shows, and after its editor changes", async (_name, keys, laterKeys) => {
    const workspace = await open();
    workspace.server.hold(CREATE);
    await presses();
    await userEvent.keyboard("ac");
    await userEvent.keyboard(keys);
    await frames(3);
    await userEvent.keyboard("b{End}");
    await held(workspace, CREATE);
    const editor = workspace.editor();
    const typed = workspace.shown().body;
    workspace.server.release(CREATE);
    await expect.poll(() => workspace.editor() !== editor, { interval: 5 }).toBe(true);
    await userEvent.keyboard(laterKeys);
    await frames(3);
    await userEvent.keyboard("d");
    await opens(workspace, "dbac");
    expect(typed).toBe("bac");
  });

it("shows the card of a selection that the author made in the new Chapter before its open", async () => {
  const workspace = await open((server) => { server.assistance = true; });
  await creates(workspace);
  await userEvent.keyboard("abc{Home}{Shift>}{ArrowRight}{ArrowRight}{/Shift}");
  await expect.poll(() => String(getSelection())).toBe("ab");
  workspace.server.release(CREATE);
  await opens(workspace, "abc");
  await expect.poll(() => [String(getSelection()), element("[data-add-selection-reference]") !== null]).toEqual(["ab", true]);
});

const message = () => element<HTMLTextAreaElement>('[name="assistant-message"]')!;
it("leaves the focus in the message field that the author clicks from the title of a new Chapter", async () => {
  const workspace = await open((server) => { server.assistance = true; });
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await expect.poll(field).not.toBeNull();
  await userEvent.keyboard("New");
  await userEvent.click(message());
  await userEvent.keyboard("hi");
  await expect.poll(() => [workspace.ready().title, workspace.saveState()], { timeout: 5_000 }).toEqual(["New", "saved"]);
  await userEvent.keyboard("!");
  expect([message().value, document.activeElement === message(), workspace.shown().body]).toEqual(["hi!", true, ""]);
});

it("leaves the focus in the message field when a new Chapter that waited shows", async () => {
  const workspace = await open((server) => { server.assistance = true; });
  await creates(workspace);
  await userEvent.keyboard("new");
  await presses("Second");
  await userEvent.click(message());
  await userEvent.keyboard("hi");
  workspace.server.release(CREATE);
  await expect.poll(() => [workspace.ready().title, workspace.saveState()], { timeout: 5_000 }).toEqual(["Second", "saved"]);
  await userEvent.keyboard("!");
  expect([message().value, document.activeElement === message(), workspace.shown().body]).toEqual(["hi!", true, ""]);
});

it.each(["before the answer", "after the open"])("gives the text back with ⌘Z when the author deleted all of it, %s", async (when) => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("ab");
  authorWaits();
  await userEvent.keyboard("{Meta>}a{/Meta}{Backspace}");
  expect(workspace.shown().body).toBe("");
  if (when === "after the open") {
    workspace.server.release(CREATE);
    await opens(workspace, "");
  }
  await undo();
  expect(seen(workspace)).toEqual(["New", "ab", true, true]);
  workspace.server.release(CREATE);
  await opens(workspace, "ab");
  expect(count(workspace, UNDO)).toBe(0);
});

it("gives a deleted letter back with ⌘Z, and not the 接受 before it", async () => {
  const workspace = await openDecision(ONE, (server) => { all(server); });
  await decide(workspace, "accept");
  await answer(workspace, "accept");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["First new.\nSecond\nThird", "saved"]);
  workspace.stopIdle();
  await workspace.typeAtEnd("x");
  authorWaits();
  await userEvent.keyboard("{Backspace}");
  await undo();
  await frames(10);
  expect([workspace.shown().body, count(workspace, UNDO)]).toEqual(["First new.\nSecond\nThirdx", 0]);
});

it.each(["the switch", "the read of the Project"])("keeps the letters on the page, and opens the new Chapter later, after no answer to %s", async (lost) => {
  const workspace = await open();
  const { server } = workspace;
  await creates(workspace);
  await userEvent.keyboard("new");
  if (lost === "the switch") server.conflicts.add(lastRow());
  else server.refuse.add(`GET ${P}`);
  const tries = () => count(workspace, lost === "the switch" ? SWITCH : `GET ${P}`);
  const before = tries();
  server.release(CREATE);
  await expect.poll(tries, { timeout: 5_000 }).toBeGreaterThan(before + 1);
  expect([seen(workspace), workspace.shown().alert, workspace.saveState(), recovery()])
    .toEqual([["New", "new", true, true], undefined, "saving", NONE]);
  server.conflicts.clear();
  server.refuse.clear();
  await userEvent.keyboard("er");
  await opens(workspace, "newer");
});

it("puts the letters into the list when another tab deleted the new Chapter before its open", async () => {
  const workspace = await open();
  const { server } = workspace;
  await creates(workspace);
  await userEvent.keyboard("new");
  const read = `GET ${P}/chapters/${lastRow()}`;
  server.hold(read);
  server.release(CREATE);
  await held(workspace, read);
  server.deleteElsewhere(lastRow());
  server.release(read);
  await expect.poll(() => workspace.shown().title, { timeout: 5_000 }).toBe("Chapter A");
  await expect.poll(recovery).toEqual({ texts: ["new"], removed: true });
});

it.each([["with no new Chapter", false], ["with a new Chapter", true]])("shows a clicked Chapter at once during a delete, and opens it after the delete, %s", async (_name, isNew) => {
  const workspace = await open();
  const remove = `DELETE ${P}/chapters/${CHAPTER_C}`;
  workspace.server.hold(remove);
  await deletes(CHAPTER_C);
  await held(workspace, remove);
  if (isNew) await presses();
  await userEvent.click(workspace.button(CHAPTER_B));
  await frames(5);
  expect(workspace.shown().title).toBe("Chapter B");
  workspace.server.release(remove);
  await workspace.opened("Chapter B");
  await expect.poll(() => element("[aria-busy]")).toBeNull();
  await frames(10);
  expect([workspace.shown().title, chapters()]).toEqual(["Chapter B", isNew ? ["Chapter A", "Chapter B", "New"] : ["Chapter A", "Chapter B"]]);
});

it("counts a letter that ⌘Z took back as no letter", async () => {
  const workspace = await open();
  await creates(workspace);
  await userEvent.keyboard("a");
  await undo();
  await userEvent.click(workspace.button(CHAPTER));
  expect(workspace.shown()).toMatchObject({ title: "Chapter A", body: "Base" });
  workspace.server.release(CREATE);
  await expect.poll(() => element("[aria-busy]")).toBeNull();
  await frames(20);
  expect([workspace.shown().title, workspace.server.switches, recovery()]).toEqual(["Chapter A", [], NONE]);
});

/** A Project with no Chapter. */
const openEmpty = async () => {
  const workspace = await open((server) => {
    for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
    server.moveTo(CHAPTER_C);
  });
  await deletes(CHAPTER_C);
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

it("keeps the letters of the first Chapter of a Project after no answer to its open", async () => {
  const workspace = await openEmpty();
  const { server } = workspace;
  await creates(workspace);
  await userEvent.keyboard("new");
  server.refuse.add(`GET ${P}`);
  const before = count(workspace, `GET ${P}`);
  server.release(CREATE);
  await expect.poll(() => count(workspace, `GET ${P}`), { timeout: 5_000 }).toBeGreaterThan(before + 2);
  expect([seen(workspace), recovery()]).toEqual([["New", "new", true, true], NONE]);
  server.refuse.clear();
  await userEvent.keyboard("er");
  await opens(workspace, "newer");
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

it("shows the open Chapter with a sentence when the open of a new Chapter with no letter fails", async () => {
  const workspace = await open();
  await creates(workspace);
  workspace.server.conflicts.add(lastRow());
  workspace.server.release(CREATE);
  await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: "无法打开这一章。" });
  expect([count(workspace, SWITCH), chapters(), recovery()]).toEqual([1, [...TREE, "New"], NONE]);
});

it("keeps the letters of the new Chapter when the delete before it takes the only Chapter away", async () => {
  const workspace = await open((server) => {
    for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
    server.moveTo(CHAPTER_C);
  });
  const remove = `DELETE ${P}/chapters/${CHAPTER_C}`;
  workspace.server.hold(remove);
  // No form opens during this delete, and the form of a refused title stays.
  await creates(workspace);
  element("[data-search-toggle]")!.focus();
  workspace.server.treeElsewhere();
  workspace.server.release(CREATE);
  await expect.poll(() => field()?.value).toBe("New");
  await deletes(CHAPTER_C);
  await held(workspace, remove);
  workspace.server.hold(CREATE);
  await userEvent.click(field()!);
  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard("ac{ArrowLeft}");
  await caretMoved();
  workspace.server.release(remove);
  await held(workspace, CREATE);
  await userEvent.keyboard("b");
  expect([seen(workspace), recovery()]).toEqual([["New", "abc", true, true], NONE]);
  workspace.server.release(CREATE);
  await opens(workspace, "abc");
});

it("asks before the page closes, names the tab, and says 需要处理 in the first Chapter of a Project", async () => {
  const workspace = await openEmpty();
  await creates(workspace);
  expect([document.title.includes("New"), asksToStay()]).toEqual([true, false]);
  await composes();
  expect(asksToStay()).toBe(true);
  await confirms("中");
  await expect.poll(asksToStay).toBe(false);
  const full = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  await userEvent.keyboard("a");
  await expect.poll(() => [workspace.saveState(), asksToStay()]).toEqual(["needs_attention", true]);
  full.mockRestore();
  workspace.server.release(CREATE);
  await opens(workspace, "中a");
});

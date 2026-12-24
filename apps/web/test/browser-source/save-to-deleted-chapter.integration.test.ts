import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { REMOVED_CHAPTER_SENTENCE } from "../../src/local-recovery-panel.tsx";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHALLENGE, CHAPTER_B, CHAPTER_C, P, UNDO, VOLUME, asksToStay, openWorkspace, useArrivalWorkspace }
  from "./chapter-arrival-harness.ts";
import { click } from "./decision-page.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2606: the Server refuses a save to a Chapter that another tab deleted, and the page opens the Project again
// with the text in the recovery list.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
const TREE = `GET ${P}/manuscript/tree`;
const texts = (selector: string) => [...document.querySelectorAll(selector)].map((item) => item.textContent?.trim());
const page = (workspace: Workspace) => ({
  title: document.querySelector("[data-manuscript-editor]") === null ? undefined : workspace.shown().title,
  editable: document.querySelector("[data-manuscript-editor]") !== null && workspace.shown().editable,
  attention: document.body.textContent!.includes("需要处理"),
  kept: texts("[data-local-recovery-text]"),
  reason: document.querySelector("[data-local-recovery]")?.textContent?.includes(REMOVED_CHAPTER_SENTENCE) === true });

/** The author types "!" in the Chapter, and another tab deletes the Chapter while the save is on its way. */
async function lateSave(chapters: "the only Chapter" | "one of three", prepare: (server: Server) => void = () => {},
  beforeDelete: (server: Server) => void = () => {}, { sessionBases = false, at = AUTHOR_EDITS } = {}) {
  const chapter = chapters === "the only Chapter" ? CHAPTER_C : CHAPTER;
  const workspace = await openWorkspace((server) => {
    if (chapters === "the only Chapter") for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
    server.moveTo(chapter);
    Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true, sessionBases });
  });
  workspace.server.hold(at);
  await workspace.typeAtEnd("!");
  await expect.poll(() => workspace.server.isHeld(at)).toBe(true);
  beforeDelete(workspace.server);
  workspace.server.deleteAsAction(chapter);
  prepare(workspace.server);
  return workspace;
}
const EMPTY = { title: undefined, editable: false, attention: false };
const NEXT = { title: "Chapter B", editable: true, attention: false };

it.each([["the only Chapter", "Gamma", EMPTY], ["one of three", "Base", NEXT]] as const)(
  "keeps the text of a late save, with the letters during the read of the tree: %s", async (chapters, base, shows) => {
    const workspace = await lateSave(chapters, (server) => { server.hold(TREE); });
    workspace.server.release(AUTHOR_EDITS);
    await expect.poll(() => workspace.server.isHeld(TREE)).toBe(true);
    for (const letter of "xy") {
      await workspace.typeAtEnd(letter);
      await expect.poll(asksToStay).toBe(false);
    }
    expect([workspace.shown().body, workspace.shown().editable, workspace.saveState()]).toEqual([`${base}!xy`, true, "saving"]);
    workspace.server.release(TREE);
    await expect.poll(() => page(workspace)).toEqual({ ...shows, kept: [`${base}!xy`], reason: true });
    expect([workspace.server.editRequests.length, asksToStay()]).toEqual([1, false]);
    await workspace.reload();
    await expect.poll(() => page(workspace)).toEqual({ ...shows, kept: [`${base}!xy`], reason: true });
  });

it("gives the deleted only Chapter back with one ⌘Z after a late save, and keeps the text in the list", async () => {
  const workspace = await lateSave("the only Chapter");
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => page(workspace)).toEqual({ ...EMPTY, kept: ["Gamma!"], reason: true });
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => page(workspace)).toEqual({ title: "Chapter C", editable: true, attention: false,
    kept: ["Gamma!"], reason: true });
  expect([workspace.shown().body, workspace.server.requests.filter((name) => name === UNDO).length]).toEqual(["Gamma", 1]);
  // The open puts the caret at the start of the Chapter.
  await expect.poll(() => document.activeElement === workspace.editor()).toBe(true);
  await workspace.typeAtEnd("z");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Gammaz", "saved"]);
});

it("keeps the text when a save of another tab came before the delete of the only Chapter", async () => {
  const workspace = await lateSave("the only Chapter", undefined, (server) => { server.editElsewhere(CHAPTER_C); });
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => page(workspace)).toEqual({ ...EMPTY, kept: ["Gamma!"], reason: true });
});

it.each(["has no answer", "has the Chapter"])("shows 需要处理 when the read of the tree %s", async (name) => {
  const workspace = await lateSave("one of three", (server) => {
    if (name === "has no answer") server.refuse.add(TREE);
    else {
      server.undoElsewhere();
      server.editRefusal = "target_mismatch";
    }
  });
  const reads = () => workspace.server.requests.filter((request) => request === TREE).length;
  const before = reads();
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => page(workspace)).toMatchObject({ title: "Chapter A", editable: false, attention: true });
  expect([reads() - before, workspace.shown().body, asksToStay()]).toEqual([1, "Base!", false]);
});

it("keeps the letters of the time of the conflict when a save of another tab came before the delete", async () => {
  const workspace = await lateSave("the only Chapter", undefined, (server) => { server.editElsewhere(CHAPTER_C); });
  workspace.server.hold(`GET ${P}`);
  workspace.server.holdAnswer(AUTHOR_EDITS);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(AUTHOR_EDITS);
  // The last letters come after the answer, and the page does not write them to the Journal.
  for (let later = 0; workspace.shown().editable && later < 200; later += 1) {
    document.execCommand("insertText", false, "x");
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);
  const { body } = workspace.shown();
  workspace.server.release(`GET ${P}`);
  await expect.poll(() => page(workspace)).toEqual({ ...EMPTY, kept: [body], reason: true });
  expect(body).toMatch(/^Gamma!x+$/);
});

it("shows the text that no save took after a load of the Project with no Chapter", async () => {
  const workspace = await lateSave("the only Chapter");
  await workspace.reload();
  await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
  await workspace.reload();
  await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
});

it("gives the text that never went to the Server back to the editor when the Chapter comes back", async () => {
  const workspace = await lateSave("the only Chapter", undefined, undefined, { at: CHALLENGE, sessionBases: true });
  await workspace.reload();
  await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => page(workspace)).toEqual({ title: "Chapter C", editable: true, attention: false, kept: [], reason: false });
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), workspace.server.texts[CHAPTER_C]!.body])
    .toEqual(["Gamma!", "saved", "Gamma!"]);
});

it.each([["the answer", AUTHOR_EDITS], ["the save", CHALLENGE]])(
  "opens the next Chapter with the text in the list when the page loaded before %s", async (_name, at) => {
    const workspace = await lateSave("one of three", undefined, undefined, { at, sessionBases: true });
    for (let loads = 0; loads < 2; loads += 1) {
      await workspace.reload();
      await expect.poll(() => page(workspace)).toMatchObject({ ...NEXT, kept: ["Base!"] });
      expect(workspace.shown().body).toBe("Beta");
    }
    await workspace.typeAtEnd("z");
    await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Betaz", "saved"]);
  });

// The text is of the deleted Chapter, so no other Chapter gets it, and the list keeps it.
it.each([["the Server refused the save", AUTHOR_EDITS, false], ["the page loaded before the answer", AUTHOR_EDITS, true],
  ["the page loaded before the save", CHALLENGE, true]] as const)(
  "keeps the text in the list when the author makes another Chapter: %s", async (_name, at, loads) => {
    const workspace = await lateSave("the only Chapter", undefined, undefined, { at, sessionBases: true });
    if (loads) await workspace.reload();
    else workspace.server.release(at);
    await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
    await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
    const before = workspace.server.editRequests.length;
    await click(`[data-create-chapter-menu="${VOLUME}"]`);
    await click('[data-chapter-placement="append"]');
    await userEvent.keyboard("First{Enter}");
    const first = { title: "First", editable: true, attention: false, kept: ["Gamma!"] };
    await expect.poll(() => page(workspace)).toMatchObject(first);
    expect(workspace.shown().body).toBe("");
    await workspace.reload();
    await expect.poll(() => page(workspace)).toMatchObject(first);
    expect([workspace.shown().body, workspace.server.editRequests.length - before]).toEqual(["", 0]);
  });

it("goes back to the Chapter with the text that never went to the Server when another tab gave it back and left it", async () => {
  const workspace = await lateSave("the only Chapter", undefined, undefined, { at: CHALLENGE, sessionBases: true });
  await workspace.reload();
  await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
  const { server } = workspace;
  server.undoElsewhere();
  server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_C]!, title: "Chapter B", body: "Beta" };
  server.moveTo(CHAPTER_B);
  await workspace.reload();
  await expect.poll(() => page(workspace)).toEqual({ title: "Chapter C", editable: true, attention: false, kept: [], reason: false });
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), server.texts[CHAPTER_C]!.body])
    .toEqual(["Gamma!", "saved", "Gamma!"]);
});

it.each(["edits the next Chapter", "goes to another Chapter"])("opens the Project when the other tab then %s", async (act) => {
  const workspace = await lateSave("one of three", (server) => {
    if (act === "edits the next Chapter") server.editElsewhere(CHAPTER_B);
    else server.moveTo(CHAPTER_C);
  }, undefined, { sessionBases: true });
  workspace.server.release(AUTHOR_EDITS);
  const title = act === "edits the next Chapter" ? "Chapter B" : "Chapter C";
  await expect.poll(() => page(workspace)).toEqual({ ...NEXT, title, kept: ["Base!"], reason: true });
  await workspace.reload();
  await expect.poll(() => page(workspace)).toEqual({ ...NEXT, title, kept: ["Base!"], reason: true });
});

// The answer of the read decides, also for an act of the author that waits for the save.
it.each(["a click on Chapter C", "a delete of Chapter C"])("opens the Project after %s during the read of the tree", async (act) => {
  const workspace = await lateSave("one of three", (server) => { server.hold(TREE); });
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.server.isHeld(TREE)).toBe(true);
  if (act === "a click on Chapter C") workspace.button(CHAPTER_C).click();
  else for (const name of ["chapter-menu", "delete-chapter", "confirm-delete-chapter"]) await click(`[data-${name}="${CHAPTER_C}"]`);
  for (let task = 0; task < 20; task += 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(document.querySelector('.editor-panel [role="alert"]')).toBeNull();
  workspace.server.release(TREE);
  // The catch-up runs the click again. The author deletes again on the later Revision (ADR 0107).
  await expect.poll(() => page(workspace)).toEqual({ ...NEXT, kept: ["Base!"], reason: true,
    title: act === "a click on Chapter C" ? "Chapter C" : "Chapter B" });
  expect(workspace.server.texts[CHAPTER_C]).toBeDefined();
});

it("writes the rows of the list at the next open when their first write fails", async () => {
  const workspace = await lateSave("the only Chapter");
  const { put } = IDBObjectStore.prototype;
  IDBObjectStore.prototype.put = function fails(this: IDBObjectStore, value: { key?: unknown }, key?: IDBValidKey) {
    if (!String(value.key).includes(":removed_chapter:")) return put.call(this, value, key);
    IDBObjectStore.prototype.put = put;
    throw new DOMException("The disk is full", "QuotaExceededError");
  };
  try {
    workspace.server.release(AUTHOR_EDITS);
    await expect.poll(() => page(workspace)).toEqual({ ...EMPTY, kept: [], reason: false });
    expect(IDBObjectStore.prototype.put).toBe(put);
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  await workspace.reload();
  await expect.poll(() => page(workspace).kept).toEqual(["Gamma!"]);
});

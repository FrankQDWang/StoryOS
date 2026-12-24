import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { REMOVED_CHAPTER_SENTENCE } from "../../src/local-recovery-panel.tsx";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, UNDO, openWorkspace, useArrivalWorkspace }
  from "./chapter-arrival-harness.ts";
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
const asksToStay = () => {
  const event = new Event("beforeunload", { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
};

/** The author types "!" in the Chapter, and another tab deletes the Chapter while the save is on its way. */
async function lateSave(chapters: "the only Chapter" | "one of three", prepare: (server: Server) => void = () => {},
  beforeDelete: (server: Server) => void = () => {}) {
  const chapter = chapters === "the only Chapter" ? CHAPTER_C : CHAPTER;
  const workspace = await openWorkspace((server) => {
    if (chapters === "the only Chapter") for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
    server.moveTo(chapter);
    Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true });
  });
  workspace.server.hold(AUTHOR_EDITS);
  await workspace.typeAtEnd("!");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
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

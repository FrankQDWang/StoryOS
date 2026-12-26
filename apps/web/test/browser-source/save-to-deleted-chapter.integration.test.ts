import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import deleteVolumeFixture from "../../../../generated/golden-wire/storyos-public-release-1/delete-volume.json";
import { REMOVED_CHAPTER_SENTENCE } from "../../src/local-recovery-panel.tsx";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, SWITCH, UNDO, VOLUME, asksToStay, openWorkspace, useArrivalWorkspace }
  from "./chapter-arrival-harness.ts";
import { click } from "./decision-page.ts";
import { CHAPTER, jsonResponse, requestResult } from "./scenario.ts";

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

/** A tab on Chapter C as the only Chapter, or on `chapter` of the three. */
const openTab = (chapter: string, only = false, sessionBases = true) => openWorkspace((server) => {
  if (only) for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
  server.moveTo(chapter);
  Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true, sessionBases });
});
/** The author types "!" in the Chapter, and another tab deletes the Chapter while the save is on its way.
 * With `beforeSave`, the save got HTTP 429, so it never went to the Server. */
async function lateSave(chapters: "the only Chapter" | "one of three", prepare: (server: Server) => void = () => {},
  beforeDelete: (server: Server) => void = () => {}, { sessionBases = false, beforeSave = false } = {}) {
  const chapter = chapters === "the only Chapter" ? CHAPTER_C : CHAPTER;
  const workspace = await openTab(chapter, chapters === "the only Chapter", sessionBases);
  if (beforeSave) workspace.server.limited = true;
  else workspace.server.hold(AUTHOR_EDITS);
  await workspace.typeAtEnd("!");
  await expect.poll(() => beforeSave ? workspace.waits.length === 1 : workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  beforeDelete(workspace.server);
  workspace.server.deleteAsAction(chapter);
  prepare(workspace.server);
  return workspace;
}
/** The author makes the Chapter "New" at the end of the Volume. */
async function makesNew() {
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("New{Enter}");
}
const EMPTY = { title: undefined, editable: false, attention: false };
const NEXT = { title: "Chapter B", editable: true, attention: false };

it.each([["the only Chapter", "Gamma", EMPTY], ["one of three", "Base", NEXT]] as const)(
  "keeps the text of a late save: %s", async (chapters, base, shows) => {
    const workspace = await lateSave(chapters);
    workspace.server.release(AUTHOR_EDITS);
    await expect.poll(() => page(workspace)).toEqual({ ...shows, kept: [`${base}!`], reason: true });
    expect([workspace.server.editRequests.length, asksToStay()]).toEqual([1, false]);
    await workspace.reload();
    await expect.poll(() => page(workspace)).toEqual({ ...shows, kept: [`${base}!`], reason: true });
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

it.each([["has no answer", "Chapter B"], ["has the Chapter", "Chapter A"]])("goes on when the read of the tree %s", async (name, title) => {
  const workspace = await lateSave("one of three", (server) => {
    if (name === "has no answer") server.refuse.add(TREE);
    else Object.assign(server, { editRefusal: "target_mismatch" }).undoElsewhere();
  }, undefined, { sessionBases: true });
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => page(workspace)).toEqual({ ...NEXT, title, kept: ["Base!"], reason: false });
  Object.assign(workspace.server, { editRefusal: undefined }).refuse.delete(TREE);
  await goesOn(workspace, title, title === "Chapter A" ? "Base" : "Beta", ["Base!"]);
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

it("gives the text that never went to the Server back to the editor when the Chapter comes back", async () => {
  const workspace = await lateSave("the only Chapter", undefined, undefined, { beforeSave: true, sessionBases: true });
  await workspace.reload();
  await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => page(workspace)).toEqual({ title: "Chapter C", editable: true, attention: false, kept: [], reason: false });
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), workspace.server.texts[CHAPTER_C]!.body])
    .toEqual(["Gamma!", "saved", "Gamma!"]);
});

// The text is of the deleted Chapter, so no other Chapter gets it, and the list keeps it.
it.each([["the Server refused the save", false, false], ["the page loaded before the answer", false, true],
  ["the page loaded before the save", true, true]] as const)(
  "keeps the text in the list when the author makes another Chapter: %s", async (_name, beforeSave, loads) => {
    const workspace = await lateSave("the only Chapter", undefined, undefined, { beforeSave, sessionBases: true });
    await (loads ? workspace.reload() : workspace.server.release(AUTHOR_EDITS));
    await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
    await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
    await makesNew();
    await goesOn(workspace, "New", "", ["Gamma!"]);
  });

it.each(["edits the next Chapter", "goes to another Chapter"])("opens the Project when the other tab then %s", async (act) => {
  const workspace = await lateSave("one of three", (server) => {
    server[act === "edits the next Chapter" ? "editElsewhere" : "moveTo"](act === "edits the next Chapter" ? CHAPTER_B : CHAPTER_C);
  }, undefined, { sessionBases: true });
  workspace.server.release(AUTHOR_EDITS);
  const title = act === "edits the next Chapter" ? "Chapter B" : "Chapter C";
  await expect.poll(() => page(workspace)).toEqual({ ...NEXT, title, kept: ["Base!"], reason: true });
  await goesOn(workspace, title, act === "edits the next Chapter" ? "Beta~" : "Gamma", ["Base!"]);
});

// An act of the author waits for the open after the refusal.
it.each(["a click on Chapter C", "a delete of Chapter C"])("opens the Project after %s during the open", async (act) => {
  const workspace = await lateSave("one of three", (server) => { server.hold(`GET ${P}`); });
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);
  if (act === "a click on Chapter C") workspace.button(CHAPTER_C).click();
  else for (const name of ["chapter-menu", "delete-chapter", "confirm-delete-chapter"]) await click(`[data-${name}="${CHAPTER_C}"]`);
  for (let task = 0; task < 20; task += 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(document.querySelector('.editor-panel [role="alert"]')).toBeNull();
  workspace.server.release(`GET ${P}`);
  // The catch-up runs the click again. The author deletes again on the later Revision (ADR 0107).
  await expect.poll(() => page(workspace)).toEqual({ ...NEXT, kept: ["Base!"], reason: true,
    title: act === "a click on Chapter C" ? "Chapter C" : "Chapter B" });
  expect(workspace.server.texts[CHAPTER_C]).toBeDefined();
});

it("keeps the text in the list with no reason when the write of the rows of a deleted Chapter fails", async () => {
  const workspace = await lateSave("the only Chapter");
  const { put } = IDBObjectStore.prototype;
  IDBObjectStore.prototype.put = function fails(this: IDBObjectStore, value: { key?: unknown }, key?: IDBValidKey) {
    if (!String(value.key).includes(":removed_chapter:")) return put.call(this, value, key);
    IDBObjectStore.prototype.put = put;
    throw new DOMException("The disk is full", "QuotaExceededError");
  };
  try {
    workspace.server.release(AUTHOR_EDITS);
    // Only the rows of the deleted Chapter have the reason. The scan of closed tabs puts the text into the list.
    await expect.poll(() => page(workspace)).toEqual({ ...EMPTY, kept: ["Gamma!"], reason: false });
    expect(IDBObjectStore.prototype.put).toBe(put);
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  await workspace.reload();
  await expect.poll(() => page(workspace)).toEqual({ ...EMPTY, kept: ["Gamma!"], reason: false });
});

/** Another tab makes the Chapter "First", which is then the Current Chapter. */
const makeFirst = (server: Server) => {
  server.texts[CHAPTER_B] = { revision: "018f0000-0000-7001-8000-000000000999", title: "First", body: "" };
  server.moveTo(CHAPTER_B);
};
/** The page shows `title` with `body`, keeps `kept` in the list, and saves the next letter, also after one more load. */
async function goesOn(workspace: Workspace, title: string, body: string, kept: string[]) {
  const expected = { title, editable: true, attention: false, kept };
  await expect.poll(() => page(workspace)).toMatchObject(expected);
  await expect.poll(() => workspace.shown().body).toBe(body);
  await workspace.typeAtEnd("z");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual([`${body}z`, "saved"]);
  await workspace.reload(true);
  await expect.poll(() => ({ ...page(workspace), body: workspace.shown().body })).toMatchObject({ ...expected, body: `${body}z` });
  // The page can show the Chapter before it shows the list, so an empty list on the page is no proof.
  const metadata = await requestResult(workspace.workspace().database.transaction("metadata", "readonly").objectStore("metadata")
    .getAll()) as { key: string; value?: { text?: string } }[];
  expect(metadata.flatMap(({ key, value }) => key.startsWith("local_retained_recovery:") ? value?.text ?? [] : [])).toEqual(kept);
}

it("opens the first Chapter that another tab made after its delete of the only one", async () => {
  const workspace = await lateSave("the only Chapter", makeFirst, undefined, { sessionBases: true });
  workspace.server.release(AUTHOR_EDITS);
  await goesOn(workspace, "First", "", ["Gamma!"]);
});

// The delete of the only Chapter leaves the base of the Editor Session there, so the page can install the save.
it("puts no text into the list when the close tells that the Server did the save", async () => {
  const workspace = await openTab(CHAPTER_C, true);
  const { server } = workspace;
  Object.assign(server, { lostEdits: 1, hidesOutcomes: true });
  await workspace.typeAtEnd("!");
  await expect.poll(() => server.requests.some((name) => name.includes("author-edit-outcomes"))).toBe(true);
  server.deleteAsAction(CHAPTER_C);
  makeFirst(server);
  await workspace.reload(true);
  await goesOn(workspace, "First", "", []);
  expect(server.closes.map(({ key }) => key)).toEqual(server.saveKeys.slice(0, 1));
});

// The delete moved the base of the Editor Session, so no base of it has the text of the save.
// A letter that comes after the save and is not saved has one row, with the text of the Chapter to that letter.
it.each([["one of three", "Chapter B", "Beta", ""], ["one of three, and it came back", "Chapter A", "Base!", ""],
  ["one of three after a later letter", "Chapter B", "Beta", "x"],
  ["one of three after a later letter, and it came back", "Chapter A", "Base!", "x"]])(
  "settles a save that the close found, with no row for its text, after a delete of %s", async (name, title, body, later) => {
    const workspace = await openTab(CHAPTER);
    const { server } = workspace;
    Object.assign(server, { lostEdits: 1, hidesOutcomes: true });
    await workspace.typeAtEnd("!");
    await expect.poll(() => server.requests.some((request) => request.includes("author-edit-outcomes"))).toBe(true);
    if (later !== "") await workspace.typeAtEnd(later);
    await expect.poll(() => requestResult(workspace.workspace().database.transaction("intents", "readonly")
      .objectStore("intents").count())).toBe(1 + later.length);
    server.deleteAsAction(CHAPTER);
    if (name.includes("came back")) server.undoElsewhere();
    await workspace.reload(true);
    await goesOn(workspace, title, body, later === "" ? [] : ["Base!x"]);
    expect(server.closes.length).toBe(1);
  });

// The delete of Chapter B moves the base back to Chapter A, at a later position than the save.
it.each(["", "x"])("leaves the Editor Session of a save when its base left the Chapter and came back, with later text %j", async (later) => {
  const workspace = await openTab(CHAPTER);
  const { server } = workspace;
  Object.assign(server, { lostEdits: 1, hidesOutcomes: true });
  await workspace.typeAtEnd("!");
  await expect.poll(() => server.requests.some((request) => request.includes("author-edit-outcomes"))).toBe(true);
  if (later !== "") await workspace.typeAtEnd(later);
  await expect.poll(() => requestResult(workspace.workspace().database.transaction("intents", "readonly")
    .objectStore("intents").count())).toBe(1 + later.length);
  server.deleteAsAction(CHAPTER);
  server.undoElsewhere();
  server.deleteElsewhere(CHAPTER_B);
  server.hidesOutcomes = false;
  await workspace.reload(true);
  await goesOn(workspace, "Chapter A", "Base!", later === "" ? [] : ["Base!x"]);
  expect([server.requests.filter((request) => request === `POST ${P}/editor-sessions`).length, server.closes]).toEqual([2, []]);
});

// The work of the stored Session at a load, and the Chapters of the Project at that load. The Server keeps the base of a
// Session on the last Chapter of a Project, and moves it only when a delete has a next Chapter.
const WORKS = ["text that never went out", "a save with no known result", "a save whose refusal did not arrive",
  "a refused save"] as const;
const PROJECTS = ["no Chapter", "a new first Chapter", "the next Chapter", "the Chapter that came back",
  "the Chapter that came back, one of three", "the Chapter that came back, and another as current"] as const;
it.each([false, true].flatMap((real) => PROJECTS.flatMap((shows) => WORKS.map((work) =>
  [real ? "a load" : "an open in the same page", work, shows, real] as const))))(
  "opens the Project after a delete by another tab: %s, %s, %s", async (_name, work, shows, real) => {
    const next = shows === "the next Chapter" || shows.includes(", ");
    const workspace = await lateSave(next ? "one of three" : "the only Chapter", undefined, undefined,
      { sessionBases: true, beforeSave: work === WORKS[0] });
    const { server } = workspace;
    if (work === WORKS[3]) server.hold(TREE);
    if (work === WORKS[2]) server.holdAnswer(AUTHOR_EDITS);
    if (work === WORKS[2] || work === WORKS[3]) {
      server.release(AUTHOR_EDITS);
      await expect.poll(() => server.isHeld(work === WORKS[3] ? TREE : AUTHOR_EDITS)).toBe(true);
    }
    if (shows === "a new first Chapter") makeFirst(server);
    if (shows.startsWith("the Chapter that came back")) server.undoElsewhere();
    if (shows.endsWith("as current")) server.moveTo(CHAPTER_B);
    if (work === WORKS[3]) server.release(TREE);
    await workspace.reload(real);
    const kept = next ? "Base!" : "Gamma!";
    if (shows === "no Chapter") {
      await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: [kept] });
      // The text goes to the list after the close of its key, and not at the next load.
      expect(server.closes.length).toBe(work === WORKS[1] || work === WORKS[2] ? 1 : 0);
      makeFirst(server);
      await workspace.reload(real);
    }
    const [title, body] = shows === "no Chapter" || shows === "a new first Chapter" ? ["First", ""]
      : shows.endsWith("one of three") ? ["Chapter A", "Base"] : next ? ["Chapter B", "Beta"]
      : ["Chapter C", work === WORKS[0] || work === WORKS[1] ? "Gamma!" : "Gamma"];
    // No editor can send the save again, so the tab first closes its key.
    if (work === WORKS[1] && shows !== "the Chapter that came back") await expect.poll(() => server.closes.length).toBe(1);
    // The page asks for the result of the save again.
    if (body === "Gamma!" && work === WORKS[1]) {
      await expect.poll(() => [page(workspace), workspace.shown().body, workspace.saveState()]).toMatchObject(
        [{ title, editable: true, attention: false, kept: [] }, body, "saving"]);
    } else await goesOn(workspace, title!, body!, body === "Gamma!" ? [] : [kept]);
  });

it("opens the next Chapter when another tab deletes the Chapter between two reads of the open", async () => {
  const workspace = await openTab(CHAPTER);
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  await workspace.typeAtEnd("!");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  server.hold(`GET ${P}/chapters/${CHAPTER}`);
  const load = workspace.reload(true);
  await expect.poll(() => server.isHeld(`GET ${P}/chapters/${CHAPTER}`)).toBe(true);
  server.deleteAsAction(CHAPTER);
  server.release(`GET ${P}/chapters/${CHAPTER}`);
  await load;
  await goesOn(workspace, "Chapter B", "Beta", ["Base!"]);
});

it("keeps the text when the read of the tree fails at the first open after the delete", async () => {
  const workspace = await lateSave("the only Chapter", undefined, undefined, { beforeSave: true, sessionBases: true });
  await workspace.reload(true);
  await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
  makeFirst(workspace.server);
  workspace.server.refuse.add(TREE);
  await workspace.reload(true).catch(() => {});
  workspace.server.refuse.delete(TREE);
  await workspace.reload(true);
  await goesOn(workspace, "First", "", ["Gamma!"]);
});

const DELETE_C = `DELETE ${P}/chapters/${CHAPTER_C}`;
const DELETE_VOLUME = `DELETE ${P}/volumes/${VOLUME}`;
/** The author deletes Chapter C or the Volume, and the request waits. */
async function deletes(server: Server, route: string) {
  server.hold(route);
  const [menu, noun, id] = route === DELETE_C ? ["chapter", "chapter", CHAPTER_C] : ["create-chapter", "volume", VOLUME];
  for (const name of [`${menu}-menu`, `delete-${noun}`, `confirm-delete-${noun}`]) await click(`[data-${name}="${id}"]`);
  await expect.poll(() => server.isHeld(route)).toBe(true);
}

/** Ends the command. During the reads of the open after it, the earlier editor takes no input that the list would not have. */
async function ends(workspace: Workspace, route: string) {
  const { server } = workspace;
  server.hold(`GET ${P}`);
  server.release(route);
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  expect(workspace.shown().editable).toBe(false);
  server.release(`GET ${P}`);
}

it("closes the key of a save that did not arrive when this tab then deletes the only Chapter", async () => {
  const workspace = await openTab(CHAPTER_C, true);
  const { server } = workspace;
  await deletes(server, DELETE_C);
  server.refuse.add(AUTHOR_EDITS);
  await workspace.typeAtEnd("!");
  await expect.poll(() => server.requests.some((name) => name.includes("author-edit-outcomes"))).toBe(true);
  server.refuse.delete(AUTHOR_EDITS);
  await ends(workspace, DELETE_C);
  await expect.poll(() => page(workspace)).toEqual({ ...EMPTY, kept: ["Gamma!"], reason: true });
  expect([server.closes.map(({ key }) => key), server.editRequests]).toEqual([server.saveKeys.slice(0, 1), []]);
});

it("closes no key of a save that never went out when this tab deletes the only Chapter, and sends it when the Chapter comes back", async () => {
  const workspace = await openTab(CHAPTER_C, true);
  const { server } = workspace;
  await deletes(server, DELETE_C);
  server.limited = true;
  await workspace.typeAtEnd("!");
  await expect.poll(() => workspace.waits.length).toBe(1);
  await ends(workspace, DELETE_C);
  await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), server.texts[CHAPTER_C]?.body])
    .toEqual(["Gamma!", "saved", "Gamma!"]);
  expect([page(workspace).kept, server.closes]).toEqual([[], []]);
});

it.each(["the only Chapter", "one of three", "the only Volume"])("keeps a letter that comes during the delete of %s by this tab", async (item) => {
  const workspace = await openTab(CHAPTER_C, item !== "one of three");
  const { server } = workspace;
  server.routes.set(DELETE_VOLUME, () => {
    const author_action_sequence = server.deleteAsAction(CHAPTER_C);
    return jsonResponse({ ...deleteVolumeFixture, receipt: { ...deleteVolumeFixture.receipt, author_action_sequence },
      effect: { ...deleteVolumeFixture.effect, volume_id: VOLUME } });
  });
  const route = item === "the only Volume" ? DELETE_VOLUME : DELETE_C;
  await deletes(server, route);
  await workspace.typeAtEnd("!");
  await ends(workspace, route);
  if (item === "one of three") return goesOn(workspace, "Chapter B", "Beta", ["Gamma!"]);
  await expect.poll(() => page(workspace)).toMatchObject({ ...EMPTY, kept: ["Gamma!"] });
  makeFirst(server);
  await workspace.reload(true);
  await goesOn(workspace, "First", "", ["Gamma!"]);
});

/** The author makes the Chapter "New", and the command that opens it waits. */
async function opensNew(server: Server) {
  await makesNew();
  await expect.poll(() => server.isHeld(SWITCH)).toBe(true);
}
// The switch moves the Session, so it cannot save the letter in the earlier Chapter.
it("keeps a letter that comes during the open of a new Chapter", async () => {
  const workspace = await openTab(CHAPTER);
  workspace.server.hold(SWITCH);
  await opensNew(workspace.server);
  await workspace.typeAtEnd("!");
  await ends(workspace, SWITCH);
  await goesOn(workspace, "New", "", ["Base!"]);
});

// The answer "deleted" comes during a command of the tree, and applies at its end. The open of a new Chapter keeps the
// earlier editor until its end.
it.each(["a delete of another Chapter", "the open of a new Chapter"].flatMap((command) =>
  ["applies", "conflicts", "has no answer"].map((result) => [command, result] as const)))(
  "keeps the text in the list when %s %s", async (command, result) => {
    const workspace = await openTab(CHAPTER);
    const { server } = workspace;
    const opens = command === "the open of a new Chapter";
    const route = opens ? SWITCH : DELETE_C;
    if (opens) {
      server[result === "applies" ? "holdAnswer" : "hold"](SWITCH);
      await opensNew(server);
    }
    // The Server refuses a command on an earlier tree with a conflict.
    if (opens || result !== "conflicts") server.deleteAsAction(CHAPTER);
    if (!opens) await deletes(server, DELETE_C);
    if (!opens && result === "conflicts") server.deleteAsAction(CHAPTER);
    await workspace.typeAtEnd("!");
    await expect.poll(() => server.editRequests.length).toBe(1);
    for (let task = 0; task < 20; task += 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
    if (result === "has no answer") server.refuse.add(route);
    await ends(workspace, route);
    await (opens && result === "applies" ? goesOn(workspace, "New", "", ["Base!"]) : goesOn(workspace, "Chapter B", "Beta", ["Base!"]));
  });

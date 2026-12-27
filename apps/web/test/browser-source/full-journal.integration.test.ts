import { expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { readJournalSnapshot } from "../../src/local-edit-journal.ts";
import { readLocalRecovery } from "../../src/local-edit-recovery.ts";
import { earlierJournalKey, unsavedText } from "../../src/local-recovery-record.ts";
import { INPUT_BOUND_STOP_MESSAGE } from "../../src/stage1-view.tsx";
import { applyImeComposition } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import {
  ACTIVITY, AUTHOR_EDITS, CHAPTER_B, P, asksToStay, journalFaults, openWorkspace, refusedActivity, refusedSave,
} from "./chapter-arrival-harness.ts";
import { ONE, RECOVERY, ROUTES, click, lostAnswer, open as openPage, reroute, useDecisionPage } from "./decision-page.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";
import { FIRST_APPEND_EDIT } from "./local-edit-journal-append-fixture.ts";
import { T0, openWaitEditor, typed } from "./wait-editor.ts";

// Issue 2579: the Local Edit Journal is full while a save gets no answer. The product limit is 2,400 inputs. This file
// has a limit of 12, because the page needs minutes to write 2,400.
const LIMIT = 12;
vi.mock("../../src/journal-working-set.ts", async (original) => ({ ...await original<object>(), MAX_WORKING_JOURNAL_ITEMS: 12 }));
useDecisionPage();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const letters = (from: number, count: number) => Array.from({ length: count }, (_, index) => LETTERS[(from + index) % 26]).join("");
const page = (workspace: Workspace) => [workspace.shown().body, workspace.shown().editable, workspace.saveState(),
  workspace.shown().alert, asksToStay(), workspace.failure()];
/** Types each letter as one input. */
const type = async (workspace: Workspace, text: string) => {
  focusManuscriptEnd(workspace.editor(), window);
  for (const letter of text) {
    document.execCommand("insertText", false, letter);
    // The editor reads the letter before the next one.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
};
const records = async (workspace: Workspace) => (await readJournalSnapshot(workspace.workspace())).records.length;
/** The Server refuses the first save, which waited on its way. The refusal of a later one proves nothing (ADR 0160). */
const refusesFirst = async ({ server }: Workspace) => {
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  server.saveAnswer = refusedSave;
  server.release(AUTHOR_EDITS);
};
/** Fills the Journal while the first save is lost, or while it waits on its way with `waits`. */
async function openFull(waits = false) {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  if (waits) workspace.server.hold(AUTHOR_EDITS);
  else workspace.server.refuse.add(AUTHOR_EDITS);
  await type(workspace, letters(0, 1));
  await expect.poll(() => workspace.server.requests.includes(AUTHOR_EDITS)).toBe(true);
  await type(workspace, letters(1, LIMIT - 1));
  await expect.poll(() => page(workspace)).toEqual([`Base${letters(0, LIMIT)}`, true, "saving", undefined, false, ""]);
  expect(await records(workspace)).toBe(LIMIT);
  return workspace;
}
async function saves(workspace: Workspace, body: string) {
  workspace.server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => page(workspace), { timeout: 30_000 }).toEqual([body, true, "saved", undefined, false, ""]);
  expect(workspace.server.texts[CHAPTER]!.body).toBe(body);
}

it("keeps the input after a full Journal in memory, stops after 240 more, and goes on with no load when the input of the Journal is saved", async () => {
  const workspace = await openFull();
  await type(workspace, letters(LIMIT, 1));
  // The letter shows, and the browser asks before the tab closes.
  await expect.poll(() => page(workspace)).toEqual([`Base${letters(0, LIMIT + 1)}`, true, "saving", undefined, true, ""]);
  await type(workspace, letters(LIMIT + 1, 239));
  await expect.poll(() => page(workspace)).toEqual([`Base${letters(0, LIMIT + 240)}`, true, "saving", undefined, true, ""]);
  await type(workspace, letters(LIMIT + 240, 1));
  const body = `Base${letters(0, LIMIT + 241)}`;
  await expect.poll(() => page(workspace)).toEqual([body, false, "needs_attention", INPUT_BOUND_STOP_MESSAGE, true, ""]);
  expect(await records(workspace)).toBe(LIMIT);
  // A click on another Chapter tries one time and is refused. Its sentence does not come back after the stop.
  const tries = workspace.server.requests.length;
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.requests.length).toBeGreaterThan(tries);
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  await expect.poll(() => workspace.shown()).toEqual({ title: "Chapter A", body, editable: false, alert: INPUT_BOUND_STOP_MESSAGE });
  // The first save has its answer, and the Journal has no room yet. The sentence stays with the stop.
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS), { timeout: 5_000 }).toBe(true);
  server.release(AUTHOR_EDITS);
  server.hold(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS), { timeout: 5_000 }).toBe(true);
  expect([server.texts[CHAPTER]!.body, ...page(workspace)]).toEqual(["Basea", body, false, "needs_attention", INPUT_BOUND_STOP_MESSAGE, true, ""]);
  server.release(AUTHOR_EDITS);
  // No letter is lost, and the author types on.
  await saves(workspace, body);
  await type(workspace, "!");
  await saves(workspace, `${body}!`);
}, 60_000);

it("shows the text of a full Journal after a load, and takes a letter before the first save has its answer", async () => {
  const workspace = await openFull();
  await workspace.reload(true);
  const body = `Base${letters(0, LIMIT)}`;
  await expect.poll(() => page(workspace)).toEqual([body, true, "saving", undefined, false, ""]);
  await type(workspace, "!");
  await expect.poll(() => page(workspace)).toEqual([`${body}!`, true, "saving", undefined, true, ""]);
  await saves(workspace, `${body}!`);
}, 60_000);

it.each([["the Server refuses the save", "StoryOS command failed with HTTP 422"],
  ["the Journal does not read", "The read of the Journal failed."]])(
  "ends the sentence of the input bound when no save goes again: %s", async (end, failure) => {
    const refused = end.startsWith("the Server");
    const workspace = await openFull(refused);
    await type(workspace, letters(LIMIT, 241));
    await expect.poll(() => workspace.shown().alert).toBe(INPUT_BOUND_STOP_MESSAGE);
    if (refused) await refusesFirst(workspace);
    else journalFaults.snapshotRead = true;
    workspace.server.refuse.delete(AUTHOR_EDITS);
    const body = `Base${letters(0, LIMIT + 241)}`;
    await expect.poll(() => [...page(workspace), rows()], { timeout: 10_000 })
      .toEqual([body, false, "needs_attention", undefined, false, failure, [[TEXT, body]]]);
  }, 60_000);

it("stays stopped after the end of the input bound when a refused Activity read also stopped the editor", async () => {
  const workspace = await openFull();
  await type(workspace, letters(LIMIT, 241));
  await expect.poll(() => workspace.shown().alert).toBe(INPUT_BOUND_STOP_MESSAGE);
  // The Activity read after the first save gets a refusal, and each later one an answer. The saves go on.
  workspace.server.routes.set(ACTIVITY, () => {
    workspace.server.routes.delete(ACTIVITY);
    return refusedActivity();
  });
  workspace.server.refuse.delete(AUTHOR_EDITS);
  const body = `Base${letters(0, LIMIT + 241)}`;
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, asksToStay()], { timeout: 30_000 }).toEqual([body, false]);
  await expect.poll(() => [...page(workspace), workspace.activity()]).toEqual([body, false, "needs_attention", undefined, false,
    "活动流无法同步", "活动流无法同步"]);
}, 60_000);

it("takes a letter after a load that settled the last save of a full Journal", async () => {
  const workspace = await openFull();
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  // The Server does the second save, and no answer of it arrives before the load.
  server.release(AUTHOR_EDITS);
  server.hold(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS), { timeout: 5_000 }).toBe(true);
  Object.assign(server, { lostEdits: 1, hidesOutcomes: true });
  server.release(AUTHOR_EDITS);
  const body = `Base${letters(0, LIMIT)}`;
  await expect.poll(() => server.texts[CHAPTER]!.body).toBe(body);
  await workspace.reload(true);
  server.hidesOutcomes = false;
  await workspace.reload(true);
  await expect.poll(() => page(workspace)).toEqual([body, true, "saved", undefined, false, ""]);
  expect(await records(workspace)).toBe(LIMIT);
  await type(workspace, "!");
  await saves(workspace, `${body}!`);
}, 60_000);

it("does not try the input in memory again at each letter, and keeps the time of the next try when the tab comes to the front", async () => {
  const workspace = await openFull();
  await type(workspace, letters(LIMIT, 1));
  await expect.poll(asksToStay).toBe(true);
  // The next try is two seconds away. With no network, a try is a read of the outcome.
  const count = () => workspace.server.requests.filter((name) => name.includes("/manuscript/author-edit")).length;
  const tries = count();
  await expect.poll(count, { timeout: 10_000 }).toBeGreaterThan(Math.max(tries, 4));
  const before = count();
  // A read of the Journal would stop the editor.
  journalFaults.snapshotRead = true;
  await type(workspace, letters(LIMIT + 1, 3));
  document.dispatchEvent(new Event("visibilitychange"));
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  journalFaults.snapshotRead = false;
  const body = `Base${letters(0, LIMIT + 4)}`;
  expect([...page(workspace), count()]).toEqual([body, true, "saving", undefined, true, "", before]);
  await saves(workspace, body);
}, 60_000);

it.each(["conflicts", "is refused", "finds that another tab deleted the Chapter"])("puts the letters in a candidate that are only in memory into the list when a save %s", async (end) => {
  const workspace = await openPage(ONE, (server) => { Object.assign(server, { sessionBases: true }); });
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}");
  const text = letters(0, LIMIT + 3);
  for (const letter of text) await userEvent.keyboard(letter);
  const card = () => document.querySelector(".block-proposal-text")?.textContent;
  await expect.poll(() => [card(), asksToStay()]).toEqual([`First new.${text}`, true]);
  await expect.poll(() => records(workspace)).toBe(LIMIT);
  const deleted = end.includes("deleted");
  if (deleted) server.deleteElsewhere(CHAPTER);
  else Object.assign(server, end === "conflicts" ? { editConflict: "proposal_head_present" } : { editRefusal: "invalid_selection" });
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => [...document.querySelectorAll("[data-local-recovery-text]")].map((row) => row.textContent), { timeout: 10_000 })
    .toEqual([`First new.${text}`]);
  await expect.poll(() => [card(), workspace.shown().editable, asksToStay()]).toEqual([deleted ? undefined : "First new.", true, false]);
}, 60_000);

// Input that is only in memory when no save goes again (the second part of issue 2579).
const TEXT = "正文修改 · 未能保存";
const CANDIDATE = "候选修改 · 未能保存";
const rows = () => [...document.querySelectorAll("[data-local-recovery] article")].map((row) =>
  [row.querySelector("p")!.textContent, row.querySelector("[data-local-recovery-text]")!.textContent]);
const inTheJournal = `Base${letters(0, LIMIT)}`;

it("puts only the changed paragraphs of the input in memory into the list when the Server refuses the save, and a load keeps them there", async () => {
  const workspace = await openFull(true);
  await userEvent.keyboard("{Enter}");
  await type(workspace, "xyz");
  await refusesFirst(workspace);
  // The page has nothing more to lose, so the browser does not ask.
  await expect.poll(() => [rows(), workspace.shown().editable, workspace.saveState(), workspace.shown().alert, asksToStay()], { timeout: 10_000 })
    .toEqual([[[TEXT, "xyz"]], false, "needs_attention", undefined, false]);
  expect(workspace.shown().body).toContain("xyz");
  workspace.server.saveAnswer = undefined;
  await workspace.reload(true);
  await saves(workspace, inTheJournal);
  await workspace.reload();
  await expect.poll(() => [page(workspace)[0], rows()]).toEqual([inTheJournal, [[TEXT, "xyz"]]]);
}, 60_000);

it("puts the text of a composition that the stop ends into the list too", async () => {
  const workspace = await openFull();
  await type(workspace, "xy");
  const end = `${inTheJournal}xy`.length;
  await applyImeComposition({ text: "zhong", replacementStart: end, replacementEnd: end, selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => workspace.editor().textContent).toContain("zhong");
  workspace.server.reconfirmEdits = true;
  workspace.server.refuse.delete(AUTHOR_EDITS);
  // The read-only editor ends the composition with its text, after the refusal.
  await expect.poll(() => [workspace.shown().editable, rows()[1], asksToStay()], { timeout: 10_000 })
    .toEqual([false, [TEXT, `${inTheJournal}xyzhong`], false]);
  expect(workspace.shown().body).toBe(`${inTheJournal}xyzhong`);
}, 60_000);

it("puts a letter that comes after the stop, and that the page does not show, into the list too", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ firstResult: "conflicted", times: [T0], rateLimit: false, authorEditGate });
  let body = "Base!";
  const type = (text: string) => {
    const edit = typed(body, text);
    body = edit.resultingBody;
    editor.writing.capture(edit, "typing", [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: body }]);
  };
  const list = async () => (await readLocalRecovery(editor.workspace)).map((item) => item.text);
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    void editor.writing.flush();
    for (const letter of letters(0, LIMIT)) type(letter);
    release();
    await expect.poll(() => [editor.failures.length, editor.writing.hasInputOnlyOnPage()]).toEqual([1, false]);
    expect(await list()).toEqual([body]);
    const shown = body;
    type("Z");
    expect([editor.writing.snapshot().projection.body, editor.writing.hasInputOnlyOnPage()]).toEqual([shown, true]);
    await editor.writing.whenIdle();
    expect([await list(), editor.writing.hasInputOnlyOnPage()]).toEqual([[`${shown}Z`], false]);
  } finally {
    release();
    await editor.close();
  }
});

it("puts a letter that comes after a failed write of the Journal into the list", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false });
  try {
    editor.writing.fail(new Error("The Journal does not write"));
    await editor.writing.whenIdle();
    editor.writing.capture(typed("Base", "Z"), "typing", [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "BaseZ" }]);
    await editor.writing.whenIdle();
    expect([(await readLocalRecovery(editor.workspace)).map((item) => item.text), editor.writing.hasInputOnlyOnPage()]).toEqual([["BaseZ"], false]);
  } finally {
    await editor.close();
  }
});

it("puts the letters of a candidate that are only in memory into the list when the Server refuses the save", async () => {
  const workspace = await openPage(ONE, (server) => { Object.assign(server, { sessionBases: true }); });
  workspace.server.hold(AUTHOR_EDITS);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}");
  for (const letter of letters(0, LIMIT + 3)) await userEvent.keyboard(letter);
  await expect.poll(asksToStay).toBe(true);
  expect(rows()).toEqual([]);
  await refusesFirst(workspace);
  await expect.poll(() => [rows(), asksToStay()], { timeout: 10_000 }).toEqual([[[CANDIDATE, `First new.${letters(0, LIMIT + 3)}`]], false]);
}, 60_000);

it("keeps the input in memory beside the row of a save that needs a reconfirmation, before a load, after it, and after the choice of the author", async () => {
  const workspace = await openFull();
  await type(workspace, letters(LIMIT, 3));
  workspace.server.reconfirmEdits = true;
  workspace.server.refuse.delete(AUTHOR_EDITS);
  const first = [TEXT, `Base${letters(0, LIMIT + 3)}`];
  await expect.poll(() => [rows().length, rows().at(-1), asksToStay()], { timeout: 10_000 }).toEqual([2, first, false]);
  await workspace.reload(true);
  await expect.poll(() => [page(workspace)[0], workspace.shown().editable]).toEqual([inTheJournal, true]);
  // The Journal is full, so the first letter after the load is only in memory too.
  await type(workspace, "Z");
  const second = [TEXT, `${inTheJournal}Z`];
  const sorted = () => rows().slice(1).map(([, text]) => text).sort();
  await expect.poll(() => [workspace.shown().editable, sorted(), asksToStay()], { timeout: 10_000 })
    .toEqual([false, [first[1], second[1]].sort(), false]);
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await expect.poll(() => [workspace.shown().editable, rows().length]).toEqual([true, 3]);
}, 60_000);

it.each(["fails", "works"])("keeps the input in memory when a save conflicts and the open of the page %s", async (end) => {
  const workspace = await openFull();
  await type(workspace, letters(LIMIT, 3));
  const { server } = workspace;
  server.editConflict = "proposal_head_present";
  if (end === "fails") server.refuse.add(`GET ${P}`);
  server.refuse.delete(AUTHOR_EDITS);
  const whole = `Base${letters(0, LIMIT + 3)}`;
  if (end === "fails") {
    await expect.poll(() => document.querySelector(".manuscript-editor") === null && !asksToStay(), { timeout: 10_000 }).toBe(true);
    server.refuse.delete(`GET ${P}`);
    await workspace.reload(true);
  }
  await expect.poll(() => rows().map(([, text]) => text), { timeout: 10_000 }).toContain(whole);
  await expect.poll(() => [workspace.shown().editable, asksToStay()]).toEqual([true, false]);
}, 60_000);

it.each([["takes the rows", false], ["does not commit", true]])("tells the author before the tab closes only when no place has the input: a failed append, and the list %s", async (_name, asks) => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  const { add, put } = IDBObjectStore.prototype;
  const full = () => { throw new DOMException("The disk is full", "QuotaExceededError"); };
  IDBObjectStore.prototype.add = full;
  // A write that does not commit is no place, so the browser asks.
  if (asks) IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...values) {
    const request = put.apply(this, values);
    this.transaction.abort();
    return request;
  };
  try {
    await type(workspace, "12");
    await expect.poll(() => [...page(workspace).slice(0, 3), rows(), asksToStay()])
      .toEqual(["Base12", false, "needs_attention", asks ? [] : [[TEXT, "Base12"]], asks]);
  } finally {
    Object.assign(IDBObjectStore.prototype, { add, put });
  }
  // The return to the tab tries the list again.
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => [rows(), asksToStay()]).toEqual([[[TEXT, "Base12"]], false]);
});

const REMOVED = "正文修改 · 所在章节已被删除";
/** While the function gives true for its key, each write of a metadata row does not commit. */
function rowsFail(matches: (key: string) => boolean) {
  const { put } = IDBObjectStore.prototype;
  const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value: unknown, ...key) {
    const request = put.call(this, value, ...key);
    if (this.name === "metadata" && matches((value as { key: string }).key)) this.transaction.abort();
    return request;
  });
  onTestFinished(() => { spy.mockRestore(); });
  return () => { spy.mockRestore(); };
}
const inMemoryRow = (key: string) => key.startsWith("local_retained_recovery:memory:");

it.each(["fails", "leaves the text"])("keeps the page and its question when no place takes the input in memory, and the open of the page %s", async (end) => {
  const workspace = await openFull();
  await type(workspace, "xy");
  const { server } = workspace;
  const writes = rowsFail(inMemoryRow);
  const whole = `${inTheJournal}xy`;
  server.editConflict = "proposal_head_present";
  if (end === "fails") server.refuse.add(`GET ${P}`);
  // The Journal does not read during the open, so the open cannot take the text.
  else server.holdAnswer(AUTHOR_EDITS);
  server.refuse.delete(AUTHOR_EDITS);
  if (end !== "fails") {
    await expect.poll(() => server.isHeld(AUTHOR_EDITS), { timeout: 5_000 }).toBe(true);
    server.hold(`GET ${P}`);
    server.release(AUTHOR_EDITS);
    await expect.poll(() => server.isHeld(`GET ${P}`), { timeout: 5_000 }).toBe(true);
    journalFaults.snapshotRead = true;
    server.release(`GET ${P}`);
  }
  await expect.poll(() => page(workspace).slice(0, 5), { timeout: 10_000 }).toEqual([whole, false, "needs_attention", undefined, true]);
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  expect([...page(workspace).slice(0, 5), rows()]).toEqual([whole, false, "needs_attention", undefined, true, []]);
  // The next return to the tab opens the page again.
  writes();
  journalFaults.snapshotRead = false;
  server.refuse.delete(`GET ${P}`);
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => [workspace.shown().editable, asksToStay(), rows().map(([, text]) => text)], { timeout: 10_000 })
    .toEqual([true, false, [whole]]);
}, 60_000);

it.each(["before", "after"])("puts the input in memory into one row when the editor of the new page does not open: the Journal does not read %s the copy", async (when) => {
  const workspace = await openFull();
  await type(workspace, "xy");
  const { server } = workspace;
  server.editConflict = "proposal_head_present";
  server.holdAnswer(AUTHOR_EDITS);
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS), { timeout: 5_000 }).toBe(true);
  server.hold(`GET ${P}`);
  server.release(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(`GET ${P}`), { timeout: 5_000 }).toBe(true);
  if (when === "before") journalFaults.snapshotRead = true;
  else {
    const { put } = IDBObjectStore.prototype;
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value: unknown, ...key) {
      if (String((value as { key?: unknown }).key).startsWith("local_retained_recovery:")) journalFaults.snapshotRead = true;
      return put.call(this, value, ...key);
    });
    onTestFinished(() => { spy.mockRestore(); });
  }
  server.release(`GET ${P}`);
  await expect.poll(() => [workspace.shown().editable, asksToStay(), rows().map(([, text]) => text)], { timeout: 10_000 })
    .toEqual([false, false, [`${inTheJournal}xy`]]);
}, 60_000);

it("does not go on after a save that needs a reconfirmation while no place takes the input in memory", async () => {
  const workspace = await openFull();
  await type(workspace, "xy");
  const writes = rowsFail(inMemoryRow);
  workspace.server.reconfirmEdits = true;
  workspace.server.refuse.delete(AUTHOR_EDITS);
  const goOn = () => document.querySelector<HTMLButtonElement>("[data-local-recovery-continue]");
  await expect.poll(() => goOn() !== null, { timeout: 10_000 }).toBe(true);
  await userEvent.click(goOn()!);
  await expect.poll(() => document.querySelector("[data-local-recovery]")?.textContent).toContain("无法继续编辑，恢复内容仍保留");
  expect([...page(workspace).slice(0, 3), asksToStay()]).toEqual([`${inTheJournal}xy`, false, "needs_attention", true]);
  writes();
  await userEvent.click(goOn()!);
  await expect.poll(() => [workspace.shown().editable, asksToStay(), rows().map(([, text]) => text)])
    .toEqual([true, false, expect.arrayContaining([`${inTheJournal}xy`])]);
}, 60_000);

it.each([["works", [[REMOVED, `${inTheJournal}xy`]]], ["fails", [[TEXT, inTheJournal], [TEXT, `${inTheJournal}xy`]]]])("puts the input in memory into one row when another tab deleted the only Chapter, and the closure of its work %s", async (closure, list) => {
  const workspace = await openFull();
  await type(workspace, "xy");
  const { server } = workspace;
  if (closure === "fails") rowsFail((key) => key.includes(":removed_chapter:"));
  for (const id of Object.keys(server.texts).sort((id) => id === CHAPTER ? 1 : -1)) server.deleteElsewhere(id);
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => [document.querySelector(".no-chapter-line") !== null, asksToStay(), rows()], { timeout: 10_000 })
    .toEqual([true, false, list]);
}, 60_000);

it("shows the rows of the input in memory after a load at which the Journal does not read", async () => {
  const workspace = await openFull();
  await type(workspace, "xy");
  journalFaults.snapshotRead = true;
  workspace.server.refuse.delete(AUTHOR_EDITS);
  const list = [[TEXT, `${inTheJournal}xy`]];
  await expect.poll(rows, { timeout: 10_000 }).toEqual(list);
  await workspace.reload();
  journalFaults.snapshotRead = true;
  await expect.poll(() => [document.querySelector(".manuscript-editor") === null || !workspace.shown().editable, rows()]).toEqual([true, list]);
}, 60_000);

it("shows the rows after the first page when the Journal does not read", async () => {
  const workspace = await openFull();
  const { database, partition } = workspace.workspace();
  const metadata = database.transaction("metadata", "readwrite").objectStore("metadata");
  for (let index = 0; index < 20; index += 1) {
    // The rows of a closed tab.
    const value = { ...unsavedText({ ...partition, journal_partition_id: "0-closed-tab" }, `old ${index}`), journal_submission_group_id: `group-${10 + index}` };
    metadata.put({ key: earlierJournalKey(value), value });
  }
  await type(workspace, "xy");
  journalFaults.snapshotRead = true;
  workspace.server.refuse.delete(AUTHOR_EDITS);
  const list = document.querySelector.bind(document);
  const press = (name: string) => userEvent.click([...list("[data-local-recovery]")!.querySelectorAll("button")].find((item) => item.textContent === name)!);
  await expect.poll(() => rows().length, { timeout: 10_000 }).toBe(20);
  await press("更多恢复内容");
  await expect.poll(rows).toEqual([[TEXT, `${inTheJournal}xy`]]);
  await press("返回恢复内容首页");
  await expect.poll(() => rows().length).toBe(20);
  expect(list("[data-local-recovery] [role=alert]")).toBeNull();
  // With exactly one full page, there is no more.
  const store = database.transaction("metadata", "readwrite").objectStore("metadata");
  store.delete(IDBKeyRange.bound("local_retained_recovery:memory:", "local_retained_recovery:memory:\uffff"));
  await press("更多恢复内容");
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  expect([rows().length, list("[data-local-recovery] [role=alert]")]).toEqual([20, null]);
}, 60_000);

it("puts two adjacent changed paragraphs into one row", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  workspace.server.hold(AUTHOR_EDITS);
  await type(workspace, "a");
  await userEvent.keyboard("{Enter}");
  await type(workspace, letters(0, LIMIT - 2));
  await expect.poll(() => records(workspace)).toBe(LIMIT);
  // In memory: letters in the two paragraphs.
  await type(workspace, "Z");
  await userEvent.keyboard("{ArrowUp}{End}Y");
  await expect.poll(asksToStay).toBe(true);
  await refusesFirst(workspace);
  await expect.poll(() => [rows().length, asksToStay()], { timeout: 10_000 }).toEqual([1, false]);
  expect(rows()[0]![1]).toContain(`${letters(0, LIMIT - 2)}Z`);
  expect(rows()[0]![1]!.split("\n")[0]).toContain("Y");
}, 60_000);

const INPUT = "请先完成当前输入。";
const press = (control: string) => document.querySelector<HTMLButtonElement>(`[data-proposal-${control}]`)!.click();
const cardText = () => document.querySelector(".block-proposal-text")?.textContent;
/** Types in the text of the candidate, whose Journal is full after the first letters. */
async function openCandidate(count: number, waits = false) {
  const workspace = await openPage(ONE, (server) => { Object.assign(server, { sessionBases: true }); });
  if (waits) workspace.server.hold(AUTHOR_EDITS);
  else workspace.server.refuse.add(AUTHOR_EDITS);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}");
  for (const letter of letters(0, count)) await userEvent.keyboard(letter);
  await expect.poll(cardText).toBe(`First new.${letters(0, count)}`);
  return workspace;
}

it.each([["accept", 0], ["accept", 300], ["reject", 0], ["reject", 300]])("keeps the page and its input when a click of %s comes %i ms after input that is only in memory", async (control, wait) => {
  const workspace = await openCandidate(LIMIT + 3);
  await expect.poll(asksToStay).toBe(true);
  await new Promise((resolve) => { setTimeout(resolve, wait); });
  const reads = () => workspace.server.requests.filter((item) => item === `GET ${P}`).length;
  const before = reads();
  press(control);
  await expect.poll(() => document.querySelector(".editor-panel")!.textContent).toContain(INPUT);
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  expect([cardText(), workspace.shown().editable, asksToStay(), rows(), reads()])
    .toEqual([`First new.${letters(0, LIMIT + 3)}`, true, true, [], before]);
  // After the save, the same button does its work with no load.
  workspace.server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => [workspace.saveState(), asksToStay()], { timeout: 10_000 }).toEqual(["saved", false]);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => [cardText(), workspace.server.texts[CHAPTER]!.body.split("\n")[0], workspace.shown().editable], { timeout: 10_000 })
    .toEqual([undefined, control === "accept" ? `First new.${letters(0, LIMIT + 3)}` : "Base", true]);
}, 60_000);

it.each(["accept", "reject"])("waits for the save of a letter when a click of %s comes during its write into the Journal", async (control) => {
  const workspace = await openPage(ONE, (server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  const seen: string[] = [];
  const watch = new MutationObserver(() => { if (document.body.textContent.includes(INPUT)) seen.push(INPUT); });
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  const { add } = IDBObjectStore.prototype;
  let pressed = false;
  const spy = vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(function (this: IDBObjectStore, ...values) {
    const request = add.apply(this, values);
    if (!pressed) {
      pressed = true;
      press(control);
    }
    return request;
  });
  onTestFinished(() => { spy.mockRestore(); watch.disconnect(); });
  const third = document.querySelectorAll("[data-manuscript-editor] > p")[2]!;
  await userEvent.click(third);
  await userEvent.keyboard("{End}!");
  // The card leaves at the click, before the save has its answer.
  await expect.poll(() => [pressed, cardText(), workspace.server.texts[CHAPTER]!.body, workspace.saveState()], { timeout: 10_000 })
    .toEqual([true, undefined, `${control === "accept" ? "First new." : "Base"}\nSecond\nThird!`, "saved"]);
  expect([seen, rows()]).toEqual([[], []]);
}, 60_000);

it.each([["x{Backspace}", undefined], [`{Backspace>${"First new.".length + LIMIT}/}`, undefined], ["x", "x"]])("puts a candidate into the list only with text that a load does not give: %s", async (keys, added) => {
  const workspace = await openCandidate(LIMIT, true);
  await expect.poll(() => records(workspace)).toBe(LIMIT);
  await userEvent.keyboard(keys);
  await expect.poll(asksToStay).toBe(true);
  await refusesFirst(workspace);
  await expect.poll(() => [workspace.shown().editable, asksToStay(), rows()], { timeout: 10_000 })
    .toEqual([false, false, added === undefined ? [] : [[CANDIDATE, `First new.${letters(0, LIMIT)}${added}`]]]);
}, 60_000);

it("puts a letter into one row when its write into the Journal fails after a conflict of the save before it", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true, editConflict: "proposal_head_present" }); });
  const { server } = workspace;
  server.holdAnswer(AUTHOR_EDITS);
  await type(workspace, "1");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  server.hold(`GET ${P}`);
  const { add, put } = IDBObjectStore.prototype;
  let typed = false;
  const spies = [vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...values) {
    const request = put.apply(this, values);
    // The letter comes while the controller settles the conflict, so its write follows that.
    if (!typed && this.name === "submission_groups") {
      typed = true;
      document.execCommand("insertText", false, "2");
    }
    return request;
  }), vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(function (this: IDBObjectStore, ...values) {
    const request = add.apply(this, values);
    // As on a full disk, no part of the append commits.
    if (typed) this.transaction.abort();
    return request;
  })];
  onTestFinished(() => { for (const spy of spies) spy.mockRestore(); });
  server.release(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(`GET ${P}`), { timeout: 5_000 }).toBe(true);
  expect(workspace.failure()).not.toBe("");
  for (const spy of spies) spy.mockRestore();
  server.release(`GET ${P}`);
  await expect.poll(() => [workspace.shown().editable, asksToStay(), rows().map(([, text]) => text)], { timeout: 10_000 })
    .toEqual([true, false, ["Base12"]]);
}, 60_000);

it("opens the Project at the return to a page that stayed, when another tab then deleted its Chapter", async () => {
  const workspace = await openFull();
  await type(workspace, "xy");
  const { server } = workspace;
  const writes = rowsFail(inMemoryRow);
  server.editConflict = "proposal_head_present";
  server.refuse.add(`GET ${P}`);
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => page(workspace).slice(0, 5), { timeout: 10_000 }).toEqual([`${inTheJournal}xy`, false, "needs_attention", undefined, true]);
  writes();
  server.refuse.delete(`GET ${P}`);
  server.deleteElsewhere(CHAPTER);
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => [workspace.shown().title, workspace.shown().editable, asksToStay(), rows()], { timeout: 10_000 })
    .toEqual(["Chapter B", true, false, [[REMOVED, `${inTheJournal}xy`]]]);
}, 60_000);

it("puts the input before the retry of a Withdrawal into the list when the Journal has no room for it", async () => {
  const workspace = await openPage({ ...ONE, ...RECOVERY }, (server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  const { server } = workspace;
  let loses = true;
  reroute(server, ROUTES.withdraw, (before, init) => loses ? lostAnswer() : before(init));
  await click("[data-proposal-withdraw]");
  const again = () => [...document.querySelectorAll<HTMLButtonElement>(".editor-panel button")].filter((item) => item.textContent === "重试撤回" && !item.disabled);
  await expect.poll(() => [again().length > 0, workspace.shown().editable]).toEqual([true, true]);
  loses = false;
  server.refuse.add(AUTHOR_EDITS);
  await userEvent.click(document.querySelectorAll("[data-manuscript-editor] > p")[2]!);
  await userEvent.keyboard(`{End}${letters(0, LIMIT + 2)}`);
  await expect.poll(asksToStay).toBe(true);
  const reads = server.requests.length;
  await userEvent.click(again()[0]!);
  await expect.poll(() => [server.requests.slice(reads).includes(`GET ${P}`), workspace.shown().editable, asksToStay(), rows()], { timeout: 10_000 })
    .toEqual([true, true, false, [[TEXT, `Third${letters(0, LIMIT + 2)}`]]]);
}, 60_000);

it("does not ask before the tab closes after an Undo whose save of the page the Journal did not take", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true }); });
  const saved = (body: string) => expect.poll(() => page(workspace).slice(0, 3)).toEqual([body, true, "saved"]);
  await type(workspace, "a");
  await saved("Basea");
  await userEvent.keyboard("{Backspace}");
  await saved("Base");
  // The next letter and its deletion wait in the Journal. The Undo sends them first, and then it takes the first pair back.
  workspace.stopIdle();
  await userEvent.keyboard("b{Backspace}");
  await expect.poll(() => records(workspace)).toBeGreaterThan(0);
  const { put, add } = IDBObjectStore.prototype;
  const failing = (write: typeof put) => function (this: IDBObjectStore, ...values: Parameters<typeof put>) {
    const request = write.apply(this, values);
    if (this.name === "submission_groups") this.transaction.abort();
    return request;
  };
  const spies = [vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(failing(put)),
    vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(failing(add))];
  onTestFinished(() => { for (const spy of spies) spy.mockRestore(); });
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => [...page(workspace).slice(0, 3), asksToStay()]).toEqual(["Base", false, "needs_attention", false]);
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  expect([asksToStay(), rows()]).toEqual([false, []]);
}, 60_000);

it("tries the list again at the return to the tab after a refusal, with no open of the page", async () => {
  const workspace = await openFull(true);
  await type(workspace, "xy");
  const writes = rowsFail(inMemoryRow);
  await refusesFirst(workspace);
  await expect.poll(() => [workspace.shown().editable, rows(), asksToStay()], { timeout: 10_000 }).toEqual([false, [], true]);
  writes();
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => [workspace.shown().editable, rows(), asksToStay()]).toEqual([false, [[TEXT, `${inTheJournal}xy`]], false]);
}, 60_000);

it.each(["accept", "reject", "withdraw"])("keeps the page and its input when a click of %s comes during a write that the Journal does not take, and the list does not take it either", async (control) => {
  const workspace = await openPage(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE, (server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  const writes = rowsFail(inMemoryRow);
  const { add } = IDBObjectStore.prototype;
  let pressed = false;
  const spy = vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(function (this: IDBObjectStore, ...values) {
    const request = add.apply(this, values);
    this.transaction.abort();
    if (!pressed) {
      pressed = true;
      press(control);
    }
    return request;
  });
  onTestFinished(() => { spy.mockRestore(); });
  await userEvent.click(document.querySelectorAll("[data-manuscript-editor] > p")[2]!);
  const from = workspace.server.requests.length;
  await userEvent.keyboard("{End}!");
  await expect.poll(() => [pressed, workspace.shown().editable, workspace.saveState(), asksToStay()]).toEqual([true, false, "needs_attention", true]);
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  const sent = () => workspace.server.requests.slice(from);
  expect([workspace.shown().body, asksToStay(), rows(), sent().includes(`GET ${P}`), sent().some((item) => item.startsWith("POST"))])
    .toEqual([expect.stringContaining("Third!"), true, [], false, false]);
  // After the stop, the card has no button for a second click.
  expect(document.querySelector("[data-proposal-accept], [data-proposal-reject], [data-proposal-withdraw]")).toBeNull();
  spy.mockRestore();
  writes();
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => [rows(), asksToStay()]).toEqual([[[TEXT, "Third!"]], false]);
}, 60_000);

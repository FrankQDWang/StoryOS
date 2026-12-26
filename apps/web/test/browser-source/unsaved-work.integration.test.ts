import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { AUTHOR_EDIT_BATCH_IDLE_MS } from "../../src/local-edit-journal.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, SWITCH, asksToStay, openWorkspace } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, open as openPage, useDecisionPage, type Workspace } from "./decision-page.ts";
import { failWrite } from "./failed-write.ts";
import { frames } from "./frames.ts";
import { CHAPTER, OWNER, PROJECT, createBrowserScenario, requestResult } from "./scenario.ts";

// Work that the Server does not take goes to the recovery list with its line, and the page goes on at the text of the
// Server. No page stays at 需要处理 with text that is in no list (ADR 0158).
useDecisionPage();

const TEXT = "正文修改 · 未能保存";
const CANDIDATE = "候选修改 · 未能保存";
const kept = () => [...document.querySelectorAll("[data-local-recovery] article")].map((row) =>
  [row.querySelector("p")!.textContent, row.querySelector("[data-local-recovery-text]")!.textContent]);
const candidate = () => document.querySelector(".block-proposal-text")?.textContent;
const pause = () => new Promise((resolve) => { setTimeout(resolve, AUTHOR_EDIT_BATCH_IDLE_MS + 50); });
const open = () => openPage(ONE, (server) => {
  Object.assign(server, { undoEdits: true, sessionBases: true });
});
const isHeld = ({ server }: Workspace, name: string) => expect.poll(() => server.isHeld(name)).toBe(true);
/** The first save gets HTTP 429, so it never went to the Server. The wait of `Retry-After` does not end. */
const isLimited = (workspace: Workspace) => expect.poll(() => workspace.waits.length).toBe(1);
const typeInCandidate = async (text: string) => {
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard(`{End}${text}`);
};
const typeInText = async (text: string) => {
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  await userEvent.keyboard(text);
};
async function paste(workspace: Workspace, text: string) {
  await applyTrustedInput({ operation: "click_block_end", block: workspace.shown().body.split("\n").length - 1 });
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  workspace.editor().dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}

/** Types at the end of the Chapter. After a new card, the editor library puts back a caret that a script moved. */
async function typeLast(workspace: Workspace, text: string) {
  await expect.poll(async () => {
    focusManuscriptEnd(workspace.editor(), window);
    await frames(2);
    const { anchorNode, anchorOffset } = getSelection()!;
    return workspace.editor().lastElementChild!.contains(anchorNode) && anchorOffset === anchorNode!.textContent!.length;
  }).toBe(true);
  await applyTrustedInput({ operation: "insert_text", text });
}

/** The page takes input at `body`, with `rows` in the list, and it saves the next letter, also after one more load. */
async function goesOn(workspace: Workspace, body: string, card: string | undefined, rows: (readonly [string, string])[]) {
  const page = (text: string) => expect.poll(() => [workspace.shown().body, candidate(), workspace.shown().editable,
    workspace.saveState(), workspace.failure(), kept()], { timeout: 5000 }).toEqual([text, card, true, "saved", "", rows]);
  await page(body);
  await typeLast(workspace, "n");
  await page(`${body}n`);
  await workspace.reload(true);
  await page(`${body}n`);
  expect(workspace.server.unexpected).toEqual([]);
}

const BASE = "Base\nSecond\nThird";
/** The work of the tab, the answer of the Server to it, and the rows of the list after it. */
const STOPS: Record<string, readonly [work: (workspace: Workspace) => Promise<void>, answer: object,
  rows: (readonly [string, string])[]]> = {
  "text of the Chapter that conflicts": [() => typeInText("a"), { editConflict: "ownership_changed" }, [[TEXT, `${BASE}a`]]],
  "text of the Chapter that the Server refuses": [() => typeInText("a"), { editRefusal: "invalid_selection" }, [[TEXT, `${BASE}a`]]],
  "a letter in a candidate that conflicts": [() => typeInCandidate("a"), { editConflict: "proposal_head_present" },
    [[CANDIDATE, "First new.a"]]],
  "a letter in a candidate that the Server refuses": [() => typeInCandidate("a"), { editRefusal: "invalid_selection" },
    [[CANDIDATE, "First new.a"]]],
};
it.each(Object.keys(STOPS).flatMap((stop) => ["no load", "a load"].flatMap((load) =>
  ["no save", "a save", "another Chapter"].map((act) => [stop, load, act] as const))))(
  "puts %s into the list with %s and %s of another tab", async (stop, load, act) => {
    const workspace = await open();
    const { server } = workspace;
    const [work, answer, rows] = STOPS[stop]!;
    Object.assign(server, answer);
    server.holdAnswer(AUTHOR_EDITS);
    await work(workspace);
    await isHeld(workspace, AUTHOR_EDITS);
    Object.assign(server, { editConflict: undefined, editRefusal: undefined });
    if (act === "a save") server.editElsewhere(CHAPTER);
    if (act === "another Chapter") server.moveTo(CHAPTER_B);
    if (load === "a load") await workspace.reload(true);
    else server.release(AUTHOR_EDITS);
    if (act === "another Chapter") await goesOn(workspace, "Beta", undefined, rows);
    else await goesOn(workspace, act === "a save" ? `${BASE}~` : BASE, "First new.", rows);
    // The closed request does not go again.
    expect(server.editRequests.filter((request) => request.chapter_id === CHAPTER).length).toBe(act === "another Chapter" ? 1 : 2);
  });

it("makes no row when the author took the letter of the refused save back", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.editRefusal = "invalid_selection";
  server.holdAnswer(AUTHOR_EDITS);
  await typeInText("a");
  await isHeld(workspace, AUTHOR_EDITS);
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => workspace.shown().body).toBe(BASE);
  server.editRefusal = undefined;
  server.release(AUTHOR_EDITS);
  await goesOn(workspace, BASE, "First new.", []);
});

it.each(["a save", "another Chapter"])("shows text that needs a reconfirmation, with its button, at a load after %s of another tab", async (act) => {
  const workspace = await open();
  const { server } = workspace;
  server.reconfirmEdits = true;
  await typeInText("k");
  const page = () => [workspace.shown().title, workspace.shown().body, workspace.footer(), kept().map(([, text]) => text),
    document.querySelector("[data-local-recovery-continue]") !== null];
  const waits = ["Chapter A", `${BASE}k`, "需要处理", [`${BASE}k`], true];
  await expect.poll(page).toEqual(waits);
  server.reconfirmEdits = false;
  if (act === "a save") server.editElsewhere(CHAPTER);
  else server.moveTo(CHAPTER_B);
  await workspace.reload(true);
  await expect.poll(page).toEqual(waits);
});

it("keeps each letter in a candidate when a save of it stops, also the letters that wait in memory", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.editConflict = "proposal_head_present";
  server.holdAnswer(AUTHOR_EDITS);
  await typeInCandidate("a");
  await isHeld(workspace, AUTHOR_EDITS);
  await userEvent.keyboard("b");
  await pause();
  await userEvent.keyboard("c");
  server.editConflict = undefined;
  server.release(AUTHOR_EDITS);
  await goesOn(workspace, BASE, "First new.", [[CANDIDATE, "First new.abc"]]);
});

it("shows the candidate of the other tab, and keeps the letter of this tab in the list", async () => {
  const workspace = await open();
  await workspace.server.editCandidateElsewhere(FIRST_PART.operation_id, "X");
  await typeInCandidate("a");
  await goesOn(workspace, BASE, "XFirst new.", [[CANDIDATE, "First new.a"]]);
});

it.each(["no load", "a load"])("saves the text of the Chapter after a letter in a candidate that stops, with %s", async (load) => {
  const workspace = await open();
  const { server } = workspace;
  server.editConflict = "proposal_head_present";
  server.holdAnswer(AUTHOR_EDITS);
  await typeInCandidate("a");
  await isHeld(workspace, AUTHOR_EDITS);
  await typeInText("b");
  await expect.poll(asksToStay).toBe(false);
  server.editConflict = undefined;
  if (load === "a load") await workspace.reload(true);
  else server.release(AUTHOR_EDITS);
  await goesOn(workspace, `${BASE}b`, "First new.", [[CANDIDATE, "First new.a"]]);
});

it.each([
  ["saves", "set Chapter B current", BASE, "First new.a", []],
  ["puts into the list", "saved the Chapter", `${BASE}~`, "First new.", [[CANDIDATE, "First new.a"]]],
  ["puts into the list", "saved the Chapter and set Chapter B current", "Beta", undefined, [[CANDIDATE, "First new.a"]]],
] as const)("%s a letter in a candidate that did not go when another tab %s", async (_does, act, body, card, rows) => {
  const workspace = await open();
  const { server } = workspace;
  server.limited = true;
  await typeInCandidate("a");
  await isLimited(workspace);
  if (act.startsWith("saved")) server.editElsewhere(CHAPTER);
  if (act.endsWith("current")) server.moveTo(CHAPTER_B);
  await workspace.reload(true);
  await goesOn(workspace, body, card, [...rows]);
});

// The Server can have this save, so the tab opens its Chapter with no command, and sends the same save again. It then has
// no open work, so the next load opens the Chapter of the other tab.
it("saves a letter in a candidate that was on its way when another tab set Chapter B current", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  await typeInCandidate("a");
  await isHeld(workspace, AUTHOR_EDITS);
  server.moveTo(CHAPTER_B);
  await workspace.reload(true);
  await expect.poll(() => [workspace.shown().body, candidate(), workspace.saveState(), kept()]).toEqual([BASE, "First new.a", "saved", []]);
  expect([new Set(server.saveKeys).size, server.requests.includes(SWITCH)]).toEqual([1, false]);
  await workspace.reload(true);
  await goesOn(workspace, "Beta", undefined, []);
});

// The request of the own Chapter fails, so the text that the page can save goes to no list, and the next load saves it.
it.each(["the Chapter", "a candidate"])("saves a letter in %s that did not go at the load after a failed Set Current Chapter", async (owner) => {
  const workspace = await open();
  const { server } = workspace;
  server.limited = true;
  await (owner === "a candidate" ? typeInCandidate("a") : typeInText("a"));
  await isLimited(workspace);
  server.moveTo(CHAPTER_B);
  server.refuse.add(SWITCH);
  await workspace.reload(true);
  expect(kept()).toEqual([]);
  server.refuse.delete(SWITCH);
  await workspace.reload(true);
  await goesOn(workspace, owner === "a candidate" ? BASE : `${BASE}a`, owner === "a candidate" ? "First new.a" : "First new.", []);
});

const lines = (text: string) => Array.from({ length: 1100 }, (_, index) => `${text}${index}`).join("\n");
// Each paste is one Author Edit, and the two of them are more than one Author Edit can have.
it.each(["no load", "a load"])("puts text that does not fit into the list after a save of another tab, with %s", async (load) => {
  const workspace = await open();
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  await paste(workspace, lines("a"));
  await isHeld(workspace, AUTHOR_EDITS);
  await paste(workspace, lines("b"));
  await expect.poll(() => [workspace.shown().body.endsWith("b1099"), asksToStay()]).toEqual([true, false]);
  const text = workspace.shown().body;
  server.editElsewhere(CHAPTER);
  if (load === "a load") await workspace.reload(true);
  else server.release(AUTHOR_EDITS);
  await goesOn(workspace, `${BASE}~`, "First new.", [[TEXT, text]]);
});

// The Challenge of the save expired and no request used it, so the text cannot be on the Server.
it.each(["no load", "a load"].flatMap((load) => ["no save", "a save", "another Chapter"].map((act) => [load, act] as const)))(
  "saves text of a save with no Admission again, with %s and %s of another tab", async (load, act) => {
    const workspace = await open();
    const { server } = workspace;
    server.refuse.add(AUTHOR_EDITS);
    await typeInText("a");
    await expect.poll(() => server.editKeys.size).toBe(1);
    if (act === "a save") server.editElsewhere(CHAPTER);
    if (act === "another Chapter") server.moveTo(CHAPTER_B);
    server.refuse.delete(AUTHOR_EDITS);
    server.outcomes = "rejected";
    if (load === "a load") await workspace.reload(true);
    await goesOn(workspace, `${BASE}a`, "First new.", []);
  });

it("puts a letter in a candidate of a save with no Admission into the list", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await typeInCandidate("a");
  await expect.poll(() => server.editKeys.size).toBe(1);
  server.refuse.delete(AUTHOR_EDITS);
  server.outcomes = "rejected";
  await goesOn(workspace, BASE, "First new.", [[CANDIDATE, "First new.a"]]);
});

it("puts a letter in a candidate and text that does not fit into one row each", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  await typeInCandidate("a");
  await isHeld(workspace, AUTHOR_EDITS);
  await paste(workspace, lines("a"));
  await paste(workspace, lines("b"));
  await expect.poll(() => [workspace.shown().body.endsWith("b1099"), asksToStay()]).toEqual([true, false]);
  const text = workspace.shown().body;
  server.editElsewhere(CHAPTER);
  await workspace.reload(true);
  await expect.poll(() => kept().map((row) => row.join(": ")).sort()).toEqual([`${CANDIDATE}: First new.a`, `${TEXT}: ${text}`]);
  await expect.poll(() => [workspace.shown().body, candidate(), workspace.saveState()]).toEqual([`${BASE}~`, "First new.", "saved"]);
});

it("keeps the text that the author kept beside the text that the page puts into the list", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.reconfirmEdits = true;
  await typeInText("k");
  await expect.poll(() => document.querySelector("[data-local-recovery-continue]")).not.toBeNull();
  server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable]).toEqual([BASE, true]);
  server.editRefusal = "invalid_selection";
  server.holdAnswer(AUTHOR_EDITS);
  await typeInText("a");
  await isHeld(workspace, AUTHOR_EDITS);
  server.editRefusal = undefined;
  server.release(AUTHOR_EDITS);
  await expect.poll(() => kept().map(([, text]) => text).sort()).toEqual([`${BASE}a`, `${BASE}k`]);
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState()]).toEqual([BASE, true, "saved"]);
});

// Each load comes before the new Author Edit goes out. The closed request never goes again.
it.each(["no save", "a save"])("saves text of a save with no Admission one time over two loads, with %s of another tab", async (act) => {
  const workspace = await open();
  const { server } = workspace;
  const queries = () => server.requests.filter((name) => name.includes("author-edit-outcomes")).length;
  const sends = () => server.requests.filter((name) => name === AUTHOR_EDITS).length;
  server.refuse.add(AUTHOR_EDITS);
  await typeInText("a");
  await expect.poll(() => server.editKeys.size).toBe(1);
  // This letter follows the group of the save.
  await userEvent.keyboard("b");
  await expect.poll(asksToStay).toBe(false);
  if (act === "a save") server.editElsewhere(CHAPTER);
  server.refuse.delete(AUTHOR_EDITS);
  server.outcomes = "rejected";
  workspace.stopIdle();
  let asked: number | undefined;
  for (let load = 0; load < 2; load += 1) {
    await workspace.reload(true);
    await expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), kept(), sends()])
      .toEqual([`${BASE}ab`, true, "saving", [], 1]);
    asked ??= queries();
  }
  await expect.poll(workspace.runIdle).toBe(true);
  await expect.poll(() => [workspace.saveState(), server.texts[CHAPTER]!.body, kept(), sends(), queries()]).toEqual(["saved", `${BASE}ab`, [], 2, asked]);
  await workspace.reload(true);
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), sends()]).toEqual([`${BASE}ab`, "saved", 2]);
});

it("puts text of a save with no Admission into the list when it does not fit after a save of another tab", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await paste(workspace, lines("a"));
  await expect.poll(() => server.editKeys.size).toBe(1);
  await paste(workspace, lines("b"));
  await expect.poll(() => [workspace.shown().body.endsWith("b1099"), asksToStay()]).toEqual([true, false]);
  const text = workspace.shown().body;
  server.editElsewhere(CHAPTER);
  server.refuse.delete(AUTHOR_EDITS);
  server.outcomes = "rejected";
  await workspace.reload(true);
  await goesOn(workspace, `${BASE}~`, "First new.", [[TEXT, text]]);
});

// The closed tab had text on Chapter A, and another tab set Chapter B current, so the new tab puts its open text into the list.
it("shows one row for a candidate of a closed tab whose text the author kept before a saved letter", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.reconfirmEdits = true;
  await typeInCandidate("k");
  await expect.poll(() => document.querySelector("[data-local-recovery-continue]")).not.toBeNull();
  server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await expect.poll(() => [candidate(), workspace.shown().editable]).toEqual(["First new.", true]);
  // The click finds the candidate by its text, and the row has that text too.
  await expect.poll(() => kept().length).toBe(1);
  await typeInCandidate("a");
  await expect.poll(() => [candidate(), workspace.saveState()]).toEqual(["First new.a", "saved"]);
  sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
  server.moveTo(CHAPTER_B);
  await workspace.reload(true);
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await expect.poll(() => kept().map(([, text]) => text)).toEqual(["First new.k"]);
});

/** The author types "k", and keeps its text when the Server cannot give the result of the save. */
async function keepsText(workspace: Workspace) {
  const { server } = workspace;
  server.reconfirmEdits = true;
  await typeInText("k");
  await expect.poll(() => document.querySelector("[data-local-recovery-continue]")).not.toBeNull();
  server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState()]).toEqual([BASE, true, "saved"]);
}

const TREE = `GET ${P}/manuscript/tree`;
const REMOVED = "正文修改 · 所在章节已被删除";
/** The state of the Chapter when the Server refuses its save with `target_mismatch`: the tree tells the reason of the row. */
const TREES = { "has the Chapter": TEXT, "does not have the Chapter": REMOVED, "gives no answer": TEXT,
  "gives no answer after the delete": TEXT, "has the Chapter, and another one is current": TEXT } as const;
it.each((Object.keys(TREES) as (keyof typeof TREES)[]).flatMap((tree) => ["no load", "a load"].flatMap((load) =>
  ["no kept text", "a kept text"].map((before) => [tree, load, before] as const))))(
  "puts text of a target_mismatch into one row when the tree %s, with %s and %s", async (tree, load, before) => {
    const workspace = await open();
    const { server } = workspace;
    if (before === "a kept text") await keepsText(workspace);
    await expect.poll(() => kept().length).toBe(before === "a kept text" ? 1 : 0);
    const kept0 = kept();
    const removes = tree.includes("not have") || tree.includes("delete");
    if (!removes) server.editRefusal = "target_mismatch";
    server[removes ? "hold" : "holdAnswer"](AUTHOR_EDITS);
    await typeInText("a");
    await isHeld(workspace, AUTHOR_EDITS);
    if (removes) {
      server.deleteElsewhere(CHAPTER);
      server.holdAnswer(AUTHOR_EDITS);
      server.release(AUTHOR_EDITS);
      await isHeld(workspace, AUTHOR_EDITS);
    }
    if (tree.startsWith("gives no answer")) server.refuse.add(TREE);
    if (tree.endsWith("current")) server.moveTo(CHAPTER_B);
    const sent = server.editRequests.length;
    if (load === "a load") await workspace.reload(true);
    else server.release(AUTHOR_EDITS);
    const body = removes || tree.endsWith("current") ? "Beta" : BASE;
    const rows = () => kept().map((row) => row.join(": ")).sort();
    const all = [...kept0, [TREES[tree], `${BASE}a`]].map((row) => row.join(": ")).sort();
    await expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), rows(), candidate()])
      .toEqual([body, true, "saved", all, body === BASE ? "First new." : undefined]);
    server.refuse.delete(TREE);
    server.editRefusal = undefined;
    await typeLast(workspace, "n");
    await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual([`${body}n`, "saved"]);
    await workspace.reload(true);
    await expect.poll(() => [workspace.shown().body, workspace.saveState(), rows()]).toEqual([`${body}n`, "saved", all]);
    // Only the letter "n" went out after the refusal.
    expect([server.editRequests.length, server.unexpected]).toEqual([Math.max(sent, 1) + 1, []]);
  });

/** The refusal is in the Journal, and the page read the Journal after it: no transaction starts in ten frames. */
async function refusalIsKnown() {
  await expect.poll(async () => (await inJournal("submission_groups", (store) => store.getAll()) as
    { settlement: { effect?: { kind: string } } }[]).at(-1)?.settlement.effect?.kind).toBe("refused");
  const transactions = vi.spyOn(IDBDatabase.prototype, "transaction");
  try {
    await expect.poll(async () => {
      transactions.mockClear();
      await frames(10);
      return transactions.mock.calls.length;
    }).toBe(0);
  } finally {
    transactions.mockRestore();
  }
}
const inTree = (selector: string) => document.querySelector(selector)?.textContent ?? "";
/** The input of the author in the window between the answer of the Server and the end of the open. */
const WINDOWS = ["the open ends", "the open fails, and a load comes"];
const LOAD = "a load comes before the answer";
const OWNERS = ["the Chapter", "a candidate"];

it.each([...WINDOWS, LOAD].flatMap((end) => OWNERS.map((owner) => [owner, end] as const)))(
  "keeps each letter in %s that waits in memory at a refusal when %s", async (owner, end) => {
    const workspace = await open();
    const { server } = workspace;
    server.editRefusal = "invalid_selection";
    server.holdAnswer(AUTHOR_EDITS);
    await (owner === "a candidate" ? typeInCandidate("a") : typeInText("a"));
    await isHeld(workspace, AUTHOR_EDITS);
    for (const letter of "bcd") {
      await userEvent.keyboard(letter);
      await pause();
    }
    server.editRefusal = undefined;
    if (end === LOAD) await workspace.reload(true);
    else await endOpen(workspace, end);
    await goesOn(workspace, BASE, "First new.", [owner === "a candidate" ? [CANDIDATE, "First new.abcd"] : [TEXT, `${BASE}abcd`]]);
    // The refused save, and the save of the next letter.
    expect(server.requests.filter((name) => name === AUTHOR_EDITS).length).toBe(2);
  });

/** Gives the refusal, and the end of the open after it. */
async function endOpen(workspace: Workspace, end: string, inWindow = async () => {}) {
  const { server } = workspace;
  const reads = () => server.answered.filter((name) => name === `GET ${P}/editor-sessions/${server.sessionIds()[0]}`).length;
  const before = reads();
  if (end !== WINDOWS[0]) server.refuse.add(`GET ${P}`);
  server.release(AUTHOR_EDITS);
  await inWindow();
  if (end === WINDOWS[0]) return;
  await expect.poll(() => document.querySelector("[data-manuscript-editor]")).toBeNull();
  // The failed open still reads its Session. In a browser the load ends that page, and here the test waits for its end.
  await expect.poll(reads).toBe(before + 1);
  await frames(2);
  server.refuse.delete(`GET ${P}`);
  await workspace.reload(true);
}

it.each(WINDOWS.flatMap((end) => OWNERS.map((owner) => [owner, end] as const)))(
  "keeps the text of a composition in %s that is open at a refusal when %s", async (owner, end) => {
    const inCandidate = owner === "a candidate";
    const workspace = inCandidate ? await open()
      : await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true, sessionBases: true }); });
    const { server } = workspace;
    server.editRefusal = "invalid_selection";
    server.holdAnswer(AUTHOR_EDITS);
    await (inCandidate ? typeInCandidate("a") : workspace.typeAtEnd("a"));
    await isHeld(workspace, AUTHOR_EDITS);
    const selection = getSelection()!;
    const [node, offset] = [selection.focusNode!, selection.focusOffset];
    selection.setBaseAndExtent(workspace.editor(), 0, node, offset);
    const at = selection.toString().length;
    selection.collapse(node, offset);
    await applyImeComposition({ text: "zhong", replacementStart: at, replacementEnd: at, selectionStart: 5, selectionEnd: 5 });
    const typed = () => inTree(inCandidate ? ".block-proposal-text" : "[data-manuscript-editor]");
    await expect.poll(typed).toContain("azhong");
    server.editRefusal = undefined;
    await endOpen(workspace, end, async () => {
      await refusalIsKnown();
      // The page waits for the end of the composition.
      expect(typed()).toContain("azhong");
      await applyTrustedInput({ operation: "insert_text", text: "中" });
    });
    await goesOn(workspace, inCandidate ? BASE : "Base", inCandidate ? "First new." : undefined,
      [inCandidate ? [CANDIDATE, "First new.a中"] : [TEXT, "Basea中"]]);
  });

it("keeps the text of a composition over a candidate and the next paragraph that is open at a refusal", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.editRefusal = "invalid_selection";
  server.holdAnswer(AUTHOR_EDITS);
  await typeInCandidate("a");
  await isHeld(workspace, AUTHOR_EDITS);
  const editor = workspace.editor();
  const [from, to] = [editor.querySelector(".block-proposal-text")!, [...editor.querySelectorAll(":scope > p")].find((block) => block.textContent === "Second")!];
  const selection = getSelection()!;
  const offsetOf = (node: Node, offset: number) => {
    selection.setBaseAndExtent(editor, 0, node, offset);
    return selection.toString().length;
  };
  const text = (block: Element) => document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode()!;
  const [replacementStart, replacementEnd] = [offsetOf(text(from), 6), offsetOf(text(to), 3)];
  selection.setBaseAndExtent(text(from), 6, text(to), 3);
  await frames(2);
  await applyImeComposition({ text: "zhong", replacementStart, replacementEnd, selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => editor.textContent).toContain("zhong");
  server.editRefusal = undefined;
  server.release(AUTHOR_EDITS);
  await refusalIsKnown();
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  // The confirmed text replaces only the part of the candidate, as with no refusal.
  await goesOn(workspace, BASE, "First new.", [[CANDIDATE, "First 中"]]);
});

/** One value of the Journal at the store `name`. */
async function inJournal<Result>(name: string, work: (store: IDBObjectStore) => IDBRequest<Result>): Promise<Result> {
  const database = await requestResult(indexedDB.open(createBrowserScenario().journalName));
  try {
    return await requestResult(work(database.transaction(name, "readwrite").objectStore(name)));
  } finally {
    database.close();
  }
}
/** The steps of an open that can fail: a request with no answer, or a write of the Journal. */
const STEPS: Record<string, (server: Workspace["server"]) => void> = {
  "the read of the Editor Session": (server) => { server.refuse.add(`GET ${P}/editor-sessions/${server.sessionIds()[0]}`); },
  "the read of the tree": (server) => { server.refuse.add(TREE); },
  "the write of the rows": () => { failWrite(({ key }) => key.startsWith("local_retained_recovery:")); },
  "the Set Current Chapter": (server) => { server.refuse.add(SWITCH); },
  "the read of the Chapter": (server) => { for (const id of [CHAPTER, CHAPTER_B]) server.refuse.add(`GET ${P}/chapters/${id}`); },
  "the creation of the Editor Session": (server) => { server.refuse.add(`POST ${P}/editor-sessions`); },
  "the copy": () => { failWrite(({ value }) => value?.by === "left"); },
};
/** The stored Session, the steps of its open, and the result of a load with no failure. */
const SESSIONS = {
  // The tab has no group, so the check closes the work, and the stored Session goes on in the next Chapter.
  "with a letter in no group of a deleted Chapter": { steps: ["the read of the Editor Session", "the read of the tree",
    "the write of the rows", "the read of the Chapter"], body: "Beta", card: undefined, rows: [[REMOVED, `${BASE}b`]] },
  // A group that never went out keeps its work, so the tab leaves the Session with no read of the tree.
  "with a group of a deleted Chapter": { steps: ["the read of the Editor Session", "the write of the rows",
    "the read of the Chapter", "the creation of the Editor Session"], body: "Beta", card: undefined,
  rows: [[TEXT, `${BASE}ab`]] },
  "of a Chapter that is not current": { steps: Object.keys(STEPS).filter((step) => step !== "the write of the rows"),
    body: `${BASE}ab`, card: "First new.", rows: [] },
  "of the version 5 list": { steps: Object.keys(STEPS).filter((step) => step !== "the write of the rows"),
    body: `${BASE}ab`, card: "First new.", rows: [] },
} as const;
it.each((Object.keys(SESSIONS) as (keyof typeof SESSIONS)[]).flatMap((session) =>
  SESSIONS[session].steps.map((step) => [session, step] as const)))(
  "keeps the stored Session %s at a load when %s fails, and the next load goes on", async (session, step) => {
    const workspace = await open();
    const { server } = workspace;
    const { body, card, rows } = SESSIONS[session];
    const deleted = session.endsWith("a deleted Chapter");
    const alone = session.includes("no group");
    // "a" is in a group that never went to the Server, and "b" is in no group.
    if (alone) workspace.stopIdle();
    else {
      server.limited = true;
      await typeInText("a");
      await isLimited(workspace);
    }
    await typeInText("b");
    await expect.poll(() => [workspace.shown().body, asksToStay()]).toEqual([alone ? `${BASE}b` : `${BASE}ab`, false]);
    const [id] = server.sessionIds();
    if (session === "of the version 5 list") {
      const partitions = await inJournal("partitions", (store) => store.getAll()) as { journal_partition_id: string }[];
      await inJournal("metadata", (store) => store.put({ key: "version_5_sessions", value: [{ editor_session_id: id,
        journal_partition_id: partitions[0]!.journal_partition_id }] }));
    }
    if (deleted) server.deleteElsewhere(CHAPTER);
    else {
      server.editElsewhere(CHAPTER);
      server.moveTo(CHAPTER_B);
    }
    const stored = async () => [{ ...sessionStorage }, ...(await inJournal("metadata", (store) => store.getAll()) as { key: string }[])
      .filter(({ key }) => key.includes(id!) || key.startsWith("version_5"))];
    const before = await stored();
    STEPS[step]!(server);
    // The page of a failed read of the Chapter has no save state.
    await workspace.reload(true).catch(() => {});
    const editable = () => document.querySelector("[data-manuscript-editor]") !== null && workspace.shown().editable;
    // Only the tree tells of a delete, and this Chapter is there, so its text goes on with no tree.
    if (step !== "the read of the tree" || deleted) expect(editable()).toBe(false);
    // The rows of a deleted Chapter are right before the read of the next Chapter. Else the load changes nothing.
    if (deleted ? !/of the Chapter|creation/.test(step) : step !== "the read of the tree") {
      expect([kept(), await stored()]).toEqual([[], before]);
    }
    server.refuse.clear();
    workspace.stopIdle(false);
    await workspace.reload(true);
    await goesOn(workspace, body, card, [...rows]);
    expect(server.texts[CHAPTER]?.body).toBe(deleted ? undefined : `${BASE}abn`);
  });

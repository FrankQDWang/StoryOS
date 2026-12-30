import type { Editor } from "@tiptap/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { AUTHOR_EDIT_BATCH_IDLE_MS } from "../../src/author-edit-limit.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { recordPages } from "./at-click-support.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, asksToStay, openWorkspace, refusedSave } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, SECOND, THIRD, askNewVersion, open as openPage, useDecisionPage, type Workspace } from "./decision-page.ts";
import { failWrite } from "./failed-write.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, createBrowserScenario, jsonResponse, requestResult } from "./scenario.ts";

// Work that the Server does not take goes to the recovery list with its line, and the page goes on at the text of the
// Server. No page stays at 需要处理 with text that is in no list (ADR 0158).
useDecisionPage();

const TEXT = "正文修改 · 未能保存";
const CANDIDATE = "候选修改 · 未能保存";
const kept = () => [...document.querySelectorAll("[data-local-recovery] article")].map((row) =>
  [row.querySelector("p")!.textContent, row.querySelector("[data-local-recovery-text]")!.textContent]);
const candidate = () => document.querySelector(".block-proposal-text")?.textContent;
const pause = () => new Promise((resolve) => { setTimeout(resolve, AUTHOR_EDIT_BATCH_IDLE_MS + 50); });
const open = (assistance = false) => openPage(ONE, (server) => {
  Object.assign(server, { undoEdits: true, sessionBases: true, assistance });
});
const isHeld = ({ server }: Workspace, name: string) => expect.poll(() => server.isHeld(name)).toBe(true);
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
    // The settled request does not go again after the row.
    expect(server.editRequests.filter((request) => request.chapter_id === CHAPTER).length).toBe(act === "another Chapter" ? 1 : 2);
    expect(server.saveKeys.at(-1)).not.toBe(server.saveKeys[0]);
  });

// The text that the Server did not take is not saved, so the answer of ⌘S does not come (#2637).
it.each(Object.keys(STOPS))("shows no 已保存 after ⌘S when its save puts %s into the list", async (stop) => {
  const workspace = await open();
  const { server } = workspace;
  const [work, answer, rows] = STOPS[stop]!;
  Object.assign(server, answer);
  server.holdAnswer(AUTHOR_EDITS);
  const footers = recordPages(() => document.querySelector("[data-save-state]")?.textContent);
  await work(workspace);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await isHeld(workspace, AUTHOR_EDITS);
  await expect.poll(workspace.footer).toBe("保存中");
  Object.assign(server, { editConflict: undefined, editRefusal: undefined });
  server.release(AUTHOR_EDITS);
  await expect.poll(() => [kept(), workspace.saveState(), workspace.shown().editable]).toEqual([rows, "saved", true]);
  await frames(3);

  expect(footers.stop()).not.toContain("已保存");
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

// Issue 2641: a message with no reference can change a candidate while the author types in it.
/** The letters that the page did not save when the new version of the candidate arrives. */
const LETTERS: Record<string, (workspace: Workspace, arrive: () => Promise<void>) => Promise<void>> = {
  "before their save starts": async (_workspace, arrive) => {
    await typeInCandidate("a");
    await arrive();
  },
  "before their save gets to the Server": async (workspace, arrive) => {
    workspace.server.hold(AUTHOR_EDITS);
    await typeInCandidate("a");
    await isHeld(workspace, AUTHOR_EDITS);
    await arrive();
    await frames(5);
    workspace.server.release(AUTHOR_EDITS);
  },
  "between the save of one and the wait of the next": async (workspace, arrive) => {
    workspace.server.hold(AUTHOR_EDITS);
    await typeInCandidate("a");
    await isHeld(workspace, AUTHOR_EDITS);
    await userEvent.keyboard("b");
    await arrive();
    await frames(5);
    workspace.server.release(AUTHOR_EDITS);
  },
};
it.each(Object.entries(LETTERS))("keeps the letters in a candidate in the list, and shows its new version, when the version "
  + "arrives %s", async (name, type) => {
  const workspace = await open(true);
  const answer = await askNewVersion(workspace);
  await type(workspace, () => answer("Another version."));
  await goesOn(workspace, BASE, "Another version.", [[CANDIDATE, name.startsWith("between") ? "First new.ab" : "First new.a"]]);
});

it("keeps the text of a composition in a candidate in the list, and shows its new version, when the version arrives in it", async () => {
  const workspace = await open(true);
  const answer = await askNewVersion(workspace);
  await typeInCandidate("");
  await applyImeComposition({ text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await expect.poll(candidate).toBe("First new.zhong");
  await answer("Another version.");
  await frames(5);
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  await goesOn(workspace, BASE, "Another version.", [[CANDIDATE, "First new.中"]]);
});

it("saves a letter that the author types in the new version of a candidate", async () => {
  const workspace = await open(true);
  await (await askNewVersion(workspace))("Another version.");
  await expect.poll(candidate).toBe("Another version.");
  await typeInCandidate("a");
  await goesOn(workspace, BASE, "Another version.a", []);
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
  ["puts into the list", "set Chapter B current", "Beta", undefined, [[CANDIDATE, "First new.a"]]],
  ["saves", "saved the Chapter", `${BASE}~`, "First new.a", []],
  ["puts into the list", "saved the Chapter and set Chapter B current", "Beta", undefined, [[CANDIDATE, "First new.a"]]],
] as const)("%s a letter in a candidate that did not go when another tab %s", async (_does, act, body, card, rows) => {
  const workspace = await open();
  const { server } = workspace;
  workspace.stopIdle();
  await typeInCandidate("a");
  await expect.poll(() => [candidate(), asksToStay()]).toEqual(["First new.a", false]);
  workspace.stopIdle(false);
  if (act.startsWith("saved")) server.editElsewhere(CHAPTER);
  if (act.endsWith("current")) server.moveTo(CHAPTER_B);
  await workspace.reload(true);
  await goesOn(workspace, body, card, [...rows]);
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

it.each(["no load", "a load"].flatMap((load) => ["no save", "a save", "another Chapter"].map((act) => [load, act] as const)))(
  "keeps text of a save that did not arrive, with %s and %s of another tab", async (load, act) => {
    const workspace = await open();
    const { server } = workspace;
    server.refuse.add(AUTHOR_EDITS);
    await typeInText("a");
    await expect.poll(() => server.editKeys.size).toBe(1);
    if (act === "a save") server.editElsewhere(CHAPTER);
    if (act === "another Chapter") server.moveTo(CHAPTER_B);
    server.refuse.delete(AUTHOR_EDITS);
    if (load === "a load") await workspace.reload(true);
    // With no load, the tab stays in its Chapter, which takes the save.
    else if (act === "another Chapter") {
      await expect.poll(() => [workspace.shown().body, workspace.saveState(), server.texts[CHAPTER]!.body, kept()])
        .toEqual([`${BASE}a`, "saved", `${BASE}a`, []]);
      return;
    }
    if (act === "another Chapter") {
      await goesOn(workspace, "Beta", undefined, []);
      expect(server.texts[CHAPTER]!.body).toBe(`${BASE}a`);
    }
    else await goesOn(workspace, act === "a save" ? `${BASE}~a` : `${BASE}a`, "First new.", []);
  });

it("saves a letter in a candidate of a save that did not arrive", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await typeInCandidate("a");
  await expect.poll(() => server.editKeys.size).toBe(1);
  server.refuse.delete(AUTHOR_EDITS);
  await goesOn(workspace, BASE, "First new.a", []);
});

it.each(["is refused", "finds a closed key"])("puts a letter in a candidate into one row when the repeat of its save %s", async (end) => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await typeInCandidate("a");
  await expect.poll(() => server.editKeys.size).toBe(1);
  if (end === "is refused") server.saveAnswer = refusedSave;
  else server.closes.push({ key: server.saveKeys[0]!, digest: undefined });
  server.refuse.delete(AUTHOR_EDITS);
  const rows: [string, string][] = [[CANDIDATE, "First new.a"]];
  await expect.poll(kept).toEqual(rows);
  server.saveAnswer = undefined;
  await goesOn(workspace, BASE, "First new.", rows);
  expect(server.saveKeys.at(-1)).not.toBe(server.saveKeys[0]);
});

// No input of the author makes such a change today: the editor cannot name the change that a composition made.
it("keeps the text of a composition that the page cannot save on the page", async () => {
  const workspace = await openWorkspace((server) => {
    const blocks = [BLOCK, SECOND, THIRD].map((id, at) => ({ manuscript_block_id: id, text: BASE.split("\n")[at]! }));
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: BASE };
  });
  const { editor } = workspace.editor() as HTMLElement & { editor: Editor };
  focusManuscriptEnd(workspace.editor(), window);
  await applyImeComposition({ text: "zhong", replacementStart: 4, replacementEnd: 4, selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => workspace.shown().body).toBe("Basezhong\nSecond\nThird");
  // The last Block goes before the one above it, and no edit is a move with other text.
  const { doc } = editor.state;
  const last = doc.lastChild!;
  const at = doc.content.size - last.nodeSize;
  editor.view.dispatch(editor.state.tr.delete(at, doc.content.size).insert(at - doc.child(1).nodeSize, last));
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  await expect.poll(workspace.footer).toBe("需要处理");
  expect([workspace.shown().body, workspace.shown().editable]).toEqual(["Base中\nThird\nSecond", false]);
});

it("asks before the page goes while a composition is open", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  focusManuscriptEnd(workspace.editor(), window);
  const before = asksToStay();
  await applyImeComposition({ text: "zhong", replacementStart: 4, replacementEnd: 4, selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => workspace.shown().body).toBe("Basezhong");
  const during = asksToStay();
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  await expect.poll(() => workspace.server.texts[CHAPTER]!.body).toBe("Base中");
  await expect.poll(asksToStay).toBe(false);
  expect([before, during]).toEqual([false, true]);
});

it("keeps the letters on the page when the disk is full and the Project opens again with no editor", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  await typeInText("a");
  await isHeld(workspace, AUTHOR_EDITS);
  const spies = (["add", "put"] as const).map((name) => vi.spyOn(IDBObjectStore.prototype, name)
    .mockImplementation(() => { throw new DOMException("The disk is full.", "QuotaExceededError"); }));
  try {
    await userEvent.keyboard("b");
    server.editElsewhere(CHAPTER);
    server.release(AUTHOR_EDITS);
    // The new Editor Session needs a row in the store, so the open has no editor.
    await expect.poll(() => [workspace.shown().editable, workspace.saveState()]).toEqual([false, "needs_attention"]);
    await pause();
    expect([workspace.shown().body, asksToStay()]).toEqual([`${BASE}ab`, true]);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  document.dispatchEvent(new Event("visibilitychange"));
  await goesOn(workspace, `${BASE}~ab`, "First new.", []);
});

/** The answers of the read of the stored Editor Session that name no Session, and if the next load opens it again. */
const READS = { "a page of a proxy": [() => new Response("<h1>Not Found</h1>", { status: 404 }), true],
  "no base": [() => jsonResponse({ schema_id: "storyos.query.editor-session.response.v2" }), false] } as const;
it.each(Object.entries(READS))("opens the Project after a read of the Editor Session with %s", async (_name, [answer, stays]) => {
  const workspace = await open();
  const session = workspace.workspace().partition.editor_session_id;
  workspace.server.sessionAnswer = answer;
  await workspace.reload(true);
  workspace.server.sessionAnswer = undefined;
  if (stays) await workspace.reload(true);
  await expect.poll(() => [workspace.shown().editable, workspace.saveState()]).toEqual([true, "saved"]);
  expect(workspace.workspace().partition.editor_session_id === session).toBe(stays);
});

it("copies the complete text of a row of the list", async () => {
  const workspace = await open();
  const { server } = workspace;
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  onTestFinished(() => { copied.mockRestore(); });
  server.editRefusal = "invalid_selection";
  await typeInText("a");
  const text = `${BASE}a`;
  await expect.poll(kept).toEqual([[TEXT, text]]);
  await userEvent.click(document.querySelector("[data-local-recovery-copy]")!);
  expect(copied.mock.calls).toEqual([[text]]);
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

it.each(["no save", "a save"])("saves text of a save that did not arrive one time over two loads, with %s of another tab", async (act) => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await typeInText("a");
  await expect.poll(() => server.editKeys.size).toBe(1);
  await userEvent.keyboard("b");
  await expect.poll(asksToStay).toBe(false);
  if (act === "a save") server.editElsewhere(CHAPTER);
  for (let load = 0; load < 2; load += 1) {
    await workspace.reload(true);
    await expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), kept()])
      .toEqual([`${BASE}ab`, true, "saving", []]);
  }
  server.refuse.delete(AUTHOR_EDITS);
  await goesOn(workspace, act === "a save" ? `${BASE}~ab` : `${BASE}ab`, "First new.", []);
});

it("puts text of a save that did not arrive into the list when it does not fit after a save of another tab", async () => {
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
  await workspace.reload(true);
  await goesOn(workspace, `${BASE}~`, "First new.", [[TEXT, text]]);
});

const TREE = `GET ${P}/manuscript/tree`;
const REMOVED = "正文修改 · 所在章节已被删除";
/** The state of the Chapter when the Server refuses its save with `target_mismatch`: the tree tells the reason of the row. */
const TREES = { "has the Chapter": TEXT, "does not have the Chapter": REMOVED, "gives no answer": TEXT,
  "has the Chapter, and another one is current": TEXT } as const;
it.each((Object.keys(TREES) as (keyof typeof TREES)[]).flatMap((tree) => ["no load", "a load"].flatMap((load) =>
  [[tree, load] as const])))(
  "puts text of a target_mismatch into one row when the tree %s, with %s", async (tree, load) => {
    const workspace = await open();
    const { server } = workspace;
    const removes = tree.includes("not have");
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
    if (tree === "gives no answer") server.refuse.add(TREE);
    if (tree.endsWith("current")) server.moveTo(CHAPTER_B);
    const sent = server.editRequests.length;
    if (load === "a load") await workspace.reload(true);
    else server.release(AUTHOR_EDITS);
    const body = removes || tree.endsWith("current") ? "Beta" : BASE;
    const all = [[TREES[tree], `${BASE}a`]];
    await expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), kept(), candidate()])
      .toEqual([body, true, "saved", all, body === BASE ? "First new." : undefined]);
    server.refuse.delete(TREE);
    server.editRefusal = undefined;
    await typeLast(workspace, "n");
    await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual([`${body}n`, "saved"]);
    await workspace.reload(true);
    await expect.poll(() => [workspace.shown().body, workspace.saveState(), kept()]).toEqual([`${body}n`, "saved", all]);
    // Only the letter "n" went out after the refusal.
    expect([server.editRequests.length, server.unexpected]).toEqual([Math.max(sent, 1) + 1, []]);
  });

/** The page has the refusal, and its work after it ended: no transaction starts in ten frames. */
async function refusalIsKnown({ server }: Workspace) {
  await expect.poll(() => server.answered.includes(AUTHOR_EDITS)).toBe(true);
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
    // The refused save, its repeat at a load, and the save of the next letter.
    expect(server.requests.filter((name) => name === AUTHOR_EDITS).length).toBe(end === WINDOWS[0] ? 2 : 3);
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
      await refusalIsKnown(workspace);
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
  await refusalIsKnown(workspace);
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
  "the read of the Chapter": (server) => { for (const id of [CHAPTER, CHAPTER_B]) server.refuse.add(`GET ${P}/chapters/${id}`); },
  "the creation of the Editor Session": (server) => { server.refuse.add(`POST ${P}/editor-sessions`); },
};
/** The stored Session, the steps of its open, and the result of a load with no failure. */
const SESSIONS = {
  "with a letter of a deleted Chapter": { steps: ["the read of the Editor Session", "the read of the tree",
    "the write of the rows", "the read of the Chapter"], body: "Beta", card: undefined, rows: [[REMOVED, `${BASE}b`]] },
  // The letter waits for the open of its Chapter, so the page writes no row (ADR 0168).
  "of a Chapter that is not current": { steps: Object.keys(STEPS).filter((step) => step !== "the write of the rows"), body: "Beta", card: undefined, rows: [] },
} as const;
it.each((Object.keys(SESSIONS) as (keyof typeof SESSIONS)[]).flatMap((session) =>
  SESSIONS[session].steps.map((step) => [session, step] as const)))(
  "keeps the stored Session %s at a load when %s fails, and the next load goes on", async (session, step) => {
    const workspace = await open();
    const { server } = workspace;
    const { body, card, rows } = SESSIONS[session];
    const deleted = session.endsWith("a deleted Chapter");
    workspace.stopIdle();
    await typeInText("b");
    await expect.poll(() => [workspace.shown().body, asksToStay()]).toEqual([`${BASE}b`, false]);
    const [id] = server.sessionIds();
    if (deleted) server.deleteElsewhere(CHAPTER);
    else {
      server.editElsewhere(CHAPTER);
      server.moveTo(CHAPTER_B);
    }
    const stored = async () => [Object.entries(localStorage).filter(([key]) => !key.startsWith("last_places:")), ...(await inJournal("metadata", (store) => store.getAll()) as { key: string }[])
      .filter(({ key }) => key.includes(id!))];
    const before = await stored();
    STEPS[step]!(server);
    // The page of a failed read of the Chapter has no save state.
    await workspace.reload(true).catch(() => {});
    const editable = () => document.querySelector("[data-manuscript-editor]") !== null && workspace.shown().editable;
    // The text of another Chapter goes to the list after the open, so its steps do not stop the open. The text stays in the store.
    const opens = /tree|rows/.test(step);
    if (step === "the write of the rows") await expect.poll(workspace.saveState).toBe("needs_attention");
    expect([editable(), kept()]).toEqual([opens, []]);
    if (!opens) expect(await stored()).toEqual(before);
    server.refuse.clear();
    workspace.stopIdle(false);
    await workspace.reload(true);
    await goesOn(workspace, body, card, [...rows]);
    expect(server.texts[CHAPTER]?.body).toBe(deleted ? undefined : `${BASE}~`);
    if (deleted) return;
    workspace.button(CHAPTER).click();
    await expect.poll(() => [workspace.shown().body, workspace.saveState(), server.texts[CHAPTER]!.body, kept()], { timeout: 5000 })
      .toEqual([`${BASE}~b`, "saved", `${BASE}~b`, []]);
  });

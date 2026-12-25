import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { AUTHOR_EDIT_BATCH_IDLE_MS } from "../../src/local-edit-journal.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHALLENGE, CHAPTER_B, asksToStay } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, open as openPage, useDecisionPage, type Workspace } from "./decision-page.ts";
import { CHAPTER, OWNER, PROJECT } from "./scenario.ts";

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
  Object.assign(server, { undoEdits: true, sessionBases: true, keepsOutcomes: true });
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

/** The page takes input at `body`, with `rows` in the list, and it saves the next letter, also after one more load. */
async function goesOn(workspace: Workspace, body: string, card: string | undefined, rows: (readonly [string, string])[]) {
  const page = (text: string) => expect.poll(() => [workspace.shown().body, candidate(), workspace.shown().editable,
    workspace.saveState(), workspace.failure(), kept()], { timeout: 5000 }).toEqual([text, card, true, "saved", "", rows]);
  await page(body);
  await workspace.typeAtEnd("n");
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
  server.hold(CHALLENGE);
  await typeInCandidate("a");
  await isHeld(workspace, CHALLENGE);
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
  server.hold(CHALLENGE);
  await paste(workspace, lines("a"));
  await isHeld(workspace, CHALLENGE);
  await paste(workspace, lines("b"));
  await expect.poll(() => [workspace.shown().body.endsWith("b1099"), asksToStay()]).toEqual([true, false]);
  const text = workspace.shown().body;
  server.editElsewhere(CHAPTER);
  if (load === "a load") await workspace.reload(true);
  else server.release(CHALLENGE);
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
  const sends = () => server.requests.filter((name) => name === AUTHOR_EDITS).length;
  server.refuse.add(AUTHOR_EDITS);
  await typeInText("a");
  await expect.poll(() => server.editKeys.size).toBe(1);
  if (act === "a save") server.editElsewhere(CHAPTER);
  server.refuse.delete(AUTHOR_EDITS);
  server.outcomes = "rejected";
  workspace.stopIdle();
  for (let load = 0; load < 2; load += 1) {
    await workspace.reload(true);
    await expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), kept(), sends()])
      .toEqual([`${BASE}a`, true, "saving", [], 1]);
  }
  await expect.poll(workspace.runIdle).toBe(true);
  await expect.poll(() => [workspace.saveState(), server.texts[CHAPTER]!.body, kept(), sends()]).toEqual(["saved", `${BASE}a`, [], 2]);
  await workspace.reload(true);
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), sends()]).toEqual([`${BASE}a`, "saved", 2]);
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
  await typeInCandidate("a");
  await expect.poll(() => [candidate(), workspace.saveState()]).toEqual(["First new.a", "saved"]);
  sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
  server.moveTo(CHAPTER_B);
  await workspace.reload(true);
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await expect.poll(() => kept().map(([, text]) => text)).toEqual(["First new.k"]);
});

// The row of the refusal closes only the work from before it.
it("saves a letter of a later load in a Chapter that came back after its delete", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.editRefusal = "target_mismatch";
  server.holdAnswer(AUTHOR_EDITS);
  await typeInText("a");
  await isHeld(workspace, AUTHOR_EDITS);
  server.editRefusal = undefined;
  server.release(AUTHOR_EDITS);
  await expect.poll(() => kept()).toEqual([["正文修改 · 所在章节已被删除", `${BASE}a`]]);
  server.hold(CHALLENGE);
  await typeInText("b");
  await isHeld(workspace, CHALLENGE);
  await workspace.reload(true);
  await expect.poll(() => [workspace.shown().body, kept().length]).toEqual([`${BASE}b`, 1]);
  server.release(CHALLENGE);
  await expect.poll(() => [workspace.saveState(), server.texts[CHAPTER]!.body]).toEqual(["saved", `${BASE}b`]);
});

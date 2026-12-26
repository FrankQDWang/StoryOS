import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { AUTHOR_EDIT_BATCH_IDLE_MS } from "../../src/local-edit-journal.ts";
import { focusManuscriptEnd, manuscriptIsEditable } from "../support/manuscript-surface.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, asksToStay, openWorkspace, refusedSave } from "./chapter-arrival-harness.ts";
import { ONE, open, useDecisionPage } from "./decision-page.ts";
import { CHAPTER } from "./scenario.ts";

// Issues 2566, 2567, and 2591: when a save stops the editor, the input from before the stop is in the Local Edit Journal.
useDecisionPage();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
const STOPS = {
  "the Server gives an answer that the page does not know": [AUTHOR_EDITS, (server: Server) => { server.editRefusal = "a_reason_of_a_later_release"; }],
  "the Server refuses the save before it looks at the text": [AUTHOR_EDITS, (server: Server) => { server.saveAnswer = refusedSave; }],
} as const;
const NAMES = Object.keys(STOPS) as (keyof typeof STOPS)[];

/** The time in which a slow host writes the letters of one test to the Journal. */
const WRITES = { timeout: 10_000 };
// This limit only ends a hang. A slow host types up to 200 letters before the stop, and their writes needed 11 s there.
const LATER_LETTERS_LIMIT = 120_000;
const nextTask = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });
const type = (text: string) => { document.execCommand("insertText", false, text); };

/** Holds a save, and gives its end. The author then types letters in each task until the editor takes no more input. */
async function typeToTheEnd([at, prepare]: (typeof STOPS)[keyof typeof STOPS]) {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  prepare(workspace.server);
  workspace.server.hold(at);
  focusManuscriptEnd(workspace.editor(), window);
  type("1");
  await expect.poll(() => workspace.server.isHeld(at)).toBe(true);
  let later = 0;
  /** Letters with no task between them, in which the Journal could write one. */
  const burst = async () => {
    for (let letter = 0; letter < 4 && manuscriptIsEditable(workspace.editor()); letter += 1) {
      type("abcdefghij"[later % 10]!);
      later += 1;
      await Promise.resolve();
    }
  };
  await burst();
  workspace.server.release(at);
  while (manuscriptIsEditable(workspace.editor()) && later < 200) {
    await burst();
    await nextTask();
  }
  return { workspace, later };
}
async function stopWhileTyping(name: keyof typeof STOPS) {
  const typed = await typeToTheEnd(STOPS[name]);
  await expect.poll(() => [typed.workspace.footer(), manuscriptIsEditable(typed.workspace.editor())]).toEqual(["需要处理", false]);
  return typed;
}

it("keeps each letter from before the stop in the recovery list when the Server refuses the save", async () => {
  const { workspace, later } = await typeToTheEnd([AUTHOR_EDITS, (server) => {
    server.editRefusal = "invalid_selection";
    server.hold(`GET ${P}`);
  }]);
  const { body } = workspace.shown();
  expect([later > 0 && later < 200, body.length]).toEqual([true, "Base1".length + later]);
  // The open starts after the letters are in the Journal.
  await expect.poll(() => workspace.server.isHeld(`GET ${P}`), WRITES).toBe(true);
  // The page shows no 需要处理 while it opens again.
  expect([asksToStay(), workspace.saveState()]).toEqual([false, "saving"]);
  workspace.server.release(`GET ${P}`);
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), kept()], WRITES)
    .toEqual(["Base", true, "saved", [body]]);
});

it.each(NAMES)("keeps each letter from before the stop when %s", async (name) => {
  const { workspace, later } = await stopWhileTyping(name);
  await expect.poll(asksToStay, WRITES).toBe(false);
  // A letter that came into the Journal after the stop does not hide it.
  expect(workspace.footer()).toBe("需要处理");
  const { body } = workspace.shown();
  await workspace.reload();
  await expect.poll(() => workspace.shown().body).not.toBe("");
  expect([later > 0 && later < 200, workspace.shown().body]).toEqual([true, body]);
  if (name !== "the Server refuses the save before it looks at the text") return;
  // When the Server takes the save, the next load saves the letters.
  workspace.server.saveAnswer = undefined;
  await workspace.reload();
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), workspace.server.texts[CHAPTER]!.body]).toEqual([body, "saved", body]);
});

/** Brings the tab to the front, and tells if the check ends: how often the page looks if it is in front. */
const LOOKS = 100;
async function endsAtReturn() {
  let looks = 0;
  // A check with no end gives the test no task, so the tab goes to the background after `LOOKS`.
  Object.defineProperty(document, "visibilityState", { configurable: true,
    get: () => { looks += 1; return looks > LOOKS ? "hidden" : "visible"; } });
  try {
    document.dispatchEvent(new Event("visibilitychange"));
    for (let task = 0; task < 120; task += 1) await nextTask();
    return { looks: looks > 0, ends: looks <= LOOKS };
  } finally {
    Reflect.deleteProperty(document, "visibilityState");
  }
}

it.each(NAMES)("ends its check at the return to the tab after %s", async (name) => {
  await stopWhileTyping(name);
  expect(await endsAtReturn()).toEqual({ looks: true, ends: true });
});

it("ends its check at the return to the tab after the Journal took no write", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  focusManuscriptEnd(workspace.editor(), window);
  const add = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = () => { throw new DOMException("The disk is full", "QuotaExceededError"); };
  try {
    type("1");
    type("2");
    await expect.poll(() => [workspace.footer(), manuscriptIsEditable(workspace.editor())]).toEqual(["需要处理", false]);
  } finally {
    IDBObjectStore.prototype.add = add;
  }
  expect([await endsAtReturn(), workspace.shown().body, asksToStay()]).toEqual([{ looks: true, ends: true }, "Base12", false]);
  // The letters are in the list, so the browser has nothing to ask.
  expect(kept()).toEqual(["Base12"]);
});

const kept = () => [...document.querySelectorAll("[data-local-recovery-text]")].map((item) => item.textContent);

it("does nothing with the read of its check after the page closed", async () => {
  const read = `GET ${P}/chapters/${CHAPTER}`;
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  const { server } = workspace;
  server.editElsewhere(CHAPTER);
  server.holdAnswer(read);
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => server.isHeld(read)).toBe(true);
  await workspace.reload();
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable]).toEqual(["Base~", true]);
  const opens = () => server.requests.filter((name) => name === `GET ${P}`).length;
  const before = opens();
  server.release(read);
  await expect.poll(() => server.answered.filter((name) => name === read).length).toBe(server.requests.filter((name) => name === read).length);
  for (let task = 0; task < 60; task += 1) await nextTask();
  expect(opens()).toBe(before);
});

it("keeps the later letters with the text that the Server cannot give back, and goes on after the choice of the author", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, reconfirmEdits: true }); });
  workspace.server.hold(AUTHOR_EDITS);
  focusManuscriptEnd(workspace.editor(), window);
  type("1");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(AUTHOR_EDITS);
  for (let later = 0; manuscriptIsEditable(workspace.editor()) && later < 200; later += 1) {
    type("abcdefghij"[later % 10]!);
    await nextTask();
  }
  const { body } = workspace.shown();
  expect(body.length).toBeGreaterThan("Base1".length);
  await expect.poll(kept, { timeout: LATER_LETTERS_LIMIT }).toEqual([body]);
  workspace.server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable, kept()]).toEqual(["Base", true, [body]]);
  await workspace.typeAtEnd("x");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Basex", "saved"]);
  await workspace.reload();
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable, kept()]).toEqual(["Basex", true, [body]]);
}, 2 * LATER_LETTERS_LIMIT);

it("keeps the first letter after a reload that comes after a save that needs a reconfirmation", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, reconfirmEdits: true }); });
  await workspace.typeAtEnd("1");
  await expect.poll(kept, WRITES).toEqual(["Base1"]);
  await expect.poll(asksToStay, WRITES).toBe(false);
  await workspace.reload();
  await expect.poll(() => [workspace.footer(), workspace.shown().editable]).toEqual(["需要处理", true]);
  const { body } = workspace.shown();
  await workspace.typeAtEnd("Z");
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable, asksToStay()]).toEqual([`${body}Z`, false, false]);
  await workspace.reload();
  await expect.poll(() => workspace.shown().body).toBe(`${body}Z`);
});

// The letter in the Chapter follows the group of the candidate, and it does not continue the kept text.
it("takes input in the Chapter after the author kept its text, during the save of a candidate", async () => {
  const workspace = await open(ONE, (server) => { Object.assign(server, { undoEdits: true, reconfirmEdits: true }); });
  const { server } = workspace;
  const shows = (chapter: string, candidate: string) => expect.poll(() => [workspace.shown().body,
    document.querySelector(".block-proposal-text")?.textContent, workspace.saveState(), kept()])
    .toEqual([`Base\nSecond\n${chapter}`, candidate, "saved", ["Base\nSecond\nThirda"]]);
  const typeAt = async (letter: string) => {
    await applyTrustedInput({ operation: "click_block_end", block: 2 });
    await userEvent.keyboard(letter);
  };
  await typeAt("a");
  await expect.poll(() => document.querySelector("[data-local-recovery-continue]")).not.toBeNull();
  server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await shows("Third", "First new.");
  server.hold(AUTHOR_EDITS);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}b");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  await typeAt("c");
  server.release(AUTHOR_EDITS);
  await shows("Thirdc", "First new.b");
});

// The kept text changes nothing in the page: each result is that of a page with no kept text (ADR 0107).
it.each([
  ["a save of another tab", "a load", "Basex~", "Basex~y"],
  ["a save of another tab", "no load", "Basex", "Basexy"],
  ["no save of another tab", "a load", "Basex", "Basexy"],
  ["no save of another tab", "no load", "Basex", "Basexy"],
].flatMap((row) => [["a kept text", ...row], ["no kept text", ...row]]))("goes on with %s after %s and %s", async (text, save, load, shows, then) => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  const { server } = workspace;
  const list = text === "a kept text" ? ["Base1"] : [];
  if (text === "a kept text") {
    server.reconfirmEdits = true;
    await workspace.typeAtEnd("1");
    await expect.poll(kept, WRITES).toEqual(list);
    server.reconfirmEdits = false;
    await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
    await expect.poll(() => [workspace.shown().body, workspace.shown().editable]).toEqual(["Base", true]);
  }
  const page = () => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), kept(), server.texts[CHAPTER]!.body];
  await workspace.typeAtEnd("x");
  await expect.poll(page).toEqual(["Basex", true, "saved", list, "Basex"]);
  if (save === "a save of another tab") server.editElsewhere(CHAPTER);
  if (load === "a load") await workspace.reload(true);
  await expect.poll(() => page().slice(0, 4)).toEqual([shows, true, "saved", list]);
  await workspace.typeAtEnd("y");
  await expect.poll(page).toEqual([then, true, "saved", list, then]);
  await workspace.reload(true);
  await expect.poll(page).toEqual([then, true, "saved", list, then]);
});

// A kept text is not open work, so the tab goes to the Chapter that the other tab chose, as a tab with no kept text does.
it("opens the Chapter that another tab set current when this tab has only a kept text", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true, reconfirmEdits: true }); });
  const { server } = workspace;
  await workspace.typeAtEnd("1");
  await expect.poll(kept, WRITES).toEqual(["Base1"]);
  server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable]).toEqual(["Base", true]);
  server.moveTo(CHAPTER_B);
  await workspace.reload(true);
  await expect.poll(() => [workspace.shown().title, workspace.shown().body, workspace.shown().editable, workspace.saveState(), kept()])
    .toEqual(["Chapter B", "Beta", true, "saved", ["Base1"]]);
});

it.each([["a load", "Third~"], ["no load", "Third"]])("goes on in the Chapter with a kept text of a candidate after a save of another tab and %s", async (load, shows) => {
  const workspace = await open(ONE, (server) => { Object.assign(server, { undoEdits: true, reconfirmEdits: true, sessionBases: true }); });
  const { server } = workspace;
  const page = (last: string) => expect.poll(() => [workspace.shown().body, document.querySelector(".block-proposal-text")?.textContent,
    workspace.shown().editable, workspace.saveState(), kept()])
    .toEqual([`Base\nSecond\n${last}`, "First new.", true, "saved", ["First new.b"]]);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}b");
  await expect.poll(() => document.querySelector("[data-local-recovery-continue]")).not.toBeNull();
  server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await page("Third");
  server.editElsewhere(CHAPTER);
  if (load === "a load") await workspace.reload(true);
  await page(shows);
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  await userEvent.keyboard("c");
  await page(`${shows}c`);
  expect(server.texts[CHAPTER]!.body).toBe(`Base\nSecond\n${shows}c`);
});

// A letter waits for its answer, and the letters after the pause are another group. The author keeps the text of both.
it("goes on in the Chapter after the author kept two later groups of letters", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  const { server } = workspace;
  server.holdAnswer(AUTHOR_EDITS);
  await workspace.typeAtEnd("a");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  await workspace.typeAtEnd("b");
  // Input after the pause of one Author Edit starts another one.
  await new Promise((resolve) => { setTimeout(resolve, AUTHOR_EDIT_BATCH_IDLE_MS + 50); });
  await workspace.typeAtEnd("d");
  server.reconfirmEdits = true;
  server.release(AUTHOR_EDITS);
  await expect.poll(kept, WRITES).toEqual(["Baseabd"]);
  server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  const page = (body: string) => expect.poll(() => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), kept()])
    .toEqual([body, true, "saved", ["Baseabd"]]);
  await page("Basea");
  await workspace.typeAtEnd("e");
  await page("Baseae");
  await workspace.reload();
  await page("Baseae");
});

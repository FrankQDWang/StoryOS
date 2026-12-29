import { expect, it } from "vitest";

import "../support/short-poll.ts";
import { focusManuscriptEnd, manuscriptIsEditable } from "../support/manuscript-surface.ts";
import { AUTHOR_EDITS, P, asksToStay, openWorkspace, refusedSave } from "./chapter-arrival-harness.ts";
import { useDecisionPage } from "./decision-page.ts";
import { CHAPTER } from "./scenario.ts";

// Issues 2566, 2567, and 2591: when a save stops the editor, the input from before the stop is in the Local Edit Journal.
useDecisionPage();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
const STOPS = {
  "the Server gives an answer to another save": [AUTHOR_EDITS, (server: Server) => { server.changeAnswer = async (answer) => {
    const changed = await answer.json() as { receipt: { idempotency_key: string } };
    changed.receipt.idempotency_key = "another-key";
    return Response.json(changed);
  }; }],
  "the Server refuses the save before it looks at the text": [AUTHOR_EDITS, (server: Server) => { server.saveAnswer = refusedSave; }],
} as const;
const NAMES = Object.keys(STOPS) as (keyof typeof STOPS)[];

/** The time in which a slow host writes the letters of one test to the Journal. */
const WRITES = { timeout: 10_000 };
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
  await expect.poll(asksToStay).toBe(false);
  expect(workspace.saveState()).toBe("saving");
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
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = () => { throw new DOMException("The disk is full", "QuotaExceededError"); };
  try {
    type("1");
    type("2");
    await expect.poll(() => [workspace.footer(), asksToStay()]).toEqual(["需要处理", true]);
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  expect(await endsAtReturn()).toEqual({ looks: true, ends: true });
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), asksToStay(), kept()]).toEqual(["Base12", "saved", false, []]);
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

it.each([
  ["a save of another tab", "a load", "Basex~", "Basex~y"],
  ["a save of another tab", "no load", "Basex", "Basex~y"],
  ["no save of another tab", "a load", "Basex", "Basexy"],
  ["no save of another tab", "no load", "Basex", "Basexy"],
])("goes on after %s and %s", async (save, load, shows, then) => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  const { server } = workspace;
  const page = () => [workspace.shown().body, workspace.shown().editable, workspace.saveState(), kept(), server.texts[CHAPTER]!.body];
  await workspace.typeAtEnd("x");
  await expect.poll(page).toEqual(["Basex", true, "saved", [], "Basex"]);
  if (save === "a save of another tab") server.editElsewhere(CHAPTER);
  if (load === "a load") await workspace.reload(true);
  await expect.poll(() => page().slice(0, 4)).toEqual([shows, true, "saved", []]);
  await workspace.typeAtEnd("y");
  await expect.poll(page).toEqual([then, true, "saved", [], then]);
  await workspace.reload(true);
  await expect.poll(page).toEqual([then, true, "saved", [], then]);
});

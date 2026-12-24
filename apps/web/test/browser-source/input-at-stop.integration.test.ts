import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { focusManuscriptEnd, manuscriptIsEditable } from "../support/manuscript-surface.ts";
import { AUTHOR_EDITS, CHALLENGE, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";

// Issues 2566, 2567, and 2591: when a save stops the editor, the input from before the stop is in the Local Edit Journal.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
const STOPS = {
  "the Server refuses the save": [AUTHOR_EDITS, (server: Server) => { server.editRefusal = "target_mismatch"; }],
  "the network goes away before the Challenge": [CHALLENGE, (server: Server) => { server.refuse.add(CHALLENGE); }],
} as const;
const NAMES = Object.keys(STOPS) as (keyof typeof STOPS)[];

/** The time in which a slow host writes the letters of one test to the Journal. */
const WRITES = { timeout: 10_000 };
/** True while the page asks the author before it leaves, because input is not in the Journal. */
const asksToStay = () => {
  const event = new Event("beforeunload", { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
};
const nextTask = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });
const type = (text: string) => { document.execCommand("insertText", false, text); };

/** Holds a save, and gives its end. The author then types letters in each task until the editor takes no more input. */
async function stopWhileTyping(name: keyof typeof STOPS) {
  const [at, prepare] = STOPS[name];
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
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
  await expect.poll(() => [workspace.footer(), manuscriptIsEditable(workspace.editor())]).toEqual(["需要处理", false]);
  return { workspace, later };
}

it.each(NAMES)("keeps each letter from before the stop when %s", async (name) => {
  const { workspace, later } = await stopWhileTyping(name);
  await expect.poll(asksToStay, WRITES).toBe(false);
  // A letter that came into the Journal after the stop does not hide it.
  expect(workspace.footer()).toBe("需要处理");
  const { body } = workspace.shown();
  await workspace.reload();
  await expect.poll(() => workspace.shown().body).not.toBe("");
  expect([later > 0 && later < 200, workspace.shown().body]).toEqual([true, body]);
});

/** Brings the tab to the front, and gives how often the page still looks if it is in front after `TASKS` tasks. */
const TASKS = 60;
async function looksAtReturn() {
  let looks = 0;
  // A check with no end in one task would stop the test too, so the tab then goes to the background.
  Object.defineProperty(document, "visibilityState", { configurable: true,
    get: () => { looks += 1; return looks > 1000 ? "hidden" : "visible"; } });
  try {
    document.dispatchEvent(new Event("visibilitychange"));
    for (let task = 0; task < TASKS; task += 1) await nextTask();
    const before = looks;
    for (let task = 0; task < TASKS; task += 1) await nextTask();
    return looks - before;
  } finally {
    Reflect.deleteProperty(document, "visibilityState");
  }
}

it.each(NAMES)("ends its check at the return to the tab after %s", async (name) => {
  await stopWhileTyping(name);
  expect(await looksAtReturn()).toBe(0);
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
  expect([await looksAtReturn(), workspace.shown().body, asksToStay()]).toEqual([0, "Base12", true]);
});

it("keeps the later letters with the text that the Server cannot give back, and goes on after the choice of the author", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, reconfirmEdits: true }); });
  workspace.server.hold(CHALLENGE);
  focusManuscriptEnd(workspace.editor(), window);
  type("1");
  await expect.poll(() => workspace.server.isHeld(CHALLENGE)).toBe(true);
  workspace.server.release(CHALLENGE);
  for (let later = 0; manuscriptIsEditable(workspace.editor()) && later < 200; later += 1) {
    type("abcdefghij"[later % 10]!);
    await nextTask();
  }
  const { body } = workspace.shown();
  expect(body.length).toBeGreaterThan("Base1".length);
  const kept = () => [...document.querySelectorAll("[data-local-recovery-text]")].map((item) => item.textContent);
  await expect.poll(kept, WRITES).toEqual([body]);
  workspace.server.reconfirmEdits = false;
  await userEvent.click(document.querySelector("[data-local-recovery-continue]")!);
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable, kept()]).toEqual(["Base", true, [body]]);
  await workspace.typeAtEnd("x");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Basex", "saved"]);
  await workspace.reload();
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable, kept()]).toEqual(["Basex", true, [body]]);
});

it("keeps the first letter after a reload that comes after a refused save", async () => {
  const { workspace } = await stopWhileTyping("the Server refuses the save");
  await expect.poll(asksToStay, WRITES).toBe(false);
  await workspace.reload();
  await expect.poll(() => [workspace.footer(), workspace.shown().editable]).toEqual(["需要处理", true]);
  const { body } = workspace.shown();
  await workspace.typeAtEnd("Z");
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable, asksToStay()]).toEqual([`${body}Z`, false, false]);
  await workspace.reload();
  await expect.poll(() => workspace.shown().body).toBe(`${body}Z`);
});

it("saves the letters of a lost network after a reload", async () => {
  const { workspace } = await stopWhileTyping("the network goes away before the Challenge");
  await expect.poll(asksToStay, WRITES).toBe(false);
  const { body } = workspace.shown();
  workspace.server.refuse.delete(CHALLENGE);
  await workspace.reload();
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), workspace.server.texts[CHAPTER]!.body]).toEqual([body, "saved", body]);
});

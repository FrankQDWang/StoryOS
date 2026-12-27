import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { ACTIVITY, AUTHOR_EDITS, CHAPTER_B, P, asksToStay, authorWaits, openWorkspace, refusedSave, saveTries, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2579: a save with no answer is a wait. The author types on, and the page saves by itself when the Server answers.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
const open = () => openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
const type = async (workspace: Workspace, text: string) => {
  focusManuscriptEnd(workspace.editor(), window);
  await applyTrustedInput({ operation: "insert_text", text });
};
const page = ({ shown, saveState, failure }: Workspace) => [shown().body, shown().editable, saveState(), failure()];
const unavailable = () => jsonResponse({ schema_id: "storyos.problem.v1", code: "challenge_store_unavailable",
  message: "The command challenge store is unavailable." }, 503);
const sessionRead = (workspace: Workspace) =>
  `GET ${P}/editor-sessions/${workspace.workspace().session.editor_session.editor_session_id}`;

/** What fails, and the end of the fault. */
const FAULTS: Record<string, readonly [start: (workspace: Workspace) => void, end: (workspace: Workspace) => void]> = {
  "the save gets HTTP 503": [({ server }) => { server.saveAnswer = unavailable; },
    ({ server }) => { server.saveAnswer = undefined; }],
  "the save gets a page of a proxy": [({ server }) => { server.saveAnswer = () => new Response("<html>", { status: 200 }); },
    ({ server }) => { server.saveAnswer = undefined; }],
  "the save does not reach the Server": [({ server }) => { server.refuse.add(AUTHOR_EDITS); server.outcomes = "not_received"; },
    ({ server }) => { server.refuse.delete(AUTHOR_EDITS); }],
  "the save and the read of its outcome get no answer": [({ server }) => { server.refuse.add(AUTHOR_EDITS); },
    ({ server }) => { server.refuse.delete(AUTHOR_EDITS); }],
  "the Server did the save, and the read after it gets no answer": [(workspace) => { workspace.server.lostEdits = 1;
    workspace.server.refuse.add(sessionRead(workspace)); },
  (workspace) => { workspace.server.refuse.delete(sessionRead(workspace)); }],
};

it.each(Object.keys(FAULTS).flatMap((fault) => ["no load", "a load"].map((load) => [fault, load] as const)))(
  "takes input while %s, and saves it by itself with %s", async (fault, load) => {
    const workspace = await open();
    const { server } = workspace;
    const [start, end] = FAULTS[fault]!;
    start(workspace);
    await type(workspace, "a");
    await expect.poll(() => saveTries(server), { timeout: 5_000 }).toBeGreaterThan(2);
    expect(page(workspace)).toEqual(["Basea", true, "saving", ""]);
    await type(workspace, "b");
    await expect.poll(() => page(workspace)).toEqual(["Baseab", true, "saving", ""]);
    // The letter is in the browser, so a load keeps it.
    await expect.poll(asksToStay).toBe(false);
    const read = sessionRead(workspace);
    if (load === "a load") {
      // A page with no network does not open, so only the save has the fault at the load.
      server.refuse.delete(read);
      await workspace.reload(true);
      await expect.poll(() => workspace.shown().body).toBe("Baseab");
    }
    end(workspace);
    await expect.poll(() => page(workspace), { timeout: 10_000 }).toEqual(["Baseab", true, "saved", ""]);
    expect(server.texts[CHAPTER]!.body).toBe("Baseab");
    // The first save has one key at each try, and the Server does it one time.
    expect(new Set(server.saveKeys).size).toBe(2);
    expect(server.editRequests.map((request) => (request.author_edit_units as unknown[]).length)).toEqual([1, 1]);
  });

it("stops the editor when the Server refuses the first send of a save", async () => {
  const workspace = await open();
  workspace.server.saveAnswer = refusedSave;
  await type(workspace, "a");
  await expect.poll(() => page(workspace)).toEqual(["Basea", false, "needs_attention", "StoryOS command failed with HTTP 422"]);
  expect(workspace.server.saveKeys.length).toBe(1);
});

it("tries again at once when the network comes back", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await type(workspace, "a");
  // After these tries, the next one is two seconds away or more.
  await expect.poll(() => saveTries(server), { timeout: 5_000 }).toBeGreaterThan(4);
  server.refuse.delete(AUTHOR_EDITS);
  window.dispatchEvent(new Event("online"));
  await expect.poll(() => page(workspace), { timeout: 1_000 }).toEqual(["Basea", true, "saved", ""]);
});

it("opens another Chapter while a save waits, and keeps the text", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await type(workspace, "a");
  await expect.poll(() => saveTries(server)).toBeGreaterThan(2);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.shown()).toEqual({ title: "Chapter A", body: "Basea", editable: true,
    alert: "无法切换章节：请先完成当前输入。" });
  await type(workspace, "b");
  await expect.poll(() => page(workspace)).toEqual(["Baseab", true, "saving", ""]);
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => [server.texts[CHAPTER]!.body, ...page(workspace)], { timeout: 10_000 }).toEqual(["Baseab", "Baseab", true, "saved", ""]);
});

const ACTIVITY_LOSSES = {
  "gets no answer": undefined,
  "gets a page of a proxy": "<!doctype html>\n<p>Sign in to this network.</p>",
  "gets a stream that ends in a frame": 'id: 1\nevent: storyos.project-activity\ndata: {"envelope_version":1,"eve',
};
it.each(Object.entries(ACTIVITY_LOSSES))("takes input while the Activity read after a save %s, and reads again by itself", async (_name, answer) => {
  const workspace = await open();
  const { server } = workspace;
  const reads = () => server.requests.filter((request) => request === ACTIVITY).length;
  const before = reads();
  if (answer === undefined) server.refuse.add(ACTIVITY);
  else server.routes.set(ACTIVITY, () => new Response(answer));
  await type(workspace, "a");
  await expect.poll(() => page(workspace)).toEqual(["Basea", true, "saved", ""]);
  await expect.poll(() => reads() - before, { timeout: 5_000 }).toBe(3);
  // The pauses grow as those of a save: the next read comes one second after the third one.
  await new Promise((resolve) => { setTimeout(resolve, 600); });
  expect(reads() - before).toBe(3);
  expect([workspace.shown().editable, workspace.activity()]).toEqual([true, ""]);
  server.refuse.delete(ACTIVITY);
  server.routes.delete(ACTIVITY);
  const answered = () => server.answered.filter((request) => request === ACTIVITY).length;
  const earlier = answered();
  await expect.poll(answered, { timeout: 5_000 }).toBe(earlier + 1);
  await type(workspace, "b");
  await expect.poll(() => page(workspace)).toEqual(["Baseab", true, "saved", ""]);
});

it("stops the editor at a complete Activity frame with a wrong event", async () => {
  const workspace = await open();
  workspace.server.routes.set(ACTIVITY, () => new Response("id: 1\nevent: storyos.project-activity\ndata: {}\n\n"));
  await type(workspace, "a");
  await expect.poll(() => [workspace.shown().editable, workspace.activity()]).toEqual([false, "活动流无法同步"]);
});

it("takes each step of the author back with ⌘Z when one save has the letters of two steps", async () => {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, sessionBases: true, undoEdits: true });
  });
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  for (const letter of "abc") {
    await type(workspace, letter);
    await expect.poll(asksToStay).toBe(false);
    await expect.poll(() => server.saveKeys.length).toBeGreaterThan(0);
    authorWaits();
  }
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => page(workspace), { timeout: 10_000 }).toEqual(["Baseabc", true, "saved", ""]);
  expect(server.editRequests.map((request) => (request.author_edit_units as unknown[]).length)).toEqual([1, 2]);
  for (const body of ["Baseab", "Basea", "Base"]) {
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await expect.poll(() => [...page(workspace), server.texts[CHAPTER]!.body]).toEqual([body, true, "saved", "", body]);
  }
});

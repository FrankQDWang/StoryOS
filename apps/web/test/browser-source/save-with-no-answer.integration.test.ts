import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { ACTIVITY, AUTHOR_EDITS, CHALLENGE, CHAPTER_B, P, asksToStay, authorWaits, openWorkspace, refusedChallenge, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, jsonResponse, requestResult } from "./scenario.ts";

// Issue 2579: a save with no answer is a wait. The author types on, and the page saves by itself when the Server answers.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
const open = () => openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true, keepsOutcomes: true }); });
const type = async (workspace: Workspace, text: string) => {
  focusManuscriptEnd(workspace.editor(), window);
  await applyTrustedInput({ operation: "insert_text", text });
};
const page = ({ shown, saveState, failure }: Workspace) => [shown().body, shown().editable, saveState(), failure()];
const unavailable = () => jsonResponse({ schema_id: "storyos.problem.v1", code: "challenge_store_unavailable",
  message: "The command challenge store is unavailable." }, 503);
/** The rows of the Journal for a repeated send and for a read of an outcome that have no end. */
const withNoEnd = async (workspace: Workspace) => {
  const stores = ["transport_attempts", "outcome_query_attempts"];
  const transaction = workspace.workspace().database.transaction(stores, "readonly");
  const rows = await Promise.all(stores.map((store) => requestResult(transaction.objectStore(store).getAll())));
  return (rows.flat() as { outcome: { kind: string }; attempt_kind?: { kind: string } }[])
    .filter((row) => row.outcome.kind === "in_flight" && row.attempt_kind?.kind !== "initial");
};
const sessionRead = (workspace: Workspace) =>
  `GET ${P}/editor-sessions/${workspace.workspace().session.editor_session.editor_session_id}`;

/** What fails, the end of the fault, and the request that the page then sends again and again. */
const FAULTS: Record<string, readonly [start: (workspace: Workspace) => void, end: (workspace: Workspace) => void, tries: string]> = {
  "the Challenge gets no answer": [({ server }) => { server.refuse.add(CHALLENGE); },
    ({ server }) => { server.refuse.delete(CHALLENGE); }, CHALLENGE],
  "the Challenge gets HTTP 503": [({ server }) => { server.challengeAnswer = unavailable; },
    ({ server }) => { server.challengeAnswer = undefined; }, CHALLENGE],
  "the Challenge gets a page of a proxy": [({ server }) => { server.challengeAnswer = () => new Response("<html>", { status: 200 }); },
    ({ server }) => { server.challengeAnswer = undefined; }, CHALLENGE],
  "the save does not reach the Server": [({ server }) => { server.refuse.add(AUTHOR_EDITS); server.outcomes = "challenge_issued"; },
    ({ server }) => { server.refuse.delete(AUTHOR_EDITS); }, AUTHOR_EDITS],
  "the save and the read of its outcome get no answer": [({ server }) => { server.refuse.add(AUTHOR_EDITS); },
    ({ server }) => { server.refuse.delete(AUTHOR_EDITS); server.outcomes = "challenge_issued"; }, "outcome"],
  "the Server did the save, and the read after it gets no answer": [(workspace) => { workspace.server.lostEdits = 1;
    workspace.server.refuse.add(sessionRead(workspace)); },
  (workspace) => { workspace.server.refuse.delete(sessionRead(workspace)); }, "outcome"],
};
const tries = (server: Server, name: string) => name === CHALLENGE ? server.saveKeys.length
  : server.requests.filter((request) => request === name || name === "outcome" && request.includes("/author-edit-outcomes/")).length;

it.each(Object.keys(FAULTS).flatMap((fault) => ["no load", "a load"].map((load) => [fault, load] as const)))(
  "takes input while %s, and saves it by itself with %s", async (fault, load) => {
    const workspace = await open();
    const { server } = workspace;
    const [start, end, name] = FAULTS[fault]!;
    start(workspace);
    await type(workspace, "a");
    await expect.poll(() => tries(server, name), { timeout: 5_000 }).toBeGreaterThan(2);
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
    expect(await withNoEnd(workspace)).toEqual([]);
    // The first save has one key at each try, and the Server does it one time.
    expect(new Set(server.saveKeys).size).toBe(2);
    expect(server.editRequests.map((request) => (request.author_edit_units as unknown[]).length)).toEqual([1, 1]);
  });

it("stops the editor when the Server refuses the Challenge", async () => {
  const workspace = await open();
  workspace.server.challengeAnswer = refusedChallenge;
  await type(workspace, "a");
  await expect.poll(() => page(workspace)).toEqual(["Basea", false, "needs_attention", "StoryOS command failed with HTTP 422"]);
  expect(workspace.server.saveKeys.length).toBe(1);
});

it("tries again at once when the network comes back", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(CHALLENGE);
  await type(workspace, "a");
  // After the fourth try, the next one is two seconds away.
  await expect.poll(() => server.saveKeys.length, { timeout: 5_000 }).toBe(4);
  server.refuse.delete(CHALLENGE);
  window.dispatchEvent(new Event("online"));
  await expect.poll(() => page(workspace), { timeout: 1_000 }).toEqual(["Basea", true, "saved", ""]);
});

it("opens another Chapter while a save waits, and keeps the text", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(CHALLENGE);
  await type(workspace, "a");
  await expect.poll(() => server.saveKeys.length).toBeGreaterThan(1);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.shown()).toEqual({ title: "Chapter A", body: "Basea", editable: true,
    alert: "无法切换章节：请先完成当前输入。" });
  await type(workspace, "b");
  await expect.poll(() => page(workspace)).toEqual(["Baseab", true, "saving", ""]);
  server.refuse.delete(CHALLENGE);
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
  server.refuse.add(CHALLENGE);
  for (const letter of "abc") {
    await type(workspace, letter);
    await expect.poll(asksToStay).toBe(false);
    await expect.poll(() => server.saveKeys.length).toBeGreaterThan(0);
    authorWaits();
  }
  server.refuse.delete(CHALLENGE);
  await expect.poll(() => page(workspace), { timeout: 10_000 }).toEqual(["Baseabc", true, "saved", ""]);
  expect(server.editRequests.map((request) => (request.author_edit_units as unknown[]).length)).toEqual([1, 2]);
  for (const body of ["Baseab", "Basea", "Base"]) {
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await expect.poll(() => [...page(workspace), server.texts[CHAPTER]!.body]).toEqual([body, true, "saved", "", body]);
  }
});

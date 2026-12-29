import { beforeAll, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { createChapterCopies } from "../../src/chapter-copies.ts";
import { applyImeComposition, applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { focusManuscriptEnd, manuscriptBody } from "../support/manuscript-surface.ts";
import { draftEntries } from "../../src/selection-reference-draft.ts";
import { holdJournalStore } from "./local-edit-journal-append-fixture.ts";
import {
  BLOCK, CHAPTER, OWNER, PROJECT, REVISION, SESSION, createAppliedActivityEvent, createBrowserScenario,
} from "./scenario.ts";
import { renames } from "./undo-decision-page.ts";
import {
  CHAPTER_B, CHAPTER_C, P, READ_B, READ_C, SWITCH, AUTHOR_EDITS, ACTIVITY, SESSION_READ, UNDO,
  openProposals, PROPOSAL, type Primitive, sha256, arrivalServer, journalFaults, useArrivalWorkspace, openWorkspace, refusedSave,
  RUN, RETURN_C, seedRun,
  refusedActivity,
} from "./chapter-arrival-harness.ts";
import { searchManuscriptFor } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { authorCanSend } from "./send-control.ts";

useArrivalWorkspace();
// The real pointer stays where the test file before this one clicked, and on a Chapter it starts a stay timer.
beforeAll(async () => { await userEvent.hover(document.documentElement, { position: { x: 0, y: 0 } }); });

/** Types "!" at the end of the editor, and waits until the network refused its Author Edit. The quiet step of a switch sends it again. */
async function saveRefused(workspace: Workspace) {
  workspace.server.refuse.add(AUTHOR_EDITS);
  workspace.stopIdle();
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.runIdle).toBe(true);
  await expect.poll(() => workspace.server.requests.filter((name) => name === AUTHOR_EDITS).length).toBe(1);
}

/** Each title that the editor part showed, in order. The observer sees each change of the page. */
function watchTitles(root: HTMLElement) {
  const titles: string[] = [];
  const observer = new MutationObserver(() => {
    const title = root.querySelector(".editor-panel h2")?.textContent ?? "";
    if (titles.at(-1) !== title) titles.push(title);
  });
  observer.observe(root, { subtree: true, childList: true, characterData: true });
  return { titles, stop: () => observer.disconnect() };
}

it("reads a Chapter and its open suggestions when the pointer stays on it, with no command", async () => {
  const workspace = await openWorkspace();
  const before = workspace.server.requests.length;

  // The read of the open gave the copy of the Current Chapter.
  expect(workspace.stayTimers(CHAPTER)).toBe(0);
  // A pointer that only moves across the list starts no read.
  workspace.pointer(CHAPTER_B, true);
  workspace.pointer(CHAPTER_B, false);
  expect({ stays: workspace.stay(), cleared: workspace.stays.map((timer) => timer.cleared) })
    .toEqual({ stays: 0, cleared: [true] });

  workspace.pointer(CHAPTER_B, true);
  expect(workspace.stay()).toBe(1);
  workspace.pointer(CHAPTER_B, false);
  // A second stay on a Chapter with a copy starts no read.
  await expect.poll(() => workspace.stayTimers(CHAPTER_B)).toBe(0);
  expect(workspace.server.requests.slice(before)).toEqual([READ_B, openProposals(CHAPTER_B)]);
  // A Chapter has at most one such read in flight.
  workspace.server.hold(READ_C);
  workspace.pointer(CHAPTER_C, true);
  expect(workspace.stay()).toBe(1);
  await expect.poll(() => workspace.server.isHeld(READ_C)).toBe(true);
  workspace.pointer(CHAPTER_C, false);
  workspace.pointer(CHAPTER_C, true);
  expect(workspace.stay()).toBe(1);
  workspace.pointer(CHAPTER_C, false);
  workspace.server.release(READ_C);
  await expect.poll(() => workspace.stayTimers(CHAPTER_C)).toBe(0);
  expect(workspace.server.requests.slice(before)).toEqual([READ_B, openProposals(CHAPTER_B), READ_C,
    openProposals(CHAPTER_C)]);
});

// A copy with text and no list of its open suggestions, as after a failed list, the read-only view of a Chapter, or a
// switch (#1934).
it("reads only the open suggestions at the pointer when a copy has text and no list of them", async () => {
  const workspace = await openWorkspace((server) => { server.refuse.add(openProposals(CHAPTER_B)); });
  workspace.pointer(CHAPTER_B, true);
  expect(workspace.stay()).toBe(1);
  workspace.pointer(CHAPTER_B, false);
  await expect.poll(() => [READ_B, openProposals(CHAPTER_B)].every((name) => workspace.server.answered.includes(name)))
    .toBe(true);
  workspace.server.refuse.delete(openProposals(CHAPTER_B));
  const before = workspace.server.requests.length;

  // A stay while the first read is in flight starts no read, so the first new read starts after the copy has text.
  await expect.poll(() => {
    workspace.pointer(CHAPTER_B, true);
    workspace.stay();
    workspace.pointer(CHAPTER_B, false);
    return workspace.server.requests.length > before;
  }).toBe(true);

  await expect.poll(() => workspace.stayTimers(CHAPTER_B)).toBe(0);
  expect(workspace.server.requests.slice(before)).toEqual([openProposals(CHAPTER_B)]);
});

// A copy with text and no fact "no open suggestion" reads the open suggestions again at each stay (#1934).
it.each([
  { reason: "a Proposal change came after the list of the copy", events: "1" },
  { reason: "the list of the copy has an open suggestion", events: "0" },
])("reads the open suggestions again at the pointer when $reason", async ({ reason, events }) => {
  const workspace = await openWorkspace((server) => {
    server.hold(ACTIVITY);
    if (events === "0") server.lists[CHAPTER_B] = "018f0000-0000-7001-8000-000000000474";
  });
  await workspace.copy(CHAPTER_B);
  if (events === "1") workspace.server.activity = [await runEvent()];
  workspace.server.release(ACTIVITY);
  await expect.poll(() => workspace.root.querySelector("[data-activity-processed-through]")
    ?.getAttribute("data-activity-processed-through")).toBe(events);
  const before = workspace.server.requests.length;
  const answered = workspace.server.answered.length;

  workspace.pointer(CHAPTER_B, true);
  expect({ reason, stays: workspace.stay() }).toEqual({ reason, stays: 1 });
  workspace.pointer(CHAPTER_B, false);

  await expect.poll(() => workspace.server.answered.length - answered).toBe(1);
  expect(workspace.server.requests.slice(before)).toEqual([openProposals(CHAPTER_B)]);
});

it.each([
  { first: READ_B, second: openProposals(CHAPTER_B) },
  { first: openProposals(CHAPTER_B), second: READ_B },
])("writes each result of the pointer read when it answers, when $first answers first", async ({ first, second }) => {
  const workspace = await openWorkspace();
  workspace.server.hold(READ_B);
  workspace.server.hold(openProposals(CHAPTER_B));
  workspace.pointer(CHAPTER_B, true);
  expect(workspace.stay()).toBe(1);
  workspace.pointer(CHAPTER_B, false);
  await expect.poll(() => [first, second].every((name) => workspace.server.isHeld(name))).toBe(true);

  workspace.server.release(first);
  // A copy with text and no list of its open suggestions still reads at a stay (#1934).
  expect(workspace.stayTimers(CHAPTER_B)).toBe(1);
  workspace.server.release(second);
  await expect.poll(() => workspace.stayTimers(CHAPTER_B)).toBe(0);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();

  await expect.poll(() => ({ ...workspace.shown(), fact: workspace.fact() })).toEqual({ title: "Chapter B", body: "Beta",
    editable: true, alert: undefined, fact: "true" });
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  workspace.server.release(READ_B);
  await expect.poll(workspace.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });
});

it.each([
  // From a selection in the contents, the one editable editor element is the editor of the Arriving Chapter.
  { source: "contents", during: { title: "Chapter B", body: "Beta", editable: true, alert: undefined, editors: 1 } },
  { source: "a search result", during: { title: "Chapter A", body: "Base", editable: false, alert: undefined,
    editors: 0 } },
  // A search result has no Arriving Chapter, so its switch reads no open suggestions of a Chapter with no copy (#1934).
  { source: "a search result with no copy", during: { title: "Chapter A", body: "Base", editable: false,
    alert: undefined, editors: 0 } },
])("shows the selection from $source, and sends the requests of a switch of today in the same order", async ({
  source, during }) => {
  const workspace = await openWorkspace();
  if (source !== "a search result with no copy") await workspace.copy(CHAPTER_B);
  if (source !== "contents") {
    await searchManuscriptFor(workspace.root, "Beta");
    await expect.poll(() => workspace.root.querySelector("[data-search-match]")).not.toBeNull();
  }
  const before = workspace.server.requests.length;
  workspace.server.hold(READ_B);

  (source === "contents" ? workspace.button(CHAPTER_B)
    : workspace.root.querySelector<HTMLElement>("[data-search-match]")!).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await expect.poll(() => ({ ...workspace.shown(),
    editors: document.querySelectorAll('[contenteditable="true"]').length })).toEqual(during);
  workspace.server.release(READ_B);

  await expect.poll(workspace.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });
  // The reopen reads the Chapter, the Project, the list, and the Editor Session at the same time. Then the panels of
  // the new editor part read with no order between them: the Activity read starts after a read of the Journal.
  const steps = () => workspace.server.requests.slice(before);
  await expect.poll(() => [...steps().slice(0, 6), ...steps().slice(6).sort()]).toEqual([READ_B, SWITCH,
    READ_B, `GET ${P}`, "GET /api/v1/projects", `GET ${P}/editor-sessions/${SESSION}`,
    ...[openProposals(CHAPTER_B), `GET ${P}/manuscript/tree`, ACTIVITY, `GET ${P}/manuscript/statistics`].sort()]);
});

it("replaces the shown text and the copy when the Chapter read of the switch gives a newer Revision", async () => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  workspace.server.texts[CHAPTER_B] = { revision: "018f0000-0000-7001-8000-000000000807", title: "Chapter B",
    body: "Beta two" };
  workspace.server.refuse.add(SWITCH);
  workspace.server.hold(SWITCH);

  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  const replaced = workspace.shown();
  workspace.server.release(SWITCH);
  await expect.poll(workspace.shown).toEqual({ title: "Chapter A", body: "Base", editable: true,
    alert: "无法打开这一章。" });
  // The next selection shows the newer Revision from the copy before its Chapter read answers.
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  const again = workspace.shown();
  workspace.server.release(READ_B);
  await expect.poll(workspace.shown).toEqual({ title: "Chapter A", body: "Base", editable: true,
    alert: "无法打开这一章。" });

  expect({ replaced, again }).toEqual({
    replaced: { title: "Chapter B", body: "Beta two", editable: true, alert: undefined },
    // The sentence of the earlier end stays until the next end, as today.
    again: { title: "Chapter B", body: "Beta two", editable: true, alert: "无法打开这一章。" },
  });
});

it.each([
  // The quiet step sends the Author Edit again that the network refused.
  { end: "the quiet step refuses", refuse: AUTHOR_EDITS, body: "Base!", alert: "无法切换章节：请先完成当前输入。",
    steps: [AUTHOR_EDITS] },
  // The command of today sends its request again one time after the refusal.
  { end: "the command is refused", refuse: SWITCH, body: "Base", alert: "无法打开这一章。",
    steps: [READ_B, SWITCH, SWITCH] },
  { end: "the Chapter read fails", refuse: READ_B, body: "Base", alert: "无法打开这一章：快照已过期。", steps: [READ_B] },
])("shows the earlier Chapter editable again with the sentence and the requests of today when $end", async ({
  refuse, body, alert, steps }) => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  if (refuse === AUTHOR_EDITS) await saveRefused(workspace);
  else workspace.server.refuse.add(refuse);
  const watch = watchTitles(workspace.root);
  const before = workspace.server.requests.length;

  workspace.button(CHAPTER_B).click();

  await expect.poll(workspace.shown).toEqual({ title: "Chapter A", body, editable: true, alert });
  watch.stop();
  // The display of the earlier Chapter stayed, so it reads its open suggestions no second time.
  expect({ titles: watch.titles, steps: workspace.server.requests.slice(before) }).toEqual({
    titles: ["Chapter B", "Chapter A"], steps });
});

it("keeps the earlier editor during an IME composition, and the quiet step refuses as today", async () => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  const editor = workspace.editor();
  focusManuscriptEnd(editor, window);
  editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  const before = workspace.server.requests.length;

  workspace.button(CHAPTER_B).click();

  await expect.poll(workspace.shown).toEqual({ title: "Chapter A", body: "Base", editable: true,
    alert: "无法切换章节：请先完成当前输入。" });
  const during = { connected: editor.isConnected, steps: workspace.server.requests.slice(before) };
  // The composition ends in the earlier editor, and then a selection switches as today.
  editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  workspace.button(CHAPTER_B).click();
  await expect.poll(workspace.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });
  expect(during).toEqual({ connected: true, steps: [] });
});

it("keeps the earlier editor during an Author Undo, and the switch goes on after the Undo", async () => {
  const workspace = await openWorkspace((server) => { server.undoEdits = true; });
  await renames(workspace);
  // The Server refuses the Undo with a 404.
  Object.assign(workspace.server, { undoEdits: false, undo: true });
  await workspace.copy(CHAPTER_B);
  const editor = workspace.editor();
  workspace.server.refuse.add(READ_B);
  workspace.server.hold(UNDO);
  focusManuscriptEnd(editor, window);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  const selected = workspace.server.requests.length;

  workspace.button(CHAPTER_B).click();

  // Time for a request that must not go out yet.
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  expect(workspace.shown()).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: undefined });
  const connected = editor.isConnected;
  const during = workspace.server.requests.slice(selected);
  workspace.server.release(UNDO);
  // The refusal of the Undo ends it, and then the switch fails too.
  await expect.poll(workspace.shown).toEqual({ title: "Chapter A", body: "Base", editable: true,
    alert: "无法打开这一章：快照已过期。" });
  expect({ connected, during, steps: workspace.server.requests.slice(selected) })
    .toEqual({ connected: true, during: [], steps: [READ_B] });
});

it("sends no message to the assistant during the arrival", async () => {
  const workspace = await openWorkspace((server) => { server.assistance = true; });
  await workspace.copy(CHAPTER_B);
  const message = workspace.root.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, "Help.");
  message.dispatchEvent(new Event("input", { bubbles: true }));
  const send = () => authorCanSend(workspace.root);
  await expect.poll(send).toBe(true);
  workspace.server.hold(READ_B);

  workspace.button(CHAPTER_B).click();

  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  const during = { title: workspace.shown().title, send: send() };
  workspace.server.release(READ_B);
  await expect.poll(() => ({ editable: workspace.shown().editable, send: send() }))
    .toEqual({ editable: true, send: true });
  expect(during).toEqual({ title: "Chapter B", send: false });
});

it.each([
  { activity: "a Run event before the selection", facts: ["false"] },
  { activity: "no event", facts: ["true"] },
  { activity: "a Run event during the arrival", facts: ["true", "true"] },
])("keeps the fact of no open suggestion in a copy only while the tab learned of no Proposal change ($activity)",
  async ({ activity, facts }) => {
    const workspace = await openWorkspace((server) => {
      server.hold(ACTIVITY);
    });
    await workspace.copy(CHAPTER_B);
    if (activity !== "no event") workspace.server.activity = [await runEvent()];
    const processed = () => workspace.root.querySelector("[data-activity-processed-through]")
      ?.getAttribute("data-activity-processed-through");
    const consume = async () => {
      workspace.server.release(ACTIVITY);
      await expect.poll(processed).toBe(activity === "no event" ? "0" : "1");
    };
    if (activity !== "a Run event during the arrival") await consume();
    workspace.server.hold(READ_B);

    workspace.button(CHAPTER_B).click();

    await expect.poll(workspace.fact).toBe(facts[0]);
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    // A Run event ends no input that the author can give already.
    if (activity === "a Run event during the arrival") {
      await consume();
      await expect.poll(workspace.fact).toBe(facts[1]);
    }
    workspace.server.release(READ_B);
    await expect.poll(workspace.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });
  });

/** Stores the Activity record and the cursor that another tab of the Project leaves after it read `event`. */
async function storeAsOtherTab(name: string, event: { stream_sequence: string }) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => { resolve(request.result); };
    request.onerror = () => { reject(request.error ?? new Error("no Journal")); };
  });
  try {
    const transaction = database.transaction("metadata", "readwrite");
    const metadata = transaction.objectStore("metadata");
    metadata.put({ key: `project_activity_ingest:${OWNER}:${PROJECT}`, value: { replay_generation: "1",
      processed_through_stream_sequence: event.stream_sequence, held: [] } });
    metadata.put({ key: `project_activity_stream:${OWNER}:${PROJECT}`, value: {
      snapshot_id: createBrowserScenario().session.base_snapshot.snapshot_id,
      last_event_id: `cursor-${event.stream_sequence}` } });
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => { resolve(); };
      transaction.onabort = () => { reject(transaction.error ?? new Error("abort")); };
    });
  } finally {
    database.close();
  }
}

// Each tab keeps its place in the Activity stream through a Chapter switch, so it reads the events that another tab
// stored first, and a Run event removes the fact of no open suggestion (#2208).
it("gives the copies a Run event that another tab stored first, after a Chapter switch", async () => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  const activityReads = () => workspace.server.requests.filter((name) => name === ACTIVITY).length;
  await expect.poll(() => workspace.root.querySelector("[data-activity-processed-through]")
    ?.getAttribute("data-activity-processed-through")).toBe("0");
  const run = await runEvent();
  workspace.server.activity = [run];
  await storeAsOtherTab(workspace.journal, run);
  const reads = activityReads();

  workspace.button(CHAPTER_C).click();
  await expect.poll(workspace.ready).toEqual({ title: "Chapter C", body: "Gamma", editable: true, alert: undefined });
  await expect.poll(() => activityReads() > reads
    && workspace.server.answered.filter((name) => name === ACTIVITY).length > reads).toBe(true);
  await expect.poll(() => workspace.root.querySelector("[data-activity-last-event-id]")
    ?.getAttribute("data-activity-last-event-id")).toBe("cursor-1");
  const before = workspace.server.requests.length;
  workspace.pointer(CHAPTER_B, true);
  const stays = workspace.stay();
  workspace.pointer(CHAPTER_B, false);

  await expect.poll(() => workspace.server.requests.slice(before)).toEqual([openProposals(CHAPTER_B)]);
  expect(stays).toBe(1);
});

// The tab takes its place before the first Activity read. A switch stops that read, and the next editor part still reads
// from that place (#2208).
it("gives the copies a Run event that another tab stored while a Chapter switch stopped the first read", async () => {
  const workspace = await openWorkspace((server) => { server.hold(ACTIVITY); });
  await workspace.copy(CHAPTER_B);
  await expect.poll(() => workspace.server.isHeld(ACTIVITY)).toBe(true);
  const run = await runEvent();
  workspace.server.activity = [run];
  await storeAsOtherTab(workspace.journal, run);

  workspace.button(CHAPTER_C).click();
  await expect.poll(workspace.ready).toEqual({ title: "Chapter C", body: "Gamma", editable: true, alert: undefined });
  await expect.poll(() => workspace.root.querySelector("[data-activity-last-event-id]")
    ?.getAttribute("data-activity-last-event-id")).toBe("cursor-1");
  workspace.server.release(ACTIVITY);
  await expect.poll(() => workspace.server.answered.filter((name) => name === ACTIVITY).length).toBe(2);
  const before = workspace.server.requests.length;
  workspace.pointer(CHAPTER_B, true);
  const stays = workspace.stay();
  workspace.pointer(CHAPTER_B, false);

  await expect.poll(() => workspace.server.requests.slice(before)).toEqual([openProposals(CHAPTER_B)]);
  expect(stays).toBe(1);
});

it("keeps the fact of no open suggestion from the settled display of the Chapter that the tab leaves", async () => {
  const workspace = await openWorkspace();
  workspace.button(CHAPTER_B).click();
  await expect.poll(workspace.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });
  workspace.server.hold(`GET ${P}/chapters/${CHAPTER}`);

  workspace.button(CHAPTER).click();

  await expect.poll(() => ({ ...workspace.shown(), fact: workspace.fact() })).toEqual({ title: "Chapter A", body: "Base", editable: true,
    alert: undefined, fact: "true" });
  await expect.poll(() => workspace.server.isHeld(`GET ${P}/chapters/${CHAPTER}`)).toBe(true);
  workspace.server.release(`GET ${P}/chapters/${CHAPTER}`);
  await expect.poll(workspace.ready).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: undefined });
});

it("removes the fact of no open suggestion when a list of the same Proposal has a new Proposal Revision", async () => {
  const workspace = await openWorkspace((server) => {
    server.lists[CHAPTER_C] = "018f0000-0000-7001-8000-000000000474";
  });
  await workspace.copy(CHAPTER_C);
  await workspace.copy(CHAPTER_B);
  // Another tab edits the candidate text of the Proposal in Chapter C. The switch reads the list again, because the
  // copy has no fact, and then the display of Chapter C reads it (#1934).
  workspace.server.lists[CHAPTER_C] = "018f0000-0000-7001-8000-000000000475";
  const mark = workspace.server.requests.length;
  workspace.button(CHAPTER_C).click();
  await expect.poll(() => ({ title: workspace.shown().title, listed: workspace.server.requests.slice(mark)
    .filter((name) => name === openProposals(CHAPTER_C)).length })).toEqual({ title: "Chapter C", listed: 2 });
  await expect.poll(() => workspace.root.querySelector("[data-save-state]")?.getAttribute("data-save-state"))
    .toBe("saved");
  // The switch reads the open suggestions of Chapter B again, because its copy has no fact (#1934).
  workspace.server.hold(READ_B);
  workspace.server.hold(openProposals(CHAPTER_B));

  workspace.button(CHAPTER_B).click();

  await expect.poll(() => ({ fact: workspace.fact(), held: [READ_B, openProposals(CHAPTER_B)]
    .every(workspace.server.isHeld) })).toEqual({ fact: "false", held: true });
  workspace.server.release(openProposals(CHAPTER_B));
  workspace.server.release(READ_B);
  await expect.poll(workspace.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });
});

/** An `agent_run_created` event at stream position 1. */
async function runEvent() {
  const payload = { kind: "agent_run_created", project_agent_id: "018f0000-0000-7001-8000-000000000451",
    conversation_id: "018f0000-0000-7001-8000-000000000452",
    memory_settings_revision: "018f0000-0000-7001-8000-000000000453", run_id: "018f0000-0000-7001-8000-000000000454" };
  const base = await createAppliedActivityEvent({ eventId: "018f0000-0000-7001-8000-000000000455",
    commandId: "018f0000-0000-7001-8000-000000000456", receiptId: "018f0000-0000-7001-8000-000000000457",
    correlationId: "018f0000-0000-7001-8000-000000000458", revisionId: REVISION,
    commitId: "018f0000-0000-7001-8000-000000000459", sequence: "1", occurredAt: "2026-08-20T04:00:01.000Z" });
  return { ...base, event_schema: "storyos.event.agent-run-created.v1", event_kind: "agent_run_created",
    aggregate_ref: { kind: "agent_run", id: payload.run_id }, payload,
    payload_digest: { ...base.payload_digest, value_hex_lowercase: await sha256(JSON.stringify(payload)) } };
}

it("removes the fact of no open suggestion from each copy at a Proposal change, also for a read in flight", () => {
  const copies = createChapterCopies({ scope: createBrowserScenario().project.project_scope,
    baseUrl: location.origin, fetchImpl: async () => { throw new Error("no request"); } });
  const listed = (chapterId: string, proposalIds?: string[]) => copies.suggestionRead(chapterId)(proposalIds);
  const text = { title: "Chapter B", revisionId: "018f0000-0000-7001-8000-000000000805", blocks: [] };
  copies.write(CHAPTER_B, text);
  copies.write(CHAPTER_C, { ...text, title: "Chapter C" });
  listed(CHAPTER_B, []);
  listed(CHAPTER_C, []);
  const earlier = copies.suggestionRead(CHAPTER_B);
  const facts = () => [CHAPTER_B, CHAPTER_C].map((id) => copies.get(id)?.noOpenSuggestion);
  const before = facts();

  copies.proposalsChanged();
  earlier([]);
  const after = facts();
  listed(CHAPTER_B, []);
  copies.activity([{ event_id: "018f0000-0000-7001-8000-000000000455", event_kind: "agent_run_created" }]);
  const firstRun = facts();
  listed(CHAPTER_B, []);
  // An event of another kind is no change.
  copies.activity([{ event_id: "018f0000-0000-7001-8000-000000000460", event_kind: "authoritative_author_edit_applied" }]);
  const seen = facts();
  listed(CHAPTER_C, []);
  // A list of one Chapter that is not its last list is a change for each copy. The same list again is no change.
  listed(CHAPTER_C, ["018f0000-0000-7001-8000-000000000461"]);
  const newList = facts();
  listed(CHAPTER_B, []);
  listed(CHAPTER_C, ["018f0000-0000-7001-8000-000000000461"]);
  const sameList = facts();
  listed(CHAPTER_C);

  expect({ before, after, firstRun, seen, newList, sameList, incomplete: facts() }).toEqual({ before: [true, true],
    after: [false, false], firstRun: [false, false], seen: [true, false], newList: [false, false],
    sameList: [true, false], incomplete: [false, false] });
});

const SWITCH_STEPS = [READ_B, SWITCH];
// The reopen reads the Chapter, the Project, the list, and the Editor Session at the same time. Then the panels of the
// new editor part read with no order between them.
const REOPEN_STEPS = [READ_B, `GET ${P}`, "GET /api/v1/projects", SESSION_READ];
const PANEL_READS = [openProposals(CHAPTER_B), `GET ${P}/manuscript/tree`, `GET ${P}/manuscript/statistics`];
// The reopen of a Chapter, and then the panels of its editor part with no order between them.
const reopenSteps = (chapterId: string) => [`GET ${P}/chapters/${chapterId}`, `GET ${P}`, "GET /api/v1/projects",
  SESSION_READ];
const panelReads = (chapterId: string) => [openProposals(chapterId), `GET ${P}/manuscript/tree`,
  `GET ${P}/manuscript/statistics`, ACTIVITY];

const ARRIVING_C = { title: "Chapter C", body: "Gamma", editable: true, alert: undefined, arriving: "true" };

it.each([
  // The quiet step sends the Author Edit again that the network refused, and the test types while it waits.
  { end: "the quiet step refuses", hold: AUTHOR_EDITS, stored: ["Base!", "Beta?"] },
  { end: "the switch is refused", effect: { kind: "refused", reason: "invalid_chapter_join" }, hold: READ_B, stored: ["Base", "Beta?"] },
  { end: "the switch has a conflict", effect: { kind: "conflicted", reason: "wrong_target_head" }, hold: READ_B, stored: ["Base", "Beta?"] },
  { end: "the Chapter read fails", refuse: READ_B, hold: READ_B, stored: ["Base", "Beta?"] },
])("keeps an Arriving Chapter with a letter, and opens it again when $end", async ({ hold, effect, refuse, stored }) => {
  const workspace = await openWorkspace((server) => { server.effect = effect; });
  await workspace.copy(CHAPTER_B);
  if (hold === AUTHOR_EDITS) await saveRefused(workspace);
  if (refuse !== undefined) workspace.server.refuse.add(refuse);
  workspace.server.hold(hold);
  const watch = watchTitles(workspace.root);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(hold)).toBe(true);
  await workspace.typeAtEnd("?");
  const typed = { ...workspace.shown(), save: workspace.saveState() };
  workspace.stopIdle();
  const answered = workspace.server.answered.length;
  workspace.server.release(hold);
  await expect.poll(() => workspace.server.answered.length).toBeGreaterThan(answered);
  // The next try waits for a pause, which a timer of the test ends.
  workspace.server.effect = undefined;
  workspace.server.refuse.clear();
  workspace.server.acceptEdits = true;

  await expect.poll(() => { workspace.runIdle(); return { ...workspace.ready(), save: workspace.saveState() }; })
    .toEqual({ ...READY, body: "Beta?", save: "saved" });
  watch.stop();
  expect({ typed, titles: watch.titles, stored: [CHAPTER, CHAPTER_B].map((id) => workspace.server.texts[id]!.body) }).toEqual({
    typed: { ...READY, body: "Beta?", save: "saving" }, titles: ["Chapter B"], stored });
});

/** A group of requests with no order between them. */
type AnyOrder = { anyOrder: string[] };

/**
 * Each request from `before`: the steps in their order, then the panels of the new editor part with no order, and then
 * each group of `after`, in its order or with no order.
 */
async function expectRequests(server: { requests: string[] }, before: number, steps: string[], panels: string[],
  ...after: (string[] | AnyOrder)[]) {
  const groups = [steps, { anyOrder: panels }, ...after];
  await expect.poll(() => {
    let start = before;
    return groups.flatMap((group) => {
      const names = Array.isArray(group) ? group : group.anyOrder;
      const sent = server.requests.slice(start, start += names.length);
      return Array.isArray(group) ? sent : sent.sort();
    }).concat(server.requests.slice(start));
  }).toEqual(groups.flatMap((group) => Array.isArray(group) ? group : [...group.anyOrder].sort()));
}

// The save of an Author Edit of Chapter B: the command, and then reads with no order. The answer has the moved state of
// the Editor Session, so the editor reads no Editor Session.
const SAVE_B: (string[] | AnyOrder)[] = [[AUTHOR_EDITS],
  { anyOrder: [openProposals(CHAPTER_B), `GET ${P}/manuscript/statistics`, ACTIVITY] }];

/**
 * That save, and a switch to another Chapter directly after it. The first read of the switch has no order with the reads of
 * the save, and the statistics read can start at each step of the switch.
 */
const saveAndSwitch = (chapterId: string, panels: string[]): (string[] | AnyOrder)[] => [[AUTHOR_EDITS],
  { anyOrder: [openProposals(CHAPTER_B), ACTIVITY, `GET ${P}/chapters/${chapterId}`] },
  { anyOrder: [`GET ${P}/manuscript/statistics`, SWITCH, ...reopenSteps(chapterId)] }, { anyOrder: panels }];

// The panels of the new editor part, and the save of the letters that its open starts, with no order between them.
const PANELS_AND_SAVE_B = [openProposals(CHAPTER_B), `GET ${P}/manuscript/tree`, ACTIVITY, AUTHOR_EDITS, openProposals(CHAPTER_B),
  ACTIVITY, `GET ${P}/manuscript/statistics`];

const READY = { title: "Chapter B", body: "Beta", editable: true, alert: undefined };
// The footer while an Arriving Chapter accepts no input (#1934).
const OPENING = "正在打开本章…";

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

/** Puts the caret at `offset` in the text of the first paragraph of the editor, which has the focus. */
function caretAt(editor: HTMLElement, offset: number) {
  editor.focus();
  getSelection()!.collapse(editor.querySelector("p")!.firstChild!, offset);
  document.dispatchEvent(new Event("selectionchange"));
}

it("saves the letters of an Arriving Chapter at its open, and waits for no read of the new editor part", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  caretAt(workspace.editor(), 2);
  await applyTrustedInput({ operation: "insert_text", text: "-" });
  const early = workspace.server.requests.includes(AUTHOR_EDITS);
  workspace.server.hold(openProposals(CHAPTER_B));
  workspace.server.hold(ACTIVITY);
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.server.texts[CHAPTER_B]!.body).toBe("Be-ta?");
  // The editor of the Chapter has the caret of the Arriving Chapter.
  await applyTrustedInput({ operation: "insert_text", text: "+" });
  workspace.server.release(openProposals(CHAPTER_B));
  workspace.server.release(ACTIVITY);
  await expect.poll(workspace.runIdle).toBe(true);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...READY, body: "Be-+ta?", save: "saved" });
  expect({ early, stored: workspace.server.texts[CHAPTER_B]!.body }).toEqual({ early: false, stored: "Be-+ta?" });
});

// ADR 0126: an Arriving Chapter accepts a first-line key, and its open sends the change. Backspace at the start of
// the paragraph makes it flush and joins nothing.
it("saves a first-line change of an Arriving Chapter at its open", async () => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  caretAt(workspace.editor(), 0);
  await userEvent.keyboard("{Backspace}");
  const look = () => workspace.editor().querySelector("p")!.getAttribute("data-first-line");
  await expect.poll(look).toBe("flush");
  const waiting = { ...workspace.ready(), sent: workspace.server.requests.includes(AUTHOR_EDITS) };
  workspace.server.acceptEdits = true;
  workspace.server.release(READ_B);
  // A first-line change is sent at once, with no idle wait.
  await expect.poll(workspace.saveState).toBe("saved");

  const stored = workspace.server.texts[CHAPTER_B]!;
  expect({ waiting, ready: { ...workspace.ready(), look: look() },
    primitives: workspace.server.editRequests.flatMap((request) =>
      (request.author_edit_units as { normalized_primitives: unknown[] }[]).flatMap((unit) => unit.normalized_primitives)),
    stored: [stored.body, stored.blocks?.[0]?.first_line] }).toEqual({
    waiting: { ...READY, arriving: "true", sent: false }, ready: { ...READY, look: "flush" },
    primitives: [{ kind: "set_first_line", manuscript_block_id: BLOCK, first_line: "flush" }],
    stored: ["Beta", "flush"] });
});

it("gives the editor of the open no focus when the author went to the composer", async () => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  const composer = document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
  await userEvent.click(composer);
  workspace.server.acceptEdits = true;
  workspace.server.release(READ_B);
  await expect.poll(workspace.runIdle).toBe(true);
  await expect.poll(workspace.saveState).toBe("saved");

  expect({ ...workspace.ready(), focus: document.activeElement === composer,
    manuscript: workspace.editor().contains(document.activeElement), stored: workspace.server.texts[CHAPTER_B]!.body })
    .toEqual({ ...READY, body: "Beta?", focus: true, manuscript: false, stored: "Beta?" });
});

it.each([
  ["the Chapter read of the switch", READ_B],
  ["the reopen", SWITCH],
])("puts the letters on a newer Revision that %s gives, and the author types on", async (_, held) => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await workspace.copy(CHAPTER_B);
  for (const name of [READ_B, SWITCH]) workspace.server.hold(name);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  if (held === SWITCH) {
    workspace.server.release(READ_B);
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  }
  // Another browser changed the same paragraph. The letters of this page win, as in each other save.
  workspace.server.texts[CHAPTER_B] = { revision: `018f0000-0000-7001-8000-0000000008${held === SWITCH ? "10" : "08"}`, title: "Chapter B",
    body: "Beta three" };
  if (held === READ_B) {
    workspace.server.release(READ_B);
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  }
  await workspace.typeAtEnd("!");
  const typed = workspace.shown();
  workspace.server.release(SWITCH);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...READY, body: "Beta?!", save: "saved" });
  expect({ typed, stored: workspace.server.texts[CHAPTER_B]!.body }).toEqual({ typed: { ...READY, body: "Beta?!" }, stored: "Beta?!" });
});

it("opens the editor of the Chapter only after the end of an IME composition in the Arriving Chapter",
  async () => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    workspace.stopIdle();
    workspace.server.hold(READ_B);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    const arriving = workspace.editor();
    focusManuscriptEnd(arriving, window);
    await applyImeComposition({ text: "zhong", replacementStart: 4, replacementEnd: 4, selectionStart: 5,
      selectionEnd: 5 });
    await expect.poll(() => manuscriptBody(arriving)).toBe("Betazhong");
    const answered = workspace.server.answered.length;

    workspace.server.release(READ_B);
    // The reads of the reopen answered. The editor of the Chapter waits for the end of the composition.
    await expect.poll(() => workspace.server.answered.slice(answered).filter((name) => name === SESSION_READ))
      .toEqual([SESSION_READ]);
    await applyImeComposition({ text: "zhongw", replacementStart: 4, replacementEnd: 9, selectionStart: 6,
      selectionEnd: 6 });
    const waiting = { same: workspace.editor() === arriving, body: manuscriptBody(arriving), save: workspace.saveState(),
      listed: workspace.server.requests.slice(before).includes(openProposals(CHAPTER_B)) };
    workspace.server.acceptEdits = true;
    // The end of the composition saves the input with no idle timer.
    await applyTrustedInput({ operation: "insert_text", text: "中" });
    await expect.poll(workspace.saveState).toBe("saved");
    await applyTrustedInput({ operation: "insert_text", text: "!" });
    await expect.poll(workspace.runIdle).toBe(true);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ ...READY, body: "Beta中!", save: "saved" });
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, ...REOPEN_STEPS], PANELS_AND_SAVE_B,
      ...SAVE_B);
    expect({ waiting, replaced: workspace.editor() !== arriving, stored: workspace.server.texts[CHAPTER_B]!.body })
      .toEqual({ waiting: { same: true, body: "Betazhongw", save: "saving", listed: false }, replaced: true,
        stored: "Beta中!" });
  });

it("runs no Author Undo, adds no Selection Reference, and sends no message to the assistant with letters in an Arriving Chapter",
  async () => {
  const workspace = await openWorkspace((server) => {
    server.undo = true;
    server.assistance = true;
    server.acceptEdits = true;
  });
  await workspace.copy(CHAPTER_B);
  const message = workspace.root.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, "Help.");
  message.dispatchEvent(new Event("input", { bubbles: true }));
  const send = () => authorCanSend(workspace.root);
  await expect.poll(send).toBe(true);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  // The Editor Session has an Author Action to undo. The undo key takes the letter of the page back (#2577).
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  const select = (end = 2) => {
    const text = workspace.editor().querySelector("p")!.firstChild!;
    // Only a selection after a key or a press of the author opens the card.
    workspace.editor().dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    getSelection()!.setBaseAndExtent(text, 0, text, end);
    document.dispatchEvent(new Event("selectionchange"));
  };
  const reference = () => workspace.root.querySelector("[data-add-selection-reference]")?.tagName;
  select();
  await expect.poll(() => getSelection()!.toString()).toBe("Be");
  const waiting = { ...workspace.ready(), send: send(), reference: reference(), undos: workspace.server.requests.includes(UNDO) };
  workspace.server.release(READ_B);
  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...READY, body: "Beta!", save: "saved" });
  // After the open, a new selection of the author gives the control of a Selection Reference.
  select(3);

  await expect.poll(() => ({ send: send(), reference: reference() })).toEqual({ send: true, reference: "BUTTON" });
  expect(waiting).toEqual({ ...READY, body: "Beta!", arriving: "true", send: false, reference: undefined, undos: false });
  });

it("opens no Chapter for a Proposal navigation that started before a selection, and saves the letters", async () => {
  const workspace = await openWorkspace((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); });
  await expect.poll(() => workspace.root.querySelector("[data-proposal-return]")?.tagName).toBe("BUTTON");
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  // The navigation to Chapter C waits for its Chapter read when the author selects Chapter B.
  workspace.server.hold(READ_C);
  const before = workspace.server.requests.length;
  workspace.root.querySelector<HTMLButtonElement>("[data-proposal-return]")!.click();
  await expect.poll(() => workspace.server.isHeld(READ_C)).toBe(true);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.server.acceptEdits = true;
  workspace.server.release(READ_B);
  await expect.poll(workspace.saveState).toBe("saved");

  workspace.server.release(READ_C);
  await expect.poll(() => workspace.server.answered.includes(READ_C)).toBe(true);
  // A save after the read: the navigation sends no request after its read.
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.runIdle).toBe(true);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
    .toEqual({ ...READY, body: "Beta?!", save: "saved" });
  // The first read of the list also reads the Proposal of the Run, and that read fails. The tests are not about it.
  // After a complete list, the editor does not read a Proposal that only a locator names (#2105).
  const proposal = `GET ${P}/proposals/${PROPOSAL}`;
  const save: (string[] | AnyOrder)[] = [[AUTHOR_EDITS],
    { anyOrder: [openProposals(CHAPTER_B), `GET ${P}/manuscript/statistics`, ACTIVITY] }];
  await expectRequests(workspace.server, before, [READ_C, ...SWITCH_STEPS, ...REOPEN_STEPS],
    [...PANELS_AND_SAVE_B, proposal], ...save);
});

it.each([
  { later: "no later choice", title: "Chapter C", body: "Gamma", switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] },
  // The later choice ends the jump, so no read of Chapter C goes out.
  { later: "a later selection of Chapter A", title: "Chapter A", body: "Base", switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER]] },
])("goes on with a Proposal navigation from an Arriving Chapter after its letters are saved, with $later", async ({ title, body, switches }) => {
  const workspace = await openWorkspace((server) => {
    seedRun(server, CHAPTER_C, [RETURN_C]);
    server.acceptEdits = true;
  });
  await expect.poll(() => workspace.root.querySelector("[data-proposal-return]")?.tagName).toBe("BUTTON");
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  const before = workspace.server.requests.length;
  workspace.root.querySelector<HTMLButtonElement>("[data-proposal-return]")!.click();
  if (title === "Chapter A") workspace.button(CHAPTER).click();
  const waiting = { ...workspace.ready(), requests: workspace.server.requests.length - before };
  workspace.server.release(READ_B);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ title, body, editable: true, alert: undefined, save: "saved" });
  expect({ waiting, stored: workspace.server.texts[CHAPTER_B]!.body, switches: workspace.server.switches,
    read: workspace.server.requests.slice(before).includes(READ_C) }).toEqual({
    waiting: { ...READY, body: "Beta?", arriving: "true", requests: 0 }, stored: "Beta?", switches, read: title === "Chapter C" });
});

it.each([
  { during: "a letter", compose: false, key: "!" },
  // The key "中" ends the composition.
  { during: "an open IME composition", compose: true, key: "中" },
])("runs a selection of Chapter C from an Arriving Chapter with $during after its letters are saved", async ({ compose, key }) => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await workspace.copy(CHAPTER_B);
  await workspace.copy(CHAPTER_C);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  if (compose) {
    await applyImeComposition({ text: "zhong", replacementStart: 5, replacementEnd: 5, selectionStart: 5, selectionEnd: 5 });
    await expect.poll(() => manuscriptBody(workspace.editor())).toBe("Beta?zhong");
  }
  workspace.button(CHAPTER_C).click();
  await applyTrustedInput({ operation: "insert_text", text: key });
  const waiting = { ...workspace.ready(), save: workspace.saveState() };
  workspace.server.release(READ_B);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...ARRIVING_C, arriving: undefined, save: "saved" });
  expect({ waiting, stored: [workspace.server.texts[CHAPTER_B]!.body, workspace.server.texts[CHAPTER_C]!.body],
    switches: workspace.server.switches }).toEqual({ waiting: { ...READY, body: `Beta?${key}`, arriving: "true", save: "saving" },
    stored: [`Beta?${key}`, "Gamma"], switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] });
});

it.each([
  { later: "Chapter A", chapter: CHAPTER, shown: { title: "Chapter A", body: "Base", editable: true, alert: undefined },
    switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER]] },
  // A selection of the Arriving Chapter ends the waiting selection.
  { later: "Chapter B", chapter: CHAPTER_B, shown: { ...READY, body: "Beta?" }, switches: [[CHAPTER, CHAPTER_B]] },
])("replaces a waiting selection of Chapter C with a later selection of $later", async ({ chapter, shown, switches }) => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await workspace.copy(CHAPTER_B);
  await workspace.copy(CHAPTER_C);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.button(CHAPTER_C).click();
  workspace.button(chapter).click();
  workspace.server.release(READ_B);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...shown, save: "saved" });
  expect({ stored: workspace.server.texts[CHAPTER_B]!.body, switches: workspace.server.switches }).toEqual({ stored: "Beta?", switches });
});

it("opens an Arriving Chapter with a letter again when another tab changes the Current Chapter before the reopen", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.server.hold(`GET ${P}`);
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);

  workspace.server.moveTo(CHAPTER_C);
  workspace.server.release(`GET ${P}`);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...READY, body: "Beta?", save: "saved" });
  expect({ stored: workspace.server.texts[CHAPTER_B]!.body, switches: workspace.server.switches }).toEqual({ stored: "Beta?",
    switches: [[CHAPTER, CHAPTER_B], [CHAPTER_C, CHAPTER_B]] });
});

// The caret of the Arriving Chapter goes only to the editor of the same Chapter (#1934).
it("gives no focus and no caret of a click in the Arriving Chapter to the editor of another Chapter after the reopen",
  async () => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    workspace.server.hold(READ_B);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    await userEvent.click(workspace.editor().querySelector("p")!);
    const clicked = workspace.editor().contains(document.activeElement);
    workspace.server.hold(`GET ${P}`);
    workspace.server.release(READ_B);
    await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);

    workspace.server.moveTo(CHAPTER_C);
    workspace.server.release(`GET ${P}`);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ title: "Chapter C", body: "Gamma", editable: true, alert: undefined, save: "saved" });
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, ...REOPEN_STEPS, READ_C, SESSION_READ],
      [openProposals(CHAPTER_C), `GET ${P}/manuscript/tree`, `GET ${P}/manuscript/statistics`, ACTIVITY]);
    expect({ clicked, focus: workspace.editor().contains(document.activeElement) }).toEqual({ clicked: true,
      focus: false });
  });

it("accepts no input in an Arriving Chapter whose copy does not have the fact of no open suggestion", async () => {
  const workspace = await openWorkspace((server) => {
    server.lists[CHAPTER_B] = "018f0000-0000-7001-8000-000000000474";
  });
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(READ_B);
  const before = workspace.server.requests.length;

  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  // A cut event in a selection of the read-only text changes nothing.
  getSelection()!.selectAllChildren(workspace.editor());
  await expect.poll(() => getSelection()!.toString()).toBe("Beta");
  workspace.editor().dispatchEvent(new ClipboardEvent("cut", { bubbles: true, cancelable: true,
    clipboardData: new DataTransfer() }));
  const typed = { ...workspace.shown(), fact: workspace.fact(), save: workspace.saveState(), footer: workspace.footer() };
  workspace.server.release(READ_B);

  await expect.poll(() => ({ ...workspace.ready(), footer: workspace.footer(),
    save: workspace.saveState() })).toEqual({ ...READY, footer: "", save: "saved" });
  // The copy has no fact, so the switch reads the open suggestions again with its Chapter read (#1934).
  await expectRequests(workspace.server, before, [openProposals(CHAPTER_B), ...SWITCH_STEPS, ...REOPEN_STEPS],
    [...PANEL_READS, ACTIVITY, `GET ${P}/proposals/${PROPOSAL}`]);
  expect(typed).toEqual({ ...READY, editable: false, fact: "false", save: "saved", footer: OPENING });
});

// The switch of the ticket after ADR 0107 (#1934): the copy of Chapter B has text from a pointer read and no fact, and
// the author types before the Chapter read of the switch answers.
it("accepts a key before the Chapter read of the switch answers in a Chapter whose copy has text and no fact",
  async () => {
    const workspace = await openWorkspace((server) => { server.refuse.add(openProposals(CHAPTER_B)); });
    await workspace.copy(CHAPTER_B);
    workspace.server.refuse.delete(openProposals(CHAPTER_B));
    workspace.stopIdle();
    workspace.server.hold(READ_B);
    const before = workspace.server.requests.length;

    workspace.button(CHAPTER_B).click();
    await expect.poll(() => ({ held: workspace.server.isHeld(READ_B), fact: workspace.fact() }))
      .toEqual({ held: true, fact: "true" });
    await workspace.typeAtEnd("?");
    const typed = { ...workspace.shown(), fact: workspace.fact() };
    workspace.server.acceptEdits = true;
    workspace.server.release(READ_B);
    await expect.poll(workspace.runIdle).toBe(true);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ ...READY, body: "Beta?", save: "saved" });
    await expectRequests(workspace.server, before, [openProposals(CHAPTER_B), ...SWITCH_STEPS, ...REOPEN_STEPS],
      PANELS_AND_SAVE_B);
    expect({ typed, stored: workspace.server.texts[CHAPTER_B]!.body, edits: workspace.server.editRequests.length })
      .toEqual({ typed: { ...READY, body: "Beta?", fact: "true" }, stored: "Beta?", edits: 1 });
  });

// The case of the instance (#1934). The display of a Chapter that the tab shows read-only records the fact "no open
// suggestion", so the Arriving Chapter accepts input at once and the switch reads no list.
it("accepts input at once in a Chapter that the tab showed read-only, before the Chapter read of the switch answers",
  async () => {
    // The Journal does not open, so the tab opens in read-only local recovery.
    journalFaults.opens = 1;
    const workspace = await openWorkspace((server) => { server.deleteChapter = true; }, { editable: false });
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => ({ title: workspace.shown().title,
      listed: workspace.server.answered.includes(openProposals(CHAPTER_B)) })).toEqual({ title: "Chapter B",
      listed: true });
    // A removal of Chapter C opens the Project again, now with a ready editor of Chapter A.
    await beginTreeAction(workspace.root, `li[data-chapter-id="${CHAPTER_C}"]`, "[data-delete-chapter]");
    workspace.root.querySelector<HTMLButtonElement>(`[data-delete-chapter="${CHAPTER_C}"]`)!.click();
    await expect.poll(() => workspace.root.querySelector(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)?.tagName)
      .toBe("BUTTON");
    const answered = workspace.server.answered.length;
    workspace.root.querySelector<HTMLButtonElement>(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)!.click();
    await expect.poll(() => ({ ...workspace.shown(), read: panelReads(CHAPTER)
      .every((name) => workspace.server.answered.slice(answered).includes(name)) })).toEqual({ title: "Chapter A",
      body: "Base", editable: true, alert: undefined, read: true });
    workspace.stopIdle();
    workspace.server.hold(READ_B);
    const before = workspace.server.requests.length;

    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    await workspace.typeAtEnd("?");
    const typed = { ...workspace.shown(), fact: workspace.fact() };
    workspace.server.acceptEdits = true;
    workspace.server.release(READ_B);
    await expect.poll(workspace.runIdle).toBe(true);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ ...READY, body: "Beta?", save: "saved" });
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, ...REOPEN_STEPS], PANELS_AND_SAVE_B);
    expect({ typed, stored: workspace.server.texts[CHAPTER_B]!.body, edits: workspace.server.editRequests.length })
      .toEqual({ typed: { ...READY, body: "Beta?", fact: "true" }, stored: "Beta?", edits: 1 });
  });

// ADR 0105: the tab reads the open suggestions of a Chapter with no copy together with the Chapter read of
// the switch, not after it (#1934).
it.each([
  ["the Chapter read", READ_B, openProposals(CHAPTER_B)],
  ["the read of the open suggestions", openProposals(CHAPTER_B), READ_B],
])("accepts input in an Arriving Chapter with no copy when both reads answered, %s first", async (_, first, second) => {
  const workspace = await openWorkspace();
  workspace.stopIdle();
  for (const name of [READ_B, openProposals(CHAPTER_B), SWITCH]) workspace.server.hold(name);
  const before = workspace.server.requests.length;

  workspace.button(CHAPTER_B).click();
  await expect.poll(() => [READ_B, openProposals(CHAPTER_B)].every(workspace.server.isHeld)).toBe(true);
  const answered = workspace.server.answered.length;
  workspace.server.release(first);
  await expect.poll(() => workspace.server.answered.slice(answered)).toEqual([first]);
  const afterFirst = workspace.shown().editable;
  workspace.server.release(second);
  await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.server.acceptEdits = true;
  workspace.server.release(SWITCH);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
    .toEqual({ ...READY, body: "Beta?", save: "saved" });
  await expectRequests(workspace.server, before, [], [READ_B, openProposals(CHAPTER_B)],
    [SWITCH, ...REOPEN_STEPS], { anyOrder: PANELS_AND_SAVE_B });
  expect({ afterFirst, stored: workspace.server.texts[CHAPTER_B]!.body }).toEqual({ afterFirst: false,
    stored: "Beta?" });
});

it("keeps the focus and the caret of a click in an Arriving Chapter that accepts no input, until it accepts input",
  async () => {
    const workspace = await openWorkspace((server) => {
      server.lists[CHAPTER_B] = "018f0000-0000-7001-8000-000000000474";
    });
    await workspace.copy(CHAPTER_B);
    workspace.stopIdle();
    workspace.server.hold(READ_B);
    workspace.server.hold(openProposals(CHAPTER_B));
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => [READ_B, openProposals(CHAPTER_B)].every(workspace.server.isHeld)).toBe(true);

    await userEvent.click(workspace.editor().querySelector("p")!);
    const clicked = { footer: workspace.footer(), editable: workspace.shown().editable,
      focus: workspace.editor().contains(document.activeElement), offset: getSelection()!.anchorOffset };
    // Another tab decided the Proposal, so the list of the switch has none.
    delete workspace.server.lists[CHAPTER_B];
    workspace.server.release(openProposals(CHAPTER_B));
    await expect.poll(() => workspace.shown().editable).toBe(true);
    await applyTrustedInput({ operation: "insert_text", text: "?" });
    workspace.server.acceptEdits = true;
    workspace.server.release(READ_B);
    await expect.poll(workspace.runIdle).toBe(true);

    const body = `${"Beta".slice(0, clicked.offset)}?${"Beta".slice(clicked.offset)}`;
    await expect.poll(() => ({ ...workspace.ready(), footer: workspace.footer(), save: workspace.saveState() }))
      .toEqual({ ...READY, body, footer: "", save: "saved" });
    await expectRequests(workspace.server, before, [openProposals(CHAPTER_B), ...SWITCH_STEPS, ...REOPEN_STEPS],
      PANELS_AND_SAVE_B);
    expect({ ...clicked, stored: workspace.server.texts[CHAPTER_B]!.body }).toEqual({ footer: OPENING, editable: false,
      focus: true, offset: clicked.offset, stored: body });
  });

// With no letter, the switch ends with the editor of the Chapter. That editor takes the focus and the caret of
// a click in the read-only Arriving Chapter (#1934).
it("keeps the focus and the caret of a click in an Arriving Chapter with no letter in the editor of the reopen",
  async () => {
    const workspace = await openWorkspace((server) => {
      server.lists[CHAPTER_B] = "018f0000-0000-7001-8000-000000000474";
    });
    await workspace.copy(CHAPTER_B);
    workspace.stopIdle();
    workspace.server.hold(READ_B);
    workspace.server.hold(openProposals(CHAPTER_B));
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => [READ_B, openProposals(CHAPTER_B)].every(workspace.server.isHeld)).toBe(true);
    await userEvent.click(workspace.editor().querySelector("p")!);
    const offset = getSelection()!.anchorOffset;
    const earlier = workspace.editor();

    // Another tab decided the Proposal. The author types nothing, so the switch ends with the editor of Chapter B.
    delete workspace.server.lists[CHAPTER_B];
    workspace.server.release(openProposals(CHAPTER_B));
    workspace.server.release(READ_B);
    await expect.poll(() => ({ ...workspace.ready(), newEditor: !earlier.isConnected, save: workspace.saveState() }))
      .toEqual({ ...READY, newEditor: true, save: "saved" });
    const reopened = { focus: workspace.editor().contains(document.activeElement), caret: getSelection()!.anchorOffset };
    await applyTrustedInput({ operation: "insert_text", text: "?" });
    workspace.server.acceptEdits = true;
    await expect.poll(workspace.runIdle).toBe(true);

    const body = `${"Beta".slice(0, offset)}?${"Beta".slice(offset)}`;
    await expect.poll(workspace.ready).toEqual({ ...READY, body });
    await expectRequests(workspace.server, before, [openProposals(CHAPTER_B), ...SWITCH_STEPS, ...REOPEN_STEPS],
      [...PANEL_READS, ACTIVITY], ...SAVE_B);
    expect({ reopened, stored: workspace.server.texts[CHAPTER_B]!.body }).toEqual({ reopened: { focus: true,
      caret: offset }, stored: body });
  });

/** Resolves after each transaction of the Local Edit Journal that started before the call ended. */
async function journalTransactionsEnded(name: string): Promise<void> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => { resolve(request.result); };
    request.onerror = () => { reject(request.error ?? new Error("The Journal did not open")); };
  });
  try {
    const transaction = database.transaction([...database.objectStoreNames], "readwrite");
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => { resolve(); };
      transaction.onerror = () => { reject(transaction.error ?? new Error("The Journal transaction failed")); };
    });
  } finally {
    database.close();
  }
}

/** The text that the tab sent in each Author Edit to the fake: the `[from, to, text]` of each primitive, in order. */
const sentPrimitives = (server: ReturnType<typeof arrivalServer>["server"]) => server.editRequests
  .flatMap((request) => (request.author_edit_units as { normalized_primitives: Primitive[] }[]))
  .flatMap((unit) => unit.normalized_primitives.map((primitive) => [primitive.from, primitive.to, primitive.text]));

/** Saves the key `?` at the end of `Beta`, and gives the screen and the Author Edit primitives that the tab sent. */
async function savedKey(workspace: Awaited<ReturnType<typeof openWorkspace>>) {
  workspace.server.acceptEdits = true;
  await expect.poll(() => {
    workspace.runIdle();
    return { ...workspace.ready(), save: workspace.saveState(),
      sent: sentPrimitives(workspace.server) };
  }).toEqual({ ...READY, body: "Beta?", save: "saved", sent: [[4, 4, "?"]] });
}

// #1960: the switch finds no letter and changes the editor. A key that the author types in the Arriving Chapter
// in the same task, before or after the switch decided, goes into the Author Edit. An IME composition with no text
// holds the decision until its end (ADR 0105), so the key comes in a known order.
for (const order of ["before", "after"] as const) {
  it(`saves a key typed in an Arriving Chapter with no letter ${order} the switch decided its end`, async () => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    workspace.stopIdle();
    const answered = workspace.server.answered.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(workspace.ready).toEqual({ ...READY, arriving: "true" });
    const arriving = workspace.editor();
    focusManuscriptEnd(arriving, window);
    arriving.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    // The reopen opened the Editor Session of Chapter B and read its Journal. The switch waits for the composition.
    await expect.poll(() => workspace.server.answered.slice(answered).includes(SESSION_READ)).toBe(true);
    await journalTransactionsEnded(workspace.journal);

    arriving.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    if (order === "after") {
      // The decision runs in the microtasks after the end of the composition.
      await expect.poll(() => arriving.isConnected).toBe(false);
    }
    const target = { arriving: arriving.isConnected, focused: workspace.editor().contains(document.activeElement) };
    document.execCommand("insertText", false, "?");

    await savedKey(workspace);
    // Before the decision, the Arriving Chapter gets the key, and its open sends it. After it, the editor of the Chapter
    // replaced the Arriving Chapter at once and has the focus.
    expect(target).toEqual({ arriving: order === "before", focused: true });
  });
}

// #1960: a key before the Chapter read of the reopen answers goes into the text of the Arriving Chapter.
it("saves a key typed in an Arriving Chapter while the Chapter read of the reopen waits", async () => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.hold(SWITCH);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  // The Chapter read of the switch answered, so the next read of Chapter B is the read of the reopen.
  workspace.server.hold(READ_B);
  workspace.server.release(SWITCH);
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  const typed = workspace.ready();
  workspace.server.release(READ_B);

  await savedKey(workspace);
  expect(typed).toEqual({ ...READY, body: "Beta?", arriving: "true" });
});

// ADR 0105: with no letter, a newer Revision of the Chapter read of the switch replaces the shown
// text. The editor of the newer text keeps the focus and the caret of the click (#1934).
it("keeps the focus and the caret of a click when a newer Revision replaces the text of an Arriving Chapter", async () => {
  const workspace = await openWorkspace((server) => {
    server.lists[CHAPTER_B] = "018f0000-0000-7001-8000-000000000474";
  });
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  // The tab keeps the flight of a switch command for each target Revision, so this test has a Revision of its own.
  workspace.server.texts[CHAPTER_B] = { revision: "018f0000-0000-7001-8000-000000000811", title: "Chapter B",
    body: "Beta two" };
  workspace.server.hold(READ_B);
  workspace.server.hold(openProposals(CHAPTER_B));
  // The command waits, so that the switch with no letter does not end before the checks.
  workspace.server.hold(SWITCH);
  const before = workspace.server.requests.length;
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => [READ_B, openProposals(CHAPTER_B)].every(workspace.server.isHeld)).toBe(true);
  await userEvent.click(workspace.editor().querySelector("p")!);
  const offset = getSelection()!.anchorOffset;
  const earlier = workspace.editor();

  workspace.server.release(READ_B);
  await expect.poll(() => ({ body: workspace.shown().body, command: workspace.server.isHeld(SWITCH) }))
    .toEqual({ body: "Beta two", command: true });
  const replaced = { editable: workspace.shown().editable, newEditor: !earlier.isConnected,
    focus: workspace.editor().contains(document.activeElement) };
  delete workspace.server.lists[CHAPTER_B];
  workspace.server.release(openProposals(CHAPTER_B));
  await expect.poll(() => workspace.shown().editable).toBe(true);
  // A read-only view does not show its selection, so the caret shows when the editor accepts input.
  const caret = getSelection()!.anchorOffset;
  await applyTrustedInput({ operation: "insert_text", text: "?" });
  workspace.server.acceptEdits = true;
  workspace.server.release(SWITCH);

  const body = `${"Beta two".slice(0, offset)}?${"Beta two".slice(offset)}`;
  await expect.poll(() => ({ ...workspace.ready(), footer: workspace.footer(), save: workspace.saveState() }))
    .toEqual({ ...READY, body, footer: "", save: "saved" });
  await expectRequests(workspace.server, before, [openProposals(CHAPTER_B), ...SWITCH_STEPS, ...REOPEN_STEPS],
    PANELS_AND_SAVE_B);
  expect({ replaced, caret, stored: workspace.server.texts[CHAPTER_B]!.body }).toEqual({ replaced: { editable: false,
    newEditor: true, focus: true }, caret: offset, stored: body });
});

it("marks the Arriving Chapter in the contents, and marks the earlier Chapter again when the switch ends with no editor",
  async () => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    workspace.server.refuse.add(READ_B);
    workspace.server.hold(READ_B);
    const marked = () => [CHAPTER, CHAPTER_B].map((id) => workspace.button(id).getAttribute("aria-current"));
    const before = workspace.server.requests.length;

    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    const during = marked();
    workspace.server.release(READ_B);

    await expect.poll(workspace.shown).toEqual({ title: "Chapter A", body: "Base", editable: true,
      alert: "无法打开这一章：快照已过期。" });
    await expectRequests(workspace.server, before, [READ_B], []);
    expect({ during, after: marked() }).toEqual({ during: ["false", "true"], after: ["true", "false"] });
  });

it("keeps an Arriving Chapter with an open IME composition when the switch fails", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await workspace.copy(CHAPTER_B);
  workspace.server.refuse.add(READ_B);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  const editor = workspace.editor();
  focusManuscriptEnd(editor, window);
  await applyImeComposition({ text: "zhong", replacementStart: 4, replacementEnd: 4, selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => manuscriptBody(editor)).toBe("Betazhong");
  const answered = workspace.server.answered.length;
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.server.answered.slice(answered)).toEqual([READ_B]);
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  const during = { ...workspace.shown(), same: workspace.editor() === editor };
  workspace.server.refuse.delete(READ_B);
  await applyTrustedInput({ operation: "insert_text", text: "中" });

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }), { timeout: 5_000 }).toEqual({ ...READY, body: "Beta中", save: "saved" });
  expect(during).toEqual({ ...READY, body: "Betazhong", same: true });
});

it("opens an Arriving Chapter with a letter again when the reopen after an applied switch fails, and then runs a waiting selection",
  async () => {
    const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
    await workspace.copy(CHAPTER_B);
    await workspace.copy(CHAPTER_C);
    workspace.server.hold(SWITCH);
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    await workspace.typeAtEnd("?");
    workspace.button(CHAPTER_C).click();
    // The reopen reads Chapter B again, and that read fails.
    workspace.server.refuse.add(READ_B);
    const answered = workspace.server.answered.length;
    workspace.server.release(SWITCH);
    await expect.poll(() => workspace.server.answered.slice(answered).includes(READ_B)).toBe(true);
    workspace.server.refuse.delete(READ_B);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }), { timeout: 5_000 })
      .toEqual({ ...ARRIVING_C, arriving: undefined, save: "saved" });
    expect({ stored: workspace.server.texts[CHAPTER_B]!.body, switches: workspace.server.switches }).toEqual({ stored: "Beta?",
      switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] });
  });

/** True when the page asks before the tab unloads, for a reload or a close of the tab. */
function leavePrompt(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
}

it("asks before the tab unloads during an IME composition in an Arriving Chapter, and not after the write of its letters", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(READ_B);
  const opened = leavePrompt();
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  const arriving = leavePrompt();
  focusManuscriptEnd(workspace.editor(), window);
  await applyImeComposition({ text: "zhong", replacementStart: 4, replacementEnd: 4, selectionStart: 5, selectionEnd: 5 });
  const composing = leavePrompt();
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  await expect.poll(leavePrompt).toBe(false);
  const written = { ...workspace.shown(), save: workspace.saveState() };
  workspace.server.release(READ_B);
  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...READY, body: "Beta中", save: "saved" });
  expect({ opened, arriving, composing, written }).toEqual({ opened: false, arriving: false, composing: true,
    written: { ...READY, body: "Beta中", save: "saving" } });
});

// The hold of the store stops the write of the text before its end.
it("asks before the tab unloads while the write of a captured input did not end, and not after it", async () => {
  const workspace = await openWorkspace();
  workspace.stopIdle();
  const opened = leavePrompt();
  const hold = await holdJournalStore(workspace.journal, "metadata");
  let appending: boolean;
  try {
    await workspace.typeAtEnd("?");
    appending = leavePrompt();
  } finally {
    await hold.release();
  }
  await expect.poll(leavePrompt).toBe(false);
  expect({ opened, appending }).toEqual({ opened: false, appending: true });
});

it.each([
  // No command of Chapter B goes out, and the command of Chapter C expects Chapter A.
  { order: "before the command of Chapter B goes out", hold: READ_B, steps: [READ_B, READ_C, SWITCH],
    switches: [[CHAPTER, CHAPTER_C]] },
  // The command of Chapter B completes, and the command of Chapter C expects Chapter B.
  { order: "while the command of Chapter B is in flight", hold: SWITCH,
    steps: [READ_B, SWITCH, READ_C, SWITCH], switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] },
  // The reopen of Chapter B completes, and no editor of Chapter B mounts.
  { order: "while the reopen of Chapter B is in flight", hold: SESSION_READ,
    steps: [READ_B, SWITCH, ...REOPEN_STEPS, READ_C, SWITCH],
    switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] },
  // With no copy of Chapter C, the earlier text shows read-only until the read of the switch writes the copy.
  { order: "before a copy of Chapter C exists", hold: READ_B, noCopy: true,
    steps: [READ_B, openProposals(CHAPTER_C), READ_C, SWITCH],
    switches: [[CHAPTER, CHAPTER_C]], second: { title: "Chapter A", body: "Base", editable: false, alert: undefined },
    titles: ["Chapter B", "Chapter A", "Chapter C"] },
])("shows a second selection with no letter at once, and opens an editor only for it, when it comes $order",
  async ({ hold, noCopy, steps, switches, second = ARRIVING_C, titles: shownTitles = ["Chapter B", "Chapter C"] }) => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    if (noCopy !== true) await workspace.copy(CHAPTER_C);
    workspace.server.hold(hold);
    const before = workspace.server.requests.length;
    const titles = watchTitles(workspace.root);
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(hold)).toBe(true);
    workspace.button(CHAPTER_C).click();
    // The Arriving Chapter C is on the screen while the step of Chapter B waits.
    await expect.poll(workspace.ready).toEqual(second);
    const waited = workspace.server.isHeld(hold);
    workspace.server.release(hold);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ title: "Chapter C",
      body: "Gamma", editable: true, alert: undefined, save: "saved" });
    titles.stop();
    // No editor part of Chapter B reads its panels.
    await expectRequests(workspace.server, before, [...steps, ...reopenSteps(CHAPTER_C)], panelReads(CHAPTER_C));
    expect({ waited, titles: titles.titles, switches: workspace.server.switches }).toEqual({ waited: true,
      titles: shownTitles, switches });
  });

it.each([
  // The command back to Chapter A expects Chapter B, the result of the command in flight. Chapter C gets no step.
  { end: "Chapter A after the command of Chapter B", hold: SWITCH, last: CHAPTER,
    steps: [READ_B, SWITCH, `GET ${P}/chapters/${CHAPTER}`, SWITCH, ...reopenSteps(CHAPTER)],
    panels: panelReads(CHAPTER), switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER]],
    shown: { title: "Chapter A", body: "Base" } },
  // Chapter A is the Current Chapter of the Server, so no command goes out, and the editor of Chapter A stays.
  { end: "Chapter A before a command", hold: READ_B, last: CHAPTER, steps: [READ_B], panels: [], switches: [],
    shown: { title: "Chapter A", body: "Base" } },
  // Chapter B is the result of the command in flight, so the last selection needs no command.
  { end: "Chapter B after its command", hold: SWITCH, last: CHAPTER_B,
    steps: [READ_B, SWITCH, ...reopenSteps(CHAPTER_B)], panels: panelReads(CHAPTER_B),
    switches: [[CHAPTER, CHAPTER_B]], shown: { title: "Chapter B", body: "Beta" } },
])("ends three fast selections with no letter at the last one, with at most two commands, for $end",
  async ({ hold, last, steps, panels, switches, shown }) => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    await workspace.copy(CHAPTER_C);
    workspace.server.hold(hold);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(hold)).toBe(true);
    workspace.button(CHAPTER_C).click();
    await expect.poll(() => workspace.ready().title).toBe("Chapter C");
    workspace.button(last).click();
    await expect.poll(() => workspace.ready().title).toBe(shown.title);
    workspace.server.release(hold);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ ...shown, editable: true, alert: undefined, save: "saved" });
    await expectRequests(workspace.server, before, steps, panels);
    expect(workspace.server.switches).toEqual(switches);
  });

it.each([
  // The editor of Chapter A accepts no input, because the Server moved the Editor Session to Chapter B.
  { end: "fails at the read of Chapter C", steps: [READ_C], prepare: (workspace: Workspace) => {
    workspace.server.refuse.add(READ_C); }, ended: async (workspace: Workspace) => {
    await expect.poll(() => workspace.shown().alert).toBe("无法打开这一章：快照已过期。"); },
    shown: { title: "Chapter A", body: "Base", editable: false, alert: "无法打开这一章：快照已过期。" } },
].flatMap((row) => [
  // A command back to Chapter A expects Chapter B.
  { ...row, last: CHAPTER, name: "Chapter A", after: [`GET ${P}/chapters/${CHAPTER}`, SWITCH, ...reopenSteps(CHAPTER)],
    switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER]], ready: { title: "Chapter A", body: "Base" } },
  // Chapter B is the Current Chapter of the Server, so its editor opens with no command.
  { ...row, last: CHAPTER_B, name: "Chapter B", after: reopenSteps(CHAPTER_B), switches: [[CHAPTER, CHAPTER_B]],
    ready: { title: "Chapter B", body: "Beta" } },
]))("opens the selection of $name with the Current Chapter of the Server, Chapter B, when the switch to Chapter C $end",
  async ({ steps, prepare, ended, shown, last, after, switches, ready }) => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    await workspace.copy(CHAPTER_C);
    workspace.server.hold(SWITCH);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    workspace.button(CHAPTER_C).click();
    await expect.poll(() => workspace.ready().title).toBe("Chapter C");
    prepare(workspace);
    workspace.server.release(SWITCH);
    await ended(workspace);
    await expect.poll(workspace.ready).toEqual(shown);
    workspace.button(last).click();

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...ready,
      editable: true, alert: undefined, save: "saved" });
    await expectRequests(workspace.server, before, [READ_B, SWITCH, ...steps, ...after], panelReads(last));
    expect(workspace.server.switches).toEqual(switches);
  });

it("repeats a command whose response did not arrive with its key after a newer selection, and goes on from its result",
  async () => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    await workspace.copy(CHAPTER_C);
    workspace.server.hold(SWITCH);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    workspace.button(CHAPTER_C).click();
    await expect.poll(() => workspace.ready().title).toBe("Chapter C");
    workspace.server.lostSwitch = 1;
    workspace.server.release(SWITCH);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ title: "Chapter C",
      body: "Gamma", editable: true, alert: undefined, save: "saved" });
    // The repeat of the command of Chapter B gets the response of the Server, so the command of Chapter C expects B.
    await expectRequests(workspace.server, before, [READ_B, SWITCH, SWITCH, READ_C, SWITCH,
      ...reopenSteps(CHAPTER_C)], panelReads(CHAPTER_C));
    expect(workspace.server.switches).toEqual([[CHAPTER, CHAPTER_B], [CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]]);
  });

it("runs a second selection during an IME composition with no text after the switch, which has no letter",
  async () => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  await workspace.copy(CHAPTER_C);
  workspace.server.hold(READ_B);
  const before = workspace.server.requests.length;
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  // The composition starts and has no text yet.
  workspace.editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  workspace.button(CHAPTER_C).click();
  const composing = workspace.ready();
  workspace.editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  workspace.server.release(READ_B);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
    .toEqual({ ...ARRIVING_C, arriving: undefined, save: "saved" });
  await expectRequests(workspace.server, before, [...SWITCH_STEPS, ...REOPEN_STEPS], [...PANEL_READS, ACTIVITY],
    [READ_C, SWITCH, ...reopenSteps(CHAPTER_C)], { anyOrder: panelReads(CHAPTER_C) });
  expect({ composing, switches: workspace.server.switches }).toEqual({ composing: { ...READY, arriving: "true" },
    switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] });
});

it("replaces a waiting selection with a selection after an IME composition with no text ended", async () => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  await workspace.copy(CHAPTER_C);
  workspace.server.hold(READ_B);
  const before = workspace.server.requests.length;
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  workspace.editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  workspace.button(CHAPTER_C).click();
  workspace.editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));

  // With no letter, the selection of Chapter A replaces the Arriving Chapter and the waiting selection.
  workspace.button(CHAPTER).click();
  workspace.server.release(READ_B);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
    .toEqual({ title: "Chapter A", body: "Base", editable: true, alert: undefined, save: "saved" });
  await expectRequests(workspace.server, before, [READ_B], []);
  expect(workspace.server.switches).toEqual([]);
});

it("keeps the editor of Chapter A read-only when the command back to it applied and the switch to Chapter C failed, and reopens it",
  async () => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    await workspace.copy(CHAPTER_C);
    workspace.server.hold(SWITCH);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    workspace.button(CHAPTER).click();
    await expect.poll(() => workspace.ready().title).toBe("Chapter A");
    workspace.server.hold(SWITCH);
    workspace.server.release(SWITCH);
    // The command from Chapter B back to Chapter A is in flight.
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    workspace.button(CHAPTER_C).click();
    await expect.poll(() => workspace.ready().title).toBe("Chapter C");
    workspace.server.refuse.add(READ_C);
    workspace.server.release(SWITCH);
    await expect.poll(() => workspace.shown().alert).toBe("无法打开这一章：快照已过期。");
    const stopped = workspace.ready();
    workspace.button(CHAPTER).click();

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ title: "Chapter A",
      body: "Base", editable: true, alert: undefined, save: "saved" });
    // The Server is at Chapter A with a new base, so the selection opens it with no command.
    await expectRequests(workspace.server, before, [READ_B, SWITCH, `GET ${P}/chapters/${CHAPTER}`,
      SWITCH, READ_C, ...reopenSteps(CHAPTER)], panelReads(CHAPTER));
    expect({ stopped, switches: workspace.server.switches }).toEqual({ stopped: { title: "Chapter A", body: "Base",
      editable: false, alert: "无法打开这一章：快照已过期。" }, switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER]] });
  });

// ICS-06 (#1928): four cases between the tickets of the chain.

// The requests of the open of the workspace, and of the Run of `seedRun`.
const OPEN_REQUESTS = ["GET /api/v1/protocol", `GET ${P}`, "GET /api/v1/projects", `GET ${P}/chapters/${CHAPTER}`,
  `POST ${P}/editor-sessions`, openProposals(CHAPTER), `GET ${P}/assistance`, `GET ${P}/skills`,
  `GET ${P}/manuscript/tree`, ACTIVITY, `GET ${P}/manuscript/statistics`];
const RUN_REQUESTS = [`GET ${P}/agent-runs/${RUN}`, openProposals(CHAPTER), `GET ${P}/proposals/${PROPOSAL}`];
/** The reads of `copy(chapterId)`. */
const copyReads = (chapterId: string) => [`GET ${P}/chapters/${chapterId}`, openProposals(chapterId)];

/** Each request before `before`, with no order: the open of the workspace and the `setup` requests of the test. */
function expectSetup(server: { requests: string[] }, before: number, ...setup: string[]) {
  expect(server.requests.slice(0, before).sort()).toEqual([...OPEN_REQUESTS, ...setup].sort());
}

it("saves the letters of a return to the Current Chapter when the read of the replaced selection answers",
  async () => {
    const workspace = await openWorkspace();
    workspace.stopIdle();
    workspace.server.hold(READ_B);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    workspace.button(CHAPTER).click();
    await expect.poll(workspace.ready).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: undefined,
      arriving: "true" });
    await workspace.typeAtEnd("?", CHAPTER);
    workspace.server.acceptEdits = true;

    workspace.server.release(READ_B);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ title: "Chapter A", body: "Base?", editable: true, alert: undefined, save: "saved" });
    // The next editor part has the letter. No command goes out.
    await expectRequests(workspace.server, before, [openProposals(CHAPTER_B), READ_B], [openProposals(CHAPTER), ACTIVITY,
      AUTHOR_EDITS, openProposals(CHAPTER), `GET ${P}/manuscript/statistics`, ACTIVITY]);
    expect({ stored: workspace.server.texts[CHAPTER]!.body, switches: workspace.server.switches }).toEqual({
      stored: "Base?", switches: [] });
    expectSetup(workspace.server, before);
  });

it("keeps an IME composition with no text open in a return to the Current Chapter until it ends", async () => {
  const workspace = await openWorkspace();
  workspace.server.hold(READ_B);
  const before = workspace.server.requests.length;
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  workspace.button(CHAPTER).click();
  await expect.poll(() => workspace.ready().arriving).toBe("true");
  const arriving = workspace.editor();
  // The composition starts and has no text yet.
  arriving.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

  workspace.server.release(READ_B);
  await expect.poll(() => workspace.server.answered.includes(READ_B)).toBe(true);
  const composing = { same: workspace.editor() === arriving, arriving: workspace.ready().arriving };
  arriving.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
    .toEqual({ title: "Chapter A", body: "Base", editable: true, alert: undefined, save: "saved" });
  await expectRequests(workspace.server, before, [openProposals(CHAPTER_B), READ_B], [openProposals(CHAPTER), ACTIVITY, `GET ${P}/manuscript/statistics`]);
  expect({ composing, switches: workspace.server.switches }).toEqual({ composing: { same: true, arriving: "true" },
    switches: [] });
  expectSetup(workspace.server, before);
});

it.each([
  { end: "the editor of the newest selection", conflicts: [CHAPTER_B],
    shown: { title: "Chapter C", body: "Gamma", editable: true, alert: undefined }, after: reopenSteps(CHAPTER_C),
    panels: panelReads(CHAPTER_C) },
  // The Server refuses the command of the newest selection too, so the switch ends with the sentence of today.
  { end: "the sentence of today when the Server also refuses the command of the newest selection",
    conflicts: [CHAPTER_B, CHAPTER_C],
    shown: { title: "Chapter A", body: "Base", editable: true, alert: "无法打开这一章。" }, after: [], panels: [] },
])("sends the switch to the newest selection from the Current Chapter that the tab knows when the Server refuses the replaced command, and ends at $end",
  async ({ conflicts, shown, after, panels }) => {
    const workspace = await openWorkspace((server) => { for (const id of conflicts) server.conflicts.add(id); });
    await workspace.copy(CHAPTER_B);
    await workspace.copy(CHAPTER_C);
    workspace.server.hold(SWITCH);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    workspace.button(CHAPTER_C).click();
    await expect.poll(() => workspace.ready().title).toBe("Chapter C");

    workspace.server.release(SWITCH);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ ...shown, save: "saved" });
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, READ_C, SWITCH, ...after], panels);
    expect(workspace.server.switches).toEqual([[CHAPTER, CHAPTER_B], [CHAPTER, CHAPTER_C]]);
    expectSetup(workspace.server, before, ...copyReads(CHAPTER_B), ...copyReads(CHAPTER_C));
  });

const READY_C = { title: "Chapter C", body: "Gamma", editable: true, alert: undefined };

it("reopens the Chapter that an applied command of a stale Proposal navigation gives when the author selects that Chapter",
  async () => {
    const workspace = await openWorkspace((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); });
    await expect.poll(() => workspace.root.querySelector("[data-proposal-return]")?.tagName).toBe("BUTTON");
    await workspace.copy(CHAPTER_C);
    // The Server applies the command of the navigation to Chapter C, and its response waits.
    workspace.server.holdAnswer(SWITCH);
    const before = workspace.server.requests.length;
    workspace.root.querySelector<HTMLButtonElement>("[data-proposal-return]")!.click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    const reads = workspace.server.answered.length;
    workspace.button(CHAPTER_C).click();
    await expect.poll(() => workspace.server.answered.slice(reads).includes(READ_C)).toBe(true);
    workspace.server.release(SWITCH);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...READY_C, save: "saved" });
    // The navigation moved the Current Chapter to Chapter C, so the selection needs no command and reopens Chapter C.
    await expectRequests(workspace.server, before, [READ_C, "GET /api/v1/protocol", `GET ${P}`, "GET /api/v1/projects",
      `GET ${P}/chapters/${CHAPTER}`, SESSION_READ, SWITCH, READ_C, ...reopenSteps(CHAPTER_C)],
      [...panelReads(CHAPTER_C), `GET ${P}/proposals/${PROPOSAL}`]);
    expect(workspace.server.switches).toEqual([[CHAPTER, CHAPTER_C]]);
    expectSetup(workspace.server, before, ...RUN_REQUESTS, ...copyReads(CHAPTER_C));
  });

it("sends the command of a selection back to the earlier Chapter from the result of a Proposal navigation command in flight",
  async () => {
    const workspace = await openWorkspace((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); });
    await expect.poll(() => workspace.root.querySelector("[data-proposal-return]")?.tagName).toBe("BUTTON");
    await workspace.copy(CHAPTER_B);
    workspace.server.hold(READ_B);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    // The Server applies the command of the navigation to Chapter C, and its response waits.
    workspace.server.holdAnswer(SWITCH);
    workspace.root.querySelector<HTMLButtonElement>("[data-proposal-return]")!.click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    // The newest selection is the Chapter of the editor, so the switch needs no command before the navigation ends.
    workspace.button(CHAPTER).click();
    workspace.server.release(READ_B);
    await expect.poll(() => workspace.server.answered.filter((name) => name === READ_B).length).toBe(2);
    workspace.server.release(SWITCH);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ title: "Chapter A", body: "Base", editable: true, alert: undefined, save: "saved" });
    // The navigation moved the Current Chapter to Chapter C, so the command of Chapter A expects Chapter C.
    await expectRequests(workspace.server, before, [READ_B, READ_C, "GET /api/v1/protocol", `GET ${P}`,
      "GET /api/v1/projects", `GET ${P}/chapters/${CHAPTER}`, SESSION_READ, SWITCH, `GET ${P}/chapters/${CHAPTER}`,
      SWITCH, ...reopenSteps(CHAPTER)], [...panelReads(CHAPTER), `GET ${P}/proposals/${PROPOSAL}`]);
    expect(workspace.server.switches).toEqual([[CHAPTER, CHAPTER_C], [CHAPTER_C, CHAPTER]]);
    expectSetup(workspace.server, before, ...RUN_REQUESTS, ...copyReads(CHAPTER_B));
  });

it("sends the command of the newest selection from the Current Chapter of the read after an earlier applied command",
  async () => {
    const workspace = await openWorkspace();
    await workspace.copy(CHAPTER_B);
    await workspace.copy(CHAPTER_C);
    workspace.server.holdAnswer(SWITCH);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    workspace.button(CHAPTER_C).click();
    // The command from Chapter B to Chapter C and its repeat do not reach the Server.
    workspace.server.unreachableSwitch = 2;
    workspace.server.hold(SWITCH);
    workspace.server.release(SWITCH);
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    workspace.button(CHAPTER).click();
    workspace.server.release(SWITCH);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ title: "Chapter A", body: "Base", editable: true, alert: undefined, save: "saved" });
    // The read shows Chapter B, so the command of the newest selection, Chapter A, expects Chapter B.
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, READ_C, SWITCH, SWITCH,
      ...learnReads(CHAPTER, CHAPTER_B), `GET ${P}/chapters/${CHAPTER}`, SWITCH, ...reopenSteps(CHAPTER)],
      panelReads(CHAPTER));
    expect(workspace.server.switches).toEqual([[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER]]);
    expectSetup(workspace.server, before, ...copyReads(CHAPTER_B), ...copyReads(CHAPTER_C));
  });

it("sends the command of a selection from the Current Chapter that the applied command of a stale Proposal navigation gives",
  async () => {
    const workspace = await openWorkspace((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); });
    await expect.poll(() => workspace.root.querySelector("[data-proposal-return]")?.tagName).toBe("BUTTON");
    await workspace.copy(CHAPTER_B);
    // The Server applies the command of the navigation to Chapter C, and its response waits.
    workspace.server.holdAnswer(SWITCH);
    const before = workspace.server.requests.length;
    workspace.root.querySelector<HTMLButtonElement>("[data-proposal-return]")!.click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    // The selection makes the navigation stale. Its command waits for the end of the navigation command.
    const reads = workspace.server.answered.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.answered.slice(reads).includes(READ_B)).toBe(true);
    workspace.server.release(SWITCH);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...READY, save: "saved" });
    // The command of Chapter B expects Chapter C, so the Server refuses no command.
    await expectRequests(workspace.server, before, [READ_C, "GET /api/v1/protocol", `GET ${P}`,
      "GET /api/v1/projects", `GET ${P}/chapters/${CHAPTER}`, SESSION_READ, SWITCH, ...SWITCH_STEPS,
      ...REOPEN_STEPS], [...panelReads(CHAPTER_B), `GET ${P}/proposals/${PROPOSAL}`]);
    expect(workspace.server.switches).toEqual([[CHAPTER, CHAPTER_C], [CHAPTER_C, CHAPTER_B]]);
    expectSetup(workspace.server, before, ...RUN_REQUESTS, ...copyReads(CHAPTER_B));
  });

it("saves the letters of an Arriving Chapter also when the Activity read of its editor fails", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.server.routes.set(ACTIVITY, refusedActivity);
  workspace.server.release(READ_B);

  await expect.poll(() => ({ ...workspace.ready(), stored: workspace.server.texts[CHAPTER_B]!.body, save: workspace.saveState(),
    failure: workspace.failure(), message: workspace.activity() })).toEqual({ ...READY, body: "Beta?", editable: false, stored: "Beta?",
    save: "needs_attention", failure: "活动流无法同步", message: "活动流无法同步" });
});

// #1925: a Set Current Chapter command with no answer of the Server has an unknown result (ADR 0105).

it("reads the Project and ends with the ready editor of the selected Chapter when the responses of a command and of its repeat are lost",
  async () => {
    const workspace = await openWorkspace((server) => { server.lostSwitch = 2; });
    await workspace.copy(CHAPTER_B);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ ...READY, save: "saved" });
    // After the two commands come the reads of the reopen, and no third command.
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, SWITCH, ...REOPEN_STEPS], panelReads(CHAPTER_B));
    expect(workspace.server.switches).toEqual([[CHAPTER, CHAPTER_B], [CHAPTER, CHAPTER_B]]);
    expectSetup(workspace.server, before, ...copyReads(CHAPTER_B));
  });

/**
 * The read of the Project after an unknown result, which opens the goal `goal` at once. With another Current Chapter
 * `current` on the Server, the open reads that Chapter and the Editor Session again.
 */
const learnReads = (goal: string, current: string) => [...reopenSteps(goal), `GET ${P}/chapters/${current}`,
  SESSION_READ];
const UNKNOWN_NO_EFFECT_READS = learnReads(CHAPTER_B, CHAPTER);
// After the unknown result of a navigation command, the selection sends no command before the read of the
// Project. The read shows Chapter C, and the command of Chapter B expects Chapter C.
const NAVIGATION_RACE_STEPS = [...learnReads(CHAPTER_B, CHAPTER_C), SWITCH, ...REOPEN_STEPS];
const STOPPED_UNKNOWN = { title: "Chapter A", body: "Base", editable: true, alert: "无法打开这一章。" };

it("shows the earlier Chapter with the sentence of today and an editor that accepts input when the command and its repeat do not reach the Server",
  async () => {
    const workspace = await openWorkspace((server) => { server.unreachableSwitch = 2; });
    await workspace.copy(CHAPTER_B);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ ...STOPPED_UNKNOWN, save: "saved" });
    const stopped = workspace.server.requests.length;
    // The read of the Project showed Chapter A, so a later selection of Chapter B is a new command.
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...READY, save: "saved" });
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, SWITCH, ...UNKNOWN_NO_EFFECT_READS], [],
      [...SWITCH_STEPS, ...REOPEN_STEPS], { anyOrder: panelReads(CHAPTER_B) });
    expect({ stopped: stopped - before, switches: workspace.server.switches }).toEqual({
      stopped: 3 + UNKNOWN_NO_EFFECT_READS.length, switches: [[CHAPTER, CHAPTER_B]] });
    expectSetup(workspace.server, before, ...copyReads(CHAPTER_B));
  });

it.each([
  { command: "applied", later: CHAPTER_C, shown: { title: "Chapter C", body: "Gamma" } },
  // A selection of the Chapter of the editor also reads the Project.
  { command: "applied", later: CHAPTER, shown: { title: "Chapter A", body: "Base" } },
  // The read shows that the command had no effect, and the later selection sends its command from Chapter A.
  { command: "had no effect", later: CHAPTER_C, shown: { title: "Chapter C", body: "Gamma" } },
])("keeps the editor read-only when the command $command and the read after it fails, and a later selection of $shown.title reads the Project before its command",
  async ({ command, later, shown }) => {
    const applied = command === "applied";
    const workspace = await openWorkspace((server) => {
      if (applied) server.lostSwitch = 2;
      else server.unreachableSwitch = 2;
    });
    await workspace.copy(CHAPTER_B);
    await workspace.copy(CHAPTER_C);
    workspace.server.refuse.add(`GET ${P}`);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ ...STOPPED_UNKNOWN, editable: false, save: "saved" });
    // The Editor Session read of the failed read goes out after the Journal opens.
    await expect.poll(() => workspace.server.requests.slice(before).filter((name) => name === SESSION_READ).length)
      .toBe(1);
    const stopped = workspace.server.requests.length;
    workspace.server.refuse.delete(`GET ${P}`);
    workspace.button(later).click();

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }))
      .toEqual({ ...shown, editable: true, alert: undefined, save: "saved" });
    // The command of the later selection expects the Current Chapter that the read of the Project shows.
    const current = applied ? CHAPTER_B : CHAPTER;
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, SWITCH], REOPEN_STEPS,
      learnReads(later, current), [`GET ${P}/chapters/${later}`, SWITCH, ...reopenSteps(later)],
      { anyOrder: panelReads(later) });
    expect({ stopped: stopped - before, switches: workspace.server.switches }).toEqual({ stopped: 7,
      switches: [...applied ? [[CHAPTER, CHAPTER_B], [CHAPTER, CHAPTER_B]] : [], [current, later]] });
    expectSetup(workspace.server, before, ...copyReads(CHAPTER_B), ...copyReads(CHAPTER_C));
  });

it.each([
  { end: "the command applied", prepare: (server: Workspace["server"]) => { server.lostSwitch = 2; } },
  { end: "the command had no effect", prepare: (server: Workspace["server"]) => { server.unreachableSwitch = 2; } },
])("takes letters in an Arriving Chapter after an unknown result, and saves them when $end", async ({ prepare }) => {
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    prepare(server);
  });
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.server.hold(`GET ${P}`);
  workspace.server.release(READ_B);
  // The tab reads the Project to learn the result.
  await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);
  await workspace.typeAtEnd("!");
  const typed = workspace.ready();
  workspace.server.release(`GET ${P}`);

  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }), { timeout: 5_000 }).toEqual({ ...READY, body: "Beta?!", save: "saved" });
  expect({ typed, stored: workspace.server.texts[CHAPTER_B]!.body, edits: workspace.server.editRequests.length })
    .toEqual({ typed: { ...READY, body: "Beta?!", arriving: "true" }, stored: "Beta?!", edits: 1 });
});

it("keeps the editor read-only after an unknown result of the command of a Proposal navigation until a selection reads the Project",
  async () => {
    const workspace = await openWorkspace((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); });
    await expect.poll(() => workspace.root.querySelector("[data-proposal-return]")?.tagName).toBe("BUTTON");
    await workspace.copy(CHAPTER_B);
    const message = workspace.root.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, "Help.");
    message.dispatchEvent(new Event("input", { bubbles: true }));
    const send = () => authorCanSend(workspace.root);
    await expect.poll(send).toBe(true);
    workspace.server.lostSwitch = 2;
    const before = workspace.server.requests.length;
    workspace.root.querySelector<HTMLButtonElement>("[data-proposal-return]")!.click();
    await expect.poll(() => workspace.server.requests.filter((name) => name === SWITCH).length).toBe(2);

    // The editor accepts no input, and no message to the assistant can go out.
    await expect.poll(() => ({ ...workspace.ready(), send: send() })).toEqual({ ...STOPPED_UNKNOWN, editable: false,
      alert: "无法打开写作会话。", send: false });
    const stopped = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState(), send: send() })).toEqual({ ...READY,
      save: "saved", send: true });
    // The read of the Project shows Chapter C, so the command of Chapter B expects Chapter C.
    await expectRequests(workspace.server, before, [READ_C, "GET /api/v1/protocol", `GET ${P}`,
      "GET /api/v1/projects", `GET ${P}/chapters/${CHAPTER}`, SESSION_READ, SWITCH, SWITCH], [],
      learnReads(CHAPTER_B, CHAPTER_C), [...SWITCH_STEPS, ...REOPEN_STEPS],
      { anyOrder: [...panelReads(CHAPTER_B), `GET ${P}/proposals/${PROPOSAL}`] });
    expect({ stopped: stopped - before, switches: workspace.server.switches }).toEqual({ stopped: 8,
      switches: [[CHAPTER, CHAPTER_C], [CHAPTER, CHAPTER_C], [CHAPTER_C, CHAPTER_B]] });
    expectSetup(workspace.server, before, ...RUN_REQUESTS, ...copyReads(CHAPTER_B));
  });

it.each([
  // The Editor Session read of the read fails, so the read gives a read-only editor of Chapter A.
  { end: "a read-only editor of the earlier Chapter", prepare: (server: Workspace["server"]) => {
    server.unreachableSwitch = 2;
  }, refuse: SESSION_READ, after: [...REOPEN_STEPS, `GET ${P}/chapters/${CHAPTER}`, SESSION_READ] },
  // The command applied, and the Project then has no Current Chapter.
  { end: "a Project with no Current Chapter", prepare: (server: Workspace["server"]) => {
    server.lostSwitch = 2;
    server.emptyAfterSwitch = true;
  }, after: [] as string[] },
])("shows $end when the read after an unknown result gives it", async ({ end, prepare, refuse, after }) => {
  const workspace = await openWorkspace(prepare);
  await workspace.copy(CHAPTER_B);
  if (refuse !== undefined) workspace.server.refuse.add(refuse);
  const before = workspace.server.requests.length;
  workspace.button(CHAPTER_B).click();

  if (refuse !== undefined) {
    await expect.poll(() => ({ ...workspace.ready() }))
      .toEqual({ title: "Chapter A", body: "Base", editable: false, alert: undefined });
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, SWITCH, ...after],
      [openProposals(CHAPTER), `GET ${P}/manuscript/tree`, `GET ${P}/manuscript/statistics`]);
  } else {
    // The ready screen of a Project with no Current Chapter.
    await expect.poll(() => ({ editor: workspace.root.querySelector("[data-manuscript-editor]"),
      empty: [...workspace.root.querySelectorAll("p")].some((line) => line.textContent === "还没有章。请在左侧上方的 ＋ 菜单中先创建卷，再创建章。"),
      alert: workspace.root.querySelector('[role="alert"]')?.textContent }))
      .toEqual({ editor: null, empty: true, alert: undefined });
    // The open of a Project with no Current Chapter reads with no order between the reads.
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, SWITCH], [READ_B, `GET ${P}`,
      "GET /api/v1/projects", SESSION_READ, `GET ${P}/manuscript/tree`, `GET ${P}/assistance`, `GET ${P}/skills`]);
  }
  expect({ end, switches: workspace.server.switches }).toEqual({ end,
    switches: refuse !== undefined ? [] : [[CHAPTER, CHAPTER_B], [CHAPTER, CHAPTER_B]] });
  expectSetup(workspace.server, before, ...copyReads(CHAPTER_B));
});

it("shows the read-only editor of the read when the author selects the earlier Chapter during a command with an unknown result",
  async () => {
    const workspace = await openWorkspace((server) => { server.unreachableSwitch = 2; });
    await workspace.copy(CHAPTER_B);
    workspace.server.hold(SWITCH);
    const before = workspace.server.requests.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    workspace.button(CHAPTER).click();
    // The Editor Session read of the read fails, so the read gives a read-only editor of Chapter A.
    workspace.server.refuse.add(SESSION_READ);
    workspace.server.release(SWITCH);

    await expect.poll(() => ({ ...workspace.ready() }))
      .toEqual({ title: "Chapter A", body: "Base", editable: false, alert: undefined });
    await expectRequests(workspace.server, before, [...SWITCH_STEPS, SWITCH, ...reopenSteps(CHAPTER)],
      [openProposals(CHAPTER), `GET ${P}/manuscript/tree`, `GET ${P}/manuscript/statistics`]);
    expect(workspace.server.switches).toEqual([]);
    expectSetup(workspace.server, before, ...copyReads(CHAPTER_B));
  });

it.each([
  { answer: "after the end of the navigation command", during: false },
  // The command of the selection waits for the end of the navigation command.
  { answer: "while the navigation command is in flight", during: true },
])("reads the Project before the command of a selection when a Proposal navigation gets an unknown result and the read of the selected Chapter answers $answer",
  async ({ during }) => {
    const workspace = await openWorkspace((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); });
    await expect.poll(() => workspace.root.querySelector("[data-proposal-return]")?.tagName).toBe("BUTTON");
    await workspace.copy(CHAPTER_B);
    // The Server applies the command of the navigation to Chapter C, and the two responses do not arrive.
    workspace.server.hold(SWITCH);
    workspace.server.lostSwitch = 2;
    const before = workspace.server.requests.length;
    workspace.root.querySelector<HTMLButtonElement>("[data-proposal-return]")!.click();
    await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
    // The selection reads Chapter B while the command of the navigation is in flight.
    workspace.server.hold(READ_B);
    const reads = workspace.server.answered.length;
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    if (during) {
      workspace.server.release(READ_B);
      await expect.poll(() => workspace.server.answered.slice(reads).includes(READ_B)).toBe(true);
    }
    workspace.server.release(SWITCH);
    // During the wait of the selection, its command can go out at once after the repeat of the navigation command.
    await expect.poll(() => workspace.server.requests.filter((name) => name === SWITCH).length >= 2).toBe(true);
    if (!during) workspace.server.release(READ_B);

    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() })).toEqual({ ...READY, save: "saved" });
    // The read of the Project shows Chapter C, so the command of Chapter B expects Chapter C.
    await expectRequests(workspace.server, before, [READ_C, "GET /api/v1/protocol", `GET ${P}`,
      "GET /api/v1/projects", `GET ${P}/chapters/${CHAPTER}`, SESSION_READ, SWITCH, READ_B, SWITCH], [],
      NAVIGATION_RACE_STEPS, { anyOrder: [...panelReads(CHAPTER_B), `GET ${P}/proposals/${PROPOSAL}`] });
    expect(workspace.server.switches).toEqual([[CHAPTER, CHAPTER_C], [CHAPTER, CHAPTER_C], [CHAPTER_C, CHAPTER_B]]);
    expectSetup(workspace.server, before, ...RUN_REQUESTS, ...copyReads(CHAPTER_B));
  });

// A create form opens during a deletion (#2308). Its create goes after the deletion, one tree command at a time (ADR
// 0123).
it("opens a create form during a deletion, shows the new Chapter at once, and sends the create after the deletion", async () => {
  const workspace = await openWorkspace((server) => { server.deleteChapter = true; });
  const remove = `DELETE ${P}/chapters/${CHAPTER_C}`;
  workspace.server.hold(remove);
  await beginTreeAction(workspace.root, `li[data-chapter-id="${CHAPTER_C}"]`, "[data-delete-chapter]");
  workspace.root.querySelector<HTMLButtonElement>(`[data-delete-chapter="${CHAPTER_C}"]`)!.click();
  await expect.poll(() => workspace.root.querySelector(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)?.tagName)
    .toBe("BUTTON");
  workspace.root.querySelector<HTMLButtonElement>(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)!.click();
  await expect.poll(() => workspace.server.isHeld(remove)).toBe(true);
  expect(workspace.root.querySelector(`.tree-panel [data-chapter-id="${CHAPTER_C}"]`)).toBeNull();

  workspace.root.querySelector<HTMLButtonElement>("[data-add-chapter]")!.click();
  await expect.poll(() => workspace.root.querySelector('[data-chapter-placement="append"]')?.tagName).toBe("BUTTON");
  workspace.root.querySelector<HTMLButtonElement>('[data-chapter-placement="append"]')!.click();
  await expect.poll(() => workspace.root.querySelector<HTMLInputElement>("form[data-create-chapter] input") != null)
    .toBe(true);
  const input = workspace.root.querySelector<HTMLInputElement>("form[data-create-chapter] input")!;
  input.value = "Chapter D";
  input.form!.requestSubmit();
  const creates = () => workspace.server.requests.filter((name) => name.startsWith("POST") && name.endsWith("/chapters"));
  const marked = () => workspace.root.querySelector('.tree-panel button[aria-current="true"]')?.getAttribute("data-chapter-id");
  await expect.poll(() => workspace.root.querySelector(".tree-panel li[data-chapter-id]:last-child")?.textContent).toBe("Chapter D");
  const during = { creates: creates().length, marked: marked(), title: workspace.shown().title };
  workspace.server.release(remove);
  await expect.poll(() => creates().length).toBe(1);
  await expect.poll(() => ({ marked: marked(), title: workspace.shown().title }), { timeout: 5_000 })
    .toEqual({ marked: workspace.server.created[0], title: "Chapter D" });
  await expect.poll(() => workspace.saveState()).toBe("saved");
  const removed = workspace.server.requests.indexOf(remove);
  const tree = () => [...workspace.root.querySelectorAll(".tree-panel li[data-chapter-id]")]
    .map((row) => row.getAttribute("data-chapter-id"));
  // The delete moved the tree revision from 3 to 4, and the create goes on 4.
  expect({ during, order: removed >= 0 && removed < workspace.server.requests.indexOf(creates()[0]!),
    revisions: workspace.server.createRevisions, tree: tree(), unexpected: workspace.server.unexpected })
    .toEqual({ during: { creates: 0, marked: workspace.server.created[0], title: "Chapter D" }, order: true, revisions: ["4"],
      tree: [CHAPTER, CHAPTER_B, workspace.server.created[0]], unexpected: [] });
});

// #1992: during a switch, the tab title names the Chapter whose text the editor part shows. The
// journey s2-project-address proves the tab title after a switch.
it("names in the tab title the Chapter that the editor part shows during a switch", async () => {
  const workspace = await openWorkspace();
  await workspace.copy(CHAPTER_B);
  // Chapter C has no copy, so the editor part shows Chapter A until the read of Chapter C.
  workspace.server.hold(READ_C);
  workspace.button(CHAPTER_C).click();
  await expect.poll(() => workspace.server.isHeld(READ_C)).toBe(true);
  const noCopy = { tab: document.title, heading: workspace.shown().title };
  workspace.server.release(READ_C);
  await expect.poll(workspace.ready).toEqual(READY_C);
  // Chapter B has a copy, so the Arriving Chapter shows its text at once.
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  const withCopy = { tab: document.title, heading: workspace.shown().title };
  workspace.server.release(READ_B);
  await expect.poll(workspace.ready).toEqual(READY);
  expect({ noCopy, withCopy }).toEqual({ noCopy: { tab: "Chapter A · Project A", heading: "Chapter A" },
    withCopy: { tab: "Chapter B · Project A", heading: "Chapter B" } });
});

// A send during the automatic save waits for that save (#1994).

/** Types `text` into the message field of the assistant, and gives the field. */
function typeMessage(root: HTMLElement, text: string): HTMLTextAreaElement {
  const message = root.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, text);
  message.dispatchEvent(new Event("input", { bubbles: true }));
  return message;
}

/**
 * Opens the workspace with the assistant, runs `before`, types a message, holds the response of an Author Edit of the
 * editor, and sends the message with Enter.
 */
async function sendDuringSave(prepare: (server: ReturnType<typeof arrivalServer>["server"]) => void,
  before: (workspace: Awaited<ReturnType<typeof openWorkspace>>) => Promise<void> = async () => {}) {
  const workspace = await openWorkspace((server) => {
    server.assistance = true;
    server.acceptRuns = true;
    prepare(server);
  });
  await before(workspace);
  const message = typeMessage(workspace.root, "Help.");
  const send = () => authorCanSend(workspace.root);
  await expect.poll(() => send()).toBe(true);
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await workspace.typeAtEnd("!");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  // The send button stays available during the save, and Enter sends.
  const saving = { save: workspace.saveState(), send: send() };
  message.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => send()).toBe(false);
  return { workspace, message, send, saving };
}

/** The command requests of a send to the assistant: its requests of a new AgentRun. */
const sendSteps = (server: ReturnType<typeof arrivalServer>["server"]) =>
  ({ runs: server.runRequests.length });

/** The number of Author Edit responses that the fake gave before each request of a new AgentRun, and its message. */
const runStarts = (server: ReturnType<typeof arrivalServer>["server"]) => server.runRequests.map((run) => ({
  edits: run.answered.filter((name) => name === AUTHOR_EDITS).length,
  message: (run.body.create_agent_run_input as { author_message: { text: string } }).author_message.text }));

it.each([
  // The later key makes a second save, and the send waits for it too.
  { order: "before the response", later: true, edits: 2, body: "Base!?" },
  // The send starts at the response. The later key comes after it.
  { order: "after the response", later: false, edits: 1, body: "Base!?" },
])("waits for the Author Edit response before it sends the message, with a later key $order",
  async ({ later, edits, body }) => {
    const { workspace, saving } = await sendDuringSave((server) => { server.acceptEdits = true; });
    const waiting = sendSteps(workspace.server);
    if (later) {
      workspace.server.holdAnswer(AUTHOR_EDITS);
      await workspace.typeAtEnd("?");
      workspace.server.release(AUTHOR_EDITS);
      await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
      expect(runStarts(workspace.server)).toEqual([]);
      workspace.server.release(AUTHOR_EDITS);
    } else {
      workspace.server.release(AUTHOR_EDITS);
      await expect.poll(() => runStarts(workspace.server).length).toBe(1);
      await workspace.typeAtEnd("?");
    }
    await expect.poll(() => runStarts(workspace.server).length).toBe(1);
    await expect.poll(workspace.saveState).toBe("saved");
    expect({ saving, waiting, runs: runStarts(workspace.server), body: manuscriptBody(workspace.editor()) }).toEqual({
      saving: { save: "saving", send: true },
      waiting: { runs: 0 },
      runs: [{ edits, message: "Help." }],
      body,
    });
  });

it("ends the wait of a send whose save ends in a problem, and sends only a new send after the recovery", async () => {
  const { workspace, message, send } = await sendDuringSave((server) => { server.saveAnswer = refusedSave; });
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(workspace.saveState).toBe("needs_attention");
  await expect.poll(() => ({ message: message.value, send: send(), footer: workspace.footer() }))
    .toEqual({ message: "Help.", send: false, footer: "需要处理" });
  // At a load the save goes again. The message did not go, and a new send goes.
  Object.assign(workspace.server, { saveAnswer: undefined, acceptEdits: true });
  await workspace.reload();
  await expect.poll(workspace.saveState).toBe("saved");
  expect(runStarts(workspace.server)).toEqual([]);
  typeMessage(workspace.page(), "Help.");
  await expect.poll(() => authorCanSend(workspace.page())).toBe(true);
  workspace.page().querySelector<HTMLElement>('textarea[name="assistant-message"]')!.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => runStarts(workspace.server).map((run) => run.message)).toEqual(["Help."]);
});

it("hides the send button during the automatic save while an arrival also blocks a send", async () => {
  const workspace = await openWorkspace((server) => {
    server.assistance = true;
    server.acceptEdits = true;
  });
  await workspace.copy(CHAPTER_B);
  typeMessage(workspace.root, "Help.");
  const send = () => authorCanSend(workspace.root);
  await expect.poll(() => send()).toBe(true);
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await workspace.typeAtEnd("!");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  const saving = { save: workspace.saveState(), send: send() };
  // The switch to Chapter B waits for the save of Chapter A, so the arrival and the save are in progress together.
  workspace.button(CHAPTER_B).click();
  await expect.poll(workspace.fact).toBe("true");
  const arriving = { save: workspace.saveState(), send: send() };
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState(), send: send() }))
    .toEqual({ ...READY, save: "saved", send: true });
  expect({ saving, arriving, runs: workspace.server.runRequests }).toEqual({
    saving: { save: "saving", send: true }, arriving: { save: "saving", send: false }, runs: [] });
});

it("sends the message of the send, and keeps a later edit of the message in the input", async () => {
  const { workspace, message } = await sendDuringSave((server) => {
    server.acceptEdits = true;
    server.admitRuns = true;
  });
  typeMessage(workspace.root, "Help. More.");
  workspace.server.release(AUTHOR_EDITS);
  // The input is examined after the admission of the Run, when the panel clears a sent message.
  await expect.poll(() => workspace.server.requests.includes(`GET ${P}/agent-runs/${RUN}`)).toBe(true);
  expect({ runs: runStarts(workspace.server), message: message.value })
    .toEqual({ runs: [{ edits: 1, message: "Help." }], message: "Help. More." });
});

it("sends no message of a send whose wait a switch of the Chapter ends, and sends a new send", async () => {
  const { workspace, message, send } = await sendDuringSave((server) => { server.acceptEdits = true; });
  await workspace.copy(CHAPTER_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(workspace.fact).toBe("true");
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState(), send: send() }))
    .toEqual({ ...READY, save: "saved", send: true });
  const switched = { steps: sendSteps(workspace.server), message: message.value };
  message.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => runStarts(workspace.server).length).toBe(1);
  const run = workspace.server.runRequests[0]!.body.create_agent_run_input as { working_target: { chapter_id: string } };
  expect({ switched, target: run.working_target.chapter_id }).toEqual({
    switched: { steps: { runs: 0 }, message: "Help." }, target: CHAPTER_B });
});

// A stop and a steering input with no Selection Reference have no Chapter and no revision, so they do not wait for
// the automatic save.
it("shows the stop square and the arrow of a Run in progress during the automatic save, and the stop sends its request",
  async () => {
  const workspace = await openWorkspace((server) => {
    seedRun(server, CHAPTER, []);
    server.run = { ...server.run!, status: "claimed" };
    server.acceptEdits = true;
  });
  const place = () => [...workspace.root.querySelectorAll(".composer-actions button")]
    .map((button) => button.getAttribute("aria-label"));
  await expect.poll(place).toEqual(["停止"]);
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await workspace.typeAtEnd("!");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  const saving = { save: workspace.saveState(), place: place() };
  typeMessage(workspace.root, "Shorter.");
  const guidance = place();
  typeMessage(workspace.root, "");
  workspace.root.querySelector<HTMLButtonElement>("[data-cancel-agent-run]")!.click();
  await expect.poll(() => workspace.server.run!.status).toBe("cancelled");
  const stopped = workspace.saveState();
  workspace.server.release(AUTHOR_EDITS);

  await expect.poll(workspace.saveState).toBe("saved");
  expect({ saving, guidance, stopped, cancels: workspace.server.requests
    .filter((name) => name.endsWith(`/agent-runs/${workspace.server.run!.run_id}/cancel`)).length }).toEqual({
    saving: { save: "saving", place: ["停止"] }, guidance: ["发送"], stopped: "saving", cancels: 1 });
});

it("sends no message of a send whose wait a new Conversation ends, and sends a new send in it", async () => {
  const { workspace, message, send } = await sendDuringSave((server) => {
    seedRun(server, CHAPTER, []);
    server.acceptEdits = true;
  });
  workspace.root.querySelector<HTMLButtonElement>("[data-assistant-new-conversation]")!.click();
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => ({ save: workspace.saveState(), send: send() }))
    .toEqual({ save: "saved", send: true });
  const ended = { steps: sendSteps(workspace.server), message: message.value };
  message.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => runStarts(workspace.server).length).toBe(1);
  const run = workspace.server.runRequests[0]!.body.create_agent_run_input as { conversation: { kind: string } };
  expect({ ended, conversation: run.conversation.kind }).toEqual({
    ended: { steps: { runs: 0 }, message: "Help." }, conversation: "new" });
});

// ADR 0123: the chip of a reference of the send does not show from the click, and the reference stays in the stored
// draft until the admission.
it("sends the Selection References of a send that waits for the save, and shows no chip of them during the wait",
  async () => {
  const labels = (root: HTMLElement) => [...root.querySelectorAll("[data-selection-reference-label]")].length;
  const { workspace } = await sendDuringSave((server) => { server.acceptEdits = true; }, async (opened) => {
    const text = opened.editor().querySelector("p")!.firstChild!;
    focusManuscriptEnd(opened.editor(), window);
    opened.editor().dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    getSelection()!.setBaseAndExtent(text, 0, text, 2);
    document.dispatchEvent(new Event("selectionchange"));
    await expect.poll(() => opened.root.querySelector("[data-add-selection-reference]")?.tagName).toBe("BUTTON");
    opened.root.querySelector<HTMLButtonElement>("[data-add-selection-reference]")!.click();
    await expect.poll(() => labels(opened.root)).toBe(1);
  });
  const waiting = { chips: labels(workspace.root),
    stored: draftEntries({ owner_user_id: OWNER, project_id: PROJECT }).length };
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => runStarts(workspace.server).length).toBe(1);
  const run = workspace.server.runRequests[0]!.body.create_agent_run_input as
    { working_target: { kind: string; references?: unknown[] } };
  expect({ waiting, kind: run.working_target.kind, references: run.working_target.references?.length })
    .toEqual({ waiting: { chips: 0, stored: 1 }, kind: "selection_references", references: 1 });
});

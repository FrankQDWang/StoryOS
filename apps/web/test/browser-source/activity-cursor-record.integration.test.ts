import { afterEach, expect, it, vi } from "vitest";

import { openEditorWorkspace } from "../../src/editor-session.ts";
import type { ProjectActivityEvent } from "../../src/editor-types.ts";
import { ingestProjectActivityFrames } from "../../src/project-activity-ingest.ts";
import { consumeOwnedProjectActivity, type ProjectActivitySyncResult } from "../../src/project-activity-sync.ts";
import { ACTIVITY, arrivalServer } from "./chapter-arrival-harness.ts";
import {
  OWNER,
  PROJECT,
  closeTrackedDatabases,
  createAppliedActivityEvent,
  deleteJournal,
  requireEditorReady,
  requestResult,
  trackDatabase,
} from "./scenario.ts";

const INGEST_KEY = `project_activity_ingest:${OWNER}:${PROJECT}`;
const openDatabases = new Set<IDBDatabase>();
let server: ReturnType<typeof arrivalServer> | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  closeTrackedDatabases(openDatabases);
  sessionStorage.clear();
  const unexpected = server?.server.unexpected ?? [];
  if (server !== undefined) await deleteJournal(server.scenario.journalName);
  server = undefined;
  expect(unexpected).toEqual([]);
});

const id = (lead: string, index: number) => `018f0000-0000-7001-8${lead}-${String(index).padStart(12, "0")}`;

/** An applied author edit event at a sequence. */
async function editEvent(sequence: number): Promise<ProjectActivityEvent> {
  return createAppliedActivityEvent({ eventId: id("001", sequence), commandId: id("002", sequence),
    receiptId: id("003", sequence), correlationId: id("004", sequence), revisionId: id("005", sequence),
    commitId: id("006", sequence), sequence: String(sequence), occurredAt: "2026-08-20T03:00:00.000Z" });
}

/** A copy of an event at another sequence, with its own event id. The payload digest stays valid. */
function at(event: ProjectActivityEvent, sequence: number, kind?: "agent_run_created"): ProjectActivityEvent {
  return { ...event, event_id: id("001", sequence), application_wire_record_ref: id("001", sequence),
    stream_sequence: String(sequence), project_sequence: String(sequence),
    ...(kind === undefined ? {} : { event_kind: kind, event_schema: "storyos.event.agent-run-created.v1",
      aggregate_ref: { kind: "agent_run", id: id("007", sequence) } }) };
}

const frame = (event: ProjectActivityEvent) => ({ id: `cursor-${event.stream_sequence}`,
  event: "storyos.project-activity", data: event });

/** The shared fake Server of the Chapter arrival tests. Its Activity read gives each event after the cursor. */
async function startServer() {
  server = arrivalServer();
  await deleteJournal(server.scenario.journalName);
  return server;
}

/** Opens one tab of the Project: an Editor Session on the shared Local Edit Journal. */
async function openTab(started: ReturnType<typeof arrivalServer>) {
  const { scenario, fetchImpl } = started;
  const workspace = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: scenario.chapter, profile: scenario.profile, fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  requireEditorReady(workspace);
  trackDatabase(workspace.database, openDatabases);
  return workspace;
}

const placeOf = (result: ProjectActivitySyncResult) => result.kind === "unavailable" ? undefined : result.tab;
const eventsOf = (result: ProjectActivitySyncResult) => result.kind === "unavailable" ? undefined : result.events;

async function storedRecord(database: IDBDatabase): Promise<unknown> {
  const stored = await requestResult(database.transaction("metadata", "readonly").objectStore("metadata")
    .get(INGEST_KEY)) as { value?: unknown } | undefined;
  return stored?.value;
}

async function putRecord(database: IDBDatabase, value: unknown): Promise<void> {
  const transaction = database.transaction("metadata", "readwrite");
  transaction.objectStore("metadata").put({ key: INGEST_KEY, value });
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => { resolve(); };
    transaction.onabort = () => { reject(transaction.error ?? new Error("abort")); };
  });
}

// The answer of tab B is empty and comes after tab A stored a Run event. Tab B stays at its place and gets the Run
// event at its next read.
it("gives a tab the Run event that another tab stored while the answer of the tab was late", async () => {
  const started = await startServer();
  const tabA = await openTab(started);
  const tabB = await openTab(started);
  const options = { baseUrl: location.origin, fetchImpl: started.fetchImpl };
  const startA = await consumeOwnedProjectActivity(tabA, options);
  const startB = await consumeOwnedProjectActivity(tabB, options);
  const run = at(await editEvent(1), 1, "agent_run_created");
  started.server.holdAnswer(ACTIVITY);
  const lateB = consumeOwnedProjectActivity(tabB, { ...options, tab: placeOf(startB) });
  await expect.poll(() => started.server.requests.filter((name) => name === ACTIVITY).length).toBe(3);
  started.server.activity.push(run);

  const readA = await consumeOwnedProjectActivity(tabA, { ...options, tab: placeOf(startA) });
  started.server.release(ACTIVITY);
  const late = await lateB;
  const nextB = await consumeOwnedProjectActivity(tabB, { ...options, tab: placeOf(late) });
  const againB = await consumeOwnedProjectActivity(tabB, { ...options, tab: placeOf(nextB) });

  expect({ a: eventsOf(readA), late: eventsOf(late), next: eventsOf(nextB), again: eventsOf(againB),
    place: placeOf(againB)?.position }).toEqual({ a: [run], late: [], next: [run], again: [], place: "1" });
});

// The first read of tab B starts at the stored place before its request. Tab A stores the Run event of the answer
// first, and tab B still gets it.
it("gives a first read the events after the stored place before its request", async () => {
  const started = await startServer();
  const tabA = await openTab(started);
  const tabB = await openTab(started);
  const options = { baseUrl: location.origin, fetchImpl: started.fetchImpl };
  const startA = await consumeOwnedProjectActivity(tabA, options);
  const run = at(await editEvent(1), 1, "agent_run_created");
  started.server.activity.push(run);
  started.server.holdAnswer(ACTIVITY);
  const firstB = consumeOwnedProjectActivity(tabB, options);
  await expect.poll(() => started.server.answered.length < started.server.requests.length).toBe(true);

  const readA = await consumeOwnedProjectActivity(tabA, { ...options, tab: placeOf(startA) });
  started.server.release(ACTIVITY);
  const first = await firstB;

  expect({ a: eventsOf(readA), b: eventsOf(first), place: placeOf(first)?.position })
    .toEqual({ a: [run], b: [run], place: "1" });
});

// An answer with a missing sequence gives the tab only the events before the gap, and its cursor stays before the held
// frame, so that a later read gives the held event again.
it("keeps the place of a tab before a held event until the missing event comes", async () => {
  const started = await startServer();
  const workspace = await openTab(started);
  const options = { baseUrl: location.origin, fetchImpl: started.fetchImpl };
  const first = await editEvent(1);
  const third = at(first, 3);
  started.server.activity.push(first, third);
  const gap = await consumeOwnedProjectActivity(workspace, options);
  started.server.activity.splice(1, 0, at(first, 2));

  const filled = await consumeOwnedProjectActivity(workspace, { ...options, tab: placeOf(gap) });

  expect({ gap: [eventsOf(gap), placeOf(gap)], filled: [eventsOf(filled), placeOf(filled)] }).toEqual({
    gap: [[first], { cursor: { snapshot_id: started.scenario.session.base_snapshot.snapshot_id,
      last_event_id: "cursor-1" }, position: "1" }],
    filled: [[at(first, 2), third], { cursor: { snapshot_id: started.scenario.session.base_snapshot.snapshot_id,
      last_event_id: "cursor-3" }, position: "3" }],
  });
});

it("writes nothing at a read with no new frame", async () => {
  const started = await startServer();
  const workspace = await openTab(started);
  started.server.activity.push(await editEvent(1));
  const options = { baseUrl: location.origin, fetchImpl: started.fetchImpl };
  const first = await consumeOwnedProjectActivity(workspace, options);
  const put = vi.spyOn(IDBObjectStore.prototype, "put");

  const idle = await consumeOwnedProjectActivity(workspace, { ...options, tab: placeOf(first) });

  expect({ first: eventsOf(first)?.length, kind: idle.kind, puts: put.mock.calls.length })
    .toEqual({ first: 1, kind: "idle", puts: 0 });
});

it("reduces a stored record of the earlier form to the position and the held events one time", async () => {
  const started = await startServer();
  const workspace = await openTab(started);
  const event = await editEvent(1);
  const held = at(event, 4);
  await putRecord(workspace.database, { replay_generation: "1", processed_through_stream_sequence: "2",
    events: [event, at(event, 2)], held: [held] });
  const put = vi.spyOn(IDBObjectStore.prototype, "put");

  await consumeOwnedProjectActivity(workspace, { baseUrl: location.origin, fetchImpl: started.fetchImpl });
  const reduced = await storedRecord(workspace.database);
  const firstPuts = put.mock.calls.length;
  await consumeOwnedProjectActivity(workspace, { baseUrl: location.origin, fetchImpl: started.fetchImpl });

  expect({ reduced, firstPuts, laterPuts: put.mock.calls.length - firstPuts }).toEqual({
    reduced: { replay_generation: "1", processed_through_stream_sequence: "2", held: [held] },
    firstPuts: 1, laterPuts: 0,
  });
});

it("keeps a record of 10,000 applied events at the size of a record of 10", async () => {
  const started = await startServer();
  const workspace = await openTab(started);
  const event = await editEvent(1);
  const frames = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) =>
    frame(at(event, from + index)));
  const size = async () => {
    const record = await storedRecord(workspace.database) as Record<string, unknown>;
    return JSON.stringify({ ...record, processed_through_stream_sequence: "" }).length;
  };

  await ingestProjectActivityFrames(workspace, frames(1, 10));
  const ten = await size();
  await ingestProjectActivityFrames(workspace, frames(11, 10_000));
  const tenThousand = await size();

  expect({ ten, tenThousand, position: (await storedRecord(workspace.database) as Record<string, unknown>)
    .processed_through_stream_sequence }).toEqual({ ten, tenThousand: ten, position: "10000" });
});

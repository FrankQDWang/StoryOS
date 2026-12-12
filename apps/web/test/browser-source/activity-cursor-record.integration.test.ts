import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { openEditorWorkspace } from "../../src/editor-session.ts";
import type { ProjectActivityEvent } from "../../src/editor-types.ts";
import { ingestProjectActivityFrames } from "../../src/project-activity-ingest.ts";
import { ProjectActivityStatus } from "../../src/project-activity-status.tsx";
import { consumeOwnedProjectActivity } from "../../src/project-activity-sync.ts";
import {
  OWNER,
  PROJECT,
  SESSION,
  closeTrackedDatabases,
  createAppliedActivityEvent,
  createBrowserScenario,
  deleteJournal,
  jsonResponse,
  requireEditorReady,
  requestResult,
  trackDatabase,
} from "./scenario.ts";

const INGEST_KEY = `project_activity_ingest:${OWNER}:${PROJECT}`;
const openDatabases = new Set<IDBDatabase>();
let journalName = "";

afterEach(async () => {
  vi.restoreAllMocks();
  closeTrackedDatabases(openDatabases);
  await deleteJournal(journalName);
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

/** A Server whose Activity read gives each stored frame after the cursor of the request. */
function activityServer(scenario: ReturnType<typeof createBrowserScenario>) {
  const events: ProjectActivityEvent[] = [];
  const reads: (string | null)[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/anti-forgery-challenges")) {
      return jsonResponse({ nonce: "a".repeat(64), expires_at: "2026-08-13T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (path.endsWith("/editor-sessions")) return jsonResponse(scenario.session);
    if (path.endsWith(`/editor-sessions/${SESSION}`)) {
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (path.endsWith("/activity")) {
      const lastEventId = new Headers(init?.headers).get("last-event-id");
      reads.push(lastEventId);
      const after = lastEventId === null ? 0 : Number(lastEventId.slice("cursor-".length));
      return new Response(events.filter((event) => Number(event.stream_sequence) > after).map((event) =>
        `id: ${frame(event).id}\nevent: storyos.project-activity\ndata: ${JSON.stringify(event)}\n\n`).join(""),
      { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    throw new Error(`unexpected fetch ${init?.method ?? "GET"} ${path}`);
  };
  return { events, reads, fetchImpl };
}

async function openTab(scenario: ReturnType<typeof createBrowserScenario>, fetchImpl: typeof fetch) {
  const workspace = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: scenario.chapter, profile: scenario.profile, fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  requireEditorReady(workspace);
  trackDatabase(workspace.database, openDatabases);
  return workspace;
}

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

it("gives a tab the Run event that another tab stored first, one time", async () => {
  const scenario = createBrowserScenario();
  journalName = scenario.journalName;
  await deleteJournal(journalName);
  const server = activityServer(scenario);
  const openStatus = async () => {
    const workspace = await openTab(scenario, server.fetchImpl);
    const host = document.createElement("div");
    document.body.append(host);
    const given: string[][] = [];
    const root = createRoot(host);
    const read = async (revisionKey: string) => {
      const before = server.reads.length;
      await act(async () => {
        root.render(createElement(ProjectActivityStatus, { workspace, baseUrl: location.origin,
          fetchImpl: server.fetchImpl, revisionKey, onUnavailable: () => undefined, stopped: false,
          onEvents: (events) => { given.push(events.map((event) => event.event_kind)); } }));
      });
      await expect.poll(() => server.reads.length > before && given.length > 0).toBe(true);
      await expect.poll(() => host.querySelector("[data-activity-processed-through]")
        ?.getAttribute("data-activity-processed-through")).not.toBeUndefined();
    };
    return { given, root, host, read };
  };
  const tabA = await openStatus();
  const tabB = await openStatus();
  const tabs = [tabA, tabB];
  try {
    await tabA.read("0");
    await tabB.read("0");
    server.events.push(at(await editEvent(1), 1, "agent_run_created"));

    await tabA.read("1");
    await expect.poll(() => tabA.given.length).toBe(2);
    await tabB.read("1");
    await expect.poll(() => tabB.given.length).toBe(2);
    await tabB.read("2");
    await expect.poll(() => tabB.given.length).toBe(3);

    expect({ a: tabA.given, b: tabB.given }).toEqual({
      a: [[], ["agent_run_created"]],
      b: [[], ["agent_run_created"], []],
    });
  } finally {
    for (const tab of tabs) {
      act(() => { tab.root.unmount(); });
      tab.host.remove();
    }
  }
});

it("writes nothing at a read with no new frame", async () => {
  const scenario = createBrowserScenario();
  journalName = scenario.journalName;
  await deleteJournal(journalName);
  const server = activityServer(scenario);
  const workspace = await openTab(scenario, server.fetchImpl);
  server.events.push(await editEvent(1));
  const options = { baseUrl: location.origin, fetchImpl: server.fetchImpl };
  const first = await consumeOwnedProjectActivity(workspace, options);
  const put = vi.spyOn(IDBObjectStore.prototype, "put");

  const idle = await consumeOwnedProjectActivity(workspace, { ...options, tab: "tab" in first ? first.tab : undefined });

  expect({ kind: idle.kind, puts: put.mock.calls.length, reads: server.reads })
    .toEqual({ kind: "idle", puts: 0, reads: [null, "cursor-1"] });
});

it("reduces a stored record of the earlier form to the position and the held events one time", async () => {
  const scenario = createBrowserScenario();
  journalName = scenario.journalName;
  await deleteJournal(journalName);
  const server = activityServer(scenario);
  const workspace = await openTab(scenario, server.fetchImpl);
  const event = await editEvent(1);
  const held = at(event, 4);
  await putRecord(workspace.database, { replay_generation: "1", processed_through_stream_sequence: "2",
    events: [event, at(event, 2)], held: [held] });
  const put = vi.spyOn(IDBObjectStore.prototype, "put");

  await consumeOwnedProjectActivity(workspace, { baseUrl: location.origin, fetchImpl: server.fetchImpl });
  const reduced = await storedRecord(workspace.database);
  const firstPuts = put.mock.calls.length;
  await consumeOwnedProjectActivity(workspace, { baseUrl: location.origin, fetchImpl: server.fetchImpl });

  expect({ reduced, firstPuts, laterPuts: put.mock.calls.length - firstPuts }).toEqual({
    reduced: { replay_generation: "1", processed_through_stream_sequence: "2", held: [held] },
    firstPuts: 1, laterPuts: 0,
  });
});

it("keeps a record of 10,000 applied events at the size of a record of 10", async () => {
  const scenario = createBrowserScenario();
  journalName = scenario.journalName;
  await deleteJournal(journalName);
  const server = activityServer(scenario);
  const workspace = await openTab(scenario, server.fetchImpl);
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

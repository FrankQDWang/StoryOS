import {
  activityStream,
  getManuscriptTree,
  StoryOSProtocolError,
  type ProjectScope,
  type SnapshotDescriptor,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import type { EditorWorkspace, ProjectActivityEvent, ProjectActivityIngest } from "./editor-types.ts";
import {
  ingestProjectActivityFrames,
  resyncProjectActivityFromSnapshot,
  storedProjectActivityIngest,
} from "./project-activity-ingest.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { NoAnswerError } from "./no-answer.ts";

/** The place of one tab in the stream: the cursor of its next read, and the position up to which it has the events. */
export interface ActivityTabPosition {
  cursor: ActivityStreamCursor;
  position: string;
}

interface ConsumedActivity {
  ingest: ProjectActivityIngest;
  last_event_id: string | null;
  /** The events after the position of the tab, in sequence order. */
  events: ProjectActivityEvent[];
  tab: ActivityTabPosition;
}

export type ProjectActivitySyncResult =
  | ({ kind: "replayed" } & ConsumedActivity)
  | ({ kind: "idle" } & ConsumedActivity)
  | ({ kind: "resynchronized"; snapshot: SnapshotDescriptor } & ConsumedActivity)
  | {
    kind: "unavailable";
    code: "activity_cursor_too_old" | "resource_unavailable" | "snapshot_expired";
  };

interface ActivityStreamCursor {
  snapshot_id: string;
  last_event_id: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function cursorKey(scope: ProjectScope): string {
  return `project_activity_stream:${scope.owner_user_id}:${scope.project_id}`;
}

function problemCode(error: unknown): string | undefined {
  if (!(error instanceof StoryOSProtocolError)) return undefined;
  try {
    const code = Reflect.get(JSON.parse(error.responseBody ?? ""), "code");
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

type UnavailableActivityCode = Extract<ProjectActivitySyncResult, { kind: "unavailable" }>["code"];

function unavailableCode(error: unknown): UnavailableActivityCode | undefined {
  const code = problemCode(error);
  if (code === "activity_cursor_too_old"
    || code === "resource_unavailable"
    || code === "snapshot_expired") {
    return code;
  }
  return undefined;
}

function needsAuthorizedSnapshot(error: unknown): boolean {
  return error instanceof StoryOSProtocolError
    && error.status === 409
    && (problemCode(error) === "activity_cursor_too_old"
      || problemCode(error) === "snapshot_expired");
}

function lastFrameId(frames: unknown[]): string | null {
  const last = frames.at(-1);
  if (last === null || typeof last !== "object") return null;
  const id = Reflect.get(last, "id");
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** The value of `text`, or `undefined` when it is no JSON. */
function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The frames of the stream. A page of a proxy and a stream that ends in a frame have a part with no complete frame. */
function parseSseFrames(body: string): unknown[] {
  return body.split("\n\n").filter((block) => block.trim().length > 0).map((block) => {
    let id = "";
    let event = "";
    let data: unknown;
    for (const line of block.split("\n")) {
      if (line.startsWith("id:")) id = line.slice(3).trim();
      if (line.startsWith("event:")) event = line.slice(6).trim();
      if (line.startsWith("data:")) data = parsedJson(line.slice(5).trim());
    }
    if (id === "" || event === "" || data === undefined) throw new NoAnswerError("The Activity answer is not its stream");
    return { id, event, data };
  });
}

/** Reads the stored stream cursor of the Project in a transaction of the caller, when it is valid. */
export async function storedActivityStreamCursor(
  metadata: IDBObjectStore,
  scope: ProjectScope,
): Promise<ActivityStreamCursor | undefined> {
  const stored = await requestResult(metadata.get(cursorKey(scope))) as {
    value?: { snapshot_id?: unknown; last_event_id?: unknown };
  } | undefined;
  const snapshotId = stored?.value?.snapshot_id;
  const lastEventId = stored?.value?.last_event_id;
  if (typeof snapshotId !== "string" || !UUID.test(snapshotId)) return undefined;
  return {
    snapshot_id: snapshotId,
    last_event_id: typeof lastEventId === "string" && lastEventId.length > 0 ? lastEventId : null,
  };
}

/** The place of a tab at its first read: the stored cursor and the stored position, before the request. */
export async function activityStartingPlace(workspace: EditorWorkspace): Promise<ActivityTabPosition> {
  const transaction = workspace.database.transaction(["metadata"], "readonly");
  const metadata = transaction.objectStore("metadata");
  const [cursor, ingest] = await Promise.all([
    storedActivityStreamCursor(metadata, workspace.partition.project_scope),
    storedProjectActivityIngest(metadata, workspace),
  ]);
  return {
    cursor: cursor ?? { snapshot_id: workspace.session.base_snapshot.snapshot_id, last_event_id: null },
    position: ingest.processed_through_stream_sequence,
  };
}

async function writeActivityStreamCursor(
  workspace: EditorWorkspace,
  cursor: ActivityStreamCursor,
): Promise<void> {
  const transaction = workspace.database.transaction(["metadata"], "readwrite");
  transaction.objectStore("metadata").put({ key: cursorKey(workspace.partition.project_scope), value: cursor });
  await transactionResult(transaction);
}

const frameSequence = (frame: unknown) => (frame as { data: { stream_sequence: string } }).data.stream_sequence;

/**
 * Applies a read to the stored record, and moves the place of the tab only through the events that the tab gets: a
 * contiguous run after `after`. The cursor of the tab moves past a frame only when the tab has its event, so that a
 * later read gives that event again.
 */
async function replayActivityBody(
  workspace: EditorWorkspace,
  cursor: ActivityStreamCursor,
  body: string,
  after: string,
): Promise<{ kind: "replayed" | "idle" } & ConsumedActivity> {
  const frames = parseSseFrames(body);
  const { ingest, events, advanced } = await ingestProjectActivityFrames(workspace, frames, after);
  const lastEventId = lastFrameId(frames) ?? cursor.last_event_id;
  // A read that only repeats the events that another tab stored first does not move the stored cursor back.
  if (advanced) await writeActivityStreamCursor(workspace, { snapshot_id: cursor.snapshot_id, last_event_id: lastEventId });
  const position = events.at(-1)?.stream_sequence ?? after;
  let tabCursor = cursor;
  for (const frame of frames) {
    if (BigInt(frameSequence(frame)) > BigInt(position)) break;
    tabCursor = { snapshot_id: cursor.snapshot_id, last_event_id: lastFrameId([frame]) };
  }
  return {
    kind: frames.length === 0 ? "idle" as const : "replayed" as const,
    ingest,
    last_event_id: lastEventId,
    events,
    tab: { cursor: tabCursor, position },
  };
}

async function resynchronizeOwnedProjectActivity(
  workspace: EditorWorkspace,
  options: { baseUrl: string; fetchImpl: typeof fetch; signal?: AbortSignal },
): Promise<ProjectActivitySyncResult> {
  const scope = workspace.partition.project_scope;
  try {
    const tree = await getManuscriptTree({
      baseUrl: options.baseUrl,
      projectId: scope.project_id,
      fetchImpl: options.fetchImpl,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (JSON.stringify(tree.project_scope) !== JSON.stringify(scope)
      || JSON.stringify(tree.snapshot.project_scope) !== JSON.stringify(scope)) {
      throw new Error("Canonical Snapshot is invalid");
    }
    const { snapshot, ingest } = await resyncProjectActivityFromSnapshot(workspace, {
      baseUrl: options.baseUrl,
      snapshotId: tree.snapshot.snapshot_id,
      fetchImpl: options.fetchImpl,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const cursor = { snapshot_id: snapshot.snapshot_id, last_event_id: null };
    await writeActivityStreamCursor(workspace, cursor);
    // Resume strictly after the authorized Snapshot. Do not send the expired cursor.
    const body = await activityStream({
      baseUrl: options.baseUrl,
      projectId: scope.project_id,
      snapshotId: snapshot.snapshot_id,
      protocolRelease: RELEASE_1_PROTOCOL_PROFILE.public_protocol_release,
      fetchImpl: options.fetchImpl,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    // The tab gets each event after the Snapshot, also when it had some of them before.
    const replayed = await replayActivityBody(workspace, cursor, body, ingest.processed_through_stream_sequence);
    return { ...replayed, kind: "resynchronized", snapshot };
  } catch (error) {
    if (needsAuthorizedSnapshot(error) || unavailableCode(error) !== undefined) {
      return {
        kind: "unavailable",
        code: unavailableCode(error) ?? "activity_cursor_too_old",
      };
    }
    throw error;
  }
}

/**
 * Reads the Activity after the place of the tab. Without a place, the tab starts at the stored cursor and position and
 * gets no earlier event. A tab reads from its own cursor, so it also gets the events that another tab stored first.
 */
export async function consumeOwnedProjectActivity(workspace: EditorWorkspace, {
  baseUrl, fetchImpl = globalThis.fetch, signal, tab,
}: {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  tab?: ActivityTabPosition | undefined;
}): Promise<ProjectActivitySyncResult> {
  const scope = workspace.partition.project_scope;
  const place = tab ?? await activityStartingPlace(workspace);
  const cursor = place.cursor;
  try {
    const body = await activityStream({
      baseUrl,
      projectId: scope.project_id,
      snapshotId: cursor.snapshot_id,
      protocolRelease: RELEASE_1_PROTOCOL_PROFILE.public_protocol_release,
      fetchImpl,
      ...(signal === undefined ? {} : { signal }),
      ...(cursor.last_event_id === null ? {} : { lastEventId: cursor.last_event_id }),
    });
    return await replayActivityBody(workspace, cursor, body, place.position);
  } catch (error) {
    if (needsAuthorizedSnapshot(error)) {
      return resynchronizeOwnedProjectActivity(workspace, {
        baseUrl,
        fetchImpl,
        ...(signal === undefined ? {} : { signal }),
      });
    }
    const code = unavailableCode(error);
    if (code !== undefined) return { kind: "unavailable", code };
    throw error;
  }
}

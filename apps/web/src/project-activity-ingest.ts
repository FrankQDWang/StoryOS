import { getSnapshot }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { IMPLEMENTED_PROJECT_ACTIVITY_EVENTS }
  from "../../../generated/typescript/storyos-public-release-1/project-activity.mjs";
import type {
  GetSnapshotResponse,
  ProjectScope,
  SnapshotDescriptor,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  EditorWorkspace,
  ProjectActivityEvent,
  ProjectActivityIngest,
} from "./editor-types.ts";
import { JOURNAL_DATABASE_VERSION } from "./local-edit-journal.ts";
import { MAX_WORKING_JOURNAL_ITEMS } from "./journal-working-set.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const U64 = /^(?:0|[1-9][0-9]{0,19})$/;
const boundedU64 = (value: unknown): value is string => typeof value === "string" && U64.test(value)
  && BigInt(value) <= 18446744073709551615n;
const isoInstant = (value: unknown): value is string => typeof value === "string"
  && !Number.isNaN(Date.parse(value))
  && new Date(Date.parse(value)).toISOString() === value;

function ingestKey(scope: ProjectScope): string {
  return `project_activity_ingest:${scope.owner_user_id}:${scope.project_id}`;
}

function emptyIngest(workspace: EditorWorkspace): ProjectActivityIngest {
  return {
    replay_generation: "1",
    processed_through_stream_sequence: workspace.session.base_snapshot.project_activity_position,
    held: [],
  };
}

/** The stored record has the position and the held events only. A record of the earlier form also has each event. */
type StoredIngest = ProjectActivityIngest & { events?: unknown };

function storedIngest(stored: unknown, workspace: EditorWorkspace): ProjectActivityIngest {
  const value = (stored as { value?: StoredIngest } | undefined)?.value;
  return value === undefined ? emptyIngest(workspace) : {
    replay_generation: value.replay_generation,
    processed_through_stream_sequence: value.processed_through_stream_sequence,
    held: value.held,
  };
}

function earlierForm(stored: unknown): boolean {
  const value = (stored as { value?: StoredIngest } | undefined)?.value;
  return value !== undefined && Object.hasOwn(value, "events");
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function activityEventSchemas(kind: string): readonly string[] {
  return Object.hasOwn(IMPLEMENTED_PROJECT_ACTIVITY_EVENTS, kind)
    ? (IMPLEMENTED_PROJECT_ACTIVITY_EVENTS[kind] ?? []) : [];
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function validatedEvent(frameValue: unknown, workspace: EditorWorkspace): ProjectActivityEvent {
  const frame = frameValue as {
    id?: unknown;
    event?: unknown;
    data?: ProjectActivityEvent;
  };
  if (typeof frame?.id !== "string" || frame.id.length === 0
    || frame.event !== "storyos.project-activity") {
    throw new Error("Project Activity frame is invalid");
  }
  const event = frame.data;
  const scope = workspace.partition.project_scope;
  const kind = event?.event_kind ?? "";
  const payload = event?.payload;
  const chapterId = stringField(payload?.chapter_id);
  const appliedAuthorEdit = kind === "authoritative_author_edit_applied"
    && event != null
    && activityEventSchemas(kind).includes(event.event_schema)
    && event.aggregate_ref?.kind === "chapter"
    && event.aggregate_ref?.id === chapterId
    && UUID.test(chapterId ?? "")
    && UUID.test(stringField(payload?.authoritative_revision_id) ?? "")
    && UUID.test(stringField(payload?.authoritative_commit_id) ?? "")
    && boundedU64(stringField(payload?.author_action_sequence))
    && stringField(payload?.author_action_sequence) !== "0";
  const otherPersistedKind = kind !== "authoritative_author_edit_applied"
    && activityEventSchemas(kind).length > 0
    && event != null
    && activityEventSchemas(kind).includes(event.event_schema)
    && typeof event.aggregate_ref?.kind === "string"
    && event.aggregate_ref.kind.length > 0
    && UUID.test(event.aggregate_ref?.id ?? "");
  if (event?.envelope_version !== 1
    || event.activity_profile !== "storyos.project-activity.v1"
    || !UUID.test(event.event_id ?? "")
    || activityEventSchemas(kind).length === 0
    || JSON.stringify(event.project_scope) !== JSON.stringify(scope)
    || event.requester_user_id !== scope.owner_user_id
    || event.actor?.kind !== "author"
    || event.actor?.id !== scope.owner_user_id
    || !boundedU64(event.project_sequence)
    || event.stream_sequence !== event.project_sequence
    || event.agent_run_id !== null
    || event.run_step_id !== null
    || event.run_sequence !== null
    || !UUID.test(event.correlation_id ?? "")
    || event.causation?.kind !== "command"
    || event.causation?.id !== event.command_id
    || !UUID.test(event.command_id ?? "")
    || event.receipt_ref?.kind !== "domain_receipt"
    || !UUID.test(event.receipt_ref?.id ?? "")
    || !isoInstant(event.occurred_at)
    || event.recorded_at !== event.occurred_at
    || !isJsonObject(payload)
    || event.payload_digest?.algorithm !== "sha256"
    || event.payload_digest?.profile !== "storyos.event-payload.jcs.v1"
    || !/^[0-9a-f]{64}$/.test(event.payload_digest?.value_hex_lowercase ?? "")
    || event.application_wire_record_ref !== event.event_id
    || event.limit_profile_revision !== workspace.partition.limit_profile_revision
    || !(appliedAuthorEdit || otherPersistedKind)) {
    throw new Error("Project Activity Event is invalid");
  }
  return event;
}

const bySequence = (left: ProjectActivityEvent, right: ProjectActivityEvent) => {
  const delta = BigInt(left.stream_sequence) - BigInt(right.stream_sequence);
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
};

/**
 * Applies the frames of one read to the stored position. An event at or before the position is a replay: the position
 * skips it, with no compare. The result has the events of the read and of the applied held events after `after`, in
 * sequence order, up to the first missing sequence.
 */
function applyFrames(
  state: ProjectActivityIngest,
  frames: readonly unknown[],
  workspace: EditorWorkspace,
  after: string,
): { next: ProjectActivityIngest; events: ProjectActivityEvent[] } {
  if (!boundedU64(state.replay_generation)) {
    throw new Error("Project Activity replay generation mismatch");
  }
  const position = BigInt(state.processed_through_stream_sequence);
  const heldByEventId = new Map(state.held.map((event) => [event.event_id, event]));
  const heldBySequence = new Map(state.held.map((event) => [event.stream_sequence, event]));
  const replayed = new Map<string, ProjectActivityEvent>();
  for (const frame of frames) {
    const event = validatedEvent(frame, workspace);
    if (BigInt(event.stream_sequence) <= position) {
      if (!replayed.has(event.stream_sequence)) replayed.set(event.stream_sequence, event);
      continue;
    }
    const knownById = heldByEventId.get(event.event_id);
    if (knownById) {
      if (JSON.stringify(knownById) !== JSON.stringify(event)) {
        throw new Error("Project Activity Event conflict");
      }
      continue;
    }
    if (heldBySequence.has(event.stream_sequence)) {
      throw new Error("Project Activity Event conflict");
    }
    heldByEventId.set(event.event_id, event);
    heldBySequence.set(event.stream_sequence, event);
  }
  const held = [...heldBySequence.values()].sort(bySequence);
  const applied: ProjectActivityEvent[] = [];
  let through = position;
  while (held[0] && BigInt(held[0].stream_sequence) === through + 1n) {
    const event = held.shift()!;
    applied.push(event);
    through += 1n;
  }
  // The caller gets the contiguous run of events after `after`, so that it has each event up to the last one.
  const events: ProjectActivityEvent[] = [];
  for (const event of [...[...replayed.values()].sort(bySequence), ...applied]) {
    const sequence = BigInt(event.stream_sequence);
    if (sequence <= BigInt(after)) continue;
    if (sequence !== BigInt(events.at(-1)?.stream_sequence ?? after) + 1n) break;
    events.push(event);
  }
  return {
    next: {
      replay_generation: state.replay_generation,
      processed_through_stream_sequence: through.toString(),
      held,
    },
    events,
  };
}

export function validatedCanonicalSnapshot(
  response: unknown,
  workspace: EditorWorkspace,
  snapshotId: string,
): SnapshotDescriptor {
  const candidate = response as GetSnapshotResponse;
  const scope = workspace.partition.project_scope;
  const snapshot = candidate?.snapshot;
  if (candidate?.schema_id !== "storyos.query.snapshot.response.v1"
    || !UUID.test(candidate.correlation_id ?? "")
    || JSON.stringify(candidate.project_scope) !== JSON.stringify(scope)
    || !UUID.test(snapshotId)
    || snapshot?.snapshot_id !== snapshotId
    || JSON.stringify(snapshot.project_scope) !== JSON.stringify(scope)
    || snapshot.snapshot_kind !== "canonical"
    || !boundedU64(snapshot.project_activity_position)
    || JSON.stringify(snapshot.source_watermarks) !== "{}"
    || JSON.stringify(snapshot.projection_generations) !== "{}"
    || snapshot.redaction_profile !== "storyos.author.v1"
    || snapshot.schema_profile !== "storyos.public.release.1"
    || !boundedU64(snapshot.replay_generation)
    || !isoInstant(snapshot.created_at)
    || (snapshot.expires_at !== null && !isoInstant(snapshot.expires_at))) {
    throw new Error("Canonical Snapshot is invalid");
  }
  return {
    snapshot_id: snapshot.snapshot_id,
    project_scope: snapshot.project_scope,
    snapshot_kind: snapshot.snapshot_kind,
    project_activity_position: snapshot.project_activity_position,
    source_watermarks: snapshot.source_watermarks,
    projection_generations: snapshot.projection_generations,
    redaction_profile: snapshot.redaction_profile,
    schema_profile: snapshot.schema_profile,
    replay_generation: snapshot.replay_generation,
    created_at: snapshot.created_at,
    expires_at: snapshot.expires_at ?? null,
  } as SnapshotDescriptor;
}

function ingestAfterSnapshot(
  current: ProjectActivityIngest,
  snapshot: SnapshotDescriptor,
): ProjectActivityIngest {
  const nextGeneration = BigInt(snapshot.replay_generation);
  const currentGeneration = BigInt(current.replay_generation);
  if (nextGeneration < currentGeneration
    || (nextGeneration === currentGeneration
      && BigInt(snapshot.project_activity_position)
        < BigInt(current.processed_through_stream_sequence))) {
    throw new Error("Project Activity ingest refused a weaker snapshot");
  }
  return {
    replay_generation: snapshot.replay_generation,
    processed_through_stream_sequence: snapshot.project_activity_position,
    held: [],
  };
}

/** Reads the stored ingest record of the Project in a transaction of the caller. */
export async function storedProjectActivityIngest(
  metadata: IDBObjectStore,
  workspace: EditorWorkspace,
): Promise<ProjectActivityIngest> {
  return storedIngest(await requestResult(metadata.get(ingestKey(workspace.partition.project_scope))), workspace);
}

export async function readProjectActivityIngest(
  workspace: EditorWorkspace,
): Promise<ProjectActivityIngest> {
  const transaction = workspace.database.transaction(["metadata"], "readonly");
  return storedProjectActivityIngest(transaction.objectStore("metadata"), workspace);
}

/** Stage canonical ingest state in the caller's journal installation transaction. */
export async function stageProjectActivitySnapshot(
  workspace: EditorWorkspace,
  transaction: IDBTransaction,
  snapshot: SnapshotDescriptor,
): Promise<ProjectActivityIngest> {
  const key = ingestKey(workspace.partition.project_scope);
  const metadata = transaction.objectStore("metadata");
  const stored = await requestResult(metadata.get(key));
  if (snapshot.expires_at !== null && Date.parse(snapshot.expires_at) <= Date.now()) {
    throw new Error("Canonical Snapshot has expired");
  }
  const next = ingestAfterSnapshot(storedIngest(stored, workspace), snapshot);
  metadata.put({ key, value: next });
  return next;
}

export async function resyncProjectActivityFromSnapshot(workspace: EditorWorkspace, {
  baseUrl, snapshotId, fetchImpl = globalThis.fetch, signal,
}: {
  baseUrl: string;
  snapshotId: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ snapshot: SnapshotDescriptor; ingest: ProjectActivityIngest }> {
  const scope = workspace.partition.project_scope;
  const response: unknown = await getSnapshot({
    baseUrl, projectId: scope.project_id, snapshotId, fetchImpl,
    ...(signal === undefined ? {} : { signal }),
  });
  const snapshot = validatedCanonicalSnapshot(
    response,
    workspace,
    snapshotId,
  );
  const partitionId = workspace.partition.journal_partition_id;
  // Read retained journal rows in this transaction so the ingest rewrite cannot
  // land beside a concurrent payload write. This layer does not mutate those rows.
  const transaction = workspace.database.transaction(
    ["metadata", "partitions", "payload_chains", "intents", "submission_groups"],
    "readwrite",
  );
  const metadata = transaction.objectStore("metadata");
  const [schemaValue, partition] = await Promise.all([
    requestResult(metadata.get("schema")),
    requestResult(transaction.objectStore("partitions").get(partitionId)),
    requestResult(transaction.objectStore("intents").index("working_partition").getAll(partitionId, MAX_WORKING_JOURNAL_ITEMS + 1)),
    requestResult(transaction.objectStore("payload_chains").index("working_partition")
      .getAll(partitionId, MAX_WORKING_JOURNAL_ITEMS + 1)),
    requestResult(transaction.objectStore("submission_groups").index("working_partition")
      .getAll(partitionId, MAX_WORKING_JOURNAL_ITEMS + 1)),
  ]);
  const schema = schemaValue as { version?: unknown } | undefined;
  if (schema?.version !== JOURNAL_DATABASE_VERSION
    || JSON.stringify(partition) !== JSON.stringify(workspace.partition)) {
    throw new Error("Local Edit Journal schema is incompatible");
  }
  const next = await stageProjectActivitySnapshot(workspace, transaction, snapshot);
  await transactionResult(transaction);
  return { snapshot, ingest: next };
}

/**
 * Applies the frames of one read. It writes the record only when the position or the held events change, or when the
 * stored record has the earlier form. `after` is the position up to which the caller has the events; the default is
 * the stored position before the frames.
 */
export async function ingestProjectActivityFrames(
  workspace: EditorWorkspace,
  frames: readonly unknown[],
  after?: string,
): Promise<{ ingest: ProjectActivityIngest; events: ProjectActivityEvent[]; advanced: boolean }> {
  const key = ingestKey(workspace.partition.project_scope);
  const partitionId = workspace.partition.journal_partition_id;
  const transaction = workspace.database.transaction(
    ["metadata", "partitions"],
    "readwrite",
  );
  const metadata = transaction.objectStore("metadata");
  const [schemaValue, partition, storedValue] = await Promise.all([
    requestResult(metadata.get("schema")),
    requestResult(transaction.objectStore("partitions").get(partitionId)),
    requestResult(metadata.get(key)),
  ]);
  const schema = schemaValue as { version?: unknown } | undefined;
  if (schema?.version !== JOURNAL_DATABASE_VERSION
    || JSON.stringify(partition) !== JSON.stringify(workspace.partition)) {
    throw new Error("Local Edit Journal schema is incompatible");
  }
  const current = storedIngest(storedValue, workspace);
  const { next, events } = applyFrames(current, frames, workspace,
    after ?? current.processed_through_stream_sequence);
  const advanced = next.processed_through_stream_sequence !== current.processed_through_stream_sequence
    || next.held.length !== current.held.length;
  if (advanced || earlierForm(storedValue)) metadata.put({ key, value: next });
  await transactionResult(transaction);
  return { ingest: next, events, advanced };
}

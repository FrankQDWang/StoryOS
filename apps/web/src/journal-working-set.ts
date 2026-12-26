import type { EditorWorkspace, ValidatedJournalSnapshot, JournalSubmissionGroup,
  JournalIntentRecord, JournalPayloadChain }
  from "./editor-types.ts";

export const MAX_WORKING_JOURNAL_ITEMS = 2400;
const STORES = ["intents", "payload_chains", "submission_groups"] as const;
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const result = (request: IDBRequest): Promise<unknown> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("Journal request failed"));
});

function objectValue(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Journal persisted object is corrupt");
  }
  return value as Record<string, unknown>;
}

function metadataValue(value: unknown): unknown {
  return value === undefined ? undefined : objectValue(value).value;
}

/**
 * The end of the prefix that left the working set (ADR 0036, ADR 0118). It names the last group of the prefix: a collected group
 * with its collection fence, or a closed group that has no collection and did not apply. The retained row of a closed
 * group is its proof.
 */
export type JournalWorkingBoundary = {
  last_sequence: number;
  completed_intent_record_id: string;
  journal_submission_group_id: string;
} & ({ collection_fence_id: string } | { closed_group: true });

/** Creates the working-set index of each store of a new Journal. */
export function createJournalWorkingIndexes(transaction: IDBTransaction) {
  for (const name of STORES) transaction.objectStore(name).createIndex("working_partition", "working_set_partition_id");
}

export async function readJournalWorkingBoundary(
  transaction: IDBTransaction, workspace: EditorWorkspace,
): Promise<JournalWorkingBoundary | undefined> {
  const partitionId = workspace.partition.journal_partition_id;
  const metadata = transaction.objectStore("metadata");
  const stored = await result(metadata.get(`working_boundary:${partitionId}`));
  if (stored === undefined) return undefined;
  const candidate = objectValue(metadataValue(stored));
  const boundary = candidate as Partial<{ last_sequence: number; completed_intent_record_id: string;
    journal_submission_group_id: string; collection_fence_id: string; closed_group: true }>;
  const fenceId = boundary.collection_fence_id;
  const closedGroup = Object.hasOwn(boundary, "closed_group");
  if (typeof boundary.last_sequence !== "number"
    || !Number.isSafeInteger(boundary.last_sequence) || boundary.last_sequence < 1
    || typeof boundary.completed_intent_record_id !== "string"
    || typeof boundary.journal_submission_group_id !== "string"
    || (closedGroup ? boundary.closed_group !== true || fenceId !== undefined : typeof fenceId !== "string")) {
    throw new Error("Journal working boundary is corrupt");
  }
  const [recordValue, groupValue, retainedFence] = await Promise.all([
    result(transaction.objectStore("intents").get([partitionId, boundary.last_sequence])),
    result(transaction.objectStore("submission_groups").get(boundary.journal_submission_group_id)),
    fenceId === undefined ? undefined : result(metadata.get(`retained_collection_fence:${fenceId}`)),
  ]);
  const record = objectValue(recordValue);
  const group = objectValue(groupValue) as Partial<JournalSubmissionGroup>;
  // A closed group leaves with its payload, so only the record of a collected group has no payload.
  const proven = fenceId === undefined ? record.author_edit_unit !== undefined && closedProofMatches(group)
    : record.author_edit_unit === undefined && group.payload_collection?.collection_fence_id === fenceId
      && collectionProofMatches(group, metadataValue(retainedFence));
  if (record?.completed_intent_record_id !== boundary.completed_intent_record_id
    || !proven || record?.working_set_partition_id !== undefined
    || group?.working_set_partition_id !== undefined
    || group?.covered_sequence_range?.last !== boundary.last_sequence
    || group?.journal_submission_group_id !== boundary.journal_submission_group_id
    || record?.journal_partition_id !== partitionId
    || record?.editor_session_id !== workspace.partition.editor_session_id
    || !equal(record?.project_scope, workspace.partition.project_scope)
    || group?.journal_partition_id !== partitionId
    || group?.editor_session_id !== workspace.partition.editor_session_id
    || !equal(group?.project_scope, workspace.partition.project_scope)
    || !equal(group?.ordered_coverage?.at(-1), {
      local_intent_sequence: boundary.last_sequence,
      intent_record_ref: boundary.completed_intent_record_id,
      payload_digest: record?.payload_digest,
    })) {
    throw new Error("Journal working boundary is corrupt");
  }
  return { last_sequence: boundary.last_sequence,
    completed_intent_record_id: boundary.completed_intent_record_id,
    journal_submission_group_id: boundary.journal_submission_group_id,
    ...(fenceId === undefined ? { closed_group: true } : { collection_fence_id: fenceId }) };
}

/**
 * The settlements of a closed group that can end the prefix (ADR 0118). An applied group ends the prefix only when it
 * is collected, because the base that it installs comes from the collection.
 */
const CLOSED_BOUNDARY_SETTLEMENTS: readonly string[] = ["zero_authority_receipt_settled",
  "outcome_query_rejected_no_admission", "outcome_query_requires_reconfirmation"];

/** A closed group at the boundary has a settlement of `CLOSED_BOUNDARY_SETTLEMENTS`, no collection, and no reconciliation. */
function closedProofMatches(group: Partial<JournalSubmissionGroup>) {
  const kind: unknown = group.settlement?.kind;
  return group.payload_collection === undefined && group.reconciliation === undefined
    && typeof kind === "string" && CLOSED_BOUNDARY_SETTLEMENTS.includes(kind);
}

function collectionProofMatches(group: Partial<JournalSubmissionGroup>, fence: unknown) {
  if (fence === null || typeof fence !== "object"
    || group.payload_collection?.kind !== "collected"
    || group.settlement?.kind !== "applied_receipt_settled"
    || group.reconciliation !== undefined
    || !Array.isArray(group.ordered_coverage)) return false;
  const settlement = group.settlement;
  const successor = settlement.installed_base_snapshot;
  return successor !== undefined && Reflect.get(fence, "collection_fence_id") === group.payload_collection.collection_fence_id
    && Reflect.get(fence, "journal_partition_id") === group.journal_partition_id
    && equal(Reflect.get(fence, "project_scope"), group.project_scope)
    && equal(Reflect.get(fence, "collected_groups"), [{
      journal_submission_group_id: group.journal_submission_group_id,
      covered_sequence_range: group.covered_sequence_range,
      payload_digests: group.ordered_coverage.map((item) => item.payload_digest),
      settlement_kind: settlement.kind,
      command_id: settlement.command_id,
      author_command_admission_id: settlement.author_command_admission_id,
      receipt_id: settlement.receipt.receipt_id,
      project_activity_position: settlement.project_activity_position,
    }]) && equal(Reflect.get(fence, "successor"), {
      kind: "authoritative_revision", snapshot_id: successor.snapshot_id,
      revision_id: successor.authoritative_head_revision_id,
      materialized_payload_digest: successor.materialized_payload_digest,
    }) && equal(Reflect.get(fence, "collected_intent_sequences"),
      group.ordered_coverage.map((item) => item.local_intent_sequence))
    && Reflect.get(fence, "reason") === "applied_receipt_converged_with_durable_successor";
}

/**
 * Tells if a settled group that the collection did not take can leave the working set (ADR 0036). `later` holds the
 * records after the prefix that would leave.
 */
export type ClosedJournalGroup = (group: JournalSubmissionGroup, later: readonly JournalIntentRecord[]) => boolean;

/**
 * Moves the prefix of collected and closed groups out of the working set before each input, and returns true when it
 * moved (ADR 0036, ADR 0118). The prefix ends at a group, because the working boundary names that group. A record that no group
 * covers leaves with the prefix when `closedRecord` is true for it.
 */
export async function retireCollectedJournalPrefix(
  workspace: EditorWorkspace, snapshot: ValidatedJournalSnapshot, closed: ClosedJournalGroup,
  closedRecord: (record: JournalIntentRecord) => boolean = () => false,
): Promise<boolean> {
  const fences = new Map(snapshot.fences.map((fence) => [
    fence !== null && typeof fence === "object" ? Reflect.get(fence, "collection_fence_id") : undefined,
    fence,
  ]));
  // Index the snapshot one time, so each group visits only its own records and chains.
  const chainsById = new Map<string, JournalPayloadChain[]>();
  for (const chain of snapshot.payloadChains) {
    const chains = chainsById.get(chain.payload_chain_id);
    if (chains === undefined) chainsById.set(chain.payload_chain_id, [chain]);
    else chains.push(chain);
  }
  const chainLast = new Map<string, number>();
  for (const [position, record] of snapshot.records.entries()) chainLast.set(record.payload_chain_ref, position);
  // `ends`: the entry can end the prefix. A collected group can. A closed group that did not apply can when no applied
  // group without a collection comes after the last collected group before it, because the base that an applied group
  // installs comes from a collected group after it.
  const scanned: { group?: JournalSubmissionGroup; end: number; ids: Set<string>; collected: boolean;
    ends: boolean; chainEnd: number }[] = [];
  let appliedOpen = false;
  let position = 0;
  for (let index = 0; position < snapshot.records.length;) {
    const group = snapshot.groups[index];
    const record = snapshot.records[position]!;
    if (group?.covered_sequence_range.first !== record.local_intent_sequence) {
      if ((group !== undefined && group.covered_sequence_range.first < record.local_intent_sequence)
        || !closedRecord(record)) break;
      const chains = chainsById.get(record.payload_chain_ref) ?? [];
      if (chains.length !== 1 || chains[0]!.payload_collection !== undefined) break;
      position += 1;
      scanned.push({ end: position, ids: new Set([record.payload_chain_ref]), collected: false, ends: false,
        chainEnd: chainLast.get(record.payload_chain_ref)! + 1 });
      continue;
    }
    const records = snapshot.records.slice(position, position + group.ordered_coverage.length);
    const ids = new Set(records.map((item) => item.payload_chain_ref));
    if (!equal(records.map((item) => item.local_intent_sequence),
      group.ordered_coverage.map((item) => item.local_intent_sequence))) break;
    index += 1;
    const fenceId = group.payload_collection?.collection_fence_id;
    const collected = collectionProofMatches(group, fences.get(fenceId));
    // A closed group leaves with its payload, so its rows have no collection (ADR 0036).
    if (!collected && (group.payload_collection !== undefined || !closed(group, []))) break;
    const chains = [...ids].flatMap((id) => chainsById.get(id) ?? []);
    const end = position + records.length;
    if ((collected && (records.some((item) => item.author_edit_unit !== undefined)
      || chains.some((chain) => chain.payload_collection?.collection_fence_id !== fenceId)
      || !equal(Reflect.get(fences.get(fenceId) as object, "collected_payload_chain_ids"), [...ids])))
      || (!collected && chains.some((chain) => chain.payload_collection !== undefined))
      || chains.length !== ids.size) break;
    // A chain can continue from an earlier group of the prefix, as the chain rule before #1758 wrote it.
    const chainEnd = Math.max(...[...ids].map((id) => chainLast.get(id)! + 1));
    appliedOpen = !collected && (appliedOpen || group.settlement.kind === "applied_receipt_settled");
    scanned.push({ group, end, ids, collected, chainEnd, ends: collected || !appliedOpen });
    position = end;
  }
  // The prefix ends after the last entry before `end` that can end it.
  const groupEnd = (end: number) => {
    let last = end;
    while (last > 0 && !scanned[last - 1]!.ends) last -= 1;
    return last;
  };
  // Each closed group must also be closed against the records after the prefix that leaves, and each chain of the
  // prefix must end inside it.
  let count = groupEnd(scanned.length);
  for (let open = 0; open >= 0;) {
    const end = scanned[count - 1]?.end ?? 0;
    const later = snapshot.records.slice(end);
    open = scanned.slice(0, count).findIndex((entry) => entry.chainEnd > end
      || (!entry.collected && entry.group !== undefined && !closed(entry.group, later)));
    if (open >= 0) count = groupEnd(open);
  }
  const retiring = scanned.slice(0, count);
  const prefix = retiring.flatMap((entry) => entry.group === undefined ? [] : [entry.group]);
  const recordCount = retiring.at(-1)?.end ?? 0;
  const chainIds = new Set(retiring.flatMap((entry) => [...entry.ids]));
  if (prefix.length === 0) return false;
  const partitionId = workspace.partition.journal_partition_id;
  const transaction = workspace.database.transaction(
    ["metadata", "partitions", ...STORES], "readwrite", { durability: "strict" },
  );
  const completed = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Journal transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("Journal transaction failed"));
  });
  // Attach before awaiting reads so a failed request cannot leave an unhandled abort.
  void completed.catch(() => {});
  try {
    const metadata = transaction.objectStore("metadata");
    const [schema, partition, activeBase, watermark, boundary, durableFences, ...rows] = await Promise.all([
      result(metadata.get("schema")),
      result(transaction.objectStore("partitions").get(partitionId)),
      result(metadata.get(`active_base:${partitionId}`)),
      result(metadata.get(`durable_high_watermark:${partitionId}`)),
      result(metadata.get(`working_boundary:${partitionId}`)),
      result(metadata.get(`collection_fences:${partitionId}`)),
      ...STORES.map((name) => result(transaction.objectStore(name).index("working_partition")
        .getAll(partitionId, MAX_WORKING_JOURNAL_ITEMS + 1))),
    ]);
    if (rows.some((row) => !Array.isArray(row))) throw new Error("Journal working rows are corrupt");
    const durableRows = rows as [JournalIntentRecord[], JournalPayloadChain[], JournalSubmissionGroup[]];
    durableRows[0].sort((left, right) => left.local_intent_sequence - right.local_intent_sequence);
    durableRows[2].sort((left, right) => left.covered_sequence_range.first - right.covered_sequence_range.first);
    if (objectValue(schema).version !== workspace.database.version
      || !equal(partition, workspace.partition) || !equal(metadataValue(activeBase), snapshot.activeBase)
      || !equal(watermark, snapshot.watermark) || !equal(metadataValue(boundary), snapshot.workingBoundary)
      || !equal(metadataValue(durableFences) ?? [], snapshot.fences)
      || !equal(durableRows, [snapshot.records, snapshot.payloadChains, snapshot.groups])) {
      throw new Error("Local Edit Journal changed before working boundary advance");
    }
    const retired = [snapshot.records.slice(0, recordCount),
      snapshot.payloadChains.filter((chain) => chainIds.has(chain.payload_chain_id)), prefix];
    for (const [index, name] of STORES.entries()) {
      for (const row of retired[index]!) {
        const { working_set_partition_id: _working, ...retained } = row;
        transaction.objectStore(name).put(retained);
      }
    }
    const retiredFences = new Set(retiring.flatMap((entry) =>
      entry.collected ? [entry.group!.payload_collection!.collection_fence_id] : []));
    for (const id of retiredFences) {
      metadata.add({ key: `retained_collection_fence:${id}`, value: fences.get(id) });
    }
    metadata.put({ key: `collection_fences:${partitionId}`,
      value: snapshot.fences.filter((fence) => !retiredFences.has(
        Reflect.get(fence as object, "collection_fence_id"))),
    });
    const last = snapshot.records[recordCount - 1]!;
    const lastGroup = prefix.at(-1)!;
    const fenceId = retiring.at(-1)!.collected ? lastGroup.payload_collection!.collection_fence_id : undefined;
    metadata.put({ key: `working_boundary:${partitionId}`, value: {
      last_sequence: last.local_intent_sequence,
      completed_intent_record_id: last.completed_intent_record_id,
      journal_submission_group_id: lastGroup.journal_submission_group_id,
      ...(fenceId === undefined ? { closed_group: true } : { collection_fence_id: fenceId }),
    } satisfies JournalWorkingBoundary });
    await completed;
    return true;
  } catch (error) {
    try { transaction.abort(); } catch { /* The failed transaction can already be closed. */ }
    throw error;
  }
}

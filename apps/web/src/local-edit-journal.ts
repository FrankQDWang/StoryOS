import { closedByRemoval, readRecoveryDispositions, readRemovedChapters, retainedRecoverySequences,
  unsavedText, validateRecoveryDispositions, type EarlierJournalText }
  from "./local-recovery-record.ts";
import { digestApplyAuthorEdit, RELEASE_1_OPERATIONS }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AuthorEditPrimitive,
  AuthorEditProposalTarget,
  AuthorEditUnit,
  DigestValue,
  EditorBaseSnapshot,
  ManuscriptBlock,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyAuthorEditPrimitive } from "./author-edit-primitive.ts";
import { AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES, AUTHOR_EDIT_MAX_UNITS, AUTHOR_EDIT_MAX_WIRE_BODY_BYTES,
  authorEditFits } from "./author-edit-limit.ts";
import { readUnsettledAcceptanceJournal } from "./acceptance-journal.ts";
import type {
  EditorWorkspace,
  InputOrigin,
  JournalIntentRecord,
  JournalPayloadChain,
  JournalSnapshot,
  JournalSubmissionGroup,
  PendingEditProjection,
  ReplaceSelectionEdit,
  ValidatedJournalSnapshot,
  ShownText,
} from "./editor-types.ts";
import { flattenChapterBody } from "./manuscript-doc.ts";
import type { CapturedManuscriptEdit } from "./manuscript-doc.ts";

import {
  MAX_WORKING_JOURNAL_ITEMS, readJournalWorkingBoundary, retireCollectedJournalPrefix, type ClosedJournalGroup,
} from "./journal-working-set.ts";
import { uuidV7 } from "./client-identity.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { pageTurns } from "./page-turn.ts";
import { hasVersion5Request, JOURNAL_DATABASE_VERSION } from "./journal-version.ts";

export { JOURNAL_DATABASE_VERSION } from "./journal-version.ts";
export const JOURNAL_OBJECT_STORES = Object.freeze([
  "metadata",
  "partitions",
  "payload_chains",
  "intents",
  "submission_groups",
  "transport_capsules",
  "transport_attempts",
  "protocol_observations",
  "outcome_query_attempts",
  "outcome_query_observations",
]);
export const EDITOR_CONTRACT_REVISION = "storyos.editor-contract.release-1.v3";
export const AUTHOR_EDIT_BATCH_POLICY_REVISION =
  "storyos.author-edit-batch.release-1.preview.v1";
export const AUTHOR_EDIT_BATCH_IDLE_MS = 250;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const INPUT_ORIGINS = new Set<InputOrigin>([
  "typing",
  "deletion",
  "selection_replacement",
  "paste",
  "cut",
  "drop",
  "composition_confirmation",
  "split_block",
  "join_blocks",
  "move_block",
  "retype_block",
  "set_first_line",
]);
function areProposalAnchors(value: unknown): boolean {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.every((anchor) => anchor !== null
    && typeof anchor === "object"
    && typeof (anchor as { manuscript_block_id?: unknown }).manuscript_block_id === "string"
    && UUID.test((anchor as { manuscript_block_id: string }).manuscript_block_id)
    && (anchor as { coordinate_profile?: unknown }).coordinate_profile
      === "prosemirror-token-utf16.v1"
    && Number.isInteger((anchor as { from?: unknown }).from)
    && Number.isInteger((anchor as { to?: unknown }).to)
    && Number((anchor as { from: number }).from) < Number((anchor as { to: number }).to)
    && typeof (anchor as { base_slice_digest?: unknown }).base_slice_digest === "string"
    && String((anchor as { base_slice_digest: string }).base_slice_digest).startsWith("sha256:"));
}

const HARD_BOUNDARY_INPUT_ORIGINS = new Set<InputOrigin>([
  "paste",
  "cut",
  "drop",
  "composition_confirmation",
  "split_block",
  "join_blocks",
  "move_block",
  "retype_block",
  "set_first_line",
]);

/**
 * True when one save can have `next` after `prior` in the run of `first`. Input that waits behind a save goes on in one
 * run, with no regard to a pause or to its kind (ADR 0159). The writing controller ends such a run with a new undo group.
 */
export function mayAppendJournalSubmissionRecord(
  first: JournalIntentRecord,
  prior: JournalIntentRecord,
  next: JournalIntentRecord,
) {
  const elapsed = Date.parse(next.created_at) - Date.parse(prior.created_at);
  const waited = first.follows_submission_group !== undefined && first.payload_chain_ref === next.payload_chain_ref;
  return (waited || !HARD_BOUNDARY_INPUT_ORIGINS.has(first.input_origin)
      && !HARD_BOUNDARY_INPUT_ORIGINS.has(next.input_origin)
      && elapsed >= 0
      && elapsed <= AUTHOR_EDIT_BATCH_IDLE_MS)
    && first.journal_partition_id === next.journal_partition_id
    && first.editor_session_id === next.editor_session_id
    && first.chapter_object_id === next.chapter_object_id
    && first.base_snapshot_id === next.base_snapshot_id
    && first.base_activity_position === next.base_activity_position
    && first.limit_profile_revision === next.limit_profile_revision
    && first.batch_policy_revision === next.batch_policy_revision
    && first.editor_contract_revision === next.editor_contract_revision
    && first.observed_ownership_partition === next.observed_ownership_partition
    && first.undo_group_binding.undo_group_id === next.undo_group_binding.undo_group_id
    && JSON.stringify(first.project_scope) === JSON.stringify(next.project_scope)
    && JSON.stringify(first.target_refs) === JSON.stringify(next.target_refs)
    && JSON.stringify(first.expected_authoritative_heads)
      === JSON.stringify(next.expected_authoritative_heads)
    && JSON.stringify(first.expected_proposal_heads)
      === JSON.stringify(next.expected_proposal_heads)
    && JSON.stringify(first.proposal_target) === JSON.stringify(next.proposal_target)
    && JSON.stringify(first.proposal_anchors) === JSON.stringify(next.proposal_anchors)
    && JSON.stringify(first.retry_source) === JSON.stringify(next.retry_source);
}

export function recordTargetsCurrentBase(
  record: Pick<JournalIntentRecord, "base_snapshot_id" | "chapter_object_id" | "expected_authoritative_heads">,
  base: EditorBaseSnapshot,
) {
  return record.chapter_object_id === base.chapter_id
    && (record.base_snapshot_id === base.snapshot_id
      || JSON.stringify(record.expected_authoritative_heads)
        === JSON.stringify([base.authoritative_head_revision_id]));
}

/**
 * Gives what a record that follows a group binds. Take the group that covers the record before the run
 * of the record. An applied group gives its installed base. A revised candidate group keeps its head. A record
 * that follows no group binds its own fields.
 */
function followedBase(
  record: JournalIntentRecord,
  snapshot: Pick<JournalSnapshot, "records" | "groups" | "workingBoundary">,
): { base: EditorBaseSnapshot } | { revisedHead: string } | "own" | "waiting" | "unbound" | "retired" {
  if (record.follows_submission_group === undefined) return "own";
  const before = groupBeforeRun(record, snapshot);
  if (before === undefined) return snapshot.workingBoundary === undefined ? "unbound" : "retired";
  const { group } = before;
  if (group === undefined || group.settlement.kind === "unsettled") return "waiting";
  if (group.settlement.kind === "applied_receipt_settled") {
    const base = group.settlement.installed_base_snapshot;
    return base === undefined ? "unbound" : { base };
  }
  // A no_effect group and a revised Proposal Revision keep the head that the group expected (#2227).
  const kept = group.settlement.kind === "zero_authority_receipt_settled" && group.settlement.effect.kind === "no_effect";
  return kept || proposalSuccessors([group]).size === 1
    ? { revisedHead: group.frozen_request_body.expected_authoritative_revision_id } : "unbound";
}

/**
 * The group of the record just before the run of `record`, or undefined when that record left the working set. A run is
 * the records of one payload chain.
 */
function groupBeforeRun(
  record: JournalIntentRecord,
  snapshot: Pick<JournalSnapshot, "records" | "groups">,
): { group: JournalSubmissionGroup | undefined } | undefined {
  const runFirst = snapshot.records.find((item) => item.payload_chain_ref === record.payload_chain_ref)!;
  const prior = snapshot.records.filter((item) =>
    item.local_intent_sequence < runFirst.local_intent_sequence).at(-1);
  return prior && { group: snapshot.groups.find((item) => item.ordered_coverage?.some((coverage) =>
    coverage.local_intent_sequence === prior.local_intent_sequence)) };
}

/**
 * Each Proposal Revision that a settled candidate group before `sequence` revised, with the Revision that the
 * settlement gives.
 */
function proposalSuccessors(groups: readonly JournalSubmissionGroup[], sequence = Infinity): Map<string, string> {
  return new Map(groups.flatMap((group) => group.covered_sequence_range?.last < sequence
    && group.frozen_request_body?.proposal_target != null
    && group.settlement?.kind === "zero_authority_receipt_settled" && group.settlement.effect.kind === "proposal_revised"
    ? [[group.frozen_request_body.proposal_target.revision_id, group.settlement.effect.proposal_revision_id] as const] : []));
}

/** The same for the Chapter: each head that an applied save of this Journal had, with the head after it. */
const headSuccessors = (groups: readonly JournalSubmissionGroup[]): (readonly [string, string])[] =>
  groups.flatMap(({ frozen_request_body: request, settlement }) => settlement?.kind === "applied_receipt_settled"
    ? [[request.expected_authoritative_revision_id, settlement.authoritative_revision.revision_id] as const] : []);

/** `revision`, and each Revision that the settled groups of `successors` made of it, in order. */
function revisionsFrom(successors: ReadonlyMap<string, string>, revision: string): string[] {
  const revisions = [revision];
  for (let next = successors.get(revision); next !== undefined && !revisions.includes(next); next = successors.get(next)) {
    revisions.push(next);
  }
  return revisions;
}

/**
 * The record whose text the run of `first` goes on from: the last earlier record of the same text, which is the Chapter
 * or one candidate. There is none when local recovery has the text of that record (`closed`), or when the text changed
 * between them outside this Journal: then no group of the Journal leads from the Revision of the record to that of the run.
 */
function recordBeforeRun(first: JournalIntentRecord, records: readonly JournalIntentRecord[],
  successors: ReadonlyMap<string, string>, closed: (record: JournalIntentRecord) => boolean): JournalIntentRecord | undefined {
  const target = first.proposal_target;
  const prior = records.filter((record) => record.local_intent_sequence < first.local_intent_sequence
    && record.proposal_target?.proposal_id === target?.proposal_id
    && record.proposal_target?.operation_id === target?.operation_id).at(-1);
  if (prior === undefined || closed(prior)) return undefined;
  const revision = (record: JournalIntentRecord) => record.proposal_target?.revision_id
    ?? record.expected_authoritative_heads[0]!;
  return revisionsFrom(successors, revision(prior)).includes(revision(first)) ? prior : undefined;
}

/** True for two lists of the same Proposal heads. An earlier client froze a rebound list in another order. */
export function sameProposalHeads(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  return left !== undefined && right !== undefined
    && JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

function latestRevision(successors: ReadonlyMap<string, string>, revision: string): string {
  return revisionsFrom(successors, revision).at(-1)!;
}

function recordOnBase(
  record: JournalIntentRecord, base: EditorBaseSnapshot, successors: ReadonlyMap<string, string> = new Map(),
): JournalIntentRecord {
  const latest = (revision: string) => latestRevision(successors, revision);
  const target = record.proposal_target;
  return { ...record, base_snapshot_id: base.snapshot_id, base_activity_position: base.project_activity_position,
    target_refs: base.target_refs, expected_authoritative_heads: [base.authoritative_head_revision_id],
    // A candidate record binds the latest Revision of its Proposal operation.
    ...(target === undefined
      ? { expected_proposal_heads: base.proposal_head_revision_ids, observed_ownership_partition: base.observed_ownership_partition }
      : { proposal_target: { ...target, revision_id: latest(target.revision_id) },
        // The Server compares the ordered heads.
        expected_proposal_heads: record.expected_proposal_heads.map(latest).sort() }) };
}

/**
 * Gives the record with its submission binding, or `undefined` while it has none. An authoritative record that
 * follows a group binds the base only when the checkpoint of its run is equal to the text of the base. Thus StoryOS
 * never submits it on a base that it did not bind.
 */
export function boundJournalRecord(
  record: JournalIntentRecord,
  snapshot: Pick<JournalSnapshot, "records" | "groups" | "payloadChains" | "workingBoundary">,
  currentBase: EditorBaseSnapshot,
): JournalIntentRecord | undefined {
  const followed = followedBase(record, snapshot);
  if (followed === "own") return record;
  if (typeof followed === "string") return undefined;
  const base = "base" in followed ? followed.base
    : followed.revisedHead === currentBase.authoritative_head_revision_id ? currentBase : undefined;
  const chain = snapshot.payloadChains.find((item) => item.payload_chain_id === record.payload_chain_ref);
  return base !== undefined && (record.proposal_target !== undefined
    || chain?.checkpoint_ref.materialized_payload === checkpointMaterialization(base))
    ? recordOnBase(record, base, proposalSuccessors(snapshot.groups, record.local_intent_sequence)) : undefined;
}

/** True when a record follows a group that ended other than applied. Such a record stays in local recovery. */
function followerIsUnbound(
  record: JournalIntentRecord,
  snapshot: Pick<JournalSnapshot, "records" | "groups" | "payloadChains" | "workingBoundary">,
  base: EditorBaseSnapshot,
) {
  const state = followedBase(record, snapshot);
  if (state === "own" || state === "waiting") return false;
  const bound = boundJournalRecord(record, snapshot, base);
  return bound === undefined || !recordTargetsCurrentBase(bound, base);
}

function isOpenPayloadChainForBase(
  chain: JournalPayloadChain, snapshotId: string,
  target?: AuthorEditProposalTarget,
) {
  return chain.payload_collection?.kind !== "collected"
    && chain.checkpoint_ref?.source_snapshot_id === snapshotId
    && JSON.stringify(chain.checkpoint_ref?.proposal_target) === JSON.stringify(target);
}

function checkpointMaterialization(base: EditorBaseSnapshot): string {
  return blocksMaterialization(base.materialized_revision);
}

function blocksMaterialization({ blocks, body }: { blocks: readonly ManuscriptBlock[]; body: string }): string {
  // A lone paragraph with a first line of its own is a Block array, so the checkpoint keeps the value (ADR 0126).
  if (blocks.length <= 1 && blocks.every((block) => block.block_kind === "paragraph" && block.first_line === undefined)) {
    return body;
  }
  return JSON.stringify(blocks.map((block) => ({
    manuscript_block_id: block.manuscript_block_id,
    block_kind: block.block_kind,
    text: block.text,
    ...block.first_line === undefined ? {} : { first_line: block.first_line },
  })));
}

function isCheckpointBlock(value: unknown): value is ManuscriptBlock {
  if (typeof value !== "object" || value === null) return false;
  const block = value as Record<string, unknown>;
  return typeof block.manuscript_block_id === "string"
    && UUID.test(block.manuscript_block_id)
    && (block.block_kind === "paragraph" || block.block_kind === "heading")
    && typeof block.text === "string"
    && (block.first_line === undefined
      || block.block_kind === "paragraph" && (block.first_line === "indented" || block.first_line === "flush"));
}

function blocksFromCheckpoint(
  checkpoint: string,
  fallbackBlockId: string,
): ManuscriptBlock[] {
  if (checkpoint.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(checkpoint);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isCheckpointBlock)) {
        return parsed.map((block) => ({
          manuscript_block_id: block.manuscript_block_id,
          block_kind: block.block_kind === "heading" ? "heading" as const : "paragraph" as const,
          text: block.text,
          ...block.first_line === undefined ? {} : { first_line: block.first_line },
        }));
      }
    } catch {
      // Display flatten is not a Block array.
    }
  }
  return [{
    manuscript_block_id: fallbackBlockId,
    block_kind: "paragraph",
    text: checkpoint,
  }];
}

export function checkpointBlocksForChain(chain: JournalPayloadChain): ManuscriptBlock[] {
  const firstPrimitive = chain.ordered_patch_refs[0]?.normalized_primitives?.[0];
  const checkpointBlockId = firstPrimitive?.kind === "replace_block_selection"
    || firstPrimitive?.kind === "split_block"
    || firstPrimitive?.kind === "move_block"
    || firstPrimitive?.kind === "retype_block"
    || firstPrimitive?.kind === "set_first_line"
    ? firstPrimitive.manuscript_block_id
    : firstPrimitive?.kind === "join_blocks"
      ? firstPrimitive.left_manuscript_block_id
      : "journal-checkpoint";
  return blocksFromCheckpoint(chain.checkpoint_ref.materialized_payload ?? "", checkpointBlockId);
}

function manuscriptBlocksEqual(
  left: readonly ManuscriptBlock[],
  right: readonly ManuscriptBlock[],
) {
  return left.length === right.length
    && left.every((block, index) =>
      block.manuscript_block_id === right[index]?.manuscript_block_id
      && block.block_kind === right[index]?.block_kind
      && block.text === right[index]?.text
      && block.first_line === right[index]?.first_line);
}

async function journalDigest(value: unknown, profile: string, cryptoImpl: Crypto): Promise<DigestValue> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = new Uint8Array(await cryptoImpl.subtle.digest("SHA-256", bytes));
  return {
    algorithm: "sha256",
    profile,
    value_hex_lowercase: [...digest]
      .map((byte) => byte.toString(16).padStart(2, "0")).join(""),
  };
}

export function digestJournalValue(value: unknown, cryptoImpl: Crypto): Promise<DigestValue> {
  return journalDigest(value, "storyos.local-edit-journal.payload.sha256.v1", cryptoImpl);
}

/** The digest of the ordered coverage and the covered sequence range of one submission group. */
export function digestSubmissionCoverage(coverage: unknown, cryptoImpl: Crypto): Promise<DigestValue> {
  return journalDigest(coverage, "storyos.local-edit-journal.submission-coverage.sha256.v1", cryptoImpl);
}

function cloneBlocks(blocks: readonly ManuscriptBlock[]): ManuscriptBlock[] {
  return blocks.map((block) => ({ ...block }));
}

function applyAuthorEditPrimitiveOnCopy(
  blocks: readonly ManuscriptBlock[],
  primitive: AuthorEditPrimitive,
): ManuscriptBlock[] {
  const owned = cloneBlocks(blocks);
  applyAuthorEditPrimitive(owned, primitive);
  return owned;
}

function isAppliedSettlement(group: JournalSubmissionGroup) {
  const settlement: Record<string, unknown> = group.settlement;
  const kind = settlement.kind;
  return kind === "applied_receipt_settled" || kind === "receipt_settled";
}

const AUTHOR_EDIT_PRIMITIVE_KINDS = new Set(["replace_selection", "replace_block_selection", "split_block",
  "join_blocks", "move_block", "retype_block", "set_first_line"]);
const ZERO_AUTHORITY_EFFECT_KINDS = new Set(["proposal_revised", "no_effect", "conflicted", "refused"]);

/**
 * True when the primitives have only the kinds of the current contract. The Web writes `replace_selection` only for a
 * Proposal candidate. An authoritative `replace_selection` of an earlier client has no Block identity, so it is false.
 */
function currentPrimitives(primitives: { kind: unknown }[] | undefined, candidate: boolean) {
  return (primitives ?? []).every((primitive) => AUTHOR_EDIT_PRIMITIVE_KINDS.has(String(primitive.kind))
    && (candidate || primitive.kind !== "replace_selection"));
}

/** True when an intent record has only the shapes of the current contract (ADR 0099). */
export function hasCurrentRecordShape(record: JournalIntentRecord) {
  return record.retry_source?.kind === "fresh_editor_intent"
    && currentPrimitives(record.author_edit_unit?.normalized_primitives, record.proposal_target !== undefined);
}

/**
 * True when a group and its records have only the shapes of the current contract. A stored shape of a removed path,
 * for example a Draft retry, a structured primitive, or a Draft settlement, is false (ADR 0099). The check only
 * refuses: no reader converts or sends an earlier shape.
 */
export function hasCurrentSubmissionShape(group: JournalSubmissionGroup, records: JournalIntentRecord[] = []) {
  const request = group.frozen_request_body as JournalSubmissionGroup["frozen_request_body"] & { retry_source?: unknown };
  const settlement = group.settlement as { kind?: unknown; effect?: { kind?: unknown } };
  return request.retry_source === undefined
    && (request.author_edit_units ?? []).every((unit) =>
      currentPrimitives(unit.normalized_primitives, request.proposal_target !== undefined))
    && (settlement.kind !== "zero_authority_receipt_settled"
      || ZERO_AUTHORITY_EFFECT_KINDS.has(String(settlement.effect?.kind)))
    && records.every(hasCurrentRecordShape);
}

function isZeroAuthoritySettlement(group: JournalSubmissionGroup) {
  return group?.settlement?.kind === "zero_authority_receipt_settled"
    || group?.settlement?.kind === "outcome_query_rejected_no_admission"
    || group?.settlement?.kind === "outcome_query_requires_reconfirmation";
}

function closedReconciliation(group: JournalSubmissionGroup) {
  const reconciliation = group?.reconciliation;
  if (reconciliation === undefined) return true;
  const strongest = reconciliation.strongest;
  if (reconciliation.kind !== "outcome_query_unresolved"
    || group.settlement?.kind !== "unsettled"
    || Object.keys(reconciliation).length !== 2) {
    return false;
  }
  if (strongest?.kind === "no_outcome_observed") {
    return Object.keys(strongest).length === 1;
  }
  if (strongest?.kind === "challenge_issued") {
    return typeof strongest.expires_at === "string" && Object.keys(strongest).length === 2;
  }
  return strongest?.kind === "admission_committed"
    && strongest.reconciliation_required === true
    && UUID.test(strongest.command_id ?? "")
    && UUID.test(strongest.author_command_admission_id ?? "")
    && Object.keys(strongest).length === 4;
}

export async function readJournalSnapshot(workspace: EditorWorkspace): Promise<JournalSnapshot> {
  const transaction = workspace.database.transaction(
    ["metadata", "payload_chains", "intents", "submission_groups",
      "transport_capsules", "transport_attempts"],
    "readonly",
  );
  const localRecoveryPromise = readRecoveryDispositions(transaction, workspace);
  const explicitAcceptancePromise = readUnsettledAcceptanceJournal(workspace, transaction);
  void explicitAcceptancePromise.catch(() => {});
  const partitionId = workspace.partition.journal_partition_id;
  const [schemaValue, watermarkValue, activeBaseValue, recordsValue, payloadChainsValue,
    groupsValue, storedFencesValue] =
    await Promise.all([
      requestResult(transaction.objectStore("metadata").get("schema")),
      requestResult(transaction.objectStore("metadata")
        .get(`durable_high_watermark:${partitionId}`)),
      requestResult(transaction.objectStore("metadata").get(`active_base:${partitionId}`)),
      requestResult(transaction.objectStore("intents").index("working_partition")
        .getAll(partitionId, MAX_WORKING_JOURNAL_ITEMS + 1)),
      requestResult(transaction.objectStore("payload_chains").index("working_partition")
        .getAll(partitionId, MAX_WORKING_JOURNAL_ITEMS + 1)),
      requestResult(transaction.objectStore("submission_groups").index("working_partition")
        .getAll(partitionId, MAX_WORKING_JOURNAL_ITEMS + 1)),
      requestResult(transaction.objectStore("metadata").get(`collection_fences:${partitionId}`)),
    ]);
  // Only the Chapters of the working records need the rows of a removed Chapter.
  const removedChaptersPromise = readRemovedChapters(transaction, workspace,
    (recordsValue as JournalIntentRecord[]).map((record) => record.chapter_object_id));
  const localRecovery = await localRecoveryPromise;
  const removedChapters = await removedChaptersPromise;
  const workingBoundary = await readJournalWorkingBoundary(transaction, workspace);
  const explicitAcceptance = await explicitAcceptancePromise;
  const schema = schemaValue as { version?: unknown } | undefined;
  const watermark = watermarkValue as JournalSnapshot["watermark"];
  const activeBaseRecord = activeBaseValue as { value?: EditorBaseSnapshot } | undefined;
  const activeBase = activeBaseRecord?.value;
  const records = recordsValue as JournalIntentRecord[];
  const payloadChains = payloadChainsValue as JournalPayloadChain[];
  const groups = groupsValue as JournalSubmissionGroup[];
  const storedFences = storedFencesValue as { value?: unknown[] } | undefined;
  const fences = storedFences?.value ?? [];
  if (schema?.version !== JOURNAL_DATABASE_VERSION
    || records.length > MAX_WORKING_JOURNAL_ITEMS
    || payloadChains.length > MAX_WORKING_JOURNAL_ITEMS
    || groups.length > MAX_WORKING_JOURNAL_ITEMS) {
    throw new Error("Local Edit Journal exceeds this Editor Session scope");
  }
  records.sort((left, right) => left.local_intent_sequence - right.local_intent_sequence);
  groups.sort((left, right) => left.covered_sequence_range.first
    - right.covered_sequence_range.first);
  return {
    localRecovery, watermark, activeBase, records, payloadChains, groups, fences, explicitAcceptance,
    ...(Object.keys(removedChapters).length > 0 ? { removedChapters } : {}),
    ...(workingBoundary ? { workingBoundary } : {}),
  };
}

export async function validatePayloadChains(
  workspace: EditorWorkspace,
  records: JournalIntentRecord[],
  payloadChains: JournalPayloadChain[],
  groups: readonly JournalSubmissionGroup[],
  /** Tells if local recovery has the text of the record. */
  closed: (record: JournalIntentRecord) => boolean = () => false,
  turn = pageTurns(),
) {
  const successors = new Map([...proposalSuccessors(groups), ...headSuccessors(groups)]);
  const recordsByChain = new Map<string, JournalIntentRecord[]>();
  for (const record of records) {
    const chainRecords = recordsByChain.get(record.payload_chain_ref) ?? [];
    chainRecords.push(record);
    recordsByChain.set(record.payload_chain_ref, chainRecords);
  }
  const bodyBySequence = new Map<number, string>();
  const blocksBySequence = new Map<number, ManuscriptBlock[]>();
  const baseBlocks = workspace.session.base_snapshot.materialized_revision.blocks;
  if (flattenChapterBody(baseBlocks) !== workspace.session.base_snapshot.materialized_revision.body) {
    throw new Error("Local Edit Journal is corrupt");
  }
  // Replay each chain in intent order, so the checkpoint of a follower run can use the text before it.
  const order = new Map([...recordsByChain.keys()].map((id, index) => [id, index]));
  for (const chain of [...payloadChains].sort((left, right) =>
    (order.get(left.payload_chain_id) ?? -1) - (order.get(right.payload_chain_id) ?? -1))) {
    const chainRecords = recordsByChain.get(chain.payload_chain_id) ?? [];
    const patches = chain.ordered_patch_refs ?? [];
    if (chain.payload_collection?.kind === "collected") {
      if (chain.journal_partition_id !== workspace.partition.journal_partition_id
        || chainRecords.length === 0
        || patches.length !== chainRecords.length
        || chain.checkpoint_ref?.materialized_payload !== undefined
        || patches.some((patch) => patch.normalized_primitives !== undefined)
        || chainRecords.some((record) => record.author_edit_unit !== undefined)) {
        throw new Error("Local Edit Journal is corrupt");
      }
      recordsByChain.delete(chain.payload_chain_id);
      continue;
    }
    if (chain.journal_partition_id !== workspace.partition.journal_partition_id
      || chainRecords.length === 0
      || patches.length !== chainRecords.length
      || patches.length > AUTHOR_EDIT_MAX_UNITS) {
      throw new Error("Local Edit Journal is corrupt");
    }
    const checkpoint = chain.checkpoint_ref?.materialized_payload;
    if (typeof checkpoint !== "string"
      || new TextEncoder().encode(checkpoint).byteLength > workspace.maxJsonStringUtf8Bytes) {
      throw new Error("Local Edit Journal is corrupt");
    }
    const proposalTarget = chain.checkpoint_ref.proposal_target;
    const checkpointBlocks = proposalTarget === undefined
      ? checkpointBlocksForChain(chain)
      : [{ manuscript_block_id: proposalTarget.manuscript_block_id,
        block_kind: "paragraph" as const, text: checkpoint }];
    // The checkpoint of a run that follows a group is the text before the run.
    const follows = chainRecords[0]!.follows_submission_group !== undefined;
    const prior = follows ? recordBeforeRun(chainRecords[0]!, records, successors, closed) : undefined;
    const before = prior && blocksBySequence.get(prior.local_intent_sequence);
    if (before !== undefined && !manuscriptBlocksEqual(before, checkpointBlocks)
      && flattenChapterBody(before) !== checkpoint) {
      throw new Error("Local Edit Journal is corrupt");
    }
    let blocks: ManuscriptBlock[];
    if (proposalTarget !== undefined) {
      if (!UUID.test(proposalTarget.proposal_id)
        || !UUID.test(proposalTarget.operation_id)
        || !UUID.test(proposalTarget.revision_id)
        || !UUID.test(proposalTarget.manuscript_block_id)
        || !Array.isArray(chain.checkpoint_ref.proposal_head_revision_ids)
        || !chain.checkpoint_ref.proposal_head_revision_ids.includes(proposalTarget.revision_id)
        || JSON.stringify(chain.checkpoint_ref.materialized_payload_digest)
          !== JSON.stringify(await digestJournalValue(checkpoint, workspace.cryptoImpl))) {
        throw new Error("Local Edit Journal is corrupt");
      }
      blocks = checkpointBlocks;
    } else if (follows) {
      blocks = checkpointBlocks;
    } else if (chain.checkpoint_ref.source_snapshot_id
      === workspace.session.base_snapshot.snapshot_id) {
      if (!manuscriptBlocksEqual(baseBlocks, checkpointBlocks)
        && flattenChapterBody(baseBlocks) !== checkpoint) {
        throw new Error("Local Edit Journal is corrupt");
      }
      blocks = cloneBlocks(baseBlocks);
    } else {
      blocks = checkpointBlocks;
    }
    for (const [index, record] of chainRecords.entries()) {
      await turn();
      const patchRef = patches[index];
      const primitives = patchRef?.normalized_primitives ?? [];
      const authorEditUnit = record.author_edit_unit!;
      const expectedDigest = await digestJournalValue(authorEditUnit, workspace.cryptoImpl);
      if (record.base_snapshot_id !== chain.checkpoint_ref.source_snapshot_id
        || (record.follows_submission_group === undefined) !== (chainRecords[0]!.follows_submission_group === undefined)
        || record.chapter_object_id !== chain.checkpoint_ref.chapter_object_id
        || JSON.stringify(record.expected_authoritative_heads)
          !== JSON.stringify(chain.checkpoint_ref.source_heads)
        || JSON.stringify(record.proposal_target) !== JSON.stringify(proposalTarget)
        || (proposalTarget !== undefined
          && (record.observed_ownership_partition !== "mixed"
            || JSON.stringify(record.expected_proposal_heads)
              !== JSON.stringify(chain.checkpoint_ref.proposal_head_revision_ids)
            || primitives.length !== 1
            || primitives[0]?.kind !== "replace_selection"))
        || patchRef?.completed_intent_record_id !== record.completed_intent_record_id
        || patchRef?.local_intent_sequence !== record.local_intent_sequence
        || JSON.stringify(patchRef?.normalized_primitives)
          !== JSON.stringify(authorEditUnit.normalized_primitives)
        || JSON.stringify(record.payload_digest) !== JSON.stringify(expectedDigest)
        || authorEditUnit.normalized_primitives.length < 1
        || authorEditUnit.normalized_primitives.length > AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES
        || primitives.length !== authorEditUnit.normalized_primitives.length) {
        throw new Error("Local Edit Journal is corrupt");
      }
      for (const primitive of primitives) {
        applyAuthorEditPrimitive(blocks, primitive);
      }
      const body = flattenChapterBody(blocks);
      if (new TextEncoder().encode(body).byteLength > workspace.maxJsonStringUtf8Bytes
        || JSON.stringify(await digestJournalValue(body, workspace.cryptoImpl))
          !== JSON.stringify(patchRef.resulting_payload_digest)) {
        throw new Error("Local Edit Journal is corrupt");
      }
      bodyBySequence.set(record.local_intent_sequence, body);
      blocksBySequence.set(record.local_intent_sequence, cloneBlocks(blocks));
    }
    recordsByChain.delete(chain.payload_chain_id);
  }
  if (recordsByChain.size !== 0) throw new Error("Local Edit Journal is corrupt");
  return { bodyBySequence, blocksBySequence };
}

async function validateCoverage(
  workspace: EditorWorkspace,
  records: JournalIntentRecord[],
  groups: JournalSubmissionGroup[],
  workingBoundary: JournalSnapshot["workingBoundary"],
  closed: (record: JournalIntentRecord) => boolean,
) {
  const covered = new Set<number>();
  let coveredRecordCount = 0;
  // A record of a removed Chapter that no group covers is closed. It can come before a later group.
  const grouped = new Set(groups.flatMap((group) =>
    (group.ordered_coverage ?? []).map((item) => item.local_intent_sequence)));
  const passClosed = () => {
    for (let record = records[coveredRecordCount]; record !== undefined && !grouped.has(record.local_intent_sequence)
      && closed(record); record = records[coveredRecordCount]) {
      covered.add(record.local_intent_sequence);
      coveredRecordCount += 1;
    }
  };
  for (const group of groups) {
    passClosed();
    const first = group.covered_sequence_range?.first;
    const last = group.covered_sequence_range?.last;
    const coverage = group.ordered_coverage ?? [];
    const coveredRecords = records.slice(coveredRecordCount, coveredRecordCount + coverage.length);
    if (group.journal_partition_id !== workspace.partition.journal_partition_id
      || group.batch_policy_revision !== AUTHOR_EDIT_BATCH_POLICY_REVISION
      || !["unsettled", "applied_receipt_settled", "zero_authority_receipt_settled",
        "outcome_query_rejected_no_admission",
        "outcome_query_requires_reconfirmation"].includes(group.settlement?.kind)
      || !closedReconciliation(group)
      || !hasCurrentSubmissionShape(group)
      || !Number.isSafeInteger(first)
      || !Number.isSafeInteger(last)
      || first !== coveredRecords[0]?.local_intent_sequence
      || last !== coveredRecords.at(-1)?.local_intent_sequence
      || first > last
      || coverage.length === 0 || coverage.length !== coveredRecords.length
      || coverage.length > AUTHOR_EDIT_MAX_UNITS) {
      throw new Error("Journal Submission Group is corrupt");
    }
    const request = group.frozen_request_body;
    // A group of records that follow a group binds what the group before it gives.
    const followed = coveredRecords[0] && followedBase(coveredRecords[0],
      { records, groups, ...(workingBoundary === undefined ? {} : { workingBoundary }) });
    if (followed === "waiting" || followed === "unbound"
      || (typeof followed === "object" && "revisedHead" in followed
        && followed.revisedHead !== request.expected_authoritative_revision_id)) {
      throw new Error("Journal Submission Group is corrupt");
    }
    const requestBase = { ...workspace.session.base_snapshot,
      authoritative_head_revision_id: request.expected_authoritative_revision_id,
      proposal_head_revision_ids: request.expected_proposal_head_revision_ids, target_refs: request.target_refs,
      observed_ownership_partition: request.observed_ownership_partition };
    const firstRecord = followed === "retired" ? { ...recordOnBase(coveredRecords[0]!, requestBase),
      ...(request.proposal_target === undefined ? {} : { proposal_target: request.proposal_target,
        expected_proposal_heads: request.expected_proposal_head_revision_ids }) }
      : typeof followed === "object" ? recordOnBase(coveredRecords[0]!, "base" in followed ? followed.base : requestBase,
        proposalSuccessors(groups, first)) : coveredRecords[0];
    const collected = group.payload_collection?.kind === "collected";
    const [requestDigest, coverageDigest] = await Promise.all([
      collected
        ? Promise.resolve(group.frozen_request_digest)
        : digestApplyAuthorEdit(request, workspace.cryptoImpl),
      digestSubmissionCoverage({ ordered_coverage: coverage,
        covered_sequence_range: group.covered_sequence_range }, workspace.cryptoImpl),
    ]);
    if (!UUID.test(group.journal_submission_group_id ?? "")
      || JSON.stringify(group.project_scope) !== JSON.stringify(workspace.partition.project_scope)
      || group.editor_session_id !== workspace.partition.editor_session_id
      || group.action_class !== "direct_editor_action"
      || group.api_major !== 1
      || group.method !== RELEASE_1_OPERATIONS.applyAuthorEdit.method
      || group.route_template !== RELEASE_1_OPERATIONS.applyAuthorEdit.routeTemplate
      || (group.command_schema !== RELEASE_1_OPERATIONS.applyAuthorEdit.requestSchema && !hasVersion5Request(group))
      || group.command_kind !== "applyAuthorEdit"
      || group.digest_profile !== "storyos.command.applyAuthorEdit.jcs.v1"
      || !UUID.test(group.idempotency_key ?? "")
      || request?.command_schema !== group.command_schema
      || request?.client_contract_revision !== workspace.partition.client_contract_revision
      || request?.security_policy_revision !== workspace.partition.security_policy_revision
      || request?.editor_session_id !== workspace.partition.editor_session_id
      || request?.chapter_id !== firstRecord?.chapter_object_id
      || request?.expected_authoritative_revision_id
        !== firstRecord?.expected_authoritative_heads[0]
      || !sameProposalHeads(request?.expected_proposal_head_revision_ids, firstRecord?.expected_proposal_heads)
      || JSON.stringify(request?.proposal_target)
        !== JSON.stringify(firstRecord?.proposal_target)
      || JSON.stringify(request?.target_refs) !== JSON.stringify(firstRecord?.target_refs)
      || request?.observed_ownership_partition !== firstRecord?.observed_ownership_partition
      || request?.undo_group_id !== firstRecord?.undo_group_binding.undo_group_id
      || request?.editor_contract_revision !== EDITOR_CONTRACT_REVISION
      || request?.completed_intent_record_id !== firstRecord?.completed_intent_record_id
      || request?.local_intent_sequence !== String(first)
      || (collected
        ? JSON.stringify(request?.author_edit_units) !== JSON.stringify([])
          || coveredRecords.some((record) => record?.author_edit_unit !== undefined)
          || !UUID.test(group.payload_collection!.collection_fence_id ?? "")
        : JSON.stringify(request?.author_edit_units)
          !== JSON.stringify(coveredRecords.map((record) => record?.author_edit_unit))
            || JSON.stringify(group.frozen_request_digest) !== JSON.stringify(requestDigest))
      || JSON.stringify(group.frozen_payload_coverage_digest) !== JSON.stringify(coverageDigest)
      || new TextEncoder().encode(JSON.stringify(request)).byteLength
        > AUTHOR_EDIT_MAX_WIRE_BODY_BYTES) {
      throw new Error("Journal Submission Group is corrupt");
    }
    for (const [index, item] of coverage.entries()) {
      const record = coveredRecords[index]!;
      const sequence = record.local_intent_sequence;
      if (covered.has(sequence)
        || item.local_intent_sequence !== sequence
        || item.intent_record_ref !== record?.completed_intent_record_id
        || JSON.stringify(item.payload_digest) !== JSON.stringify(record?.payload_digest)
        || (index > 0 && !mayAppendJournalSubmissionRecord(
          coveredRecords[0]!, coveredRecords[index - 1]!, record!,
        ))) {
        throw new Error("Journal Submission Group is corrupt");
      }
      covered.add(sequence);
    }
    coveredRecordCount += coverage.length;
  }
  passClosed();
  return covered;
}

export async function validateJournalSnapshot(
  current: EditorWorkspace,
  snapshot: JournalSnapshot,
): Promise<ValidatedJournalSnapshot> {
  // A save can move the base of the Editor Session during a turn of the page. The check stays on the base of its start.
  const workspace = { ...current };
  const turn = pageTurns();
  const { records, payloadChains, groups, watermark, activeBase } = snapshot;
  let priorSequence = snapshot.workingBoundary?.last_sequence ?? 0;
  for (const record of records) {
    await turn();
    if (record.journal_partition_id !== workspace.partition.journal_partition_id
      || record.editor_session_id !== workspace.partition.editor_session_id
      || record.limit_profile_revision !== workspace.partition.limit_profile_revision
      || JSON.stringify(record.project_scope) !== JSON.stringify(workspace.partition.project_scope)
      || !Number.isSafeInteger(record.local_intent_sequence)
      || record.local_intent_sequence <= priorSequence
      || record.projection_dependency?.prior_sequence !== priorSequence
      || record.projection_dependency?.snapshot_id !== record.base_snapshot_id
      || !validFollowsBinding(record, groups, snapshot.workingBoundary)
      || !hasCurrentRecordShape(record)
      || record.editor_contract_revision !== EDITOR_CONTRACT_REVISION
      || record.batch_policy_revision !== AUTHOR_EDIT_BATCH_POLICY_REVISION
      || record.undo_group_binding?.kind !== "direct_author_input"
      || !UUID.test(record.undo_group_binding?.undo_group_id ?? "")
      || !INPUT_ORIGINS.has(record.input_origin)
      || typeof record.created_at !== "string"
      || Number.isNaN(Date.parse(record.created_at))
      || new Date(Date.parse(record.created_at)).toISOString() !== record.created_at
      || !areProposalAnchors(record.proposal_anchors ?? [])) {
      throw new Error("Local Edit Journal is corrupt");
    }
    priorSequence = record.local_intent_sequence;
  }
  if (watermark?.value !== (records.at(-1)?.local_intent_sequence
    ?? snapshot.workingBoundary?.last_sequence)) {
    throw new Error("Local Edit Journal is corrupt");
  }
  if (activeBase !== undefined
    && JSON.stringify(activeBase) !== JSON.stringify(workspace.session.base_snapshot)) {
    throw new Error("Local Edit Journal active base is corrupt");
  }
  const kept = retainedRecoverySequences(snapshot);
  const closed = (record: JournalIntentRecord) =>
    closedByRemoval(snapshot, record.chapter_object_id, record.local_intent_sequence) || kept.has(record.local_intent_sequence);
  const { bodyBySequence, blocksBySequence } = await validatePayloadChains(workspace, records, payloadChains, groups, closed, turn);
  const covered = await validateCoverage(workspace, records, groups, snapshot.workingBoundary, closed);
  const pendingRecords = records.filter((record) => !covered.has(record.local_intent_sequence)
    && record.follows_submission_group === undefined);
  // Each run of records that follow a group is one later group.
  const followers = records.filter((record) => !covered.has(record.local_intent_sequence)
    && record.follows_submission_group !== undefined);
  if (pendingRecords.some((record) =>
    !recordTargetsCurrentBase(record, workspace.session.base_snapshot))
    || pendingRecords.some((record, index) => index > 0
      && !mayAppendJournalSubmissionRecord(
        pendingRecords[0]!, pendingRecords[index - 1]!, record,
      ))
    || followers.some((record, index) => {
      const runFirst = followers.find((item) => item.payload_chain_ref === record.payload_chain_ref)!;
      return index > 0 && runFirst !== record
        && !mayAppendJournalSubmissionRecord(runFirst, followers[index - 1]!, record);
    })) {
    throw new Error("Local Edit Journal is corrupt");
  }
  const validated = { ...snapshot, bodyBySequence, blocksBySequence, covered };
  validateRecoveryDispositions(validated);
  return validated;
}

/** A record that follows a group names an earlier group. */
function validFollowsBinding(
  record: JournalIntentRecord,
  groups: JournalSubmissionGroup[],
  workingBoundary: JournalSnapshot["workingBoundary"],
) {
  if (!Object.hasOwn(record, "follows_submission_group")) return true;
  const binding: unknown = record.follows_submission_group;
  const groupId: unknown = binding !== null && typeof binding === "object"
    ? Reflect.get(binding, "journal_submission_group_id") : undefined;
  if (typeof groupId !== "string" || !UUID.test(groupId) || Object.keys(binding as object).length !== 1
    || record.retry_source?.kind !== "fresh_editor_intent") return false;
  const group = groups.find((item) => item.journal_submission_group_id === groupId);
  // The group can leave the working set before the record does.
  if (group === undefined) return workingBoundary !== undefined;
  return group.covered_sequence_range?.last < record.local_intent_sequence;
}

/**
 * Gives the parts of a `no_effect` group that its settlement, its receipt, and its payload chain prove. The receipt
 * says that the head of the request did not change. The checkpoint of the payload chain has the text of that head.
 */
function noEffectProof(group: JournalSubmissionGroup, snapshot: ValidatedJournalSnapshot) {
  const settlement = group.settlement;
  if (settlement.kind !== "zero_authority_receipt_settled"
    || settlement.effect?.kind !== "no_effect"
    || settlement.effect.reason !== "content_unchanged") return undefined;
  const request = group.frozen_request_body;
  const receipt = settlement.receipt;
  const head = request.expected_authoritative_revision_id;
  const lastSequence = group.covered_sequence_range.last;
  const lastRecord = snapshot.records.find((record) =>
    record.local_intent_sequence === lastSequence);
  const chain = snapshot.payloadChains.find((item) =>
    item.payload_chain_id === lastRecord?.payload_chain_ref);
  const finalBlocks = snapshot.blocksBySequence.get(lastSequence);
  const finalBody = snapshot.bodyBySequence.get(lastSequence);
  if (!UUID.test(settlement.command_id)
    || !UUID.test(settlement.author_command_admission_id)
    || !UUID.test(receipt.receipt_id)
    || receipt.result !== "no_effect"
    || receipt.command_kind !== "applyAuthorEdit"
    || receipt.producer_cause !== "author_command_admission"
    || receipt.author_command_admission_id !== settlement.author_command_admission_id
    || receipt.idempotency_key !== group.idempotency_key
    || JSON.stringify(receipt.project_scope) !== JSON.stringify(group.project_scope)
    || JSON.stringify(receipt.command_digest) !== JSON.stringify(group.frozen_request_digest)
    || JSON.stringify(receipt.expected_heads) !== JSON.stringify([head])
    || JSON.stringify(receipt.prior_heads) !== JSON.stringify([head])
    || JSON.stringify(receipt.resulting_heads) !== JSON.stringify([head])
    || receipt.authoritative_revision_ids.length !== 0
    || receipt.authoritative_commit_ids.length !== 0
    || receipt.proposal_revision_ids.length !== 0
    || receipt.author_action_sequence !== null
    || !lastRecord || !chain || !finalBlocks || finalBody === undefined
    || lastRecord.base_snapshot_id !== chain.checkpoint_ref.source_snapshot_id
    || chain.checkpoint_ref.chapter_object_id !== request.chapter_id
    || !checkpointHasHead(group, chain, snapshot, head)) {
    return undefined;
  }
  return { request, head, chain, finalBlocks, finalBody };
}

/**
 * True when the checkpoint of `chain` has the text of `head`. The checkpoint of a run that follows a group keeps the head
 * before the wait, so the group that gave the base of the run, by the rule of `followedBase`, gives the text (#2227).
 */
function checkpointHasHead(
  group: JournalSubmissionGroup,
  chain: JournalPayloadChain,
  snapshot: ValidatedJournalSnapshot,
  head: string,
): boolean {
  if (JSON.stringify(chain.checkpoint_ref.source_heads) === JSON.stringify([head])) return true;
  let record = snapshot.records.find((item) => item.local_intent_sequence === group.covered_sequence_range.first);
  // Each step goes to an earlier group, so the loop ends.
  while (record !== undefined) {
    const followed = followedBase(record, snapshot);
    if (followed === "retired") return true;
    if (typeof followed !== "object") return false;
    if ("base" in followed) {
      return checkpointMaterialization(followed.base) === chain.checkpoint_ref.materialized_payload;
    }
    // The group kept the Chapter text, so the group before it gave the base.
    const kept = groupBeforeRun(record, snapshot)!.group!;
    record = snapshot.records.find((item) => item.local_intent_sequence === kept.covered_sequence_range.first);
  }
  return false;
}

/**
 * True when the Server has the text of a candidate group: it revised the Proposal, or it answered that the candidate has
 * that text already. The answer is the proof: the text of the Chapter says nothing about a candidate (#2569).
 */
export const serverHasCandidateText = ({ frozen_request_body: request, settlement }: JournalSubmissionGroup): boolean =>
  request.proposal_target != null && settlement.kind === "zero_authority_receipt_settled"
    && (settlement.effect.kind === "proposal_revised" || settlement.effect.kind === "no_effect");

/** True when the final text of a proven `no_effect` group is the checkpoint of its payload chain. */
function noEffectMatchesCheckpoint(proof: NonNullable<ReturnType<typeof noEffectProof>>): boolean {
  const checkpointBlocks = checkpointBlocksForChain(proof.chain);
  return proof.finalBody === flattenChapterBody(checkpointBlocks)
    && manuscriptBlocksEqual(proof.finalBlocks, checkpointBlocks);
}

function provenNoEffectAgainstDurableBase(
  group: JournalSubmissionGroup,
  snapshot: ValidatedJournalSnapshot,
  base: EditorBaseSnapshot,
): boolean {
  if (snapshot.activeBase === undefined
    || JSON.stringify(snapshot.activeBase) !== JSON.stringify(base)) return false;
  const proof = noEffectProof(group, snapshot);
  if (proof === undefined) return false;
  const { request, head, finalBlocks, finalBody } = proof;

  if (head === base.authoritative_head_revision_id
    && request.chapter_id === base.chapter_id) {
    return finalBody === base.materialized_revision.body
      && manuscriptBlocksEqual(finalBlocks, base.materialized_revision.blocks);
  }

  // The Chapter went on from the head of the group, by a save, a decision, an Author Undo, or another tab. The group has no
  // text of its own, so none of them changes the proof.
  return noEffectMatchesCheckpoint(proof);
}

function pendingProjectionFromSnapshot(
  workspace: EditorWorkspace,
  snapshot: ValidatedJournalSnapshot,
): PendingEditProjection {
  const pendingAcceptanceCount = snapshot.explicitAcceptance?.groups.filter((group) =>
    (group.settlement as { kind?: string })?.kind === "unsettled").length ?? 0;
  const resolvedSequences = retainedRecoverySequences(snapshot);
  let hasZeroAuthoritySettlement = false;
  const base = workspace.session.base_snapshot;
  // The work of a removed Chapter is closed, and its text is in the recovery list.
  for (const record of snapshot.records) {
    if (closedByRemoval(snapshot, record.chapter_object_id, record.local_intent_sequence)) {
      resolvedSequences.add(record.local_intent_sequence);
    }
  }
  for (const group of snapshot.groups) {
    const groupTargetsCurrentChapter = group.frozen_request_body.chapter_id === base.chapter_id;
    if (group.ordered_coverage.every((item) => resolvedSequences.has(item.local_intent_sequence))) continue;
    if (isAppliedSettlement(group)) {
      for (const item of group.ordered_coverage) resolvedSequences.add(item.local_intent_sequence);
    } else if (isZeroAuthoritySettlement(group)) {
      // A candidate text that the Server has settles the group in each Chapter. On another Chapter the checkpoint proves no effect.
      const proof = groupTargetsCurrentChapter ? undefined : noEffectProof(group, snapshot);
      if (serverHasCandidateText(group)
        || (groupTargetsCurrentChapter ? provenNoEffectAgainstDurableBase(group, snapshot, base)
          : proof !== undefined && noEffectMatchesCheckpoint(proof))) {
        for (const item of group.ordered_coverage) resolvedSequences.add(item.local_intent_sequence);
      } else if (groupTargetsCurrentChapter) {
        hasZeroAuthoritySettlement = true;
      }
    }
  }
  // A record that follows a group stays active in each Chapter until its own group settles.
  const activeRecords = snapshot.records.filter((record) =>
    (record.follows_submission_group !== undefined || recordTargetsCurrentBase(record, base))
    && !resolvedSequences.has(record.local_intent_sequence));
  const unboundFollower = activeRecords.some((record) => !snapshot.covered.has(record.local_intent_sequence)
    && followerIsUnbound(record, snapshot, base));
  const pendingRecordCount = activeRecords.length;
  const successors = proposalSuccessors(snapshot.groups);
  const proposals: Record<string, ReadonlySet<string>> = {};
  for (const { proposal_target: target } of activeRecords) {
    if (target !== undefined) {
      proposals[target.proposal_id] = new Set([...proposals[target.proposal_id] ?? [],
        ...revisionsFrom(successors, target.revision_id)]);
    }
  }
  const authoritativeRecords = activeRecords.filter((record) => record.proposal_target === undefined);
  const blocks = (authoritativeRecords.length === 0
    ? cloneBlocks(base.materialized_revision.blocks)
    : snapshot.blocksBySequence.get(authoritativeRecords.at(-1)!.local_intent_sequence))!;
  const body = (authoritativeRecords.length === 0
    ? base.materialized_revision.body
    : snapshot.bodyBySequence.get(authoritativeRecords.at(-1)!.local_intent_sequence))!;
  return {
    body,
    ...(snapshot.groups.some((group) => group.settlement.kind === "outcome_query_requires_reconfirmation"
      && !group.ordered_coverage.every((item) => resolvedSequences.has(item.local_intent_sequence)))
      ? { requires_local_reconfirmation: true } : {}),
    blocks: cloneBlocks(blocks),
    save_state: pendingAcceptanceCount > 0 || hasZeroAuthoritySettlement || unboundFollower
      ? "needs_attention"
      : pendingRecordCount
        ? "saving"
        : "saved",
    unsettled_intent_count: pendingRecordCount + pendingAcceptanceCount,
    ...(pendingAcceptanceCount > 0 ? { author_edit_unsettled_intent_count: pendingRecordCount } : {}),
    ...(authoritativeRecords.length > 0 ? { chapter_text_unsettled: true as const } : {}),
    ...(Object.keys(proposals).length > 0 ? { unsettled_proposals: proposals } : {}),
    authoritative_revision_id: base.authoritative_head_revision_id,
    ...(workspace.session.author_undo_frontier_sequence
      ? { author_undo_frontier_sequence: workspace.session.author_undo_frontier_sequence }
      : {}),
  };
}

/** The pending projection of the Journal, or of `read` when the caller has a current validated snapshot. */
export async function rebuildPendingProjection(
  workspace: EditorWorkspace, read?: ValidatedJournalSnapshot,
): Promise<PendingEditProjection> {
  const stored = read ?? await readJournalSnapshot(workspace);
  const start = { ...workspace };
  return pendingProjectionFromSnapshot(start, read ?? await validateJournalSnapshot(start, stored));
}

/**
 * Tells if a settled group that the collection did not take can leave the working set with the collected prefix
 * (ADR 0036). No later work needs such a group: its records are resolved, and no record after the prefix binds it.
 */
function closedJournalGroup(snapshot: ValidatedJournalSnapshot, base: EditorBaseSnapshot,
  listed: ReadonlySet<string> = new Set()): ClosedJournalGroup {
  const kept = retainedRecoverySequences(snapshot);
  return (group, later) => {
    const settlement = group.settlement;
    if (group.payload_collection !== undefined || group.reconciliation !== undefined) return false;
    // A group that the author kept for manual re-entry stays: its recovery row needs it.
    if (settlement.kind !== "unsettled" && !kept.has(group.covered_sequence_range.first)
      && closedByRemoval(snapshot, group.frozen_request_body.chapter_id, group.covered_sequence_range.last)) return true;
    // A later record that no group covers and that follows the group binds what the group gives (#2233).
    if (later.some((record) => record.follows_submission_group !== undefined
      && !snapshot.covered.has(record.local_intent_sequence)
      && groupBeforeRun(record, snapshot)?.group?.journal_submission_group_id === group.journal_submission_group_id)) {
      return false;
    }
    // A collected applied group after it in the prefix installs a later base (kind 2 of #1758).
    if (settlement.kind === "applied_receipt_settled") return true;
    if (settlement.kind !== "zero_authority_receipt_settled") return false;
    // A follower group of another Chapter stays open work, because when the Server removes its Chapter, its records can
    // have the only copy of the candidate text, and the closure of the removed Chapter reads them (issue 2211). The
    // retirement takes it, by the rules below, only when the tree of the open listed its Chapter.
    const otherChapter = group.frozen_request_body.chapter_id !== base.chapter_id;
    if (otherChapter && !listed.has(group.frozen_request_body.chapter_id) && snapshot.records.find((record) =>
      record.local_intent_sequence === group.covered_sequence_range.first)?.follows_submission_group !== undefined) {
      return false;
    }
    if (settlement.effect.kind === "no_effect") {
      if (serverHasCandidateText(group)) return true;
      if (!otherChapter) {
        return provenNoEffectAgainstDurableBase(group, snapshot, base);
      }
      // The session base names another Chapter, so the checkpoint of the chain gives the text of the head.
      const proof = noEffectProof(group, snapshot);
      return proof !== undefined && noEffectMatchesCheckpoint(proof);
    }
    const revised = group.frozen_request_body.proposal_target?.revision_id;
    // `proposalSuccessors` maps the revised Revision only for a record that targets it.
    return settlement.effect.kind === "proposal_revised" && revised !== undefined
      && !later.some((record) => record.proposal_target !== undefined
        && (record.proposal_target.revision_id === revised || record.expected_proposal_heads.includes(revised)));
  };
}

/**
 * Tells if the partition of `workspace` has Author Edit work that the Server does not have, by the rule of the working
 * set (ADR 0036): a group that has no payload collection and is not closed, or a record that no other group covers. A
 * load keeps the stored Editor Session when its partition has such work (ADR 0107).
 */
export async function journalHasOpenWork(workspace: EditorWorkspace): Promise<boolean> {
  const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  return chaptersWithOpenWork(snapshot, workspace.session.base_snapshot).size > 0;
}

/**
 * The Chapters of the Author Edit work of the partition that the rule of the working set keeps open (ADR 0036): a
 * group that has no payload collection and is not closed, or a record that no group covers. The value tells if the
 * Chapter has a group whose outcome is not known.
 */
export function chaptersWithOpenWork(snapshot: ValidatedJournalSnapshot, base: EditorBaseSnapshot): Map<string, boolean> {
  const open = new Map<string, boolean>();
  const add = (chapterId: string, unknown: boolean) => { open.set(chapterId, open.get(chapterId) === true || unknown); };
  const work = openJournalWork(snapshot, base);
  for (const group of work.groups) {
    add(group.frozen_request_body.chapter_id,
      group.settlement.kind === "unsettled" || group.reconciliation !== undefined);
  }
  for (const record of work.records) add(record.chapter_object_id, false);
  return open;
}

/**
 * The candidate targets (`proposal_id:operation_id`) with input that the Server does not have: a record that no
 * group covers, or an open group (`chaptersWithOpenWork`) that the Server did not apply. A group that revised the
 * Proposal, or that changed nothing, can stay open only for the records that follow it.
 */
function openCandidateTargets(snapshot: ValidatedJournalSnapshot, base: EditorBaseSnapshot): Set<string> {
  const work = openJournalWork(snapshot, base);
  // The recovery list has the text that the author kept.
  const kept = retainedRecoverySequences(snapshot);
  const serverHas = ({ settlement }: JournalSubmissionGroup) => settlement.kind === "applied_receipt_settled"
    || (settlement.kind === "zero_authority_receipt_settled"
      && (settlement.effect.kind === "proposal_revised" || settlement.effect.kind === "no_effect"));
  const targets = [...work.groups.filter((group) => !serverHas(group) && !kept.has(group.covered_sequence_range.last))
    .map((group) => group.frozen_request_body.proposal_target), ...work.records.filter((record) =>
    !kept.has(record.local_intent_sequence)).map((record) => record.proposal_target)];
  return new Set(targets.flatMap((target) => target ? [`${target.proposal_id}:${target.operation_id}`] : []));
}

/** The groups and the records that the rule of the working set keeps open (ADR 0036). */
function openJournalWork(snapshot: ValidatedJournalSnapshot, base: EditorBaseSnapshot) {
  const closed = closedJournalGroup(snapshot, base);
  return {
    groups: snapshot.groups.filter((group) => group.payload_collection === undefined && !closed(group,
      snapshot.records.filter((record) => record.local_intent_sequence > group.covered_sequence_range.last))),
    records: snapshot.records.filter((record) => !snapshot.covered.has(record.local_intent_sequence)),
  };
}

async function prepareJournalAppend(workspace: EditorWorkspace) {
  const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  if (await retireCollectedJournalPrefix(workspace, snapshot,
    closedJournalGroup(snapshot, workspace.session.base_snapshot, workspace.listedChapters),
    (record) => closedByRemoval(snapshot, record.chapter_object_id, record.local_intent_sequence))) {
    return validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  }
  return snapshot;
}

type ResultingBlock = {
  manuscript_block_id: string;
  text: string;
  block_kind?: "paragraph" | "heading";
  first_line?: ManuscriptBlock["first_line"];
};

/** The parts of one Block edit that differ by edit kind. */
type BlockEdit = {
  /** Gives the primitives of the edit on `projection`. It throws when the edit is over a limit. */
  primitives: (projection: PendingEditProjection) => AuthorEditPrimitive[];
  from: number;
  to: number;
  extraUtf8: string;
  inputOrigin: InputOrigin;
  resultingBody: string;
  /** The Blocks that the editor shows after the edit. When they are given, the applied primitives must give them. */
  resultingBlocks?: readonly ResultingBlock[] | undefined;
  /** Whether the comparison with `resultingBlocks` includes the Block kind. */
  compareBlockKind?: true;
  undoGroupId?: string | undefined;
  createdAt?: string | undefined;
};

function sameResultingBlocks(
  expected: readonly ManuscriptBlock[],
  resulting: readonly ResultingBlock[],
  compareBlockKind: boolean,
): boolean {
  // The first line is always in the comparison: each edit keeps, moves, or removes it by its rule (ADR 0126).
  const shape = (block: ResultingBlock, blockKind: ResultingBlock["block_kind"]) => compareBlockKind
    ? { manuscript_block_id: block.manuscript_block_id, block_kind: blockKind, text: block.text,
      first_line: block.first_line ?? null }
    : { manuscript_block_id: block.manuscript_block_id, text: block.text, first_line: block.first_line ?? null };
  return JSON.stringify(expected.map((block) => shape(block, block.block_kind)))
    === JSON.stringify(resulting.map((block) => shape(block, block.block_kind ?? "paragraph")));
}

/** Stores one Author Edit unit for `edit`, or throws when its primitives do not give `edit.resultingBlocks`. */
async function persistBlockEdit(
  workspace: EditorWorkspace,
  edit: BlockEdit,
  cryptoImpl: Crypto,
): Promise<PendingEditProjection> {
  const snapshot = await prepareJournalAppend(workspace);
  const projection = pendingProjectionFromSnapshot(workspace, snapshot);
  const primitives = edit.primitives(projection);
  const expectedBlocks = cloneBlocks(projection.blocks);
  for (const primitive of primitives) {
    applyAuthorEditPrimitive(expectedBlocks, primitive);
  }
  if (edit.resultingBlocks !== undefined
    && !sameResultingBlocks(expectedBlocks, edit.resultingBlocks, edit.compareBlockKind === true)) {
    throw new Error("Local Edit Journal reconstruction failed");
  }
  return persistAuthorEditUnit(workspace, {
    snapshot,
    projection,
    authorEditUnit: {
      normalized_primitives: primitives,
      selection_snapshot: {
        coordinate_profile: "storyos.editor.utf16-code-unit.v1",
        from: edit.from,
        to: edit.to,
      },
    },
    expectedBody: flattenChapterBody(expectedBlocks),
    expectedBlocks,
    extraUtf8: edit.extraUtf8,
    resultingBody: edit.resultingBody,
    inputOrigin: edit.inputOrigin,
    undoGroupId: edit.undoGroupId,
    createdAt: edit.createdAt,
  }, cryptoImpl);
}

/** A selection replacement in one Block. The Blocks of the editor are not compared. */
function replaceSelectionEdit(edit: ReplaceSelectionEdit): BlockEdit {
  return {
    primitives: (projection) => {
      const targetId = edit.manuscript_block_id
        ?? (projection.blocks.length === 1 ? projection.blocks[0]?.manuscript_block_id : undefined);
      if (targetId === undefined || !UUID.test(targetId)) {
        throw new Error("Local Edit Journal limit failed");
      }
      return [{
        kind: "replace_block_selection",
        manuscript_block_id: targetId ?? "",
        from: edit.from,
        to: edit.to,
        text: edit.text,
      }];
    },
    from: edit.from,
    to: edit.to,
    extraUtf8: edit.text,
    inputOrigin: edit.inputOrigin ?? "typing",
    resultingBody: edit.resultingBody,
    undoGroupId: edit.undoGroupId,
    createdAt: edit.createdAt,
  };
}

export interface CandidateSelectionEdit {
  kind: "candidate_selection";
  target: AuthorEditProposalTarget;
  expectedProposalHeads: string[];
  priorText: string;
  from: number;
  to: number;
  text: string;
  resultingBody: string;
  inputOrigin?: InputOrigin;
  undoGroupId?: string;
  createdAt?: string;
}

async function persistCandidateSelection(
  workspace: EditorWorkspace,
  candidateEdit: CandidateSelectionEdit,
  cryptoImpl: Crypto = globalThis.crypto,
): Promise<PendingEditProjection> {
  const snapshot = await prepareJournalAppend(workspace);
  const projection = pendingProjectionFromSnapshot(workspace, snapshot);
  // Input on the settled Revision of a run that follows a group keeps the stored Revision of that run.
  const run = snapshot.records.at(-1);
  const edit = run?.follows_submission_group !== undefined && !snapshot.covered.has(run.local_intent_sequence)
    && run.proposal_target?.proposal_id === candidateEdit.target.proposal_id
    && run.proposal_target.operation_id === candidateEdit.target.operation_id
    && latestRevision(proposalSuccessors(snapshot.groups), run.proposal_target.revision_id)
      === candidateEdit.target.revision_id
    ? { ...candidateEdit, target: run.proposal_target, expectedProposalHeads: run.expected_proposal_heads }
    : candidateEdit;
  const matchingRecords = snapshot.records.filter((record) =>
    JSON.stringify(record.proposal_target) === JSON.stringify(edit.target)
    && !snapshot.covered.has(record.local_intent_sequence));
  const latest = matchingRecords.at(-1);
  const priorText = latest === undefined ? edit.priorText
    : snapshot.bodyBySequence.get(latest.local_intent_sequence);
  if (priorText === undefined || priorText !== edit.priorText
    || !edit.expectedProposalHeads.includes(edit.target.revision_id)
    || edit.expectedProposalHeads.some((head) => !UUID.test(head))
    || edit.expectedProposalHeads.length !== new Set(edit.expectedProposalHeads).size) {
    throw new Error("Candidate input is stale");
  }
  const primitive: AuthorEditPrimitive = {
    kind: "replace_selection", from: edit.from, to: edit.to, text: edit.text,
  };
  const expectedBlocks = applyAuthorEditPrimitiveOnCopy([{
    manuscript_block_id: edit.target.manuscript_block_id,
    block_kind: "paragraph", text: priorText,
  }], primitive);
  return persistAuthorEditUnit(workspace, {
    snapshot, projection,
    authorEditUnit: {
      normalized_primitives: [primitive],
      selection_snapshot: {
        coordinate_profile: "storyos.editor.utf16-code-unit.v1",
        from: edit.from, to: edit.to,
      },
    },
    expectedBody: expectedBlocks[0]!.text,
    expectedBlocks,
    extraUtf8: edit.text,
    resultingBody: edit.resultingBody,
    inputOrigin: edit.inputOrigin ?? "typing",
    undoGroupId: edit.undoGroupId,
    createdAt: edit.createdAt,
    candidate: {
      target: edit.target,
      expectedProposalHeads: edit.expectedProposalHeads,
      checkpointText: latest === undefined ? edit.priorText
        : snapshot.payloadChains.find((chain) => chain.payload_chain_id
          === latest.payload_chain_ref)?.checkpoint_ref.materialized_payload ?? "",
      priorText,
    },
  }, cryptoImpl);
}

/** The latest journaled text of each Proposal operation, keyed `proposal:operation`, with the Revisions that its records target. */
export const candidateTextsFromJournal = async (workspace: EditorWorkspace) =>
  candidateTexts(await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace)));

function candidateTexts(snapshot: ValidatedJournalSnapshot): Map<string, { revisions: string[]; text: string }> {
  const retained = retainedRecoverySequences(snapshot);
  const successors = proposalSuccessors(snapshot.groups);
  const texts = new Map<string, { revisions: string[]; text: string }>();
  for (const record of snapshot.records) {
    const target = record.proposal_target;
    const text = snapshot.bodyBySequence.get(record.local_intent_sequence);
    if (target === undefined || text === undefined || retained.has(record.local_intent_sequence)
      || closedByRemoval(snapshot, record.chapter_object_id, record.local_intent_sequence)) continue;
    const key = `${target.proposal_id}:${target.operation_id}`;
    const revisions = texts.get(key)?.revisions ?? [];
    // A save of another part of the Proposal makes a Revision with the same text of this part.
    texts.set(key, { revisions: [...new Set([...revisions, ...revisionsFrom(successors, target.revision_id)])], text });
  }
  return texts;
}

/** The row of each candidate with input that the Server does not have. `memory` has the later input that is not in the Journal. */
export function openCandidateTexts({ partition, session }: EditorWorkspace, snapshot: ValidatedJournalSnapshot,
  memory: ShownText["candidates"] = new Map()): EarlierJournalText[] {
  const open = openCandidateTargets(snapshot, session.base_snapshot);
  const texts = new Map([...candidateTexts(snapshot)].filter(([key]) => open.has(key)).map(([key, { text }]) => [key, text]));
  return [...new Map([...texts, ...memory])].map(([key, text]) => {
    const [proposal_id, operation_id] = key.split(":") as [string, string];
    return unsavedText(partition, text, { proposal_id, operation_id });
  });
}

/** The Journal has no place for one more input until its settled records leave the working set (ADR 0036). */
export class JournalFullError extends Error {
  constructor() { super("Local Edit Journal schema or partition is incompatible"); }
}

async function persistAuthorEditUnit(
  workspace: EditorWorkspace,
  edit: {
    snapshot: ValidatedJournalSnapshot;
    projection: PendingEditProjection;
    authorEditUnit: AuthorEditUnit;
    expectedBody: string;
    expectedBlocks: ManuscriptBlock[];
    extraUtf8: string;
    resultingBody: string;
    inputOrigin: InputOrigin;
    undoGroupId?: string | undefined;
    createdAt?: string | undefined;
    candidate?: {
      target: AuthorEditProposalTarget;
      expectedProposalHeads: string[];
      checkpointText: string;
      priorText: string;
    };
  },
  cryptoImpl: Crypto,
): Promise<PendingEditProjection> {
  const createdAt = edit.createdAt ?? new Date().toISOString();
  const inputOrigin = edit.inputOrigin;
  const undoGroupId = edit.undoGroupId ?? uuidV7(cryptoImpl);
  const { snapshot, projection } = edit;
  const baseBlocks = workspace.session.base_snapshot.materialized_revision.blocks;
  if (baseBlocks.length === 0
    || baseBlocks.some((block) =>
      block.block_kind !== "paragraph" && block.block_kind !== "heading"
      || !UUID.test(block.manuscript_block_id))
    || flattenChapterBody(baseBlocks)
      !== workspace.session.base_snapshot.materialized_revision.body) {
    throw new Error("Local Edit Journal limit failed");
  }
  if (!INPUT_ORIGINS.has(inputOrigin)
    || !UUID.test(undoGroupId)
    || typeof createdAt !== "string"
    || Number.isNaN(Date.parse(createdAt))
    || new Date(Date.parse(createdAt)).toISOString() !== createdAt
    || typeof edit.resultingBody !== "string"
    || edit.resultingBody !== edit.expectedBody
    || new TextEncoder().encode(edit.extraUtf8).byteLength > workspace.maxJsonStringUtf8Bytes
    || new TextEncoder().encode(edit.resultingBody).byteLength
      > workspace.maxJsonStringUtf8Bytes
    // A decision with no known result. After a save that stopped the editor, a record can still follow its group.
    || projection.author_edit_unsettled_intent_count !== undefined) {
    throw new Error("Local Edit Journal limit failed");
  }
  const base = workspace.session.base_snapshot;
  const completedIntentRecordId = uuidV7(cryptoImpl);
  const patchId = uuidV7(cryptoImpl);
  const authorEditUnit = edit.authorEditUnit;
  if (authorEditUnit.normalized_primitives.length < 1
    || authorEditUnit.normalized_primitives.length > AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES) {
    throw new Error("Local Edit Journal limit failed");
  }
  const expectedBody = edit.expectedBody;
  const [payloadDigest, resultingPayloadDigest, candidateCheckpointDigest] = await Promise.all([
    digestJournalValue(authorEditUnit, cryptoImpl),
    digestJournalValue(edit.resultingBody, cryptoImpl),
    edit.candidate === undefined ? Promise.resolve(undefined)
      : digestJournalValue(edit.candidate.checkpointText, cryptoImpl),
  ]);
  const coveredSequences = snapshot.covered;
  const frozenGroup = snapshot.groups.find((group) => group.settlement?.kind === "unsettled");
  const lastRecord = snapshot.records.at(-1);
  // Input while a group is unsettled, or after records that follow it, follows the latest group. Input after a group
  // that stopped the editor follows it too, so its text goes on from the text of that group (#2567).
  const stopped = projection.save_state === "needs_attention";
  const followsGroup = stopped || frozenGroup !== undefined || snapshot.records.some((record) =>
    record.follows_submission_group !== undefined && !coveredSequences.has(record.local_intent_sequence));
  const latestGroup = [...snapshot.groups].sort((left, right) =>
    right.covered_sequence_range.first - left.covered_sequence_range.first)[0];
  const followerCheckpoint = followsGroup ? edit.candidate?.priorText ?? blocksMaterialization(projection) : undefined;
  const followerCheckpointDigest = followerCheckpoint === undefined ? undefined
    : await digestJournalValue(followerCheckpoint, cryptoImpl);
  const transaction = workspace.database.transaction(
    ["metadata", "partitions", "payload_chains", "intents", "submission_groups"],
    "readwrite",
    // Keep the latest persist through renderer reload. Chrome can drop a non-strict write.
    { durability: "strict" },
  );
  const recoveryPromise = readRecoveryDispositions(transaction, workspace);
  const metadata = transaction.objectStore("metadata");
  const intents = transaction.objectStore("intents");
  const chainStore = transaction.objectStore("payload_chains");
  const groupStore = transaction.objectStore("submission_groups");
  const partitionId = workspace.partition.journal_partition_id;
  // Collected rows change only when they leave the working index, so their keys prove them.
  const openRecords = snapshot.records.filter((record) => record.author_edit_unit !== undefined);
  const openChains = snapshot.payloadChains.filter((chain) =>
    chain.payload_collection?.kind !== "collected");
  const openGroups = snapshot.groups.filter((group) =>
    group.payload_collection?.kind !== "collected");
  const workingKeys = (store: IDBObjectStore) => requestResult(store.index("working_partition")
    .getAllKeys(partitionId, MAX_WORKING_JOURNAL_ITEMS + 1)) as Promise<IDBValidKey[]>;
  const [schemaValue, partition, currentValue, watermarkValue, activeBaseValue,
    recordKeys, chainKeys, groupKeys, durableOpenRecords, chains, durableOpenGroups,
    storedFencesValue, boundaryValue] =
    await Promise.all([
      requestResult(metadata.get("schema")),
      requestResult(transaction.objectStore("partitions").get(partitionId)),
      requestResult(metadata.get("local_intent_sequence")),
      requestResult(metadata.get(`durable_high_watermark:${partitionId}`)),
      requestResult(metadata.get(`active_base:${partitionId}`)),
      workingKeys(intents),
      workingKeys(chainStore),
      workingKeys(groupStore),
      Promise.all(openRecords.map((record) =>
        requestResult(intents.get([partitionId, record.local_intent_sequence])))),
      Promise.all(openChains.map((chain) =>
        requestResult(chainStore.get(chain.payload_chain_id)))) as Promise<JournalPayloadChain[]>,
      Promise.all(openGroups.map((group) =>
        requestResult(groupStore.get(group.journal_submission_group_id)))),
      requestResult(metadata.get(`collection_fences:${partitionId}`)),
      requestResult(metadata.get(`working_boundary:${partitionId}`)),
    ]);
  const schema = schemaValue as { version?: unknown } | undefined;
  const activeBase = activeBaseValue as { value?: unknown } | undefined;
  const durableWatermark = watermarkValue as JournalSnapshot["watermark"];
  const storedFences = storedFencesValue as { value?: unknown[] } | undefined;
  const fences = storedFences?.value ?? [];
  const current = currentValue as { value?: number } | undefined;
  const currentSequence = current?.value ?? 0;
  // The allocator is Project-wide. Another partition can advance it without
  // changing this partition's complete, linked projection history.
  const dispositions = await recoveryPromise;
  if (JSON.stringify(dispositions) !== JSON.stringify(snapshot.localRecovery ?? [])
    || !Number.isSafeInteger(currentSequence) || currentSequence < (snapshot.watermark?.value ?? 0)
    || JSON.stringify((boundaryValue as { value?: unknown } | undefined)?.value)
      !== JSON.stringify(snapshot.workingBoundary)
    || JSON.stringify(durableWatermark) !== JSON.stringify(snapshot.watermark)
    || JSON.stringify(activeBase?.value) !== JSON.stringify(snapshot.activeBase)
    || JSON.stringify(recordKeys) !== JSON.stringify(snapshot.records.map((record) =>
      [record.journal_partition_id, record.local_intent_sequence]))
    || JSON.stringify(chainKeys) !== JSON.stringify(snapshot.payloadChains.map((chain) =>
      chain.payload_chain_id))
    || JSON.stringify(groupKeys) !== JSON.stringify(snapshot.groups.map((group) =>
      group.journal_submission_group_id).sort())
    || JSON.stringify(durableOpenRecords) !== JSON.stringify(openRecords)
    || JSON.stringify(chains) !== JSON.stringify(openChains)
    || JSON.stringify(durableOpenGroups) !== JSON.stringify(openGroups)
    || JSON.stringify(fences) !== JSON.stringify(snapshot.fences)) {
    transaction.abort();
    throw new Error("Local Edit Journal changed before append");
  }
  const openRun = followsGroup ? [] : snapshot.records.filter((record) =>
    record.base_snapshot_id === base.snapshot_id
      && !coveredSequences.has(record.local_intent_sequence))
    .sort((left, right) => left.local_intent_sequence - right.local_intent_sequence);
  const priorRecord = openRun.at(-1);
  // A record joins a run only when one Author Edit can have the run with it (ADR 0136), so that each group of the
  // freeze is one whole run. A record whose payload a group collected is in no later request.
  const heads = (edit.candidate?.expectedProposalHeads ?? base.proposal_head_revision_ids).length;
  const runFits = (run: readonly JournalIntentRecord[]) =>
    authorEditFits([...run.flatMap((record) => record.author_edit_unit ?? []), authorEditUnit], heads);
  const adjacentElapsed = priorRecord
    ? Date.parse(createdAt) - Date.parse(priorRecord.created_at)
    : 0;
  if (priorRecord && (adjacentElapsed < 0
    || adjacentElapsed > AUTHOR_EDIT_BATCH_IDLE_MS
    || HARD_BOUNDARY_INPUT_ORIGINS.has(priorRecord.input_origin)
    || HARD_BOUNDARY_INPUT_ORIGINS.has(inputOrigin)
    || priorRecord.undo_group_binding.undo_group_id !== undoGroupId
    || !runFits(openRun))) {
    transaction.abort();
    throw new Error("Local Edit Journal requires prior group settlement");
  }
  if (recordKeys.length >= MAX_WORKING_JOURNAL_ITEMS || chainKeys.length >= MAX_WORKING_JOURNAL_ITEMS) {
    transaction.abort();
    throw new JournalFullError();
  }
  const sequence = currentSequence + 1;
  if (schema?.version !== JOURNAL_DATABASE_VERSION
    || JSON.stringify(partition) !== JSON.stringify(workspace.partition)
    || JSON.stringify(activeBase?.value) !== JSON.stringify(base)
    || groupKeys.length > MAX_WORKING_JOURNAL_ITEMS
    || !Number.isSafeInteger(sequence)) {
    transaction.abort();
    throw new Error("Local Edit Journal schema or partition is incompatible");
  }
  const retainedChains = new Set((snapshot.localRecovery ?? []).flatMap((item) => item.chains.map((chain) => chain.payload_chain_id)));
  const activeChains = chains.filter((chain) => !retainedChains.has(chain.payload_chain_id));
  // Each run of records that follow a group has its own chain, so each later group collects alone.
  const followerChain = followsGroup && lastRecord?.follows_submission_group !== undefined
    && !coveredSequences.has(lastRecord.local_intent_sequence)
    ? activeChains.find((chain) => chain.payload_chain_id === lastRecord.payload_chain_ref) : undefined;
  const runFirst = followerChain && snapshot.records.find((item) =>
    item.payload_chain_ref === followerChain.payload_chain_id);
  // Input after a settled group starts a new chain, also when the base did not change.
  const baseChains = activeChains.filter((chain) => isOpenPayloadChainForBase(chain, base.snapshot_id,
    edit.candidate?.target) && !coveredSequences.has(chain.ordered_patch_refs.at(-1)?.local_intent_sequence ?? 0));
  const expectedProposalHeads = edit.candidate?.expectedProposalHeads ?? base.proposal_head_revision_ids;
  const ownership = edit.candidate === undefined ? base.observed_ownership_partition : "mixed";
  // The fields of this record that decide whether it continues the run.
  const probe: JournalIntentRecord | undefined = lastRecord && { ...lastRecord, input_origin: inputOrigin,
    created_at: createdAt, undo_group_binding: { kind: "direct_author_input", undo_group_id: undoGroupId },
    base_snapshot_id: base.snapshot_id, base_activity_position: base.project_activity_position,
    target_refs: base.target_refs, expected_authoritative_heads: [base.authoritative_head_revision_id],
    expected_proposal_heads: expectedProposalHeads, observed_ownership_partition: ownership,
    proposal_anchors: [] };
  if (probe !== undefined && edit.candidate === undefined) delete probe.proposal_target;
  else if (probe !== undefined) probe.proposal_target = edit.candidate!.target;
  const existingPayloadChain = followsGroup
    ? followerChain !== undefined && mayAppendJournalSubmissionRecord(runFirst!, lastRecord!, probe!)
      && runFits(snapshot.records.filter((record) => record.payload_chain_ref === followerChain.payload_chain_id
        && !coveredSequences.has(record.local_intent_sequence)))
      ? followerChain : undefined
    : baseChains.at(0);
  if ((!followsGroup && baseChains.length > 1)
    || (existingPayloadChain?.ordered_patch_refs.length ?? 0) >= AUTHOR_EDIT_MAX_UNITS) {
    transaction.abort();
    throw new Error("Local Edit Journal limit failed");
  }
  const isNewChain = existingPayloadChain === undefined;
  const payloadChain: JournalPayloadChain = existingPayloadChain ?? {
      working_set_partition_id: partitionId,
    payload_chain_id: uuidV7(cryptoImpl),
      journal_partition_id: partitionId,
      checkpoint_ref: {
        chapter_object_id: base.chapter_id,
        materialized_payload: followerCheckpoint ?? edit.candidate?.checkpointText ?? checkpointMaterialization(base),
        materialized_payload_digest: followerCheckpoint !== undefined
          ? followerCheckpointDigest!
          : edit.candidate === undefined
          ? base.materialized_payload_digest
          : candidateCheckpointDigest!,
        source_snapshot_id: base.snapshot_id,
        source_heads: [base.authoritative_head_revision_id],
        ...(edit.candidate === undefined ? {} : {
          proposal_target: edit.candidate.target,
          proposal_head_revision_ids: edit.candidate.expectedProposalHeads,
        }),
      },
      ordered_patch_refs: [],
    };
  payloadChain.ordered_patch_refs.push({
    patch_id: patchId,
    completed_intent_record_id: completedIntentRecordId,
    local_intent_sequence: sequence,
    normalized_primitives: authorEditUnit.normalized_primitives,
    resulting_payload_digest: resultingPayloadDigest,
  });
  const record: JournalIntentRecord = {
    working_set_partition_id: partitionId,
    completed_intent_record_id: completedIntentRecordId,
    local_intent_sequence: sequence,
    journal_partition_id: partitionId,
    project_scope: workspace.partition.project_scope,
    editor_session_id: workspace.partition.editor_session_id,
    limit_profile_revision: workspace.partition.limit_profile_revision,
    batch_policy_revision: AUTHOR_EDIT_BATCH_POLICY_REVISION,
    input_origin: inputOrigin,
    chapter_object_id: base.chapter_id,
    base_snapshot_id: base.snapshot_id,
    base_activity_position: base.project_activity_position,
    target_refs: base.target_refs,
    expected_authoritative_heads: [base.authoritative_head_revision_id],
    expected_proposal_heads: expectedProposalHeads,
    ...(edit.candidate === undefined ? {} : { proposal_target: edit.candidate.target }),
    proposal_anchors: [],
    observed_ownership_partition: ownership,
    ...(followsGroup ? { follows_submission_group: {
      journal_submission_group_id: latestGroup!.journal_submission_group_id } } : {}),
    author_edit_unit: authorEditUnit,
    retry_source: { kind: "fresh_editor_intent" },
    editor_contract_revision: EDITOR_CONTRACT_REVISION,
    undo_group_binding: { kind: "direct_author_input", undo_group_id: undoGroupId },
    payload_chain_ref: payloadChain.payload_chain_id,
    payload_digest: payloadDigest,
    projection_dependency: { snapshot_id: base.snapshot_id, prior_sequence: snapshot.watermark?.value ?? 0 },
    created_at: createdAt,
  };
  metadata.put({ key: "local_intent_sequence", value: sequence });
  metadata.put({ key: `durable_high_watermark:${partitionId}`, value: sequence });
  if (isNewChain) transaction.objectStore("payload_chains").add(payloadChain);
  else transaction.objectStore("payload_chains").put(payloadChain);
  intents.add(record);
  await transactionResult(transaction);
  const target = edit.candidate?.target;
  const proposals = target === undefined ? projection.unsettled_proposals : { ...projection.unsettled_proposals,
    [target.proposal_id]: new Set([...projection.unsettled_proposals?.[target.proposal_id] ?? [],
      ...revisionsFrom(proposalSuccessors(snapshot.groups), target.revision_id)]) };
  return {
    body: edit.candidate === undefined ? expectedBody : projection.body,
    blocks: edit.candidate === undefined ? cloneBlocks(edit.expectedBlocks) : projection.blocks,
    save_state: stopped ? "needs_attention" : "saving",
    unsettled_intent_count: projection.unsettled_intent_count + 1,
    ...(edit.candidate === undefined || projection.chapter_text_unsettled ? { chapter_text_unsettled: true as const } : {}),
    ...(proposals === undefined ? {} : { unsettled_proposals: proposals }),
    ...(projection.requires_local_reconfirmation ? { requires_local_reconfirmation: true } : {}),
    authoritative_revision_id: projection.authoritative_revision_id,
    ...(projection.author_undo_frontier_sequence
      ? { author_undo_frontier_sequence: projection.author_undo_frontier_sequence }
      : {}),
  };
}

type EditInputFields = { inputOrigin?: InputOrigin; undoGroupId?: string; createdAt?: string };

/** One author edit for the Journal. An edit without `kind` replaces a selection. */
export type JournalAuthorEdit =
  | ReplaceSelectionEdit
  | (CapturedManuscriptEdit & EditInputFields)
  | CandidateSelectionEdit;

/** Appends one author edit to the Journal and returns the Pending Edit Projection after the append. */
export async function appendAuthorEdit(
  workspace: EditorWorkspace,
  edit: JournalAuthorEdit,
  cryptoImpl: Crypto = globalThis.crypto,
): Promise<PendingEditProjection> {
  if (!("kind" in edit)) return persistBlockEdit(workspace, replaceSelectionEdit(edit), cryptoImpl);
  if (edit.kind === "candidate_selection") return persistCandidateSelection(workspace, edit, cryptoImpl);
  if (edit.kind === "replace_block_selection") {
    return persistBlockEdit(workspace, replaceSelectionEdit(edit), cryptoImpl);
  }
  const input = { resultingBody: edit.resultingBody, resultingBlocks: edit.resultingBlocks,
    undoGroupId: edit.undoGroupId, createdAt: edit.createdAt };
  switch (edit.kind) {
    case "split_block": return persistBlockEdit(workspace, {
      ...input,
      primitives: () => [{
        kind: "split_block",
        manuscript_block_id: edit.manuscript_block_id,
        offset: edit.offset,
        new_manuscript_block_id: edit.new_manuscript_block_id,
      }],
      from: edit.offset,
      to: edit.offset,
      extraUtf8: edit.new_manuscript_block_id,
      inputOrigin: edit.inputOrigin ?? "split_block",
    }, cryptoImpl);
    case "join_blocks": return persistBlockEdit(workspace, {
      ...input,
      primitives: () => [{
        kind: "join_blocks",
        left_manuscript_block_id: edit.left_manuscript_block_id,
        right_manuscript_block_id: edit.right_manuscript_block_id,
      }],
      from: edit.caret,
      to: edit.caret,
      extraUtf8: "",
      inputOrigin: edit.inputOrigin ?? "join_blocks",
    }, cryptoImpl);
    case "move_block": return persistBlockEdit(workspace, {
      ...input,
      primitives: () => [{
        kind: "move_block",
        manuscript_block_id: edit.manuscript_block_id,
        to_index: edit.to_index,
      }],
      from: 0,
      to: 0,
      extraUtf8: "",
      inputOrigin: edit.inputOrigin ?? "move_block",
      compareBlockKind: true,
    }, cryptoImpl);
    case "retype_block": return persistBlockEdit(workspace, {
      ...input,
      primitives: () => [{
        kind: "retype_block",
        manuscript_block_id: edit.manuscript_block_id,
        block_kind: edit.block_kind,
      }],
      from: 0,
      to: 0,
      extraUtf8: "",
      inputOrigin: edit.inputOrigin ?? "retype_block",
      compareBlockKind: true,
    }, cryptoImpl);
    case "set_first_line": return persistBlockEdit(workspace, {
      ...input,
      primitives: () => [{
        kind: "set_first_line",
        manuscript_block_id: edit.manuscript_block_id,
        ...edit.first_line === undefined ? {} : { first_line: edit.first_line },
      }],
      from: 0,
      to: 0,
      extraUtf8: "",
      inputOrigin: edit.inputOrigin ?? "set_first_line",
    }, cryptoImpl);
    case "contiguous_replacement": return persistBlockEdit(workspace, {
      ...input,
      primitives: () => {
        const primitives = edit.primitives.map((primitive): AuthorEditPrimitive => primitive);
        if (primitives.length < 1 || primitives.length > AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES) {
          throw new Error("Local Edit Journal limit failed");
        }
        return primitives;
      },
      from: edit.from,
      to: edit.to,
      extraUtf8: "",
      inputOrigin: edit.inputOrigin ?? "selection_replacement",
      ...edit.primitives.some((primitive) => primitive.kind === "retype_block") ? { compareBlockKind: true } : {},
    }, cryptoImpl);
  }
}

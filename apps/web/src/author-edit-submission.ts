import {
  applyAuthorEdit,
  digestApplyAuthorEdit,
  getEditorSession,
  RELEASE_1_OPERATIONS,
  StoryOSProtocolError,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  ApplyAuthorEditRequest,
  ApplyAuthorEditResponse,
  GetEditorSessionResponse,
  ManuscriptBlock,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  APPLY_AUTHOR_EDIT_RESPONSE_SCHEMAS,
  commitOutcomeQueryWithGroup,
  commitStrongerGroup,
  markOutcomeQueryUnresolved,
  reconcileLostAcknowledgement,
} from "./author-edit-outcome-reconciliation.ts";
import type { DurableOutcomeQuery }
  from "./author-edit-outcome-reconciliation.ts";
import type {
  EditorWorkspace,
  JournalCoverage,
  JournalIntentRecord,
  JournalSubmissionGroup,
  JournalTurn,
  PendingEditProjection,
} from "./editor-types.ts";
import {
  AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES,
  AUTHOR_EDIT_MAX_UNITS,
  AUTHOR_EDIT_MAX_WIRE_BODY_BYTES,
} from "./author-edit-limit.ts";
import {
  AUTHOR_EDIT_BATCH_POLICY_REVISION,
  JOURNAL_DATABASE_VERSION,
  boundJournalRecord,
  digestSubmissionCoverage,
  mayAppendJournalSubmissionRecord,
  recordTargetsCurrentBase,
  rebuildPendingProjection,
  readJournalSnapshot,
  sameProposalHeads,
  validateJournalSnapshot,
} from "./local-edit-journal.ts";
import {
  beginExactRetry,
  commitProtectedTransportSend,
  readSendCapsule,
  takeBackFirstSend,
} from "./protected-transport-capsule.ts";
import { applyAuthorEditPrimitive } from "./author-edit-primitive.ts";
import { finishTransportAttempt } from "./acceptance-transport.ts";
import { isNoAnswer, NoAnswerError } from "./no-answer.ts";
import { commandRefusalCode, refusedByStoryOS } from "./refused-command.ts";
import { uuidV7 } from "./client-identity.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { hasVersion5Request } from "./journal-version.ts";

const U64 = /^(?:0|[1-9][0-9]{0,19})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const boundedU64 = (value: unknown): value is string => typeof value === "string" && U64.test(value)
  && BigInt(value) <= 18446744073709551615n;
const positiveU64 = (value: unknown): value is string => boundedU64(value) && BigInt(value) > 0n;

/** The answer of `request`, or a `NoAnswerError`. */
const answerOf = <Answer>(request: Promise<Answer>): Promise<Answer> => request.catch((error: unknown) => {
  throw isNoAnswer(error) ? new NoAnswerError("The request of a save got no answer", { cause: error }) : error;
});

const RATE_LIMITED = 429;
const statusOf = (error: unknown): unknown => error instanceof StoryOSProtocolError ? error.status : undefined;
const REFUSED_BEFORE_ISSUE: readonly (string | undefined)[] = ["invalid_request", "authentication_required",
  "request_site_refused", "resource_unavailable", "upgrade_required", "payload_too_large", "unsupported_content_type",
  "invalid_request_shape", "command_target_refused", "challenge_rate_limited"];
/**
 * Tells if StoryOS refused this copy of the save before it issued the Challenge, so this copy changed nothing (ADR 0160).
 * The answer tells nothing about another copy. A code that the Server also gives after the issue is not in the list.
 */
const changedNothing = (error: unknown): boolean =>
  refusedByStoryOS(error) && REFUSED_BEFORE_ISSUE.includes(commandRefusalCode(error));
/**
 * Tells if the save does not fit its Editor Session, for example after a new login. The Server keeps no row of the key, so the
 * outcome stays 404, and only the close ends the save (ADR 0163).
 */
const bindingRefused = (error: unknown): boolean =>
  refusedByStoryOS(error) && commandRefusalCode(error) === "idempotency_binding_conflict";

async function canonicalBodyDigest(body: string, cryptoImpl: Crypto): Promise<string> {
  const digest = new Uint8Array(await cryptoImpl.subtle.digest(
    "SHA-256", new TextEncoder().encode(body),
  ));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function validateFrozenGroup(
  group: JournalSubmissionGroup,
  workspace: EditorWorkspace,
  records: JournalIntentRecord[],
  cryptoImpl: Crypto,
): Promise<void> {
  const request = group.frozen_request_body;
  const firstRecord = records[0]!;
  const [requestDigest, coverageDigest] = await Promise.all([
    digestApplyAuthorEdit(group.frozen_request_body, cryptoImpl),
    digestSubmissionCoverage({ ordered_coverage: group.ordered_coverage,
      covered_sequence_range: group.covered_sequence_range }, cryptoImpl),
  ]);
  if (group.journal_partition_id !== workspace.partition.journal_partition_id
    || !UUID.test(group.journal_submission_group_id ?? "")
    || JSON.stringify(group.project_scope) !== JSON.stringify(workspace.partition.project_scope)
    || group.editor_session_id !== workspace.partition.editor_session_id
    || group.batch_policy_revision !== AUTHOR_EDIT_BATCH_POLICY_REVISION
    || group.action_class !== "direct_editor_action"
    || group.api_major !== 1
    || group.method !== RELEASE_1_OPERATIONS.applyAuthorEdit.method
    || group.route_template !== RELEASE_1_OPERATIONS.applyAuthorEdit.routeTemplate
    || (group.command_schema !== RELEASE_1_OPERATIONS.applyAuthorEdit.requestSchema && !hasVersion5Request(group))
    || group.command_kind !== "applyAuthorEdit"
    || group.digest_profile !== "storyos.command.applyAuthorEdit.jcs.v1"
    || !UUID.test(group.idempotency_key ?? "")
    || group.settlement?.kind !== "unsettled"
    || records.length === 0
    || records.length > AUTHOR_EDIT_MAX_UNITS
    || group.ordered_coverage?.length !== records.length
    || group.covered_sequence_range?.first !== firstRecord.local_intent_sequence
    || group.covered_sequence_range?.last !== records.at(-1)!.local_intent_sequence
    || request?.command_schema !== group.command_schema
    || request?.editor_session_id !== workspace.partition.editor_session_id
    || request?.chapter_id !== firstRecord.chapter_object_id
    || request?.expected_authoritative_revision_id !== firstRecord.expected_authoritative_heads[0]
    || !sameProposalHeads(request?.expected_proposal_head_revision_ids, firstRecord.expected_proposal_heads)
    || (request as { retry_source?: unknown } | undefined)?.retry_source !== undefined
    || JSON.stringify(request?.proposal_target)
      !== JSON.stringify(firstRecord.proposal_target)
    || JSON.stringify(request?.target_refs) !== JSON.stringify(firstRecord.target_refs)
    || request?.observed_ownership_partition !== firstRecord.observed_ownership_partition
    || request?.undo_group_id !== firstRecord.undo_group_binding.undo_group_id
    || request?.completed_intent_record_id !== firstRecord.completed_intent_record_id
    || request?.local_intent_sequence !== String(firstRecord.local_intent_sequence)
    || JSON.stringify(request?.author_edit_units)
      !== JSON.stringify(records.map((record) => record.author_edit_unit))
    || records.reduce((count, record) =>
      count + record.author_edit_unit!.normalized_primitives.length, 0)
      > AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES
    || new TextEncoder().encode(JSON.stringify(request)).byteLength
      > AUTHOR_EDIT_MAX_WIRE_BODY_BYTES
    || JSON.stringify(group.frozen_request_digest) !== JSON.stringify(requestDigest)
    || JSON.stringify(group.frozen_payload_coverage_digest) !== JSON.stringify(coverageDigest)) {
    throw new Error("Journal Submission Group is corrupt");
  }
  for (const [index, record] of records.entries()) {
    const coverage = group.ordered_coverage[index];
    if ((index > 0 && record.projection_dependency.prior_sequence !== records[index - 1]!.local_intent_sequence)
      || coverage!.local_intent_sequence !== record.local_intent_sequence
      || coverage!.intent_record_ref !== record.completed_intent_record_id
      || JSON.stringify(coverage!.payload_digest) !== JSON.stringify(record.payload_digest)
      || (index > 0 && !mayAppendJournalSubmissionRecord(
        firstRecord, records[index - 1]!, record,
      ))) {
      throw new Error("Journal Submission Group is corrupt");
    }
  }
}

/**
 * Gives the earliest Author Action that the undo steps of a new save take back (ADR 0150). The save has the first `count`
 * unsettled records. `blocks` is the text of the Chapter after them, and a save of a candidate has none.
 */
type TakesBack = (count: number, blocks: readonly ManuscriptBlock[] | undefined) => string | undefined;

export async function freezeOneIntentSubmission(
  workspace: EditorWorkspace,
  cryptoImpl: Crypto = globalThis.crypto,
  takesBack?: TakesBack,
): Promise<JournalSubmissionGroup> {
  const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  const existing = snapshot.groups.find((group) => group.settlement?.kind === "unsettled");
  if (existing) {
    if (existing.reconciliation?.kind === "outcome_query_unresolved") return existing;
    const existingRecords = existing.ordered_coverage.map((coverage) => {
      const record = snapshot.records.find((item) =>
        item.local_intent_sequence === coverage.local_intent_sequence);
      return record && (boundJournalRecord(record, snapshot, workspace.session.base_snapshot) ?? record);
    });
    await validateFrozenGroup(
      existing, workspace, existingRecords as JournalIntentRecord[], cryptoImpl,
    );
    return existing;
  }
  const coveredSequences = snapshot.covered;
  const firstUncovered = snapshot.records.find((record) =>
    !coveredSequences.has(record.local_intent_sequence));
  // A record that follows a group submits only on the installed base that it binds.
  const boundFirst = firstUncovered && boundJournalRecord(firstUncovered, snapshot, workspace.session.base_snapshot);
  if (firstUncovered && (boundFirst === undefined
    || !recordTargetsCurrentBase(boundFirst, workspace.session.base_snapshot))) {
    throw new Error(firstUncovered.follows_submission_group === undefined
      ? "Local Edit Journal is corrupt" : "Local Edit Journal requires attention");
  }
  const candidates = snapshot.records.filter((record) =>
    !coveredSequences.has(record.local_intent_sequence)).flatMap((record) => {
    const bound = boundJournalRecord(record, snapshot, workspace.session.base_snapshot);
    return bound !== undefined && recordTargetsCurrentBase(bound, workspace.session.base_snapshot)
      && bound.payload_chain_ref === (boundFirst!.follows_submission_group === undefined
        ? bound.payload_chain_ref : boundFirst!.payload_chain_ref) ? [bound] : [];
  });
  if (candidates.length === 0) {
    throw new Error("One pending Author Edit is required");
  }
  const firstCandidate = candidates[0]!;
  if (firstCandidate.local_intent_sequence !== firstUncovered?.local_intent_sequence) {
    throw new Error("Local Edit Journal is corrupt");
  }
  const records: JournalIntentRecord[] = [firstCandidate];
  for (const candidate of candidates.slice(1)) {
    if (records.length === AUTHOR_EDIT_MAX_UNITS
      || !mayAppendJournalSubmissionRecord(records[0]!, records.at(-1)!, candidate)) break;
    records.push(candidate);
  }
  const firstRecord = records[0]!;
  const blocks = firstRecord.proposal_target !== undefined ? undefined
    : workspace.session.base_snapshot.materialized_revision.blocks.map((block) => ({ ...block }));
  if (takesBack !== undefined && blocks !== undefined) {
    for (const primitive of records.flatMap((record) => record.author_edit_unit!.normalized_primitives)) {
      applyAuthorEditPrimitive(blocks, primitive);
    }
  }
  const takenBack = takesBack?.(records.length, blocks);
  const request: ApplyAuthorEditRequest = {
    command_schema: RELEASE_1_OPERATIONS.applyAuthorEdit.requestSchema,
    client_contract_revision: workspace.partition.client_contract_revision,
    security_policy_revision: workspace.partition.security_policy_revision,
    correlation_id: uuidV7(cryptoImpl),
    editor_session_id: workspace.partition.editor_session_id,
    chapter_id: firstRecord.chapter_object_id,
    expected_authoritative_revision_id: firstRecord.expected_authoritative_heads[0]!,
    expected_proposal_head_revision_ids: firstRecord.expected_proposal_heads,
    ...(firstRecord.proposal_target === undefined
      ? {} : { proposal_target: firstRecord.proposal_target }),
    target_refs: firstRecord.target_refs,
    observed_ownership_partition: firstRecord.observed_ownership_partition,
    editor_contract_revision: firstRecord.editor_contract_revision,
    undo_group_id: firstRecord.undo_group_binding.undo_group_id,
    completed_intent_record_id: firstRecord.completed_intent_record_id,
    local_intent_sequence: String(firstRecord.local_intent_sequence),
    author_edit_units: records.map((record) => record.author_edit_unit!),
    ...(takenBack === undefined ? {} : { compensated_source_sequence: takenBack }),
  };
  const orderedCoverage: JournalCoverage[] = records.map((record) => ({
    local_intent_sequence: record.local_intent_sequence,
    intent_record_ref: record.completed_intent_record_id,
    payload_digest: record.payload_digest,
  }));
  const coveredSequenceRange = {
    first: firstRecord.local_intent_sequence, last: records.at(-1)!.local_intent_sequence,
  };
  const [frozenRequestDigest, frozenPayloadCoverageDigest] = await Promise.all([
    digestApplyAuthorEdit(request, cryptoImpl),
    digestSubmissionCoverage({ ordered_coverage: orderedCoverage,
      covered_sequence_range: coveredSequenceRange }, cryptoImpl),
  ]);
  const group: JournalSubmissionGroup = {
    working_set_partition_id: workspace.partition.journal_partition_id,
    journal_submission_group_id: uuidV7(cryptoImpl),
    journal_partition_id: workspace.partition.journal_partition_id,
    project_scope: workspace.partition.project_scope,
    editor_session_id: workspace.partition.editor_session_id,
    batch_policy_revision: AUTHOR_EDIT_BATCH_POLICY_REVISION,
    ordered_coverage: orderedCoverage,
    covered_sequence_range: coveredSequenceRange,
    action_class: "direct_editor_action",
    api_major: 1,
    method: RELEASE_1_OPERATIONS.applyAuthorEdit.method,
    route_template: RELEASE_1_OPERATIONS.applyAuthorEdit.routeTemplate,
    command_schema: request.command_schema,
    command_kind: "applyAuthorEdit",
    digest_profile: "storyos.command.applyAuthorEdit.jcs.v1",
    idempotency_key: uuidV7(cryptoImpl),
    frozen_request_body: request,
    frozen_request_digest: frozenRequestDigest,
    frozen_payload_coverage_digest: frozenPayloadCoverageDigest,
    settlement: { kind: "unsettled" },
    frozen_at: new Date().toISOString(),
  };
  await validateFrozenGroup(group, workspace, records, cryptoImpl);
  const transaction = workspace.database.transaction(
    ["metadata", "partitions", "payload_chains", "intents", "submission_groups"], "readwrite",
  );
  const durableGroups = transaction.objectStore("submission_groups");
  const [schema, partition, durableRecords, durablePayloadChains, durableExistingGroups] =
    await Promise.all([
      requestResult(transaction.objectStore("metadata").get("schema")),
      requestResult(transaction.objectStore("partitions")
        .get(workspace.partition.journal_partition_id)),
      requestResult(transaction.objectStore("intents").index("working_partition")
        .getAll(workspace.partition.journal_partition_id, 2401)),
      requestResult(transaction.objectStore("payload_chains").index("working_partition")
        .getAll(workspace.partition.journal_partition_id, 2401)),
      requestResult(durableGroups.index("working_partition")
        .getAll(workspace.partition.journal_partition_id, 2401)),
    ]);
  if ((schema as { version?: unknown } | undefined)?.version !== JOURNAL_DATABASE_VERSION
    || JSON.stringify(partition) !== JSON.stringify(workspace.partition)
    || JSON.stringify(durableRecords) !== JSON.stringify(snapshot.records)
    || JSON.stringify(durablePayloadChains) !== JSON.stringify(snapshot.payloadChains)
    || JSON.stringify(durableExistingGroups) !== JSON.stringify(snapshot.groups)) {
    transaction.abort();
    throw new Error("Local Edit Journal changed before submission freeze");
  }
  durableGroups.add(group);
  await transactionResult(transaction);
  return group;
}

/** The Editor Session read of `session` after a command that gave `state`, in the form of a read. */
export function sessionWithState(
  session: GetEditorSessionResponse,
  state: NonNullable<ApplyAuthorEditResponse["editor_session_state"]>,
): GetEditorSessionResponse {
  const { author_undo_frontier_sequence: _earlierFrontier,
    author_undo_frontier_chapter_id: _earlierChapter, ...rest } = session;
  return {
    ...rest,
    schema_id: "storyos.query.editor-session.response.v2",
    editor_session: state.editor_session,
    base_snapshot: state.base_snapshot,
    ...(state.author_undo_frontier_sequence
      ? { author_undo_frontier_sequence: state.author_undo_frontier_sequence } : {}),
    ...(state.author_undo_frontier_chapter_id
      ? { author_undo_frontier_chapter_id: state.author_undo_frontier_chapter_id } : {}),
  };
}

async function settleAuthorEditResponse({
  workspace, group, response, baseUrl, fetchImpl, cryptoImpl, durableQuery, journalTurn = (step) => step(),
  onSettled, atOpen = false,
}: {
  workspace: EditorWorkspace;
  group: JournalSubmissionGroup;
  response: unknown;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  durableQuery?: DurableOutcomeQuery | undefined;
  journalTurn?: JournalTurn;
  onSettled?: ((group: JournalSubmissionGroup) => void) | undefined;
  /** No editor shows the text of the group. The base of the Session can then be later than the save. */
  atOpen?: boolean;
}): Promise<void> {
  const settledResponse = response as ApplyAuthorEditResponse;
  const effect = settledResponse.effect;
  const receipt = settledResponse.receipt;
  if (!APPLY_AUTHOR_EDIT_RESPONSE_SCHEMAS.includes(settledResponse.schema_id)
    || settledResponse.correlation_id !== group.frozen_request_body.correlation_id
    || !UUID.test(settledResponse.command_id ?? "")
    || !UUID.test(settledResponse.author_command_admission_id ?? "")
    || JSON.stringify(settledResponse.project_scope) !== JSON.stringify(group.project_scope)
    || settledResponse.completed_intent_record_id !== group.ordered_coverage[0]!.intent_record_ref
    || settledResponse.local_intent_sequence !== String(group.covered_sequence_range.first)
    || !UUID.test(receipt?.receipt_id ?? "")
    || JSON.stringify(receipt?.project_scope) !== JSON.stringify(group.project_scope)
    || receipt?.command_kind !== "applyAuthorEdit"
    || JSON.stringify(receipt?.command_digest) !== JSON.stringify(group.frozen_request_digest)
    || receipt?.idempotency_key !== group.idempotency_key
    || receipt?.producer_cause !== "author_command_admission"
    || receipt?.author_command_admission_id !== settledResponse.author_command_admission_id
    || JSON.stringify(receipt?.expected_heads)
      !== JSON.stringify([group.frozen_request_body.expected_authoritative_revision_id])
    || (receipt.result === "proposal_revised"
      ? (JSON.stringify(receipt.proposal_revision_ids)
        !== JSON.stringify([effect?.kind === "proposal_revised" ? effect.proposal_revision_id : ""])
        || receipt.proposal_revision_ids.length !== 1)
      : JSON.stringify(receipt.proposal_revision_ids) !== JSON.stringify([]))
    || (response as { source_draft_disposition?: unknown }).source_draft_disposition !== undefined
    || JSON.stringify(receipt.draft_artifact_refs) !== JSON.stringify([])
    || JSON.stringify(receipt.artifact_lifecycle_event_refs) !== JSON.stringify([])
    || JSON.stringify(receipt.condition_refs) !== JSON.stringify([])
    || typeof receipt.created_at !== "string"
    || Number.isNaN(Date.parse(receipt.created_at))) {
    throw new Error("Author Edit acknowledgement does not converge");
  }
  if (effect?.kind === "proposal_revised") {
    const currentHead = group.frozen_request_body.expected_authoritative_revision_id;
    if (receipt.result !== "proposal_revised"
      || !UUID.test(effect.proposal_revision_id ?? "")
      || receipt.author_action_sequence !== effect.author_action_sequence
      || !positiveU64(effect.author_action_sequence)
      || JSON.stringify(receipt.prior_heads) !== JSON.stringify([currentHead])
      || JSON.stringify(receipt.resulting_heads) !== JSON.stringify([currentHead])
      || JSON.stringify(receipt.authoritative_revision_ids) !== JSON.stringify([])
      || JSON.stringify(receipt.authoritative_commit_ids) !== JSON.stringify([])) {
      throw new Error("Author Edit acknowledgement does not converge");
    }
    const rest = { ...group };
    delete rest.reconciliation;
    const next: JournalSubmissionGroup = {
      ...rest,
      settlement: {
        kind: "zero_authority_receipt_settled",
        command_id: settledResponse.command_id,
        author_command_admission_id: settledResponse.author_command_admission_id,
        receipt,
        effect,
      },
    };
    await journalTurn(() => durableQuery ? commitOutcomeQueryWithGroup(workspace, { ...durableQuery, next })
      : commitStrongerGroup(workspace, next), "settlement");
    onSettled?.(next);
    return;
  }
  if (effect?.kind !== "authoritative_applied") {
    const currentHead = effect?.kind === "conflicted"
      ? effect.current_authoritative_revision_id
      : group.frozen_request_body.expected_authoritative_revision_id;
    const validEffect = effect?.kind === "no_effect"
      ? effect.reason === "content_unchanged" && receipt.result === "no_effect"
      : effect?.kind === "conflicted"
        ? ["stale_authoritative_head", "proposal_head_present", "ownership_changed"]
          .includes(effect.reason)
          && UUID.test(effect.current_authoritative_revision_id ?? "")
          && receipt.result === "conflicted"
        : effect?.kind === "refused"
          && ["unsupported_intent_shape", "invalid_selection", "target_mismatch", "chapter_too_large"]
            .includes(effect.reason)
          && receipt.result === "refused";
    if (!validEffect
      || JSON.stringify(receipt.prior_heads) !== JSON.stringify([currentHead])
      || JSON.stringify(receipt.resulting_heads) !== JSON.stringify([currentHead])
      || JSON.stringify(receipt.authoritative_revision_ids) !== JSON.stringify([])
      || JSON.stringify(receipt.authoritative_commit_ids) !== JSON.stringify([])
      || receipt.author_action_sequence !== null) {
      throw new Error("Author Edit acknowledgement does not converge");
    }
    const rest = { ...group };
    delete rest.reconciliation;
    const next: JournalSubmissionGroup = {
      ...rest,
      settlement: {
        kind: "zero_authority_receipt_settled",
        command_id: settledResponse.command_id,
        author_command_admission_id: settledResponse.author_command_admission_id,
        receipt,
        effect,
      },
    };
    await journalTurn(() => durableQuery ? commitOutcomeQueryWithGroup(workspace, { ...durableQuery, next })
      : commitStrongerGroup(workspace, next), "settlement");
    return;
  }
  // Records that follow this group are not in its text.
  const last = group.covered_sequence_range.last;
  const groupBody = await journalTurn(async () => {
    const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
    const pending = await rebuildPendingProjection(workspace, snapshot);
    return atOpen || pending.unsettled_intent_count > group.ordered_coverage.length
      ? snapshot.bodyBySequence.get(last) : pending.body;
  });
  if (receipt.result !== "authoritative_applied"
    || effect.authoritative_revision?.body !== groupBody
    || JSON.stringify(receipt.prior_heads)
      !== JSON.stringify([group.frozen_request_body.expected_authoritative_revision_id])
    || JSON.stringify(receipt.resulting_heads)
      !== JSON.stringify([effect.authoritative_revision?.revision_id])
    || JSON.stringify(receipt.authoritative_revision_ids)
      !== JSON.stringify([effect.authoritative_revision?.revision_id])
    || JSON.stringify(receipt.authoritative_commit_ids)
      !== JSON.stringify([effect.authoritative_commit_id])
    || receipt.author_action_sequence !== effect.author_action_sequence
    || !UUID.test(effect.authoritative_revision?.revision_id ?? "")
    || !UUID.test(effect.authoritative_commit_id ?? "")
    || !positiveU64(effect.author_action_sequence)
    || !positiveU64(effect.project_activity_position)) {
    throw new Error("Author Edit acknowledgement does not converge");
  }
  // The first run of the edit gives the Editor Session state, so the Web sends no read. A replay and an
  // earlier response form have none, and the Web reads the Editor Session (ADR 0106).
  const state = settledResponse.editor_session_state ?? undefined;
  const canonical: GetEditorSessionResponse = state === undefined
    ? await answerOf(getEditorSession({
      baseUrl,
      projectId: workspace.partition.project_scope.project_id,
      editorSessionId: workspace.partition.editor_session_id,
      fetchImpl,
    }))
    : sessionWithState(workspace.session, state);
  const freshBase = canonical.base_snapshot;
  const request = group.frozen_request_body;
  const rest = { ...group };
  delete rest.reconciliation;
  const settlement = {
    kind: "applied_receipt_settled" as const,
    command_id: settledResponse.command_id,
    author_command_admission_id: settledResponse.author_command_admission_id,
    receipt,
    authoritative_revision: effect.authoritative_revision,
    authoritative_commit_id: effect.authoritative_commit_id,
    author_action_sequence: effect.author_action_sequence,
    project_activity_position: effect.project_activity_position,
  };
  // Another tab deleted a Chapter after the save, and that moved the base of the Session, also back to this Chapter. The
  // Receipt proves the save, so the group settles with no installed base, and the open leaves the Session (ADR 0160).
  if (atOpen && durableQuery && positiveU64(freshBase?.project_activity_position)
    && BigInt(freshBase.project_activity_position) > BigInt(effect.project_activity_position)
    && JSON.stringify(canonical.editor_session) === JSON.stringify(workspace.session.editor_session)) {
    await journalTurn(() => commitOutcomeQueryWithGroup(workspace, { ...durableQuery, next: { ...rest, settlement } }),
      "settlement");
    return;
  }
  const primitive = request.author_edit_units[0]?.normalized_primitives[0];
  // A stored edge insertion of an earlier client next to an inline Proposal settles on the base that the Server
  // shows after it. The Web no longer makes such a record (ADR 0073).
  const edgeRecord = request.proposal_target === undefined
    && request.author_edit_units.length === 1 && request.author_edit_units[0]?.normalized_primitives.length === 1
    && primitive?.kind === "replace_block_selection" && primitive.from === primitive.to
    && (request.author_edit_units[0]?.selection_snapshot as { ordered_selection?: unknown } | undefined)?.ordered_selection == null
    && request.observed_ownership_partition === "mixed" && request.expected_proposal_head_revision_ids.length === 1
    && workspace.session.base_snapshot.proposal_head_revision_ids.length === 0
    && workspace.session.base_snapshot.observed_ownership_partition === "authoritative"
    ? (await journalTurn(async () => validateJournalSnapshot(workspace, await readJournalSnapshot(workspace)))).records
      .find((record) => record.completed_intent_record_id === group.ordered_coverage[0]?.intent_record_ref)
    : undefined;
  const anchor = edgeRecord?.proposal_anchors.length === 1 ? edgeRecord.proposal_anchors[0] : undefined;
  const canonicalInlineEdgeProjection = anchor !== undefined && primitive?.kind === "replace_block_selection"
    && anchor.manuscript_block_id === primitive.manuscript_block_id
    && (primitive.from === anchor.from || primitive.from === anchor.to);
  const recoveredCanonicalBase = durableQuery !== undefined && canonicalInlineEdgeProjection
    && edgeRecord!.base_snapshot_id !== freshBase.snapshot_id
    && JSON.stringify(freshBase) === JSON.stringify(workspace.session.base_snapshot);
  if (canonical.schema_id !== "storyos.query.editor-session.response.v2"
    || !UUID.test(canonical.correlation_id ?? "")
    || JSON.stringify(canonical.project_scope) !== JSON.stringify(group.project_scope)
    || JSON.stringify(canonical.editor_session) !== JSON.stringify(workspace.session.editor_session)
    || !UUID.test(freshBase?.snapshot_id ?? "")
    || (freshBase.snapshot_id === workspace.session.base_snapshot.snapshot_id && !recoveredCanonicalBase)
    || freshBase.chapter_id !== group.frozen_request_body.chapter_id
    || freshBase.project_activity_position !== effect.project_activity_position
    || freshBase.authoritative_head_revision_id !== effect.authoritative_revision.revision_id
    || JSON.stringify(freshBase.proposal_head_revision_ids)
      !== JSON.stringify(canonicalInlineEdgeProjection ? [] : request.expected_proposal_head_revision_ids)
    || JSON.stringify(freshBase.target_refs)
      !== JSON.stringify(group.frozen_request_body.target_refs)
    || freshBase.observed_ownership_partition
      !== (canonicalInlineEdgeProjection ? "authoritative" : request.observed_ownership_partition)
    || JSON.stringify(freshBase.materialized_revision)
      !== JSON.stringify(effect.authoritative_revision)
    || freshBase.materialized_payload_digest?.algorithm !== "sha256"
    || freshBase.materialized_payload_digest?.profile
      !== "storyos.canonical-payload.sha256.v1"
    || freshBase.materialized_payload_digest?.value_hex_lowercase
      !== await canonicalBodyDigest(effect.authoritative_revision.body, cryptoImpl)
    || typeof freshBase.created_at !== "string"
    || Number.isNaN(Date.parse(freshBase.created_at))) {
    throw new Error("Editor Base Snapshot did not converge");
  }
  const next: JournalSubmissionGroup = { ...rest, settlement: { ...settlement, installed_base_snapshot: freshBase } };
  // An append reads the base of the session, so the base changes in the same step as the Journal.
  await journalTurn(async () => {
    if (durableQuery) {
      await commitOutcomeQueryWithGroup(workspace, { ...durableQuery, next, activeBase: freshBase });
    } else {
      await commitStrongerGroup(workspace, next, freshBase);
    }
    workspace.session = canonical;
  }, "settlement");
  onSettled?.(next);
}

/**
 * Sends the protected outcome Query of an Author Edit group that went out with no known result, and settles the group
 * with the answer. After a load, the contract permits only this Query before each other command of the Editor Session
 * (`web-editor-session-synchronization-and-recovery-semantics.md`, `DeliveryUnknown`). A group with no available
 * capsule also becomes unresolved with no Query, so its save does not go again. A group that never went out stays as it is.
 * With `close`, the Query also closes the key: the page does this before it puts the text of the group at another place (ADR 0160).
 */
export async function queryLostOutcome({ workspace, group, ...options }: {
  workspace: EditorWorkspace; group: JournalSubmissionGroup; close?: true | undefined;
  baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto;
}): Promise<void> {
  const lost = await markOutcomeQueryUnresolved(workspace, group);
  if (lost.reconciliation === undefined) return;
  await reconcileLostAcknowledgement({ ...options, workspace, group: lost,
    settleFromCommandResponse: (response) => settleAuthorEditResponse({ ...response, atOpen: true }) });
}

/**
 * Freezes and sends one pending Author Edit group, or queries the outcome of an unresolved group, and gives the
 * projection after its settlement. A group that got no answer stays unsettled, and a later call goes on with it. Each Journal step runs in `journalTurn`. `onFrozen` gets the group after the freeze.
 */
export async function submitOnePendingAuthorEdit({
  workspace, baseUrl, fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto, journalTurn = (step) => step(),
  onFrozen, takesBack, onSettled,
}: {
  workspace: EditorWorkspace;
  baseUrl: string;
  fetchImpl?: typeof fetch;
  cryptoImpl?: Crypto;
  journalTurn?: JournalTurn;
  onFrozen?: (group: JournalSubmissionGroup) => void;
  takesBack?: TakesBack;
  /** Gets the settled group of an answer that has an Author Action. */
  onSettled?: (group: JournalSubmissionGroup) => void;
}): Promise<PendingEditProjection> {
  const settleFromCommandResponse = (options: Parameters<typeof settleAuthorEditResponse>[0]) =>
    settleAuthorEditResponse({ ...options, onSettled });
  const rebuilt = () => journalTurn(() => rebuildPendingProjection(workspace), "settlement");
  const closeKey = (group: JournalSubmissionGroup) => reconcileLostAcknowledgement({ workspace, group, baseUrl, fetchImpl,
    cryptoImpl, settleFromCommandResponse, journalTurn, close: true });
  /**
   * Reads the outcome of a save with no known result. When the Server has no Admission of the save, the stored request goes
   * again with its key, so the Server does it one time (ADR 0159, ADR 0160).
   */
  const recover = async (lost: JournalSubmissionGroup): Promise<void> => {
    const known = await reconcileLostAcknowledgement({ workspace, group: lost, baseUrl, fetchImpl, cryptoImpl,
      settleFromCommandResponse, journalTurn });
    if (known.kind !== "not_received" && known.kind !== "still_unknown") return;
    const group = known.kind === "still_unknown" ? known.group : lost;
    if (group.reconciliation?.strongest.kind === "admission_committed") return;
    const attemptId = await journalTurn(() => beginExactRetry(workspace, group), "send");
    if (attemptId === undefined) return;
    const end = (outcome: Parameters<typeof finishTransportAttempt>[2]) =>
      journalTurn(() => finishTransportAttempt(workspace.database, attemptId, outcome));
    let response: unknown;
    try {
      response = await applyAuthorEdit({ baseUrl, projectId: workspace.partition.project_scope.project_id,
        request: group.frozen_request_body, idempotencyKey: group.idempotency_key, fetchImpl });
    } catch (error) {
      // The next call reads the outcome first.
      await end({ kind: "delivery_unknown", evidence: error instanceof TypeError ? "connection_lost" : "response_unreadable" });
      if (statusOf(error) === RATE_LIMITED) throw error;
      // The Server refuses each copy of this save before it issues the Challenge, so no Challenge ends the group. The close does.
      if (changedNothing(error)) await closeKey(group);
      else if (bindingRefused(error) && (await closeKey(group)).kind === "closed") throw error;
      return;
    }
    await end({ kind: "response_observed" });
    await settleFromCommandResponse({ workspace, group, response, baseUrl, fetchImpl, cryptoImpl, journalTurn });
  };
  const send = async (): Promise<PendingEditProjection> => {
    const frozen = await journalTurn(async () => {
      let group: JournalSubmissionGroup;
      try {
        group = await freezeOneIntentSubmission(workspace, cryptoImpl, takesBack);
      } catch (error) {
        if (error instanceof Error && error.message === "Local Edit Journal requires attention") {
          const pending = await rebuildPendingProjection(workspace);
          return { kind: "attention" as const, projection: { ...pending, save_state: "needs_attention" as const } };
        }
        throw error;
      }
      // The controller counts the group before the next append.
      onFrozen?.(group);
      const alreadyUnresolved = group.reconciliation?.kind === "outcome_query_unresolved";
      const sent = !alreadyUnresolved && await readSendCapsule(workspace, group) !== null;
      const unresolved = alreadyUnresolved ? group : sent ? await markOutcomeQueryUnresolved(workspace, group) : undefined;
      return { kind: "frozen" as const, group, unresolved };
    });
    if (frozen.kind === "attention") return frozen.projection;
    const { group, unresolved } = frozen;
    if (unresolved !== undefined) {
      await recover(unresolved);
      return rebuilt();
    }
    await journalTurn(() => commitProtectedTransportSend(workspace, group), "send");
    let response: unknown;
    try {
      response = await applyAuthorEdit({
        baseUrl,
        projectId: workspace.partition.project_scope.project_id,
        request: group.frozen_request_body,
        idempotencyKey: group.idempotency_key,
        fetchImpl,
      });
    } catch (error) {
      if (changedNothing(error)) {
        await journalTurn(() => takeBackFirstSend(workspace, group));
        throw error;
      }
      // Persist the unresolved evidence. A refusal does not settle an older command.
      const current = await journalTurn(() => markOutcomeQueryUnresolved(workspace, group));
      if (statusOf(error) === RATE_LIMITED) throw error;
      if (current.settlement.kind !== "unsettled") return rebuilt();
      if (!bindingRefused(error)) await recover(current);
      else if ((await closeKey(current)).kind === "closed") throw error;
      return rebuilt();
    }
    await settleFromCommandResponse({
      workspace, group, response, baseUrl, fetchImpl, cryptoImpl, journalTurn,
    });
    return rebuilt();
  };
  const run = () => send().catch((error: unknown) => {
    if (error instanceof NoAnswerError) return rebuilt();
    throw error;
  });
  const queued = (workspace.submitQueue ?? Promise.resolve()).then(run, run);
  workspace.submitQueue = queued.catch(() => {});
  return queued;
}

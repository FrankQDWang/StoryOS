import { digestAcceptProposal, digestRejectProposalOperations } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, AcceptProposalResponse, BlockProposalInspect, DigestValue, ProjectScope, RejectProposalOperationsRequest, RejectProposalOperationsResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { EditorReadyState, EditorWorkspace } from "./editor-types.ts";
import { JOURNAL_DATABASE_VERSION } from "./local-edit-journal.ts";

export function decisionMembers(decision: { operation_id: string; operation_ids?: string[] }): string[] {
  return decision.operation_ids ?? [decision.operation_id];
}

export function decisionReference(proposalId: string, revisionId: string, operationIds: string[]) {
  return { proposal_id: proposalId, operation_id: operationIds[0]!, revision_id: revisionId,
    ...(operationIds.length > 1 ? { operation_ids: operationIds } : {}) };
}

export type AcceptanceFlight = {
  key: string;
  kind: "explicit_editor_command";
  explicit_command_record_id: string;
  journal_submission_group_id: string;
  local_intent_sequence: number;
  journal_partition_id: string;
  project_scope: ProjectScope;
  editor_session_id: string;
  command_kind: "acceptProposal";
  author_visible_decision_ref: { proposal_id: string; operation_id: string; revision_id: string; operation_ids?: string[] };
  frozen_request_digest: DigestValue;
  settlement: "frozen" | "delivery_unknown" | "known_problem";
  problem?: { status: number; code: string; responseBody: string };
  proposalId: string;
  idempotencyKey: string;
  nonce?: string;
  challengeExpiresAt?: string;
  request: AcceptProposalRequest;
};
export type RejectionFlight = Omit<AcceptanceFlight, "command_kind" | "request"> & {
  command_kind: "rejectProposalOperations";
  request: RejectProposalOperationsRequest;
};
export type DecisionFlight = AcceptanceFlight | RejectionFlight;
/** The command kind of a decision with its request body. */
export type DecisionCommand = Pick<AcceptanceFlight, "command_kind" | "request">
  | Pick<RejectionFlight, "command_kind" | "request">;
/** A flight that `createFlight` gets: the Journal gives its sequence. */
export type NewDecisionFlight = Omit<AcceptanceFlight, "local_intent_sequence">
  | Omit<RejectionFlight, "local_intent_sequence">;
type DecisionInput = {
  proposal_revision_id: string;
  selected_operation_ids: string[];
  target_revisions: string[];
  validation_receipt_id?: string;
  authoritative_revision_id?: string;
  editor_session_id: string;
  client_contract_revision: string;
  security_policy_revision: string;
  correlation_id: string;
};
export function decisionInput(flight: DecisionCommand): DecisionInput {
  if (flight.command_kind === "acceptProposal") {
    const input = flight.request.accept_proposal_input;
    return { ...input, target_revisions: [input.expected_authoritative_revision_id],
      authoritative_revision_id: input.expected_authoritative_revision_id };
  }
  const input = flight.request.reject_proposal_operations_input;
  return { ...input, selected_operation_ids: input.selected_pending_operation_ids,
    target_revisions: input.expected_target_revisions };
}
export function decisionRoute(kind: DecisionFlight["command_kind"]): string {
  return `/api/v1/projects/{project_id}/proposals/{proposal_id}/${kind === "acceptProposal"
    ? "acceptances" : "rejections"}`;
}
export function decisionSchema(kind: DecisionFlight["command_kind"]): string {
  return kind === "acceptProposal" ? "storyos.command.accept-proposal.request.v1"
    : "storyos.command.reject-proposal-operations.request.v1";
}
export function decisionDigestProfile(kind: DecisionFlight["command_kind"]): string {
  return kind === "acceptProposal" ? "storyos.command.acceptProposal.jcs.v1"
    : "storyos.command.rejectProposalOperations.jcs.v1";
}
const MAX_ACCEPTANCE_RECORDS = 2400;

export function decisionPrefix(kind: DecisionFlight["command_kind"]): "acceptance" | "rejection" {
  return kind === "acceptProposal" ? "acceptance" : "rejection";
}
export function digestDecision(flight: DecisionCommand, cryptoImpl: Crypto): Promise<DigestValue> {
  return flight.command_kind === "acceptProposal"
    ? digestAcceptProposal(flight.request, cryptoImpl)
    : digestRejectProposalOperations(flight.request, cryptoImpl);
}
export type AcceptanceRefusal = Extract<BlockProposalInspect["latest_acceptance_refusal"],
  { kind: "present" }>;
type AcceptancePreAdmissionProblem = {
  status: number;
  code: string;
  message: string;
  responseBody: string;
};
type AcceptanceReceiptSettlement =
  | { kind: "settled"; response: AcceptProposalResponse }
  | { kind: "refused"; refusal: AcceptanceRefusal };
export type AcceptanceSettlement = AcceptanceReceiptSettlement
  | { kind: "pre_admission_problem"; problem: AcceptancePreAdmissionProblem };
export type RejectionSettlement =
  | { kind: "settled"; response: RejectProposalOperationsResponse }
  | { kind: "pre_admission_problem"; problem: AcceptancePreAdmissionProblem };

export function parsePreAdmissionAcceptanceProblem(status: number,
  responseBody: string): AcceptancePreAdmissionProblem | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(responseBody); } catch { return undefined; }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const problem = parsed as { schema_id?: unknown; code?: unknown; message?: unknown };
  if (problem.schema_id !== "storyos.problem.v1"
    || typeof problem.message !== "string" || problem.message.length === 0
    || !((status === 422 && problem.code === "challenge_invalid")
      || (status === 409 && problem.code === "acceptance_session_ineligible")
      || (status === 401 && problem.code === "authentication_required")
      || (status === 403 && problem.code === "request_site_refused"))) return undefined;
  return { status, code: problem.code, message: problem.message, responseBody };
}

type JournalRow = Record<string, unknown>;
type AcceptanceJournal = { records: JournalRow[]; groups: JournalRow[] };

function readRows<T>(request: IDBRequest): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error ?? new Error("Acceptance Journal read failed"));
  });
}

export async function readAcceptanceJournal(workspace: EditorWorkspace,
  snapshotTransaction?: IDBTransaction): Promise<AcceptanceJournal> {
  const partitionId = workspace.partition.journal_partition_id;
  const transaction = snapshotTransaction ?? workspace.database.transaction(
    ["intents", "submission_groups", "transport_capsules", "transport_attempts"], "readonly");
  const [allRecords, allGroups] = await Promise.all([
    readRows<JournalRow[]>(transaction.objectStore("intents").index("partition").getAll(partitionId)),
    readRows<JournalRow[]>(transaction.objectStore("submission_groups").index("partition")
      .getAll(partitionId)),
  ]);
  const records = allRecords.filter((record) => record.completed_intent_record_id === undefined);
  const explicitIds = new Set(records.map((record) => record.explicit_command_record_id));
  const groups = allGroups.filter((group) => group.action_class !== "direct_editor_action"
    || explicitIds.has((group.ordered_coverage as { intent_record_ref?: string }[] | undefined)?.[
      0]?.intent_record_ref));
  return validateAcceptanceJournal(workspace, transaction, { records, groups });
}

/** Reads only the decisions that still have a flight, so the lifetime history of the partition stays out of each input read. */
export async function readUnsettledAcceptanceJournal(workspace: EditorWorkspace,
  transaction: IDBTransaction): Promise<AcceptanceJournal> {
  const partitionId = workspace.partition.journal_partition_id;
  const flights = (await Promise.all(["acceptance", "rejection"].map((prefix) =>
    readRows<DecisionFlight[]>(transaction.objectStore("metadata").getAll(IDBKeyRange.bound(
      `${prefix}:${partitionId}:`, `${prefix}:${partitionId}:\uffff`), MAX_ACCEPTANCE_RECORDS + 1))))).flat();
  const [records, groups] = await Promise.all([
    Promise.all(flights.map((flight) => readRows<JournalRow | undefined>(transaction
      .objectStore("intents").get([partitionId, flight.local_intent_sequence])))),
    Promise.all(flights.map((flight) => readRows<JournalRow | undefined>(transaction
      .objectStore("submission_groups").get(flight.journal_submission_group_id)))),
  ]);
  if ([...records, ...groups].some((row) => row === undefined)) {
    throw new Error("Acceptance Journal is corrupt");
  }
  return validateAcceptanceJournal(workspace, transaction,
    { records: records as JournalRow[], groups: groups as JournalRow[] });
}

/** Returns the row that `rows.find` returns. A key that is not a string keeps the strict scan. */
function firstRowLookup(rows: JournalRow[], key: (row: JournalRow) => unknown) {
  const index = new Map<string, JournalRow>();
  for (const row of rows) {
    const value = key(row);
    if (typeof value === "string" && !index.has(value)) index.set(value, row);
  }
  return (value: unknown) => typeof value === "string" ? index.get(value)
    : rows.find((row) => key(row) === value);
}

async function validateAcceptanceJournal(workspace: EditorWorkspace, transaction: IDBTransaction,
  { records, groups }: AcceptanceJournal): Promise<AcceptanceJournal> {
  const partitionId = workspace.partition.journal_partition_id;
  if (records.length !== groups.length || records.length > MAX_ACCEPTANCE_RECORDS) {
    throw new Error("Acceptance Journal is corrupt");
  }
  const transport = (store: string, group: JournalRow) =>
    typeof group.journal_submission_group_id === "string"
      ? readRows<JournalRow[]>(transaction.objectStore(store).index("group")
        .getAll(group.journal_submission_group_id))
      : Promise.resolve([]);
  const transports = await Promise.all(groups.map((group) => Promise.all([
    transport("transport_capsules", group), transport("transport_attempts", group),
  ])));
  const recordById = firstRowLookup(records, (item) => item.explicit_command_record_id);
  for (const [index, group] of groups.entries()) {
    const [capsule, groupAttempts] = transports[index]!;
    const coverage = group.ordered_coverage as { local_intent_sequence?: number;
      intent_record_ref?: string; payload_digest?: DigestValue }[] | undefined;
    const record = recordById(coverage?.[0]?.intent_record_ref);
    const kind = record?.command_kind;
    const request = group.frozen_request_body as DecisionFlight["request"] | undefined;
    const flight = request === undefined || (kind !== "acceptProposal"
      && kind !== "rejectProposalOperations") ? undefined
      : { command_kind: kind, request } as DecisionFlight;
    const digest = flight === undefined ? undefined
      : await digestDecision(flight, workspace.cryptoImpl);
    const input = flight === undefined ? undefined : decisionInput(flight);
    const coverageBytes = new TextEncoder().encode(JSON.stringify({
      ordered_coverage: coverage, covered_sequence_range: group.covered_sequence_range,
    }));
    const coverageHash = new Uint8Array(await workspace.cryptoImpl.subtle.digest(
      "SHA-256", coverageBytes));
    const coverageDigest: DigestValue = { algorithm: "sha256",
      profile: "storyos.local-edit-journal.submission-coverage.sha256.v1",
      value_hex_lowercase: [...coverageHash]
        .map((byte) => byte.toString(16).padStart(2, "0")).join("") };
    const attempts = groupAttempts.sort((left, right) =>
        (left.attempt_ordinal as number) - (right.attempt_ordinal as number));
    const settlement = group.settlement as AcceptanceSettlement | RejectionSettlement
      | { kind: "unsettled" };
    if (record === undefined || coverage?.length !== 1
      || record.journal_partition_id !== partitionId
      || flight === undefined
      || group.journal_partition_id !== partitionId
      || group.command_kind !== kind
      || JSON.stringify(record.project_scope) !== JSON.stringify(workspace.partition.project_scope)
      || JSON.stringify(group.project_scope) !== JSON.stringify(workspace.partition.project_scope)
      || record.editor_session_id !== workspace.partition.editor_session_id
      || group.editor_session_id !== workspace.partition.editor_session_id
      || group.action_class !== "explicit_editor_command"
      || group.batch_policy_revision !== "storyos.explicit-command-batch.release-1.v1"
      || group.command_schema !== decisionSchema(flight.command_kind)
      || group.method !== "POST"
      || group.route_template !== decisionRoute(flight.command_kind)
      || group.digest_profile !== decisionDigestProfile(flight.command_kind)
      || !Number.isSafeInteger(record.local_intent_sequence)
      || record.local_intent_sequence !== coverage[0]?.local_intent_sequence
      || record.editor_contract_revision !== "storyos.editor-contract.release-1.v3"
      || record.exact_semantic_payload_ref !== group.journal_submission_group_id
      || group.frozen_request_body_ref !== group.journal_submission_group_id
      || JSON.stringify(record.author_visible_decision_ref) !== JSON.stringify(decisionReference(group.proposal_id as string, input?.proposal_revision_id ?? "", input?.selected_operation_ids ?? []))
      || (input?.selected_operation_ids?.length ?? 0) < 1
      || record.proposal_id !== group.proposal_id
      || JSON.stringify(record.exact_target_head_anchor_bindings) !== JSON.stringify(
        kind === "acceptProposal" ? {
          proposal_revision_id: input?.proposal_revision_id,
          validation_receipt_id: input?.validation_receipt_id,
          authoritative_revision_id: input?.authoritative_revision_id,
        } : {
          proposal_revision_id: input?.proposal_revision_id,
          target_revisions: input?.target_revisions,
        })
      || JSON.stringify(group.covered_sequence_range) !== JSON.stringify({
        first: record.local_intent_sequence, last: record.local_intent_sequence,
      })
      || JSON.stringify(record.semantic_payload_digest) !== JSON.stringify(digest)
      || JSON.stringify(group.frozen_request_digest) !== JSON.stringify(digest)
      || JSON.stringify(coverage[0]?.payload_digest) !== JSON.stringify(digest)
      || JSON.stringify(group.frozen_payload_coverage_digest)
        !== JSON.stringify(coverageDigest)
      || !["unsettled", "settled", "refused", "pre_admission_problem"]
        .includes(settlement?.kind ?? "")
      || capsule.length > 1 || (attempts.length > 0 && capsule.length !== 1)
      || attempts.some((attempt, index) => attempt.attempt_ordinal !== index + 1
        || attempt.exact_transport_retry_capsule_id
          !== capsule[0]?.exact_transport_retry_capsule_id)
      || (capsule.length === 1
        && (capsule[0]?.exact_client_controlled_headers as Record<string, string>)?.[
          "Idempotency-Key"] !== group.idempotency_key)
      || (settlement.kind === "settled"
        && (settlement.response.receipt.idempotency_key !== group.idempotency_key
          || settlement.response.receipt.proposal_id !== group.proposal_id
          || JSON.stringify(settlement.response.project_scope)
            !== JSON.stringify(workspace.partition.project_scope)
          || JSON.stringify(settlement.response.receipt.project_scope)
            !== JSON.stringify(workspace.partition.project_scope)
          || settlement.response.receipt.proposal_revision_id !== input?.proposal_revision_id
          || (kind === "acceptProposal" && (settlement.response as AcceptProposalResponse)
            .receipt.validation_receipt_id !== input?.validation_receipt_id)
          || JSON.stringify(kind === "acceptProposal"
            ? (settlement.response as AcceptProposalResponse).receipt.selected_operation_ids
            : (settlement.response as RejectProposalOperationsResponse).receipt
              .selected_pending_operation_ids)
            !== JSON.stringify(input?.selected_operation_ids)
          || (kind === "rejectProposalOperations" && JSON.stringify(
            (settlement.response as RejectProposalOperationsResponse).receipt
              .expected_target_revisions) !== JSON.stringify(input?.target_revisions))
          || settlement.response.receipt.result !== settlement.response.effect.kind
          || JSON.stringify(settlement.response.receipt.command_digest) !== JSON.stringify(digest)
          || settlement.response.correlation_id !== input?.correlation_id))
      || (settlement.kind === "refused"
        && kind !== "acceptProposal")
      || (settlement.kind === "refused"
        && settlement.refusal.correlation_id
          !== input?.correlation_id)
      || (settlement.kind === "pre_admission_problem"
        && JSON.stringify(settlement.problem) !== JSON.stringify(
          parsePreAdmissionAcceptanceProblem(settlement.problem.status,
            settlement.problem.responseBody)))) {
      throw new Error("Acceptance Journal is corrupt");
    }
  }
  return { records, groups };
}

export async function settledDisplayedAcceptance(workspace: EditorWorkspace,
  proposalId: string): Promise<AcceptanceReceiptSettlement | undefined> {
  const journal = await readAcceptanceJournal(workspace);
  const records = journal.records.filter((record) =>
    record.command_kind === "acceptProposal"
    && (record.author_visible_decision_ref as { proposal_id?: string })?.proposal_id === proposalId);
  const latest = records.sort((left, right) =>
    (right.local_intent_sequence as number) - (left.local_intent_sequence as number))[0];
  const group = journal.groups.find((item) =>
    (item.ordered_coverage as { intent_record_ref: string }[])?.[0]?.intent_record_ref
      === latest?.explicit_command_record_id);
  const settlement = group?.settlement as AcceptanceSettlement | undefined;
  return settlement?.kind === "settled" || settlement?.kind === "refused"
    ? settlement : undefined;
}

/** True when the latest local decision on the Proposal is an Acceptance, not a later Rejection. */
export async function latestDisplayedDecisionIsAcceptance(workspace: EditorWorkspace,
  proposalId: string): Promise<boolean> {
  return latestDecisionIsAcceptance(await readAcceptanceJournal(workspace), proposalId);
}

function latestDecisionIsAcceptance(journal: AcceptanceJournal, proposalId: string): boolean {
  const latest = journal.records.filter((record) =>
    (record.author_visible_decision_ref as { proposal_id?: string })?.proposal_id === proposalId)
    .sort((left, right) => (right.local_intent_sequence as number) - (left.local_intent_sequence as number))[0];
  return latest?.command_kind === "acceptProposal";
}

export async function knownProblemDisplayedAcceptance(workspace: EditorWorkspace,
  proposalId: string): Promise<(AcceptancePreAdmissionProblem & { terminal: boolean }) | undefined> {
  const journal = await readAcceptanceJournal(workspace);
  const record = journal.records.filter((item) =>
    item.command_kind === "acceptProposal"
    && (item.author_visible_decision_ref as { proposal_id?: string })?.proposal_id === proposalId)
    .sort((left, right) =>
      (right.local_intent_sequence as number) - (left.local_intent_sequence as number))[0];
  const group = journal.groups.find((item) =>
    (item.ordered_coverage as { intent_record_ref: string }[])?.[0]?.intent_record_ref
      === record?.explicit_command_record_id);
  const delivery = group?.acceptance_delivery as { kind?: string; status?: number; code?: string;
    responseBody?: string } | undefined;
  const settlement = group?.settlement as AcceptanceSettlement | { kind: "unsettled" } | undefined;
  if (settlement?.kind === "pre_admission_problem") {
    // The problem shows only while its record is also the latest decision record of the Proposal (#2183).
    return latestDecisionIsAcceptance(journal, proposalId) ? { ...settlement.problem, terminal: true } : undefined;
  }
  if (settlement?.kind !== "unsettled" || delivery?.kind !== "known_problem"
    || typeof delivery.status !== "number" || typeof delivery.responseBody !== "string") {
    return undefined;
  }
  const parsed = parsePreAdmissionAcceptanceProblem(delivery.status, delivery.responseBody);
  return { status: delivery.status, code: String(delivery.code ?? "unknown"),
    message: parsed?.message ?? "The Acceptance result needs review.",
    responseBody: delivery.responseBody, terminal: false };
}

export async function acceptanceSessionBlocked(workspace: EditorWorkspace,
  proposalId: string): Promise<boolean> {
  const journal = await readAcceptanceJournal(workspace);
  const record = journal.records.filter((item) => item.command_kind === "acceptProposal"
    && (item.author_visible_decision_ref as { proposal_id?: string })?.proposal_id === proposalId)
    .sort((left, right) => (right.local_intent_sequence as number)
      - (left.local_intent_sequence as number))[0];
  if (record === undefined) return false;
  const group = journal.groups.find((item) =>
    (item.ordered_coverage as { intent_record_ref: string }[])?.[0]?.intent_record_ref
      === record.explicit_command_record_id);
  const settlement = group?.settlement as { kind?: string; refusal?: { reason?: string };
    problem?: { code?: string } } | undefined;
  return (settlement?.kind === "refused" && settlement.refusal?.reason === "session_changed")
    || (settlement?.kind === "pre_admission_problem"
      && settlement.problem?.code === "acceptance_session_ineligible");
}

export async function acceptanceJournalProposals(workspace: EditorWorkspace): Promise<{
  proposalIds: string[];
  unresolvedIds: string[];
}> {
  const journal = await readAcceptanceJournal(workspace);
  const proposalIds = new Set<string>();
  const unresolvedIds = new Set<string>();
  const groupByRecordId = firstRowLookup(journal.groups, (item) =>
    (item.ordered_coverage as { intent_record_ref: string }[])?.[0]?.intent_record_ref);
  for (const record of journal.records) {
    if (record.command_kind !== "acceptProposal") continue;
    const proposalId = (record.author_visible_decision_ref as { proposal_id: string }).proposal_id;
    const group = groupByRecordId(record.explicit_command_record_id);
    proposalIds.add(proposalId);
    if ((group?.settlement as { kind?: string } | undefined)?.kind === "unsettled") {
      unresolvedIds.add(proposalId);
    }
  }
  return { proposalIds: [...proposalIds].sort(), unresolvedIds: [...unresolvedIds].sort() };
}

export async function readFlight(database: IDBDatabase, key: string): Promise<DecisionFlight | undefined> {
  const request = database.transaction("metadata", "readonly").objectStore("metadata").get(key);
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve((request.result as DecisionFlight | undefined));
    request.onerror = () => reject(request.error ?? new Error("Acceptance record read failed"));
  });
}

export async function hasPendingDisplayedAcceptance(workspace: EditorReadyState,
  proposalId: string): Promise<boolean> {
  const prefix = `acceptance:${workspace.partition.journal_partition_id}:${proposalId}:`;
  const request = workspace.database.transaction("metadata", "readonly").objectStore("metadata")
    .getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
  return new Promise<boolean>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result.length > 0);
    request.onerror = () => reject(request.error ?? new Error("Acceptance record read failed"));
  });
}

/**
 * The result of the Acceptance record of `proposal`. `applied_not_shown` is an applied Acceptance whose view still
 * shows the Chapter Head before it: the open read the Chapter before the Server applied the Acceptance.
 */
export async function reconcileDisplayedAcceptance(workspace: EditorReadyState,
  proposal: BlockProposalInspect, shownRevisionId: string,
): Promise<"none" | "pending" | "applied" | "applied_not_shown" | "refused"> {
  const prefix = `acceptance:${workspace.partition.journal_partition_id}:${proposal.proposal_id}:`;
  const request = workspace.database.transaction("metadata", "readonly").objectStore("metadata")
    .getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
  const flights = await new Promise<AcceptanceFlight[]>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as AcceptanceFlight[]);
    request.onerror = () => reject(request.error ?? new Error("Acceptance record read failed"));
  });
  const flight = flights[0];
  if (flight === undefined) return "none";
  if (flight.project_scope.owner_user_id !== workspace.partition.project_scope.owner_user_id
    || flight.project_scope.project_id !== workspace.partition.project_scope.project_id
    || flight.editor_session_id !== workspace.partition.editor_session_id) return "pending";
  if (proposal.revision_id === flight.request.accept_proposal_input.proposal_revision_id
    && decisionMembers(flight.author_visible_decision_ref).every((id) => proposal.operations.some((operation) => operation.operation_id === id && operation.resolution === "applied"))) {
    return flight.request.accept_proposal_input.expected_authoritative_revision_id === shownRevisionId
      ? "applied_not_shown" : "applied";
  }
  if (proposal.latest_acceptance_refusal.kind === "present"
    && proposal.latest_acceptance_refusal.correlation_id
      === flight.request.accept_proposal_input.correlation_id) {
    await writeFlight(workspace.database, flight,
      { kind: "refused", refusal: proposal.latest_acceptance_refusal });
    return "refused";
  }
  return "pending";
}

/**
 * The Rejections of the Journal. The latest Rejection record of a Proposal gives its result (#2183). A
 * `pre_admission_problem` shows only while its record is also the latest decision record of the Proposal.
 */
export async function rejectionJournalState(workspace: EditorWorkspace): Promise<{
  proposalIds: string[];
  pendingIds: string[];
  settledResults: Record<string, RejectProposalOperationsResponse["effect"]["kind"] | "pre_admission_problem">;
}> {
  const journal = await readAcceptanceJournal(workspace);
  const proposalIds = new Set<string>();
  const pendingIds = new Set<string>();
  const settledResults: Record<string, RejectProposalOperationsResponse["effect"]["kind"] | "pre_admission_problem">
    = {};
  for (const record of [...journal.records].sort((left, right) =>
    (left.local_intent_sequence as number) - (right.local_intent_sequence as number))) {
    const id = (record.author_visible_decision_ref as { proposal_id: string }).proposal_id;
    if (record.command_kind !== "rejectProposalOperations") {
      if (settledResults[id] === "pre_admission_problem") delete settledResults[id];
      continue;
    }
    const group = journal.groups.find((item) =>
      (item.ordered_coverage as { intent_record_ref: string }[])?.[0]?.intent_record_ref
        === record.explicit_command_record_id);
    proposalIds.add(id);
    if ((group?.settlement as { kind?: string })?.kind === "unsettled") pendingIds.add(id);
    const settlement = group?.settlement as RejectionSettlement | undefined;
    if (settlement?.kind === "settled") settledResults[id] = settlement.response.effect.kind;
    else if (settlement?.kind === "pre_admission_problem") settledResults[id] = settlement.kind;
    else delete settledResults[id];
  }
  return { proposalIds: [...proposalIds], pendingIds: [...pendingIds],
    settledResults };
}

export async function writeFlight(database: IDBDatabase, flight: DecisionFlight,
  settlement?: AcceptanceSettlement | RejectionSettlement): Promise<void> {
  const transaction = database.transaction(["metadata", "submission_groups"], "readwrite",
    { durability: "strict" });
  const metadata = transaction.objectStore("metadata");
  const groups = transaction.objectStore("submission_groups");
  const storedRequest = metadata.get(flight.key);
  storedRequest.onsuccess = () => {
    // Two attempts of one decision have one flight key (#2183 rule 7). A write applies only while the flight of the
    // caller is the stored flight of its key: a late write changes nothing after a settlement or a later attempt.
    const stored = storedRequest.result as DecisionFlight | undefined;
    if (stored === undefined || stored.journal_submission_group_id !== flight.journal_submission_group_id) return;
    const groupRequest = groups.get(flight.journal_submission_group_id);
    groupRequest.onsuccess = () => {
      const group = groupRequest.result as Record<string, unknown> | undefined;
      if (group === undefined) { transaction.abort(); return; }
      if (settlement === undefined) {
        metadata.put(flight);
        groups.put({ ...group, acceptance_delivery: flight.problem === undefined
          ? flight.settlement : { kind: "known_problem", ...flight.problem } });
      } else {
        metadata.delete(flight.key);
        groups.put({ ...group, settlement });
      }
    };
  };
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Acceptance record write failed"));
    transaction.onerror = () => reject(transaction.error ?? new Error("Acceptance record write failed"));
  });
}

export async function createFlight(workspace: EditorReadyState,
  flight: Omit<AcceptanceFlight, "local_intent_sequence">): Promise<AcceptanceFlight>;
export async function createFlight(workspace: EditorReadyState,
  flight: Omit<RejectionFlight, "local_intent_sequence">): Promise<RejectionFlight>;
export async function createFlight(workspace: EditorReadyState, flight: NewDecisionFlight): Promise<DecisionFlight>;
export async function createFlight(workspace: EditorReadyState,
  flight: Omit<DecisionFlight, "local_intent_sequence">): Promise<DecisionFlight> {
  const database = workspace.database;
  const requestDigest = await digestDecision(flight as DecisionFlight, workspace.cryptoImpl);
  const input = decisionInput(flight as DecisionFlight);
  if (JSON.stringify(requestDigest) !== JSON.stringify(flight.frozen_request_digest)
    || flight.key !== `${decisionPrefix(flight.command_kind)}:${flight.journal_partition_id}:${flight.proposalId}:${flight.author_visible_decision_ref.revision_id}:${decisionMembers(flight.author_visible_decision_ref).join(",")}`
    || flight.request.command_schema !== decisionSchema(flight.command_kind)
    || input.selected_operation_ids.length === 0
    || flight.author_visible_decision_ref.proposal_id !== flight.proposalId
    || JSON.stringify(decisionMembers(flight.author_visible_decision_ref))
      !== JSON.stringify(input.selected_operation_ids)
    || flight.author_visible_decision_ref.revision_id
      !== input.proposal_revision_id) {
    throw new Error("Acceptance decision does not match the frozen command");
  }
  for (let retry = 0; retry < 3; retry += 1) {
    const read = database.transaction("metadata", "readonly").objectStore("metadata")
      .get("local_intent_sequence");
    const previous = await new Promise<{ value?: number } | undefined>((resolve, reject) => {
      read.onsuccess = () => resolve(read.result as { value?: number } | undefined);
      read.onerror = () => reject(read.error ?? new Error("Journal sequence read failed"));
    });
    const priorSequence = previous?.value ?? 0;
    const sequence = priorSequence + 1;
    if (!Number.isSafeInteger(sequence)) throw new Error("Local Edit Journal sequence is invalid");
    const coverage = { ordered_coverage: [{ local_intent_sequence: sequence,
      intent_record_ref: flight.explicit_command_record_id,
      payload_digest: flight.frozen_request_digest }],
    covered_sequence_range: { first: sequence, last: sequence } };
    const bytes = new TextEncoder().encode(JSON.stringify(coverage));
    const hash = new Uint8Array(await workspace.cryptoImpl.subtle.digest("SHA-256", bytes));
    const coverageDigest: DigestValue = { algorithm: "sha256",
      profile: "storyos.local-edit-journal.submission-coverage.sha256.v1",
      value_hex_lowercase: [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("") };
    try { return await commitFlight(workspace, flight, sequence, priorSequence, coverageDigest); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== "Journal sequence changed") throw error;
    }
  }
  throw new Error("Journal sequence changed");
}

async function commitFlight(workspace: EditorReadyState,
  flight: Omit<DecisionFlight, "local_intent_sequence">,
  sequence: number, priorSequence: number, coverageDigest: DigestValue): Promise<DecisionFlight> {
  const transaction = workspace.database.transaction(
    ["metadata", "partitions", "intents", "submission_groups"],
    "readwrite", { durability: "strict" });
  const metadata = transaction.objectStore("metadata");
  const sequenceRequest = metadata.get("local_intent_sequence");
  const schemaRequest = metadata.get("schema");
  const prefix = `${decisionPrefix(flight.command_kind)}:${flight.journal_partition_id}:${flight.proposalId}:`;
  const pendingRequest = metadata.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
  const otherPrefix = `${flight.command_kind === "acceptProposal" ? "rejection" : "acceptance"}:${flight.journal_partition_id}:${flight.proposalId}:`;
  const otherPendingRequest = metadata.getAllKeys(IDBKeyRange.bound(otherPrefix,
    `${otherPrefix}\uffff`));
  const partitionRequest = transaction.objectStore("partitions")
    .get(workspace.partition.journal_partition_id);
  const previous = await new Promise<{ value?: number } | undefined>((resolve, reject) => {
    sequenceRequest.onsuccess = () => resolve(sequenceRequest.result as { value?: number } | undefined);
    sequenceRequest.onerror = () => reject(sequenceRequest.error ?? new Error("Journal sequence read failed"));
  });
  const [schema, partition, pendingKeys, otherPendingKeys] = await Promise.all([
    new Promise<{ version?: number } | undefined>((resolve, reject) => {
      schemaRequest.onsuccess = () => resolve(schemaRequest.result as { version?: number } | undefined);
      schemaRequest.onerror = () => reject(schemaRequest.error ?? new Error("Journal schema read failed"));
    }),
    new Promise<unknown>((resolve, reject) => {
      partitionRequest.onsuccess = () => resolve(partitionRequest.result);
      partitionRequest.onerror = () => reject(partitionRequest.error
        ?? new Error("Journal partition read failed"));
    }),
    new Promise<IDBValidKey[]>((resolve, reject) => {
      pendingRequest.onsuccess = () => resolve(pendingRequest.result);
      pendingRequest.onerror = () => reject(pendingRequest.error
        ?? new Error("Pending Acceptance read failed"));
    }),
    new Promise<IDBValidKey[]>((resolve, reject) => {
      otherPendingRequest.onsuccess = () => resolve(otherPendingRequest.result);
      otherPendingRequest.onerror = () => reject(otherPendingRequest.error
        ?? new Error("Pending decision read failed"));
    }),
  ]);
  if ((previous?.value ?? 0) !== priorSequence) {
    transaction.abort();
    throw new Error("Journal sequence changed");
  }
  const input = decisionInput(flight as DecisionFlight);
  if (schema?.version !== JOURNAL_DATABASE_VERSION
    || JSON.stringify(partition) !== JSON.stringify(workspace.partition)
    || flight.journal_partition_id !== workspace.partition.journal_partition_id
    || JSON.stringify(flight.project_scope) !== JSON.stringify(workspace.partition.project_scope)
    || flight.editor_session_id !== workspace.partition.editor_session_id
    || input.editor_session_id !== workspace.partition.editor_session_id
    || input.client_contract_revision !== workspace.partition.client_contract_revision
    || input.security_policy_revision !== workspace.partition.security_policy_revision) {
    transaction.abort();
    throw new Error("Acceptance Journal partition changed");
  }
  if (pendingKeys.length > 0 || otherPendingKeys.length > 0) {
    transaction.abort();
    throw new Error("A prior Acceptance decision is unresolved");
  }
  const created = { ...flight, local_intent_sequence: sequence };
  const createdAt = new Date().toISOString();
  const record = {
    explicit_command_record_id: flight.explicit_command_record_id,
    local_intent_sequence: sequence,
    journal_partition_id: flight.journal_partition_id,
    project_scope: flight.project_scope,
    proposal_id: flight.proposalId,
    editor_session_id: flight.editor_session_id,
    command_kind: flight.command_kind,
    exact_semantic_payload_ref: flight.journal_submission_group_id,
    semantic_payload_digest: flight.frozen_request_digest,
    exact_target_head_anchor_bindings: {
      proposal_revision_id: input.proposal_revision_id,
      ...(flight.command_kind === "acceptProposal" ? {
        validation_receipt_id: input.validation_receipt_id,
        authoritative_revision_id: input.authoritative_revision_id,
      } : { target_revisions: input.target_revisions }),
    },
    editor_contract_revision: "storyos.editor-contract.release-1.v3",
    author_visible_decision_ref: flight.author_visible_decision_ref,
    created_at: createdAt,
  };
  const group = {
    journal_submission_group_id: flight.journal_submission_group_id,
    journal_partition_id: flight.journal_partition_id,
    project_scope: flight.project_scope,
    proposal_id: flight.proposalId,
    editor_session_id: flight.editor_session_id,
    ordered_coverage: [{ local_intent_sequence: sequence,
      intent_record_ref: flight.explicit_command_record_id,
      payload_digest: flight.frozen_request_digest }],
    covered_sequence_range: { first: sequence, last: sequence },
    action_class: "explicit_editor_command",
    batch_policy_revision: "storyos.explicit-command-batch.release-1.v1",
    api_major: 1,
    method: "POST",
    route_template: decisionRoute(flight.command_kind),
    command_schema: flight.request.command_schema,
    command_kind: flight.command_kind,
    digest_profile: decisionDigestProfile(flight.command_kind),
    idempotency_key: flight.idempotencyKey,
    frozen_request_body_ref: flight.journal_submission_group_id,
    frozen_request_body: flight.request,
    frozen_request_digest_input_ref: flight.journal_submission_group_id,
    frozen_request_digest: flight.frozen_request_digest,
    frozen_payload_coverage_digest: coverageDigest,
    settlement: { kind: "unsettled" },
    acceptance_delivery: "frozen",
    frozen_at: createdAt,
  };
  metadata.put({ key: "local_intent_sequence", value: sequence });
  metadata.add(created);
  transaction.objectStore("intents").add(record);
  transaction.objectStore("submission_groups").add(group);
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Acceptance record write failed"));
    transaction.onerror = () => reject(transaction.error ?? new Error("Acceptance record write failed"));
  });
  return created as DecisionFlight;
}

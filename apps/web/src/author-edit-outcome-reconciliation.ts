import { closeAuthorEditKey, getApplyAuthorEditOutcome, StoryOSProtocolError }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { EditorBaseSnapshot }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  EditorWorkspace,
  JournalSubmissionGroup,
  JournalTurn,
  OutcomeQueryAttempt,
  OutcomeQueryReconciliation,
  ReconciliationEvidence,
  SubmissionSettlement,
  TransportCapsule,
} from "./editor-types.ts";
import { JOURNAL_DATABASE_VERSION } from "./local-edit-journal.ts";
import {
  beginOutcomeQueryAttempt,
  completeOutcomeQueryUnavailable,
  readSendCapsule,
  SEND_STORES,
  wentOut,
} from "./protected-transport-capsule.ts";
import { NoAnswerError } from "./no-answer.ts";
import { uuidV7 } from "./client-identity.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";

/** The Apply Author Edit response forms that the Web reads. Only v3 can have the Editor Session state (ADR 0106). */
export const APPLY_AUTHOR_EDIT_RESPONSE_SCHEMAS: readonly string[] = [
  "storyos.command.apply-author-edit.response.v2",
  "storyos.command.apply-author-edit.response.v3",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface GroupEvidenceView {
  settlement?: SubmissionSettlement;
  reconciliation?: OutcomeQueryReconciliation;
}

type ClosedOutcome =
  | { kind: "committed"; response: unknown }
  | { kind: "rejected"; reason: "challenge_expired_unconsumed" }
  | {
      kind: "requires_reconfirmation";
      command_id: string;
      author_command_admission_id: string;
      reconfirmation_reason:
        | "admission_expired"
        | "binding_changed"
        | "direct_edit_intent_unrecoverable";
    }
  | { kind: "still_unknown"; strongest: Exclude<ReconciliationEvidence,
      { kind: "no_outcome_observed" }> };

type ClosedStillUnknown = Extract<ClosedOutcome, { kind: "still_unknown" }>;

interface ValidatedOutcomeEnvelope {
  correlation_id: string;
  project_scope: unknown;
}

export interface DurableOutcomeQuery {
  group: JournalSubmissionGroup;
  attempt: OutcomeQueryAttempt;
  capsule: TransportCapsule;
  payload: ValidatedOutcomeEnvelope;
  captured: string;
  closed: ClosedOutcome;
}

interface SettleFromCommandResponseOptions {
  workspace: EditorWorkspace;
  group: JournalSubmissionGroup;
  response: unknown;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  durableQuery: DurableOutcomeQuery;
  journalTurn: JournalTurn;
}

function groupEvidenceRank(group: GroupEvidenceView | undefined): number {
  const settlement = group?.settlement?.kind;
  if (settlement === "applied_receipt_settled"
    || settlement === "zero_authority_receipt_settled"
    || settlement === "outcome_query_rejected_no_admission"
    || settlement === "outcome_query_requires_reconfirmation") {
    return 4;
  }
  const strongest = group?.reconciliation?.strongest?.kind;
  if (strongest === "admission_committed") return 3;
  if (strongest === "challenge_issued") return 2;
  if (group?.reconciliation?.kind === "outcome_query_unresolved") return 1;
  return 0;
}

function sameTerminalIdentity(
  left: GroupEvidenceView | undefined,
  right: GroupEvidenceView | undefined,
): boolean {
  const leftSettlement = left?.settlement as Record<string, unknown> | undefined;
  const rightSettlement = right?.settlement as Record<string, unknown> | undefined;
  const leftReceipt = leftSettlement?.receipt as Record<string, unknown> | undefined;
  const rightReceipt = rightSettlement?.receipt as Record<string, unknown> | undefined;
  return leftSettlement?.kind === rightSettlement?.kind
    && leftSettlement?.command_id === rightSettlement?.command_id
    && leftSettlement?.author_command_admission_id
      === rightSettlement?.author_command_admission_id
    && leftReceipt?.receipt_id === rightReceipt?.receipt_id
    && leftReceipt?.result === rightReceipt?.result
    && leftSettlement?.reason === rightSettlement?.reason
    && leftSettlement?.reconfirmation_reason === rightSettlement?.reconfirmation_reason;
}

function decideStrongerGroup(
  durable: JournalSubmissionGroup,
  next: JournalSubmissionGroup,
): JournalSubmissionGroup {
  const nextRank = groupEvidenceRank(next);
  const durableRank = groupEvidenceRank(durable);
  if (nextRank < durableRank) {
    throw new Error("Author Edit acknowledgement does not converge");
  }
  if (nextRank === durableRank) {
    if (JSON.stringify(durable) !== JSON.stringify(next)
      && !(nextRank === 4 && sameTerminalIdentity(durable, next))) {
      throw new Error("Author Edit acknowledgement does not converge");
    }
    return durable;
  }
  return next;
}

function putStrongerGroup(
  transaction: IDBTransaction,
  durable: JournalSubmissionGroup,
  next: JournalSubmissionGroup,
  activeBase: EditorBaseSnapshot | undefined,
  partitionId: string,
): JournalSubmissionGroup {
  let committed: JournalSubmissionGroup;
  try {
    committed = decideStrongerGroup(durable, next);
  } catch (error) {
    transaction.abort();
    throw error;
  }
  if (committed !== durable) {
    transaction.objectStore("submission_groups").put(next);
    if (activeBase !== undefined) {
      transaction.objectStore("metadata").put({
        key: `active_base:${partitionId}`,
        value: activeBase,
      });
    }
  }
  return committed;
}

function assertMatchingDurableGroup(
  durable: unknown,
  next: JournalSubmissionGroup,
  transaction: IDBTransaction,
): asserts durable is JournalSubmissionGroup {
  const stored = durable as JournalSubmissionGroup | undefined;
  if (!stored
    || stored.idempotency_key !== next.idempotency_key
    || JSON.stringify(stored.frozen_request_digest)
      !== JSON.stringify(next.frozen_request_digest)
    || JSON.stringify(stored.project_scope) !== JSON.stringify(next.project_scope)) {
    transaction.abort();
    throw new Error("Journal Submission Group is corrupt");
  }
}

async function commitGroupEvidence(
  workspace: EditorWorkspace,
  group: JournalSubmissionGroup,
  nextFromDurable: (durable: JournalSubmissionGroup, transaction: IDBTransaction) =>
    JournalSubmissionGroup | Promise<JournalSubmissionGroup>,
  activeBase?: EditorBaseSnapshot,
): Promise<JournalSubmissionGroup> {
  const stores = [
    ...(activeBase === undefined ? [] : ["metadata"]),
    "submission_groups", ...SEND_STORES,
  ];
  const transaction = workspace.database.transaction(stores, "readwrite");
  const groups = transaction.objectStore("submission_groups");
  const durable = await requestResult(groups.get(group.journal_submission_group_id));
  assertMatchingDurableGroup(durable, group, transaction);
  const committed = putStrongerGroup(
    transaction, durable, await nextFromDurable(durable, transaction), activeBase, workspace.partition.journal_partition_id,
  );
  await transactionResult(transaction);
  return committed;
}

export async function commitStrongerGroup(
  workspace: EditorWorkspace,
  next: JournalSubmissionGroup,
  activeBase?: EditorBaseSnapshot,
): Promise<JournalSubmissionGroup> {
  return commitGroupEvidence(workspace, next, () => next, activeBase);
}

export async function commitOutcomeQueryWithGroup(
  workspace: EditorWorkspace,
  {
    group, attempt, capsule, payload, captured, closed, next, activeBase,
  }: DurableOutcomeQuery & {
    next: JournalSubmissionGroup;
    activeBase?: EditorBaseSnapshot;
  },
): Promise<JournalSubmissionGroup> {
  const observationId = uuidV7(workspace.cryptoImpl);
  const digest = new Uint8Array(await workspace.cryptoImpl.subtle.digest(
    "SHA-256", new TextEncoder().encode(captured),
  ));
  const observation = {
    outcome_query_observation_id: observationId,
    outcome_query_attempt_id: attempt.outcome_query_attempt_id,
    journal_submission_group_id: group.journal_submission_group_id,
    exact_transport_retry_capsule_id: capsule.exact_transport_retry_capsule_id,
    local_response_payload_ref: observationId,
    local_response_payload: captured,
    exact_response_payload_digest: {
      algorithm: "sha256",
      profile: "storyos.local-edit-journal.payload.sha256.v1",
      value_hex_lowercase: [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    },
    schema_id: "storyos.query.apply-author-edit-outcome.response.v1",
    query_correlation_id: payload.correlation_id,
    project_scope: payload.project_scope,
    observed_at: new Date().toISOString(),
    outcome: closed.kind === "committed"
      ? { kind: "committed", exact_apply_author_edit_response_v2: closed.response }
      : closed.kind === "rejected"
        ? { kind: "rejected_no_admission", reason: "challenge_expired_unconsumed" }
        : closed.kind === "requires_reconfirmation"
          ? {
              kind: "requires_reconfirmation",
              command_id: closed.command_id,
              author_command_admission_id: closed.author_command_admission_id,
              reconfirmation_reason: closed.reconfirmation_reason,
            }
          : { kind: "still_unknown", observation: closed.strongest },
  };
  const transaction = workspace.database.transaction([
    "metadata",
    "partitions",
    "submission_groups",
    "transport_capsules",
    "outcome_query_attempts",
    "outcome_query_observations",
  ], "readwrite");
  const attempts = transaction.objectStore("outcome_query_attempts");
  const [schema, partition, durable, storedCapsule, stored] = await Promise.all([
    requestResult(transaction.objectStore("metadata").get("schema")),
    requestResult(transaction.objectStore("partitions")
      .get(workspace.partition.journal_partition_id)),
    requestResult(transaction.objectStore("submission_groups")
      .get(next.journal_submission_group_id)),
    requestResult(transaction.objectStore("transport_capsules")
      .get(capsule.exact_transport_retry_capsule_id)),
    requestResult(attempts.get(attempt.outcome_query_attempt_id)),
  ]);
  assertMatchingDurableGroup(durable, next, transaction);
  const schemaRecord = schema as { version?: unknown } | undefined;
  const storedAttempt = stored as OutcomeQueryAttempt | undefined;
  const availableCapsule = storedCapsule as TransportCapsule | undefined;
  if (schemaRecord?.version !== JOURNAL_DATABASE_VERSION
    || JSON.stringify(partition) !== JSON.stringify(workspace.partition)
    || next.journal_submission_group_id !== group.journal_submission_group_id
    || storedAttempt?.outcome?.kind !== "in_flight"
    || storedAttempt.journal_submission_group_id !== group.journal_submission_group_id
    || storedAttempt.exact_transport_retry_capsule_id !== capsule.exact_transport_retry_capsule_id
    || availableCapsule?.disposition?.kind !== "available"
    || availableCapsule.exact_transport_retry_capsule_id
      !== capsule.exact_transport_retry_capsule_id
    || availableCapsule.journal_submission_group_id !== group.journal_submission_group_id) {
    transaction.abort();
    throw new Error("Author Edit acknowledgement does not converge");
  }
  const committed = putStrongerGroup(
    transaction, durable, next, activeBase, workspace.partition.journal_partition_id,
  );
  const completedAttempt: OutcomeQueryAttempt = {
    ...storedAttempt,
    outcome: { kind: "response_observed", outcome_query_observation_id: observationId },
  };
  attempts.put(completedAttempt);
  transaction.objectStore("outcome_query_observations").add(observation);
  await transactionResult(transaction);
  return committed;
}

function closedOutcome(payload: unknown): ClosedOutcome | null {
  const candidate = payload as {
    schema_id?: unknown;
    correlation_id?: unknown;
    project_scope?: unknown;
    outcome?: {
      outcome_kind?: unknown;
      response?: { schema_id?: unknown };
      reason?: unknown;
      command_id?: unknown;
      author_command_admission_id?: unknown;
      reconfirmation_reason?: unknown;
      observation?: {
        observation_kind?: unknown;
        expires_at?: unknown;
        reconciliation_required?: unknown;
        command_id?: unknown;
        author_command_admission_id?: unknown;
      };
    };
  };
  // The v1 form is the form before ADR 0106. No outcome form has the Editor Session state.
  if ((candidate?.schema_id !== "storyos.query.apply-author-edit-outcome.response.v1"
      && candidate?.schema_id !== "storyos.query.apply-author-edit-outcome.response.v2"
      && candidate?.schema_id !== "storyos.command.close-author-edit-key.response.v1")
    || !UUID.test((candidate?.correlation_id ?? "") as string)
    || !candidate?.outcome
    || typeof candidate.outcome !== "object") {
    return null;
  }
  const { outcome } = candidate;
  if (outcome.outcome_kind === "committed" && APPLY_AUTHOR_EDIT_RESPONSE_SCHEMAS
    .includes(outcome.response?.schema_id as string)
    && !Object.hasOwn(outcome.response as object, "editor_session_state")) {
    return { kind: "committed", response: outcome.response };
  }
  if (outcome.outcome_kind === "rejected"
    && outcome.reason === "challenge_expired_unconsumed") {
    return { kind: "rejected", reason: "challenge_expired_unconsumed" };
  }
  if (outcome.outcome_kind === "requires_reconfirmation"
    && UUID.test((outcome.command_id ?? "") as string)
    && UUID.test((outcome.author_command_admission_id ?? "") as string)
    && (outcome.reconfirmation_reason === "admission_expired"
      || outcome.reconfirmation_reason === "binding_changed"
      || outcome.reconfirmation_reason === "direct_edit_intent_unrecoverable")) {
    return {
      kind: "requires_reconfirmation",
      command_id: outcome.command_id as string,
      author_command_admission_id: outcome.author_command_admission_id as string,
      reconfirmation_reason: outcome.reconfirmation_reason,
    };
  }
  if (outcome.outcome_kind === "still_unknown"
    && outcome.observation?.observation_kind === "challenge_issued"
    && typeof outcome.observation.expires_at === "string") {
    return {
      kind: "still_unknown",
      strongest: { kind: "challenge_issued", expires_at: outcome.observation.expires_at },
    };
  }
  if (outcome.outcome_kind === "still_unknown"
    && outcome.observation?.observation_kind === "admission_committed"
    && outcome.observation.reconciliation_required === true
    && UUID.test((outcome.observation.command_id ?? "") as string)
    && UUID.test((outcome.observation.author_command_admission_id ?? "") as string)) {
    return {
      kind: "still_unknown",
      strongest: {
        kind: "admission_committed",
        command_id: outcome.observation.command_id as string,
        author_command_admission_id:
          outcome.observation.author_command_admission_id as string,
        reconciliation_required: true,
      },
    };
  }
  return null;
}

function reduceStrongest(
  prior: OutcomeQueryReconciliation | undefined,
  nextClosed?: ClosedStillUnknown,
): OutcomeQueryReconciliation {
  const candidate = {
    kind: "outcome_query_unresolved" as const,
    strongest: nextClosed?.strongest ?? { kind: "no_outcome_observed" as const },
  };
  const priorGroup = { reconciliation: prior } as GroupEvidenceView;
  const nextGroup = { reconciliation: candidate };
  if (groupEvidenceRank(nextGroup) < groupEvidenceRank(priorGroup)) return prior!;
  if (prior?.strongest?.kind === "challenge_issued"
    && candidate.strongest.kind === "challenge_issued"
    && prior.strongest.expires_at !== candidate.strongest.expires_at) {
    throw new Error("Author Edit acknowledgement does not converge");
  }
  if (prior?.strongest?.kind === "admission_committed"
    && candidate.strongest.kind === "admission_committed"
    && (prior.strongest.command_id !== candidate.strongest.command_id
      || prior.strongest.author_command_admission_id
        !== candidate.strongest.author_command_admission_id)) {
    throw new Error("Author Edit acknowledgement does not converge");
  }
  return candidate;
}

/**
 * Marks a group that went out as unresolved. The check of its evidence is in the same transaction, because an open can run
 * while the earlier editor takes the evidence of a refused first send back (`takeBackFirstSend`).
 */
export async function markOutcomeQueryUnresolved(
  workspace: EditorWorkspace,
  group: JournalSubmissionGroup,
): Promise<JournalSubmissionGroup> {
  // Read the strongest group in the fence transaction. A concurrent outcome must
  // not turn an observed writer fence into a rejected evidence downgrade.
  return commitGroupEvidence(workspace, group, async (durable, transaction) => {
    if (groupEvidenceRank(durable) > 0 || !await wentOut(transaction, group)) return durable;
    return {
      ...durable,
      settlement: { kind: "unsettled" },
      reconciliation: {
        kind: "outcome_query_unresolved",
        strongest: { kind: "no_outcome_observed" },
      },
    };
  });
}

/**
 * The result of one read of an outcome. `not_received` and `still_unknown` are answers that leave the group unsettled. With
 * `not_received`, the Server has no row of the key, and the save can still arrive (ADR 0160). With `closed`, the group is
 * settled as a save that never applies.
 */
type OutcomeRead = { kind: "no_answer" } | { kind: "not_received" } | { kind: "settled" } | { kind: "closed" }
  | { kind: "still_unknown"; group: JournalSubmissionGroup };

/**
 * Reads the outcome of `group` and settles it. With `close`, it first closes the key, so the Server refuses a save that
 * arrives later.
 */
export async function reconcileLostAcknowledgement({
  workspace, group, baseUrl, fetchImpl, cryptoImpl, settleFromCommandResponse, journalTurn = (step) => step(), close,
}: {
  close?: true | undefined;
  workspace: EditorWorkspace;
  group: JournalSubmissionGroup;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  settleFromCommandResponse: (
    options: SettleFromCommandResponseOptions,
  ) => Promise<void>;
  journalTurn?: JournalTurn;
}): Promise<OutcomeRead> {
  const begun = await journalTurn(async () => {
    const available = await readSendCapsule(workspace, group);
    return available && { capsule: available, attempt: await beginOutcomeQueryAttempt(workspace, group, available,
      close ? "closeAuthorEditKey" : "getApplyAuthorEditOutcome") };
  });
  if (!begun) return { kind: "no_answer" };
  const { capsule, attempt } = begun;
  let payload: unknown;
  let captured = "";
  let unanswered: OutcomeRead = { kind: "no_answer" };
  try {
    const read = {
      baseUrl,
      projectId: workspace.partition.project_scope.project_id,
      idempotencyKey: group.idempotency_key,
      fetchImpl: async (url: RequestInfo | URL, options?: RequestInit) => {
        const response = await fetchImpl(url, options);
        captured = await response.clone().text();
        return response;
      },
    };
    payload = await (close ? closeAuthorEditKey({ ...read, request: { canonical_command_digest: group.frozen_request_digest } })
      : getApplyAuthorEditOutcome(read));
  } catch (error) {
    payload = null;
    if (error instanceof StoryOSProtocolError && error.status === 404) unanswered = { kind: "not_received" };
  }
  const closed = payload ? closedOutcome(payload) : null;
  if (!closed) {
    await journalTurn(() => completeOutcomeQueryUnavailable(
      workspace, group, attempt, payload ? "invalid_envelope" : "delivery_unknown",
    ));
    return unanswered;
  }
  const validatedPayload = payload as ValidatedOutcomeEnvelope;
  if (JSON.stringify(validatedPayload.project_scope) !== JSON.stringify(group.project_scope)) {
    await journalTurn(() => completeOutcomeQueryUnavailable(workspace, group, attempt, "invalid_envelope"));
    throw new Error("Author Edit acknowledgement does not converge");
  }
  const durableQuery = {
    group, attempt, capsule, payload: validatedPayload, captured, closed,
  };
  if (closed.kind === "committed") {
    try {
      await settleFromCommandResponse({
        workspace, group, response: closed.response, baseUrl, fetchImpl, cryptoImpl,
        durableQuery, journalTurn,
      });
    } catch (error) {
      // The read of the Editor Session got no answer, so the answer of this Query settles nothing.
      if (error instanceof NoAnswerError) {
        await journalTurn(() => completeOutcomeQueryUnavailable(workspace, group, attempt, "delivery_unknown"));
      }
      throw error;
    }
    return { kind: "settled" };
  }
  if (closed.kind === "rejected") {
    const rest = { ...group };
    delete rest.reconciliation;
    await journalTurn(() => commitOutcomeQueryWithGroup(workspace, {
      ...durableQuery,
      next: {
        ...rest,
        settlement: {
          kind: "outcome_query_rejected_no_admission",
          reason: "challenge_expired_unconsumed",
        },
      },
    }), "settlement");
    return { kind: "closed" };
  }
  if (closed.kind === "requires_reconfirmation") {
    const rest = { ...group };
    delete rest.reconciliation;
    await journalTurn(() => commitOutcomeQueryWithGroup(workspace, {
      ...durableQuery,
      next: {
        ...rest,
        settlement: {
          kind: "outcome_query_requires_reconfirmation",
          command_id: closed.command_id,
          author_command_admission_id: closed.author_command_admission_id,
          reconfirmation_reason: closed.reconfirmation_reason,
        },
      },
    }), "settlement");
    return { kind: "settled" };
  }
  return { kind: "still_unknown", group: await journalTurn(() => commitOutcomeQueryWithGroup(workspace, {
    ...durableQuery,
    next: {
      ...group,
      settlement: { kind: "unsettled" },
      reconciliation: reduceStrongest(group.reconciliation, closed),
    },
  })) };
}

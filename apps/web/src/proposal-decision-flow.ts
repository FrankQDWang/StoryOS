import { acceptProposal, createProjectCommandChallenge, digestAcceptProposal, digestRejectProposalOperations,
  getProposal, rejectProposalOperations, StoryOSProtocolError }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, AcceptProposalResponse, DigestValue, ProjectScope,
  RejectProposalOperationsRequest, RejectProposalOperationsResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { beginAcceptanceAttempt, finishAcceptanceAttempt } from "./acceptance-transport.ts";
import { createFlight, decisionInput, decisionMembers, decisionReference, decisionRoute,
  parsePreAdmissionAcceptanceProblem, readAcceptanceJournal, readFlight, writeFlight,
  type AcceptanceRefusal, type AcceptanceSettlement, type DecisionFlight, type RejectionSettlement }
  from "./acceptance-journal.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";
import type { EditorReadyState } from "./editor-types.ts";

/** The lock of the decisions of one Proposal in one Journal partition. Accept, Reject, and Withdraw share it. */
export function decisionLockName(workspace: EditorReadyState, proposalId: string): string {
  return `storyos-decision:${workspace.partition.journal_partition_id}:${proposalId}`;
}

type DecisionTarget = { baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto; workspace: EditorReadyState;
  proposalId: string };
type DecisionCall = DecisionTarget & { operationId: string; operationIds?: readonly string[] | undefined;
  proposalRevisionId: string };
export type AcceptanceCall = DecisionCall & { validationReceiptId: string; authoritativeRevisionId: string };
export type RejectionCall = DecisionCall & { targetRevisionId: string };

/** The values of the author's decision that its frozen command has. Only an Acceptance has a Validation Receipt. */
type DecisionValues = { proposalRevisionId: string; operationIds: string[]; validationReceiptId?: string | undefined;
  targetRevisionIds: string[] };
type DecisionResponse = AcceptProposalResponse | RejectProposalOperationsResponse;
/** The fields of an answer that the two commands have. */
type Acknowledgement = { schema_id: string; correlation_id: string; command_id: string;
  author_command_admission_id: string; project_scope: ProjectScope; effect: { kind: string };
  receipt: { receipt_id: string; project_scope: ProjectScope; author_command_admission_id: string; result: string;
    proposal_id: string; proposal_revision_id: string; idempotency_key: string; command_digest: DigestValue } };
type Input = ReturnType<typeof decisionInput>;

/** The data of one kind of decision: what the two commands need, and nothing else. */
type DecisionKind = {
  command: DecisionFlight["command_kind"];
  prefix: "acceptance" | "rejection";
  word: "Acceptance" | "Rejection";
  unresolved: string;
  schema: string;
  request(values: DecisionValues, workspace: EditorReadyState, correlationId: string): DecisionFlight["request"];
  digest(request: DecisionFlight["request"], cryptoImpl: Crypto): Promise<DigestValue>;
  send(options: { baseUrl: string; projectId: string; proposalId: string; fetchImpl: typeof fetch;
    idempotencyKey: string; antiForgery: string; request: DecisionFlight["request"] }): Promise<DecisionResponse>;
  /** The terms of the check of an answer that only this kind has. */
  answers(response: DecisionResponse, input: Input): boolean;
  /** After an HTTP error answer, the refusal of this command that the Server recorded, if this kind has one. */
  refusal?(target: DecisionTarget, flight: DecisionFlight, error: StoryOSProtocolError):
    Promise<AcceptanceRefusal | undefined>;
};

const clientContractRevision = () => RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision;

const ACCEPTANCE: DecisionKind = {
  command: "acceptProposal", prefix: "acceptance", word: "Acceptance",
  unresolved: "A prior Acceptance decision is unresolved. Reload and inspect its result.",
  schema: "storyos.command.accept-proposal.request.v1",
  request: (values, workspace, correlationId): AcceptProposalRequest => ({
    command_schema: "storyos.command.accept-proposal.request.v1",
    accept_proposal_input: {
      proposal_revision_id: values.proposalRevisionId,
      validation_receipt_id: values.validationReceiptId ?? "",
      selected_operation_ids: values.operationIds,
      expected_authoritative_revision_id: values.targetRevisionIds[0] ?? "",
      editor_session_id: workspace.partition.editor_session_id,
      client_contract_revision: clientContractRevision(),
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: correlationId,
    },
  }),
  digest: (request, cryptoImpl) => digestAcceptProposal(request as AcceptProposalRequest, cryptoImpl),
  send: (options) => acceptProposal({ ...options, request: options.request as AcceptProposalRequest }),
  answers: (response, input) => {
    const accepted = response as AcceptProposalResponse;
    return (accepted.schema_id === "storyos.command.accept-proposal.response.v1"
      || accepted.schema_id === "storyos.command.accept-proposal.response.v2")
      && accepted.receipt.validation_receipt_id === input.validation_receipt_id
      && JSON.stringify(accepted.receipt.selected_operation_ids) === JSON.stringify(input.selected_operation_ids);
  },
  refusal: recordedRefusal,
};

const REJECTION: DecisionKind = {
  command: "rejectProposalOperations", prefix: "rejection", word: "Rejection",
  unresolved: "A prior Rejection decision is unresolved",
  schema: "storyos.command.reject-proposal-operations.request.v1",
  request: (values, workspace, correlationId): RejectProposalOperationsRequest => ({
    command_schema: "storyos.command.reject-proposal-operations.request.v1",
    reject_proposal_operations_input: {
      proposal_revision_id: values.proposalRevisionId,
      selected_pending_operation_ids: values.operationIds,
      expected_target_revisions: values.targetRevisionIds,
      rejection_reason: { kind: "author_declined", note: { kind: "omitted" } },
      editor_session_id: workspace.partition.editor_session_id,
      client_contract_revision: clientContractRevision(),
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: correlationId,
    },
  }),
  digest: (request, cryptoImpl) =>
    digestRejectProposalOperations(request as RejectProposalOperationsRequest, cryptoImpl),
  send: (options) => rejectProposalOperations({ ...options,
    request: options.request as RejectProposalOperationsRequest }),
  answers: (response, input) => {
    const rejected = response as RejectProposalOperationsResponse;
    return rejected.schema_id === "storyos.command.reject-proposal-operations.response.v1"
      && JSON.stringify(rejected.receipt.selected_pending_operation_ids)
        === JSON.stringify(input.selected_operation_ids)
      && JSON.stringify(rejected.receipt.expected_target_revisions) === JSON.stringify(input.target_revisions);
  },
};

export function acceptDisplayedBlockProposal(options: AcceptanceCall): Promise<AcceptProposalResponse> {
  return decide(ACCEPTANCE, options, { proposalRevisionId: options.proposalRevisionId,
    operationIds: [...options.operationIds ?? [options.operationId]].sort(),
    validationReceiptId: options.validationReceiptId, targetRevisionIds: [options.authoritativeRevisionId] },
  ) as Promise<AcceptProposalResponse>;
}

export function rejectDisplayedBlockProposal(options: RejectionCall): Promise<RejectProposalOperationsResponse> {
  return decide(REJECTION, options, { proposalRevisionId: options.proposalRevisionId,
    operationIds: [...options.operationIds ?? [options.operationId]].sort(),
    targetRevisionIds: [options.targetRevisionId] }) as Promise<RejectProposalOperationsResponse>;
}

export function retryPendingDisplayedAcceptance(options: DecisionTarget): Promise<AcceptProposalResponse> {
  return retry(ACCEPTANCE, options) as Promise<AcceptProposalResponse>;
}

export function retryPendingDisplayedRejection(options: DecisionTarget): Promise<RejectProposalOperationsResponse> {
  return retry(REJECTION, options) as Promise<RejectProposalOperationsResponse>;
}

function locked<T>(kind: DecisionKind, target: DecisionTarget, action: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks === undefined) {
    throw new Error(`Protected ${kind.word} transport lock is unavailable`);
  }
  return navigator.locks.request(decisionLockName(target.workspace, target.proposalId), action);
}

function decide(kind: DecisionKind, target: DecisionTarget, values: DecisionValues): Promise<DecisionResponse> {
  return locked(kind, target, () => decideLocked(kind, target, values));
}

/** Sends again the one stored decision of this kind of the Proposal. The read of the flight is inside the lock. */
function retry(kind: DecisionKind, target: DecisionTarget): Promise<DecisionResponse> {
  return locked(kind, target, async () => {
    const prefix = `${kind.prefix}:${target.workspace.partition.journal_partition_id}:${target.proposalId}:`;
    const request = target.workspace.database.transaction("metadata", "readonly")
      .objectStore("metadata").getAll(IDBKeyRange.bound(prefix, `${prefix}￿`));
    const flights = await new Promise<DecisionFlight[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result as DecisionFlight[]);
      request.onerror = () => reject(request.error ?? new Error(`${kind.word} record read failed`));
    });
    const flight = flights[0];
    if (flights.length !== 1 || flight?.command_kind !== kind.command) {
      throw new Error(`${kind.word} recovery is not available`);
    }
    const input = decisionInput(flight);
    return decideLocked(kind, target, { proposalRevisionId: input.proposal_revision_id,
      operationIds: decisionMembers(flight.author_visible_decision_ref),
      validationReceiptId: input.validation_receipt_id, targetRevisionIds: input.target_revisions });
  });
}

/** An unknown delivery of the command: the request went, and no answer of the Server came. */
class UnknownDelivery extends Error {
  readonly sendError: unknown;
  constructor(sendError: unknown) {
    super(sendError instanceof Error ? sendError.message : "Decision delivery is unknown");
    this.sendError = sendError;
  }
}

async function decideLocked(kind: DecisionKind, target: DecisionTarget, values: DecisionValues):
  Promise<DecisionResponse> {
  const { workspace } = target;
  const partition = workspace.partition;
  const key = `${kind.prefix}:${partition.journal_partition_id}:${target.proposalId}:${values.proposalRevisionId}:${values.operationIds.join(",")}`;
  let flight = await readFlight(workspace.database, key);
  if (flight !== undefined && flight.command_kind !== kind.command) throw new Error(kind.unresolved);
  let journal = await readAcceptanceJournal(workspace);
  if (flight === undefined) {
    const prior = journal.records.find((record) => {
      const decision = record.author_visible_decision_ref as DecisionFlight["author_visible_decision_ref"] | undefined;
      return record.command_kind === kind.command && decision?.proposal_id === target.proposalId
        && decision.revision_id === values.proposalRevisionId
        && JSON.stringify(decisionMembers(decision)) === JSON.stringify(values.operationIds);
    });
    if (prior !== undefined) {
      const group = journal.groups.find((item) =>
        (item.ordered_coverage as { intent_record_ref: string }[] | undefined)?.[0]?.intent_record_ref
          === prior.explicit_command_record_id);
      const settlement = group?.settlement as { kind: string; response?: DecisionResponse } | undefined;
      const body = group?.frozen_request_body as DecisionFlight["request"] | undefined;
      const input = body === undefined ? undefined
        : decisionInput({ command_kind: kind.command, request: body } as DecisionFlight);
      if (settlement?.kind === "settled" && settlement.response !== undefined
        && input !== undefined && input.validation_receipt_id === values.validationReceiptId
        && JSON.stringify(input.target_revisions) === JSON.stringify(values.targetRevisionIds)) {
        return settlement.response;
      }
      throw new Error(kind.unresolved);
    }
    const request = kind.request(values, workspace, uuidV7(target.cryptoImpl));
    flight = await createFlight(workspace, {
      key,
      kind: "explicit_editor_command",
      explicit_command_record_id: uuidV7(target.cryptoImpl),
      journal_submission_group_id: uuidV7(target.cryptoImpl),
      journal_partition_id: partition.journal_partition_id,
      project_scope: partition.project_scope,
      editor_session_id: partition.editor_session_id,
      command_kind: kind.command,
      author_visible_decision_ref: decisionReference(target.proposalId, values.proposalRevisionId,
        values.operationIds),
      frozen_request_digest: await kind.digest(request, target.cryptoImpl),
      settlement: "frozen",
      proposalId: target.proposalId,
      idempotencyKey: uuidV7(target.cryptoImpl),
      request,
    } as Omit<DecisionFlight, "local_intent_sequence">);
    journal = await readAcceptanceJournal(workspace);
  }
  if (flight.problem !== undefined) {
    throw new Error(`${kind.word} response requires review (HTTP ${flight.problem.status})`);
  }
  const input = decisionInput(flight);
  const group = journal.groups.find((item) => item.journal_submission_group_id
    === flight.journal_submission_group_id);
  const record = journal.records.find((item) => item.explicit_command_record_id
    === flight.explicit_command_record_id);
  if (flight.key !== key || flight.kind !== "explicit_editor_command" || flight.command_kind !== kind.command
    || flight.proposalId !== target.proposalId
    || group === undefined || record === undefined
    || (group.settlement as { kind?: string }).kind !== "unsettled"
    || group.idempotency_key !== flight.idempotencyKey
    || JSON.stringify(group.frozen_request_body) !== JSON.stringify(flight.request)
    || record.local_intent_sequence !== flight.local_intent_sequence
    || flight.journal_partition_id !== partition.journal_partition_id
    || JSON.stringify(flight.project_scope) !== JSON.stringify(partition.project_scope)
    || flight.editor_session_id !== partition.editor_session_id
    || input.editor_session_id !== partition.editor_session_id
    || flight.request.command_schema !== kind.schema
    || input.proposal_revision_id !== values.proposalRevisionId
    || input.validation_receipt_id !== values.validationReceiptId
    || JSON.stringify(input.selected_operation_ids) !== JSON.stringify(values.operationIds)
    || JSON.stringify(input.target_revisions) !== JSON.stringify(values.targetRevisionIds)
    || flight.author_visible_decision_ref.proposal_id !== target.proposalId
    || JSON.stringify(decisionMembers(flight.author_visible_decision_ref)) !== JSON.stringify(values.operationIds)
    || flight.author_visible_decision_ref.revision_id !== values.proposalRevisionId
    || JSON.stringify(flight.frozen_request_digest)
      !== JSON.stringify(await kind.digest(flight.request, target.cryptoImpl))) {
    throw new Error(kind.unresolved);
  }
  const projectId = partition.project_scope.project_id;
  if (flight.nonce === undefined) {
    const challenge = await createProjectCommandChallenge({
      baseUrl: target.baseUrl,
      projectId,
      fetchImpl: target.fetchImpl,
      request: {
        method: "POST",
        route_template: decisionRoute(kind.command),
        command_schema: flight.request.command_schema,
        canonical_command_digest: flight.frozen_request_digest,
        idempotency_key: flight.idempotencyKey,
      },
    });
    flight.nonce = challenge.nonce;
    flight.challengeExpiresAt = challenge.expires_at;
    await writeFlight(workspace.database, flight);
  }
  const frozen = flight;
  const submit = async () => {
    const attempt = await beginAcceptanceAttempt(workspace, frozen);
    let response: DecisionResponse;
    try {
      response = await kind.send({ baseUrl: target.baseUrl, projectId, proposalId: frozen.proposalId,
        fetchImpl: target.fetchImpl, idempotencyKey: frozen.idempotencyKey, antiForgery: frozen.nonce ?? "",
        request: frozen.request });
    } catch (error) {
      if (error instanceof StoryOSProtocolError && error.code === "command_http_error") {
        const refusal = await kind.refusal?.(target, frozen, error);
        const problem = attempt.ordinal === 1
          ? parsePreAdmissionAcceptanceProblem(error.status ?? 0, error.responseBody ?? "") : undefined;
        if (refusal !== undefined) {
          await writeFlight(workspace.database, frozen, { kind: "refused", refusal });
        } else if (problem !== undefined) {
          await writeFlight(workspace.database, frozen, { kind: "pre_admission_problem", problem });
        } else {
          await writeFlight(workspace.database, { ...frozen, settlement: "known_problem",
            problem: { status: error.status ?? 0, code: error.code, responseBody: error.responseBody ?? "" } });
        }
        await finishAcceptanceAttempt(workspace.database, attempt.id, { kind: "response_observed" });
        throw error;
      }
      await finishAcceptanceAttempt(workspace.database, attempt.id, { kind: "delivery_unknown",
        evidence: error instanceof StoryOSProtocolError && error.code === "command_invalid_json"
          ? "response_unreadable" : "connection_lost" });
      throw new UnknownDelivery(error);
    }
    const answer = response as Acknowledgement;
    if (typeof answer.command_id !== "string" || answer.command_id.length === 0
      || typeof answer.author_command_admission_id !== "string" || answer.author_command_admission_id.length === 0
      || typeof answer.receipt.receipt_id !== "string" || answer.receipt.receipt_id.length === 0
      || answer.correlation_id !== input.correlation_id
      || answer.project_scope.owner_user_id !== frozen.project_scope.owner_user_id
      || answer.project_scope.project_id !== frozen.project_scope.project_id
      || answer.receipt.project_scope.owner_user_id !== frozen.project_scope.owner_user_id
      || answer.receipt.project_scope.project_id !== frozen.project_scope.project_id
      || answer.author_command_admission_id !== answer.receipt.author_command_admission_id
      || answer.receipt.result !== answer.effect.kind
      || answer.receipt.proposal_id !== frozen.proposalId
      || answer.receipt.proposal_revision_id !== input.proposal_revision_id
      || answer.receipt.idempotency_key !== frozen.idempotencyKey
      || JSON.stringify(answer.receipt.command_digest) !== JSON.stringify(frozen.frozen_request_digest)
      || !kind.answers(response, input)) {
      await finishAcceptanceAttempt(workspace.database, attempt.id,
        { kind: "delivery_unknown", evidence: "response_unreadable" });
      throw new Error(`${kind.word} acknowledgement does not match the frozen command`);
    }
    await writeFlight(workspace.database, frozen, { kind: "settled", response } as AcceptanceSettlement | RejectionSettlement);
    await finishAcceptanceAttempt(workspace.database, attempt.id, { kind: "response_observed" });
    return response;
  };
  // One resend after an unknown delivery. After a second one the flight is `delivery_unknown`, and the caller gets
  // the error of the send: a failed write of that state leaves the frozen flight, which a retry can send again.
  try { return await submit(); } catch (error) {
    if (!(error instanceof UnknownDelivery)) throw error;
    try { return await submit(); } catch (retryError) {
      if (!(retryError instanceof UnknownDelivery)) throw retryError;
      try { await writeFlight(workspace.database, { ...frozen, settlement: "delivery_unknown" }); } catch { /* The frozen flight stays. */ }
      throw retryError.sendError;
    }
  }
}

async function recordedRefusal(target: DecisionTarget, flight: DecisionFlight,
  error: StoryOSProtocolError): Promise<AcceptanceRefusal | undefined> {
  if (error.status !== 409 && error.status !== 422) return undefined;
  const input = decisionInput(flight);
  try {
    const inspected = await getProposal({ baseUrl: target.baseUrl, fetchImpl: target.fetchImpl,
      projectId: flight.project_scope.project_id, proposalId: flight.proposalId });
    const refusal = inspected.proposal.latest_acceptance_refusal;
    return inspected.project_scope.owner_user_id === flight.project_scope.owner_user_id
      && inspected.project_scope.project_id === flight.project_scope.project_id
      && refusal.kind === "present"
      && refusal.correlation_id === input.correlation_id
      && refusal.command_schema === flight.request.command_schema
      && refusal.client_contract_revision === input.client_contract_revision
      && refusal.security_policy_revision === input.security_policy_revision
      ? refusal : undefined;
  } catch { return undefined; }
}

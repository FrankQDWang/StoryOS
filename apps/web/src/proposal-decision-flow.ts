import { acceptProposal, createProjectCommandChallenge, getProposal, rejectProposalOperations, RELEASE_1_OPERATIONS,
  StoryOSProtocolError }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, AcceptProposalResponse, DigestValue, ProjectScope,
  RejectProposalOperationsRequest, RejectProposalOperationsResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { beginAcceptanceAttempt, finishAcceptanceAttempt } from "./acceptance-transport.ts";
import { createChallengeAdmissionWait, type ChallengeAdmissionWait } from "./challenge-admission-wait.ts";
import { createFlight, decisionInput, decisionMembers, decisionPrefix, decisionReference, digestDecision,
  parsePreAdmissionAcceptanceProblem, readAcceptanceJournal, readFlight, writeFlight,
  type AcceptanceRefusal, type AcceptanceSettlement, type DecisionCommand, type DecisionFlight,
  type RejectionSettlement }
  from "./acceptance-journal.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";
import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import type { EditorReadyState } from "./editor-types.ts";
import { commandRefusalCode } from "./refused-command.ts";

/** The lock of the decisions of one Proposal in one Journal partition. Accept, Reject, and Withdraw share it. */
export function decisionLockName(workspace: EditorReadyState, proposalId: string): string {
  return `storyos-decision:${workspace.partition.journal_partition_id}:${proposalId}`;
}

/**
 * One decision call of the page, also after the end of the display that started it (#2562). A Chapter switch is refused
 * while it `waits`. A Withdrawal is `released` when its record is stored. An Acceptance or a Rejection is `answered` when
 * its locked call ended, and the page can then open again before the call is `ended`.
 */
export type PageDecisionCall = { readonly proposalId: string;
  readonly phase: "waits" | "released" | "answered" | "ended"; readonly end: () => void };

/**
 * The wait of one call of a decision on a 429 of its Command Challenge (#2188). `waiting` is true from the 429 until
 * the next Challenge request starts. The flow sets `cancelled` when the call ends by the cancel of `admission`, so the
 * display reads that mark and not the value that the call threw (#2188 rule 4). `released` tells that no
 * Chapter switch is refused for the call from now on: an Acceptance or a Rejection ended, or a Withdrawal has its stored
 * record (#2541, #2562). The flow sets `limited` when the time limit of a request of the call ended that request, and
 * `notApplied` when an error answer settled the decision as not applied (#2562).
 */
export type DecisionWait = { admission: ChallengeAdmissionWait; waiting?: (on: boolean) => void; released?: () => void;
  cancelled?: true; limited?: true; notApplied?: NotApplied };
type NotApplied = "challenge" | "later_revision";
/** The `fetch` of the requests of one decision call, with the time limit of each request. */
export const decisionFetch = (fetchImpl: typeof fetch, limitMs: number, wait: DecisionWait | undefined) =>
  limitedFetch(fetchImpl, limitMs, () => { if (wait !== undefined) wait.limited = true; });
/** The display cancelled the wait of the call. The call sent nothing more and wrote nothing (#2188 rule 4). */
export class DecisionWaitCancelled extends Error {
  constructor() { super("The wait of the decision was cancelled"); }
}
/**
 * Sends the Command Challenge request of a decision, and sends it again with the same key after each HTTP 429 answer
 * (#2188). A call with no `wait` waits with the timers of the page. The wait reads the failure of a request only when
 * the answer to that request had the status 429. Each other failure goes to the caller at once and unchanged (#2188
 * rule 5).
 */
export async function decisionChallenge<T>(wait: DecisionWait | undefined, fetchImpl: typeof fetch,
  request: (fetchImpl: typeof fetch) => Promise<T>): Promise<T> {
  const admission = wait?.admission ?? createChallengeAdmissionWait();
  // The status of the answer to the current request. Each request starts with `undefined`, so a request with no answer
  // (a rejection of `fetch`, or a failure before `fetch`) has no status.
  let status: number | undefined;
  const recorded: typeof fetch = async (input, init) => {
    const response = await fetchImpl(input, init);
    status = response.status;
    return response;
  };
  let held: { value: unknown } | undefined;
  let answer: T | undefined;
  try {
    answer = await admission.retry(async () => {
      wait?.waiting?.(false);
      status = undefined;
      try {
        return await request(recorded);
      } catch (error: unknown) {
        if (status === 429) throw error;
        held = { value: error };
        throw held;
      }
    }, () => wait?.waiting?.(true));
  } catch (error: unknown) {
    if (held !== undefined && error === held) throw held.value;
    throw error;
  }
  if (answer === undefined) {
    if (wait !== undefined) wait.cancelled = true;
    throw new DecisionWaitCancelled();
  }
  return answer;
}

type DecisionTarget = { baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto; workspace: EditorReadyState;
  proposalId: string; wait?: DecisionWait | undefined };
type DecisionCall = DecisionTarget & { operationId: string; operationIds?: readonly string[] | undefined;
  proposalRevisionId: string };
export type AcceptanceCall = DecisionCall & { validationReceiptId: string; authoritativeRevisionId: string };
export type RejectionCall = DecisionCall & { targetRevisionId: string };

/** The values of the author's decision that its frozen command has. Only an Acceptance has a Validation Receipt. */
type DecisionValues = { proposalRevisionId: string; operationIds: string[]; validationReceiptId?: string | undefined;
  targetRevisionIds: string[] };
type DecisionResponse = AcceptProposalResponse | RejectProposalOperationsResponse;
/**
 * The fields of an answer that the check reads. The client gives the parsed JSON with no check, so each field can be
 * absent, and the value can be `null` or a value that is not an object: the check reads each field with `?.`.
 */
type Receipt = Partial<{ receipt_id: string; project_scope: Partial<ProjectScope>; author_command_admission_id: string;
  result: string; proposal_id: string; proposal_revision_id: string; idempotency_key: string;
  command_digest: DigestValue; validation_receipt_id: string; selected_operation_ids: string[];
  selected_pending_operation_ids: string[]; expected_target_revisions: string[] }>;
type Acknowledgement = Partial<{ schema_id: string; correlation_id: string; command_id: string;
  author_command_admission_id: string; project_scope: Partial<ProjectScope>; effect: Partial<{ kind: string }>;
  receipt: Receipt }> | null | undefined;
type Input = ReturnType<typeof decisionInput>;

/**
 * The data of one kind of decision that the Local Edit Journal does not have. The Journal gives the key prefix, the
 * request schema, the digest, and the route of each command kind.
 */
type DecisionKind = {
  command: DecisionFlight["command_kind"];
  word: "Acceptance" | "Rejection";
  unresolved: string;
  frozenCommand(values: DecisionValues, workspace: EditorReadyState, correlationId: string): DecisionCommand;
  send(options: { baseUrl: string; projectId: string; proposalId: string; fetchImpl: typeof fetch;
    idempotencyKey: string; antiForgery: string; request: DecisionFlight["request"] }): Promise<DecisionResponse>;
  /** The schemas of an answer. The check reads them before each other field. */
  responseSchemas: string[];
  /** The terms of the check of the Receipt of an answer that only this kind has. */
  answers(receipt: Receipt | undefined, input: Input): boolean;
  /** After an HTTP error answer, the refusal of this command that the Server recorded, if this kind has one. */
  refusal?(target: DecisionTarget, flight: DecisionFlight, error: StoryOSProtocolError):
    Promise<AcceptanceRefusal | undefined>;
};

const clientContractRevision = () => RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision;

const ACCEPTANCE: DecisionKind = {
  command: "acceptProposal", word: "Acceptance",
  unresolved: "A prior Acceptance decision is unresolved. Reload and inspect its result.",
  frozenCommand: (values, workspace, correlationId) => ({ command_kind: "acceptProposal", request: {
    command_schema: RELEASE_1_OPERATIONS.acceptProposal.requestSchema,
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
  } }),
  send: (options) => acceptProposal({ ...options, request: options.request as AcceptProposalRequest }),
  responseSchemas: ["storyos.command.accept-proposal.response.v1", "storyos.command.accept-proposal.response.v2"],
  answers: (receipt, input) => receipt?.validation_receipt_id === input.validation_receipt_id
    && JSON.stringify(receipt?.selected_operation_ids) === JSON.stringify(input.selected_operation_ids),
  refusal: recordedRefusal,
};

const REJECTION: DecisionKind = {
  command: "rejectProposalOperations", word: "Rejection",
  unresolved: "A prior Rejection decision is unresolved",
  frozenCommand: (values, workspace, correlationId) => ({ command_kind: "rejectProposalOperations", request: {
    command_schema: RELEASE_1_OPERATIONS.rejectProposalOperations.requestSchema,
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
  } }),
  send: (options) => rejectProposalOperations({ ...options,
    request: options.request as RejectProposalOperationsRequest }),
  responseSchemas: ["storyos.command.reject-proposal-operations.response.v1"],
  answers: (receipt, input) => JSON.stringify(receipt?.selected_pending_operation_ids)
      === JSON.stringify(input.selected_operation_ids)
    && JSON.stringify(receipt?.expected_target_revisions) === JSON.stringify(input.target_revisions),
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

/** An `async` function, so that each call gives a promise also when the browser has no lock manager. */
async function locked<T>(kind: DecisionKind, target: DecisionTarget, action: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks === undefined) {
    throw new Error(`Protected ${kind.word} transport lock is unavailable`);
  }
  try {
    return await navigator.locks.request(decisionLockName(target.workspace, target.proposalId), action);
  } finally {
    target.wait?.released?.();
  }
}

function decide(kind: DecisionKind, target: DecisionTarget, values: DecisionValues): Promise<DecisionResponse> {
  return locked(kind, target, () => decideLocked(kind, target, values));
}

/**
 * Sends again the one stored decision of this kind of the Proposal. The read of the flight is inside the lock. The check
 * of the page can settle the flight with no lock, so a retry never makes a new flight.
 */
function retry(kind: DecisionKind, target: DecisionTarget): Promise<DecisionResponse> {
  return locked(kind, target, async () => {
    const prefix = `${decisionPrefix(kind.command)}:${target.workspace.partition.journal_partition_id}:${target.proposalId}:`;
    const request = target.workspace.database.transaction("metadata", "readonly")
      .objectStore("metadata").getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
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
      validationReceiptId: input.validation_receipt_id, targetRevisionIds: input.target_revisions }, flight);
  });
}

/**
 * A rejection of the `fetch` of the command send. The flow reads no class, code, or field of the rejected value: it
 * reads the class of an error only when the `fetch` gave a response.
 */
class FetchRejection {
  readonly value: unknown;
  constructor(value: unknown) {
    this.value = value;
  }
}

/**
 * An unknown delivery of the command: the request went, and no answer of the Server came. It keeps the value that the
 * send threw, which the caller gets as it is (change 9). The flow reads no field of that value.
 */
class UnknownDelivery extends Error {
  readonly sendError: unknown;
  constructor(sendError: unknown) {
    super("The delivery of the command is unknown");
    this.sendError = sendError;
  }
}

/** `given` is the flight of a retry. With no `given`, a decision with no flight makes one. */
async function decideLocked(kind: DecisionKind, target: DecisionTarget, values: DecisionValues, given?: DecisionFlight):
  Promise<DecisionResponse> {
  const { workspace } = target;
  // The author pressed the retry of a `given` flight.
  const limit = given === undefined ? DECISION_SEND_LIMIT_MS : DECISION_RETRY_LIMIT_MS;
  const partition = workspace.partition;
  const key = `${decisionPrefix(kind.command)}:${partition.journal_partition_id}:${target.proposalId}:${values.proposalRevisionId}:${values.operationIds.join(",")}`;
  let flight = given ?? await readFlight(workspace.database, key);
  if (flight !== undefined && flight.command_kind !== kind.command) throw new Error(kind.unresolved);
  // The one read of the stored form of b277a50e for an HTTP error answer with no proof: the flight `known_problem`
  // with a `problem` (b277a50e wrote the two together). That answer proves nothing, so the flight becomes
  // `delivery_unknown` with no `problem` before each other step, and its group follows it (#2186 rule 4).
  if (flight !== undefined && (flight.settlement as string) === "known_problem") {
    const { problem: _problem, ...known } = flight as DecisionFlight & { problem?: unknown };
    flight = { ...known, settlement: "delivery_unknown" };
    await writeFlight(workspace.database, flight);
  }
  // The read validates the Journal before a new flight writes to it (#2183 rule 8).
  let journal = await readAcceptanceJournal(workspace);
  // A click with no flight is a new attempt, also after an earlier record of the same decision (#2183).
  if (flight === undefined) {
    const command = kind.frozenCommand(values, workspace, uuidV7(target.cryptoImpl));
    flight = await createFlight(workspace, {
      key,
      kind: "explicit_editor_command",
      explicit_command_record_id: uuidV7(target.cryptoImpl),
      journal_submission_group_id: uuidV7(target.cryptoImpl),
      journal_partition_id: partition.journal_partition_id,
      project_scope: partition.project_scope,
      editor_session_id: partition.editor_session_id,
      author_visible_decision_ref: decisionReference(target.proposalId, values.proposalRevisionId,
        values.operationIds),
      frozen_request_digest: await digestDecision(command, target.cryptoImpl),
      settlement: "frozen",
      proposalId: target.proposalId,
      idempotencyKey: uuidV7(target.cryptoImpl),
      ...command,
    });
    journal = await readAcceptanceJournal(workspace);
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
    || flight.request.command_schema !== RELEASE_1_OPERATIONS[kind.command].requestSchema
    || input.proposal_revision_id !== values.proposalRevisionId
    || input.validation_receipt_id !== values.validationReceiptId
    || JSON.stringify(input.selected_operation_ids) !== JSON.stringify(values.operationIds)
    || JSON.stringify(input.target_revisions) !== JSON.stringify(values.targetRevisionIds)
    || flight.author_visible_decision_ref.proposal_id !== target.proposalId
    || JSON.stringify(decisionMembers(flight.author_visible_decision_ref)) !== JSON.stringify(values.operationIds)
    || flight.author_visible_decision_ref.revision_id !== values.proposalRevisionId
    || JSON.stringify(flight.frozen_request_digest)
      !== JSON.stringify(await digestDecision(flight, target.cryptoImpl))) {
    throw new Error(kind.unresolved);
  }
  const projectId = partition.project_scope.project_id;
  if (flight.nonce === undefined) {
    const stored = flight;
    const limited = decisionFetch(target.fetchImpl, limit, target.wait);
    const challenge = await decisionChallenge(target.wait, limited, (fetchImpl) => createProjectCommandChallenge({
      baseUrl: target.baseUrl,
      projectId,
      fetchImpl,
      request: {
        method: RELEASE_1_OPERATIONS[kind.command].method,
        route_template: RELEASE_1_OPERATIONS[kind.command].routeTemplate,
        command_schema: stored.request.command_schema,
        canonical_command_digest: stored.frozen_request_digest,
        idempotency_key: stored.idempotencyKey,
      },
    }));
    flight.nonce = challenge.nonce;
    flight.challengeExpiresAt = challenge.expires_at;
    await writeFlight(workspace.database, flight);
  }
  const frozen = flight;
  const submit = async (limitMs: number) => {
    const attempt = await beginAcceptanceAttempt(workspace, frozen);
    // The mark of a rejection of the `fetch` of the command: no response came (change 3).
    const send = decisionFetch(target.fetchImpl, limitMs, target.wait);
    const fetchImpl: typeof fetch = async (input, init) => {
      try { return await send(input, init); } catch (value) { throw new FetchRejection(value); }
    };
    let response: DecisionResponse;
    try {
      response = await kind.send({ baseUrl: target.baseUrl, projectId, proposalId: frozen.proposalId,
        fetchImpl, idempotencyKey: frozen.idempotencyKey, antiForgery: frozen.nonce ?? "",
        request: frozen.request });
    } catch (error) {
      if (error instanceof FetchRejection) {
        await finishAcceptanceAttempt(workspace.database, attempt.id,
          { kind: "delivery_unknown", evidence: "connection_lost" });
        throw new UnknownDelivery(error.value);
      }
      if (error instanceof StoryOSProtocolError && error.code === "command_http_error") {
        const refusal = await kind.refusal?.(target, frozen, error);
        // The causes of `decisionNotApplied` prove on each attempt that the command did nothing. The other typed
        // problems settle only attempt 1. Each other HTTP error answer proves nothing: the flight stays, and a later
        // call sends the same command again (#2186).
        const parsed = parsePreAdmissionAcceptanceProblem(error.status ?? 0, error.responseBody ?? "");
        const notApplied = decisionNotApplied(kind.command, error);
        const problem = notApplied !== undefined
          || (attempt.ordinal === 1 && parsed?.code !== "idempotency_binding_conflict") ? parsed : undefined;
        if (refusal !== undefined) {
          await writeFlight(workspace.database, frozen, { kind: "refused", refusal });
        } else if (problem !== undefined) {
          await writeFlight(workspace.database, frozen, { kind: "pre_admission_problem", problem });
          if (notApplied !== undefined && target.wait !== undefined) target.wait.notApplied = notApplied;
        } else {
          await writeFlight(workspace.database, { ...frozen, settlement: "delivery_unknown" });
        }
        await finishAcceptanceAttempt(workspace.database, attempt.id, { kind: "response_observed" });
        throw error;
      }
      await finishAcceptanceAttempt(workspace.database, attempt.id, { kind: "delivery_unknown",
        evidence: error instanceof StoryOSProtocolError && error.code === "command_invalid_json"
          ? "response_unreadable" : "connection_lost" });
      throw new UnknownDelivery(error);
    }
    // An answer with no field that the check reads does not match the frozen command (change 10).
    const answer = response as Acknowledgement;
    const receipt = answer?.receipt;
    if (!kind.responseSchemas.includes(answer?.schema_id ?? "")
      || !nonEmpty(answer?.command_id) || !nonEmpty(answer?.author_command_admission_id)
      || !nonEmpty(receipt?.receipt_id)
      || answer?.correlation_id !== input.correlation_id
      || answer?.project_scope?.owner_user_id !== frozen.project_scope.owner_user_id
      || answer?.project_scope?.project_id !== frozen.project_scope.project_id
      || receipt?.project_scope?.owner_user_id !== frozen.project_scope.owner_user_id
      || receipt?.project_scope?.project_id !== frozen.project_scope.project_id
      || answer?.author_command_admission_id !== receipt?.author_command_admission_id
      || typeof receipt?.result !== "string" || receipt.result !== answer?.effect?.kind
      || receipt?.proposal_id !== frozen.proposalId
      || receipt?.proposal_revision_id !== input.proposal_revision_id
      || receipt?.idempotency_key !== frozen.idempotencyKey
      || !kind.answers(receipt, input)
      || JSON.stringify(receipt?.command_digest) !== JSON.stringify(frozen.frozen_request_digest)) {
      await finishAcceptanceAttempt(workspace.database, attempt.id,
        { kind: "delivery_unknown", evidence: "response_unreadable" });
      throw new Error(`${kind.word} acknowledgement does not match the frozen command`);
    }
    await writeFlight(workspace.database, frozen,
      { kind: "settled", response } as AcceptanceSettlement | RejectionSettlement);
    await finishAcceptanceAttempt(workspace.database, attempt.id, { kind: "response_observed" });
    return response;
  };
  // One resend after an unknown delivery: only an error of the call of the send function is one (change 3). After a
  // second one the flight is `delivery_unknown`, and the caller gets the value that the send threw: a failed write of
  // that state leaves the frozen flight, which a retry can send again.
  try { return await submit(limit); } catch (error) {
    if (!(error instanceof UnknownDelivery)) throw error;
    try { return await submit(DECISION_SEND_LIMIT_MS); } catch (retryError) {
      if (!(retryError instanceof UnknownDelivery)) throw retryError;
      try {
        await writeFlight(workspace.database, { ...frozen, settlement: "delivery_unknown" });
      } catch { /* The frozen flight stays. */ }
      throw retryError.sendError;
    }
  }
}

/**
 * The cause of an error answer that proves on each attempt that the command did not apply, or `undefined`: its Command
 * Challenge ended (#2183), or, for an Acceptance, the Chapter has a later Revision than the command expects. The Server
 * settles an Acceptance in one transaction, so that error rolls all of it back, and a repeat of an applied Acceptance
 * gives its stored Receipt and not that error (#2562). An Author Edit has its Admission in a transaction of its own, so
 * for it the error can mean that the first send is in progress. A Rejection on a later Revision has a stored conflict.
 */
function decisionNotApplied(command: DecisionFlight["command_kind"], error: unknown): NotApplied | undefined {
  const code = commandRefusalCode(error);
  return code === "challenge_invalid" ? "challenge"
    : code === "idempotency_binding_conflict" && command === "acceptProposal" ? "later_revision" : undefined;
}

function nonEmpty(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}

async function recordedRefusal(target: DecisionTarget, flight: DecisionFlight,
  error: StoryOSProtocolError): Promise<AcceptanceRefusal | undefined> {
  if (error.status !== 409 && error.status !== 422) return undefined;
  const input = decisionInput(flight);
  try {
    const inspected = await getProposal({ baseUrl: target.baseUrl,
      fetchImpl: decisionFetch(target.fetchImpl, DECISION_SEND_LIMIT_MS, target.wait),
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

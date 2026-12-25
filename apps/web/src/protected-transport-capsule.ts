import { RELEASE_1_OPERATIONS } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { JOURNAL_DATABASE_VERSION } from "./local-edit-journal.ts";
import type {
  AvailableCommandProof,
  EditorWorkspace,
  JournalSubmissionGroup,
  OutcomeQueryAttempt,
  TransportCapsule,
} from "./editor-types.ts";
import { uuidV7 } from "./client-identity.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";

const CAPSULE_STORE = "transport_capsules";
const ATTEMPT_STORE = "transport_attempts";
const QUERY_ATTEMPT_STORE = "outcome_query_attempts";

function availableProof(
  value: unknown,
  workspace: EditorWorkspace,
  group: JournalSubmissionGroup,
): AvailableCommandProof | null {
  const capsule = value as TransportCapsule | undefined;
  const headers = capsule?.exact_client_controlled_headers;
  if (capsule?.disposition?.kind !== "available"
    || capsule.journal_submission_group_id !== group.journal_submission_group_id
    || JSON.stringify(capsule.project_scope) !== JSON.stringify(group.project_scope)
    || capsule.client_session_binding_ref !== workspace.partition.client_session_binding_ref
    || capsule.client_session_generation !== workspace.partition.client_session_generation
    || capsule.request_identity?.api_major !== group.api_major
    || capsule.request_identity?.method !== group.method
    || capsule.request_identity?.route_template !== group.route_template
    || capsule.request_identity?.command_schema !== group.command_schema
    || capsule.request_identity?.command_kind !== group.command_kind
    || capsule.exact_request_body_ref !== group.journal_submission_group_id
    || JSON.stringify(capsule.canonical_command_digest)
      !== JSON.stringify(group.frozen_request_digest)
    || capsule.digest_profile !== group.digest_profile
    || headers?.["Idempotency-Key"] !== group.idempotency_key
    || typeof headers?.["X-StoryOS-Anti-Forgery"] !== "string"
    || headers["X-StoryOS-Anti-Forgery"].length === 0
    || headers?.["Content-Type"] !== "application/json"
    || typeof capsule.challenge_expires_at !== "string") {
    return null;
  }
  return {
    nonce: headers["X-StoryOS-Anti-Forgery"],
    expiresAt: capsule.challenge_expires_at,
    idempotencyKey: headers["Idempotency-Key"],
    capsule,
  };
}

export async function readAvailableCommandProof(
  workspace: EditorWorkspace,
  group: JournalSubmissionGroup,
): Promise<AvailableCommandProof | null> {
  if (!workspace.database.objectStoreNames.contains(CAPSULE_STORE)) return null;
  const transaction = workspace.database.transaction(CAPSULE_STORE, "readonly");
  const capsules = await requestResult(
    transaction.objectStore(CAPSULE_STORE).index("group")
      .getAll(group.journal_submission_group_id),
  ) as unknown[];
  const proofs = capsules.map((capsule) => availableProof(capsule, workspace, group))
    .filter((proof) => proof !== null);
  if (proofs.length !== 1) return null;
  return proofs[0]!;
}

/**
 * Tells if `group` never went to the Server. The Journal commits the capsule and the first transport attempt of a group
 * in one transaction before each send, so an unsettled group with no reconciliation, no capsule, and no attempt sent
 * nothing (foundation document, section 3.5). A group with send evidence has an unknown result until it settles.
 */
export async function groupNeverSent(workspace: EditorWorkspace, group: JournalSubmissionGroup): Promise<boolean> {
  if (group.settlement.kind !== "unsettled" || group.reconciliation !== undefined) return false;
  const transaction = workspace.database.transaction([CAPSULE_STORE, ATTEMPT_STORE], "readonly");
  const counts = await Promise.all([CAPSULE_STORE, ATTEMPT_STORE].map((store) =>
    requestResult(transaction.objectStore(store).index("group").count(group.journal_submission_group_id))));
  return counts.every((count) => count === 0);
}

export async function commitProtectedTransportSend(
  workspace: EditorWorkspace,
  group: JournalSubmissionGroup,
  challenge: unknown,
) {
  const challengeValue = challenge as { nonce?: unknown; expires_at?: unknown } | undefined;
  if (typeof challengeValue?.nonce !== "string"
    || typeof challengeValue.expires_at !== "string") {
    throw new Error("Author Edit acknowledgement does not converge");
  }
  const committedAt = new Date();
  const startedAt = new Date(committedAt.getTime() + 1);
  const capsule: TransportCapsule = {
    exact_transport_retry_capsule_id: uuidV7(workspace.cryptoImpl),
    journal_submission_group_id: group.journal_submission_group_id,
    project_scope: group.project_scope,
    client_session_binding_ref: workspace.partition.client_session_binding_ref,
    client_session_generation: workspace.partition.client_session_generation,
    request_identity: {
      api_major: group.api_major,
      method: group.method,
      route_template: group.route_template,
      command_schema: group.command_schema,
      command_kind: group.command_kind,
    },
    exact_request_body_ref: group.journal_submission_group_id,
    canonical_command_digest: group.frozen_request_digest,
    digest_profile: group.digest_profile,
    exact_client_controlled_headers: {
      "Idempotency-Key": group.idempotency_key,
      "X-StoryOS-Anti-Forgery": challengeValue.nonce,
      "Content-Type": "application/json",
    },
    challenge_expires_at: challengeValue.expires_at,
    committed_before_send_at: committedAt.toISOString(),
    disposition: { kind: "available" },
  };
  const transaction = workspace.database.transaction([
    "metadata", "partitions", "submission_groups", CAPSULE_STORE, ATTEMPT_STORE,
  ], "readwrite");
  const capsules = transaction.objectStore(CAPSULE_STORE);
  const attempts = transaction.objectStore(ATTEMPT_STORE);
  const [schemaValue, partition, durableValue, existingCapsulesValue, existingAttemptsValue] =
    await Promise.all([
    requestResult(transaction.objectStore("metadata").get("schema")),
    requestResult(transaction.objectStore("partitions")
      .get(workspace.partition.journal_partition_id)),
    requestResult(transaction.objectStore("submission_groups")
      .get(group.journal_submission_group_id)),
    requestResult(capsules.index("group").getAll(group.journal_submission_group_id)),
    requestResult(attempts.index("group").getAll(group.journal_submission_group_id)),
  ]);
  const schema = schemaValue as { version?: unknown } | undefined;
  const durable = durableValue as JournalSubmissionGroup | undefined;
  const existingCapsules = existingCapsulesValue as TransportCapsule[];
  const existingAttempts = existingAttemptsValue as unknown[];
  if (schema?.version !== JOURNAL_DATABASE_VERSION
    || JSON.stringify(partition) !== JSON.stringify(workspace.partition)
    || !durable
    || durable.idempotency_key !== group.idempotency_key
    || JSON.stringify(durable.frozen_request_digest)
      !== JSON.stringify(group.frozen_request_digest)
    || JSON.stringify(durable.project_scope) !== JSON.stringify(group.project_scope)
    || durable.settlement?.kind !== "unsettled"
    || existingCapsules.some((row) => row.disposition?.kind === "available")) {
    transaction.abort();
    throw new Error("Author Edit acknowledgement does not converge");
  }
  capsules.add(capsule);
  attempts.add({
    transport_attempt_id: uuidV7(workspace.cryptoImpl),
    journal_submission_group_id: group.journal_submission_group_id,
    attempt_ordinal: existingAttempts.length + 1,
    attempt_kind: { kind: "initial" },
    exact_transport_retry_capsule_id: capsule.exact_transport_retry_capsule_id,
    started_at: startedAt.toISOString(),
    outcome: { kind: "in_flight" },
  });
  await transactionResult(transaction);
}

/**
 * Records one more send of the stored request of `group`, and gives its proof. It gives `undefined`, and nothing goes to
 * the Server, when the Journal has no proof, or when another reader recorded an Admission or a result after `group`.
 */
export async function beginExactRetry(workspace: EditorWorkspace, group: JournalSubmissionGroup)
  : Promise<{ proof: AvailableCommandProof; attemptId: string } | undefined> {
  const proof = await readAvailableCommandProof(workspace, group);
  if (proof === null) return undefined;
  const transaction = workspace.database.transaction(["submission_groups", ATTEMPT_STORE], "readwrite");
  const attempts = transaction.objectStore(ATTEMPT_STORE);
  const [stored, rows] = await Promise.all([
    requestResult(transaction.objectStore("submission_groups").get(group.journal_submission_group_id)),
    requestResult(attempts.index("group").getAll(group.journal_submission_group_id)),
  ]);
  const durable = stored as JournalSubmissionGroup | undefined;
  if (durable?.settlement.kind !== "unsettled"
    || durable.reconciliation?.strongest.kind !== "challenge_issued") return undefined;
  const earlier = (rows as { transport_attempt_id: string; attempt_ordinal: number; outcome: { kind: string } }[])
    .sort((left, right) => left.attempt_ordinal - right.attempt_ordinal);
  const last = earlier.at(-1);
  if (last?.outcome.kind === "in_flight") {
    attempts.put({ ...last, outcome: { kind: "delivery_unknown", observed_at: new Date().toISOString(),
      evidence: "connection_lost" } });
  }
  const attemptId = uuidV7(workspace.cryptoImpl);
  attempts.add({
    transport_attempt_id: attemptId,
    journal_submission_group_id: group.journal_submission_group_id,
    attempt_ordinal: earlier.length + 1,
    attempt_kind: { kind: "exact_retry", replay_of_transport_attempt_id: earlier[0]?.transport_attempt_id },
    exact_transport_retry_capsule_id: proof.capsule.exact_transport_retry_capsule_id,
    started_at: new Date().toISOString(),
    outcome: { kind: "in_flight" },
  });
  await transactionResult(transaction);
  return { proof, attemptId };
}

export async function beginOutcomeQueryAttempt(
  workspace: EditorWorkspace,
  group: JournalSubmissionGroup,
  capsule: TransportCapsule,
) {
  const attempt: OutcomeQueryAttempt = {
    outcome_query_attempt_id: uuidV7(workspace.cryptoImpl),
    journal_submission_group_id: group.journal_submission_group_id,
    exact_transport_retry_capsule_id: capsule.exact_transport_retry_capsule_id,
    request_identity: {
      method: RELEASE_1_OPERATIONS.getApplyAuthorEditOutcome.method,
      route_template: RELEASE_1_OPERATIONS.getApplyAuthorEditOutcome.routeTemplate,
      request_schema: RELEASE_1_OPERATIONS.getApplyAuthorEditOutcome.requestSchema,
      idempotency_key: group.idempotency_key,
    },
    started_at: new Date().toISOString(),
    outcome: { kind: "in_flight" },
  };
  const transaction = workspace.database.transaction([
    "metadata", "partitions", "submission_groups", CAPSULE_STORE, QUERY_ATTEMPT_STORE,
  ], "readwrite");
  const [schemaValue, partition, durableValue, storedCapsuleValue] = await Promise.all([
    requestResult(transaction.objectStore("metadata").get("schema")),
    requestResult(transaction.objectStore("partitions")
      .get(workspace.partition.journal_partition_id)),
    requestResult(transaction.objectStore("submission_groups")
      .get(group.journal_submission_group_id)),
    requestResult(transaction.objectStore(CAPSULE_STORE)
      .get(capsule.exact_transport_retry_capsule_id)),
  ]);
  const schema = schemaValue as { version?: unknown } | undefined;
  const durable = durableValue as JournalSubmissionGroup | undefined;
  const storedCapsule = storedCapsuleValue as TransportCapsule | undefined;
  if (schema?.version !== JOURNAL_DATABASE_VERSION
    || JSON.stringify(partition) !== JSON.stringify(workspace.partition)
    || !durable
    || durable.idempotency_key !== group.idempotency_key
    || JSON.stringify(durable.frozen_request_digest)
      !== JSON.stringify(group.frozen_request_digest)
    || JSON.stringify(durable.project_scope) !== JSON.stringify(group.project_scope)
    || durable.settlement?.kind !== "unsettled"
    || storedCapsule?.disposition?.kind !== "available"
    || storedCapsule.exact_transport_retry_capsule_id
      !== capsule.exact_transport_retry_capsule_id) {
    transaction.abort();
    throw new Error("Author Edit acknowledgement does not converge");
  }
  transaction.objectStore(QUERY_ATTEMPT_STORE).add(attempt);
  await transactionResult(transaction);
  return attempt;
}

export async function completeOutcomeQueryUnavailable(
  workspace: EditorWorkspace,
  group: JournalSubmissionGroup,
  attempt: OutcomeQueryAttempt,
  evidence: "invalid_envelope" | "delivery_unknown",
) {
  const transaction = workspace.database.transaction([
    "submission_groups", QUERY_ATTEMPT_STORE,
  ], "readwrite");
  const attempts = transaction.objectStore(QUERY_ATTEMPT_STORE);
  const [durableValue, storedValue] = await Promise.all([
    requestResult(transaction.objectStore("submission_groups")
      .get(group.journal_submission_group_id)),
    requestResult(attempts.get(attempt.outcome_query_attempt_id)),
  ]);
  const durable = durableValue as JournalSubmissionGroup | undefined;
  const stored = storedValue as OutcomeQueryAttempt | undefined;
  if (!durable
    || durable.idempotency_key !== group.idempotency_key
    || stored?.outcome?.kind !== "in_flight"
    || stored.journal_submission_group_id !== group.journal_submission_group_id) {
    transaction.abort();
    throw new Error("Author Edit acknowledgement does not converge");
  }
  const completedAttempt: OutcomeQueryAttempt = {
    ...stored,
    outcome: {
      kind: "query_unavailable",
      observed_at: new Date().toISOString(),
      evidence,
      local_response_payload_ref: null,
      exact_response_payload_digest: null,
    },
  };
  attempts.put(completedAttempt);
  await transactionResult(transaction);
}

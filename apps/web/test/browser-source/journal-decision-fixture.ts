import acceptanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/accept-proposal.json";
import rejectionFixture from "../../../../generated/golden-wire/storyos-public-release-1/reject-proposal-operations.json";
import { digestAcceptProposal, digestRejectProposalOperations }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, RejectProposalOperationsRequest, RejectProposalOperationsResponse }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  createFlight, parsePreAdmissionAcceptanceProblem, writeFlight, type AcceptanceSettlement, type RejectionSettlement,
} from "../../src/acceptance-journal.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";

export const historyId = (kind: number, index: number) =>
  `018f0000-0000-7001-8${kind}00-${String(index).padStart(12, "0")}`;

/**
 * Writes one decision of the author in the Local Edit Journal of `workspace`, as the decision commands write it. An
 * Acceptance `settled` has a conflicted response, `applied` the applied response of the Server, `refused` a refusal, and
 * `problem` a pre-admission problem. A Rejection
 * `settled` has a resolved response, `refused` a response that refuses it because the Operation is not pending,
 * `conflicted` a response with a changed head, and `problem` a pre-admission problem. `unsettled` keeps the flight of the decision, and `known problem` keeps it with the
 * HTTP 401 problem of a later attempt, so the Acceptance stays unsettled. `session problem` is the pre-admission
 * problem `acceptance_session_ineligible`. `decision` gives the Proposal Revision and the Operation: two records with
 * the same `decision` are two attempts of one decision (#2183).
 */
export async function decide(workspace: EditorReadyState, index: number, proposalId: string,
  outcome: "settled" | "applied" | "refused" | "conflicted" | "problem" | "session problem" | "unsettled"
    | "known problem",
  rejection = false,
  decision = index) {
  const partition = workspace.partition;
  const revisionId = historyId(1, decision);
  const operationId = historyId(2, decision);
  const correlationId = historyId(3, index);
  const shared = {
    kind: "explicit_editor_command" as const,
    explicit_command_record_id: historyId(4, index),
    // Group keys sort against the record order, so the reader joins two different orders.
    journal_submission_group_id: historyId(5, 999_999 - index),
    journal_partition_id: partition.journal_partition_id,
    project_scope: partition.project_scope,
    editor_session_id: partition.editor_session_id,
    author_visible_decision_ref: { proposal_id: proposalId, operation_id: operationId,
      revision_id: revisionId },
    settlement: "frozen" as const,
    proposalId,
    idempotencyKey: historyId(6, index),
  };
  // The Server names the command in the sentence of the problem.
  const session = outcome === "session problem";
  const problemBody = JSON.stringify({ schema_id: "storyos.problem.v1",
    code: session ? "acceptance_session_ineligible" : "challenge_invalid",
    message: session ? "The Editor Session is not eligible." : rejection ? "The Rejection challenge is invalid."
      : "The Acceptance challenge is invalid." });
  const problem = { kind: "pre_admission_problem" as const,
    problem: parsePreAdmissionAcceptanceProblem(session ? 409 : 422, problemBody)! };
  if (rejection) {
    const request: RejectProposalOperationsRequest = {
      command_schema: "storyos.command.reject-proposal-operations.request.v1",
      reject_proposal_operations_input: { proposal_revision_id: revisionId,
        selected_pending_operation_ids: [operationId],
        expected_target_revisions: [workspace.session.base_snapshot.authoritative_head_revision_id],
        rejection_reason: { kind: "author_declined", note: { kind: "omitted" } },
        editor_session_id: partition.editor_session_id,
        client_contract_revision: partition.client_contract_revision,
        security_policy_revision: partition.security_policy_revision,
        correlation_id: correlationId },
    };
    const digest = await digestRejectProposalOperations(request, crypto);
    const flight = await createFlight(workspace, { ...shared, request,
      key: `rejection:${partition.journal_partition_id}:${proposalId}:${revisionId}:${operationId}`,
      command_kind: "rejectProposalOperations", frozen_request_digest: digest });
    if (outcome === "unsettled") return;
    // The JSON import has no literal types, so the response is typed as the Server gives it.
    const effect = outcome === "refused" ? { kind: "refused", reason: "operation_not_pending" }
      : outcome === "conflicted" ? { kind: "conflicted", reason: "changed_head" } : undefined;
    const response = { ...rejectionFixture, correlation_id: correlationId, project_scope: partition.project_scope,
      ...effect === undefined ? {} : { effect },
      receipt: { ...rejectionFixture.receipt, ...effect === undefined ? {} : { result: effect.kind },
        project_scope: partition.project_scope, command_digest: digest,
        idempotency_key: shared.idempotencyKey, proposal_id: proposalId, proposal_revision_id: revisionId,
        selected_pending_operation_ids: [operationId],
        expected_target_revisions: request.reject_proposal_operations_input.expected_target_revisions } } as
      RejectProposalOperationsResponse;
    const resolved: RejectionSettlement = { kind: "settled", response };
    await writeFlight(workspace.database, flight, outcome === "problem" || session ? problem : resolved);
    return;
  }
  const request: AcceptProposalRequest = {
    command_schema: "storyos.command.accept-proposal.request.v1",
    accept_proposal_input: { proposal_revision_id: revisionId,
      validation_receipt_id: historyId(7, index), selected_operation_ids: [operationId],
      expected_authoritative_revision_id:
        workspace.session.base_snapshot.authoritative_head_revision_id,
      editor_session_id: partition.editor_session_id,
      client_contract_revision: partition.client_contract_revision,
      security_policy_revision: partition.security_policy_revision,
      correlation_id: correlationId },
  };
  const digest = await digestAcceptProposal(request, crypto);
  const flight = await createFlight(workspace, { ...shared, request,
    key: `acceptance:${partition.journal_partition_id}:${proposalId}:${revisionId}:${operationId}`,
    command_kind: "acceptProposal", frozen_request_digest: digest });
  const head = workspace.session.base_snapshot.authoritative_head_revision_id;
  // The applied answer names the Revision and the Commit of its effect in the Receipt
  // (crates/storyos-server/src/accept_proposal.rs:85-99).
  const applied = outcome === "applied";
  const effect = applied ? acceptanceFixture.effect : { kind: "conflicted", reason: "changed_head" };
  const settlement: AcceptanceSettlement | undefined = outcome === "unsettled" || outcome === "known problem" ? undefined
    : outcome === "problem" || session ? problem
      : outcome === "refused" ? { kind: "refused", refusal: { kind: "present",
        refusal_id: historyId(8, index), correlation_id: correlationId,
        reason: "invalid_challenge", boundary: "challenge",
        command_schema: request.command_schema,
        refusal_profile_revision: "storyos.acceptance-refusal.release-1.v1",
        client_contract_revision: partition.client_contract_revision,
        security_policy_revision: partition.security_policy_revision,
        limit_profile_revision: partition.limit_profile_revision,
        challenge_rate_policy_revision: "storyos.challenge-rate.release-1.v1",
        recorded_at: "2026-09-25T08:00:00.000Z" } }
        : { kind: "settled", response: {
          schema_id: "storyos.command.accept-proposal.response.v2",
          correlation_id: correlationId, project_scope: partition.project_scope,
          command_id: historyId(9, index), author_command_admission_id: historyId(9, index),
          receipt: { receipt_id: historyId(8, index), project_scope: partition.project_scope,
            command_digest: digest, idempotency_key: shared.idempotencyKey,
            author_command_admission_id: historyId(9, index), proposal_id: proposalId,
            proposal_revision_id: revisionId, validation_receipt_id: historyId(7, index),
            selected_operation_ids: [operationId], prior_authoritative_revision_ids: [head],
            resulting_authoritative_revision_ids: applied ? [acceptanceFixture.effect.authoritative_revision.revision_id]
              : [head],
            authoritative_commit_ids: applied ? [acceptanceFixture.effect.authoritative_commit_id] : [],
            condition_refs: [], result: effect.kind, created_at: "2026-09-25T08:00:00.000Z" },
          project: { project_id: partition.project_scope.project_id, title: "Project A",
            open: { kind: "current_chapter",
              current_chapter_id: workspace.session.base_snapshot.chapter_id } },
          effect,
        } } as AcceptanceSettlement;
  if (settlement !== undefined) await writeFlight(workspace.database, flight, settlement);
  if (outcome === "known problem") {
    await writeFlight(workspace.database, { ...flight, settlement: "known_problem", problem: { status: 401,
      code: "command_http_error", responseBody: JSON.stringify({ schema_id: "storyos.problem.v1",
        code: "authentication_required", message: "Authentication is required." }) } });
  }
}

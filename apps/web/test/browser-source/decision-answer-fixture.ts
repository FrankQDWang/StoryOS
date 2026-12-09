import rejectionFixture from "../../../../generated/golden-wire/storyos-public-release-1/reject-proposal-operations.json";
import { digestAcceptProposal, digestRejectProposalOperations }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, RejectProposalOperationsRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { EditorReadyState } from "../../src/editor-types.ts";

const head = (workspace: EditorReadyState) => workspace.session.base_snapshot.authoritative_head_revision_id;
const project = (workspace: EditorReadyState) => ({ project_id: workspace.partition.project_scope.project_id,
  title: "Project A", open: { kind: "current_chapter", current_chapter_id: workspace.session.base_snapshot.chapter_id } });

/**
 * As the Server: the answer to the Acceptance command `body` with the idempotency key `key`, with `effect` and the same
 * kind in `receipt.result`.
 */
export async function acceptanceAnswer(body: string, key: string, workspace: EditorReadyState, proposalId: string,
  effect: { kind: string; reason?: string }) {
  const request = JSON.parse(body) as AcceptProposalRequest;
  const input = request.accept_proposal_input;
  const scope = workspace.partition.project_scope;
  return { schema_id: "storyos.command.accept-proposal.response.v1", correlation_id: input.correlation_id,
    project_scope: scope, command_id: "018f0000-0000-7001-8000-000000218010",
    author_command_admission_id: "018f0000-0000-7001-8000-000000218011",
    receipt: { receipt_id: "018f0000-0000-7001-8000-000000218012", project_scope: scope,
      command_digest: await digestAcceptProposal(request, crypto), idempotency_key: key,
      author_command_admission_id: "018f0000-0000-7001-8000-000000218011", proposal_id: proposalId,
      proposal_revision_id: input.proposal_revision_id, validation_receipt_id: input.validation_receipt_id,
      selected_operation_ids: input.selected_operation_ids,
      prior_authoritative_revision_ids: [head(workspace)], resulting_authoritative_revision_ids: [head(workspace)],
      authoritative_commit_ids: [], condition_refs: [], result: effect.kind, created_at: "2026-12-09T08:00:00.000Z" },
    project: project(workspace), effect };
}

/**
 * As the Server: the answer to the Rejection command `body` with the idempotency key `key`. With no `effect` it is the
 * resolved Rejection of the golden answer. The three Revision lists of the Receipt are the one head that the request
 * names.
 */
export async function rejectionAnswer(body: string, key: string, workspace: EditorReadyState, proposalId: string,
  effect?: { kind: string; reason?: string }) {
  const request = JSON.parse(body) as RejectProposalOperationsRequest;
  const input = request.reject_proposal_operations_input;
  const scope = workspace.partition.project_scope;
  const revisions = input.expected_target_revisions;
  return { ...rejectionFixture, correlation_id: input.correlation_id, project_scope: scope,
    effect: effect ?? { ...rejectionFixture.effect, operation_ids: input.selected_pending_operation_ids },
    receipt: { ...rejectionFixture.receipt, project_scope: scope, result: effect?.kind ?? rejectionFixture.receipt.result,
      command_digest: await digestRejectProposalOperations(request, crypto), idempotency_key: key,
      proposal_id: proposalId, proposal_revision_id: input.proposal_revision_id,
      selected_pending_operation_ids: input.selected_pending_operation_ids, expected_target_revisions: revisions,
      prior_authoritative_revision_ids: revisions, resulting_authoritative_revision_ids: revisions },
    project: project(workspace) };
}

import rejectionFixture from "../../../../generated/golden-wire/storyos-public-release-1/reject-proposal-operations.json";
import withdrawalFixture from "../../../../generated/golden-wire/storyos-public-release-1/withdraw-proposal.json";
import { digestAcceptProposal, digestRejectProposalOperations, digestWithdrawProposal }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, RejectProposalOperationsRequest, WithdrawProposalRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { EditorReadyState } from "../../src/editor-types.ts";

/**
 * The IDs of the Command, its Admission, and its Receipt: the Server makes them for each admitted command
 * (crates/storyos-server/src/accept_proposal.rs:126-140), so each key has its own IDs.
 */
const commandIds = (key: string) => ({ command: `018f0000-0000-7001-8100-${key.slice(-12)}`,
  admission: `018f0000-0000-7001-8200-${key.slice(-12)}`, receipt: `018f0000-0000-7001-8300-${key.slice(-12)}` });

/** The part of the workspace that an answer names: the Project and the Chapter of the Editor Session. */
export type AnswerWorkspace = { partition: Pick<EditorReadyState["partition"], "project_scope">;
  session: { base_snapshot: Pick<EditorReadyState["session"]["base_snapshot"], "chapter_id"> } };

const project = (workspace: AnswerWorkspace) => ({ project_id: workspace.partition.project_scope.project_id,
  title: "Project A", open: { kind: "current_chapter", current_chapter_id: workspace.session.base_snapshot.chapter_id } });

/**
 * As the Server: the answer to the Acceptance command `body` with the idempotency key `key`, with `effect` and the same
 * kind in `receipt.result`. The Server answers with schema v2 (crates/storyos-contracts/src/release1_accept_proposal.rs:10).
 * The prior Revisions are the expected head of the request; an applied effect puts its Revision and Commit in the Receipt,
 * and each other effect keeps the expected head and no Commit (crates/storyos-server/src/accept_proposal.rs:85-123).
 */
export async function acceptanceAnswer(body: string, key: string, workspace: AnswerWorkspace, proposalId: string,
  effect: { kind: string; reason?: string; authoritative_commit_id?: string; project_activity_position?: string;
    authoritative_revision?: { revision_id: string; body?: string; blocks?: readonly object[] } }) {
  const request = JSON.parse(body) as AcceptProposalRequest;
  const input = request.accept_proposal_input;
  const scope = workspace.partition.project_scope;
  const expected = [input.expected_authoritative_revision_id];
  const revision = effect.authoritative_revision?.revision_id;
  const commit = effect.authoritative_commit_id;
  const applied = revision !== undefined && commit !== undefined;
  const ids = commandIds(key);
  return { schema_id: "storyos.command.accept-proposal.response.v2", correlation_id: input.correlation_id,
    project_scope: scope, command_id: ids.command, author_command_admission_id: ids.admission,
    receipt: { receipt_id: ids.receipt, project_scope: scope,
      command_digest: await digestAcceptProposal(request, crypto), idempotency_key: key,
      author_command_admission_id: ids.admission, proposal_id: proposalId,
      proposal_revision_id: input.proposal_revision_id, validation_receipt_id: input.validation_receipt_id,
      selected_operation_ids: input.selected_operation_ids, prior_authoritative_revision_ids: expected,
      resulting_authoritative_revision_ids: applied ? [revision] : expected,
      authoritative_commit_ids: applied ? [commit] : [], condition_refs: [],
      result: effect.kind, created_at: "2026-12-09T08:00:00.000Z" },
    project: project(workspace), effect };
}

/**
 * As the Server: the answer to the Rejection command `body` with the idempotency key `key`. With no `effect` it is the
 * resolved Rejection of the golden answer. The three Revision lists of the Receipt are the one head that the request
 * names.
 */
export async function rejectionAnswer(body: string, key: string, workspace: AnswerWorkspace, proposalId: string,
  effect?: { kind: string; reason?: string }) {
  const request = JSON.parse(body) as RejectProposalOperationsRequest;
  const input = request.reject_proposal_operations_input;
  const scope = workspace.partition.project_scope;
  const revisions = input.expected_target_revisions;
  const ids = commandIds(key);
  return { ...rejectionFixture, correlation_id: input.correlation_id, project_scope: scope, command_id: ids.command,
    author_command_admission_id: ids.admission,
    effect: effect ?? { ...rejectionFixture.effect, operation_ids: input.selected_pending_operation_ids,
      rejection_reason: input.rejection_reason },
    receipt: { ...rejectionFixture.receipt, receipt_id: ids.receipt, author_command_admission_id: ids.admission,
      project_scope: scope, result: effect?.kind ?? rejectionFixture.receipt.result,
      command_digest: await digestRejectProposalOperations(request, crypto), idempotency_key: key,
      proposal_id: proposalId, proposal_revision_id: input.proposal_revision_id,
      selected_pending_operation_ids: input.selected_pending_operation_ids, expected_target_revisions: revisions,
      prior_authoritative_revision_ids: revisions, resulting_authoritative_revision_ids: revisions },
    project: project(workspace) };
}

/**
 * As the Server: the resolved answer to the Withdrawal command `body` with the idempotency key `key`
 * (crates/storyos-server/src/withdraw_proposal.rs:236-252 and :277-303). The effect keeps the generation of the
 * Proposal and `revisionValidation`, the validation that the Proposal Revision stores
 * (crates/storyos-adapter-postgres/src/withdraw_proposal.rs:75 and :161). The three Revision lists of the Receipt are
 * the one head that the request names.
 */
export async function withdrawalAnswer(body: string, key: string, workspace: AnswerWorkspace,
  proposal: { proposal_id: string; generation: string }, revisionValidation: string) {
  const request = JSON.parse(body) as WithdrawProposalRequest;
  const input = request.withdraw_proposal_input;
  const scope = workspace.partition.project_scope;
  const head = input.expected_target_revisions;
  const ids = commandIds(key);
  return { ...withdrawalFixture, correlation_id: input.correlation_id, project_scope: scope, command_id: ids.command,
    author_command_admission_id: ids.admission,
    effect: { ...withdrawalFixture.effect, preserved_generation: proposal.generation,
      preserved_validation: revisionValidation, withdrawal_reason: input.withdrawal_reason,
      closure_event_refs: [`018f0000-0000-7001-8400-${key.slice(-12)}`] },
    receipt: { ...withdrawalFixture.receipt, receipt_id: ids.receipt, author_command_admission_id: ids.admission,
      project_scope: scope, command_digest: await digestWithdrawProposal(request, crypto), idempotency_key: key,
      proposal_id: proposal.proposal_id, proposal_revision_id: input.proposal_revision_id,
      expected_target_revisions: head, prior_authoritative_revision_ids: head, resulting_authoritative_revision_ids: head },
    project: project(workspace) };
}

/**
 * A `fetch` that refuses first what a native `fetch` refuses before delivery: a call with another `this`, a request
 * that is not valid (such as a `GET` with a body), and an aborted signal. It rejects as a native `fetch` does, and
 * `serve` does not get the request.
 */
export function nativeFetch(serve: (request: Request) => Promise<Response>): typeof fetch {
  return function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    if (this !== undefined && this !== globalThis) return Promise.reject(new TypeError("Illegal invocation"));
    let request: Request;
    try { request = new Request(input, init); } catch (error) { return Promise.reject(error); }
    if (request.signal.aborted) return Promise.reject(request.signal.reason);
    return serve(request);
  };
}

/**
 * The content type of a decision command is the exact value that the Web Client sends. The Server
 * refuses a malformed value, such as `application/json; charset`, with 415
 * (crates/storyos-server/src/request_checks.rs, `validate_json_content_type`).
 */
export const sendsJson = (request: Request) => request.headers.get("content-type") === "application/json";

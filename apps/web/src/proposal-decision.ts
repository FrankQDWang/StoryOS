import { acceptProposal, getProposal, rejectProposalOperations, RELEASE_1_OPERATIONS, withdrawProposal }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AcceptProposalRequest, AcceptProposalResponse, BlockProposalInspect, RejectProposalOperationsRequest,
  RejectProposalOperationsResponse, WithdrawProposalRequest, WithdrawProposalResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { BlockProposalProjection, DecisionTarget } from "./block-proposal-decoration.ts";
import { tryCommand } from "./command-tries.ts";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { type CommandFlight, type OwnedCommand, sendOwnedCommand } from "./owned-command.ts";
import { commandRefusalCode } from "./refused-command.ts";

/** The answers of 接受, 拒绝, and 撤回. */
export type DecisionAnswers = { accept: AcceptProposalResponse; reject: RejectProposalOperationsResponse;
  withdraw: WithdrawProposalResponse };
export type DecisionKind = keyof DecisionAnswers;

/** A decision of the author, with what the page showed at the press. */
export interface DecisionAct {
  readonly kind: DecisionKind;
  readonly chapterId: string;
  readonly target: DecisionTarget;
  /** The parts of the Proposal that it takes off the page. A Withdrawal takes each one. */
  readonly operationIds: readonly string[] | "*";
  readonly proposal: BlockProposalInspect;
  /** The cards of its parts. */
  readonly cards: readonly BlockProposalProjection[];
}
/** The names of a decision, one for each part. The same decision after its Author Undo has the same names. */
export const decisionNames = ({ kind, target, operationIds }: Pick<DecisionAct, "kind" | "target" | "operationIds">): string[] =>
  (operationIds === "*" ? ["*"] : operationIds).map((id) => `${kind}:${target.proposalId}:${id}`);

/** The parts of `proposal` that the author decided on, and the Chapter Head of the decision. */
export type ProposalDecision = { readonly proposal: BlockProposalInspect; readonly operationIds: readonly string[];
  readonly headRevisionId: string };

/**
 * Why a decision has no answer that settles it. `no_answer`: no request got one. `answers` is then true when the read of
 * the Proposal came, so the Server answers again. `closed`: that read shows that no part waits for a decision. `session`:
 * the Editor Session cannot accept, and the Proposal has that refusal.
 */
export type DecisionFailure = { readonly failure: "refused" | "session" | "later_revision" | "historical" | "closed" }
  | { readonly failure: "no_answer"; readonly answers: boolean };

type Call = Pick<OwnedCommand<never, never>, "baseUrl" | "projectId" | "fetchImpl" | "cryptoImpl" | "flights" | "identity"
  | "endsCommand"> & { editorSessionId: string };

const SENDS: { [Kind in DecisionKind]: (decision: ProposalDecision, call: Call) => Promise<DecisionAnswers[Kind]> } = {
  accept: ({ proposal, operationIds, headRevisionId }, { editorSessionId, ...call }) =>
    sendOwnedCommand<AcceptProposalRequest, AcceptProposalResponse>({ ...call,
      request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.acceptProposal.requestSchema, accept_proposal_input: {
        proposal_revision_id: proposal.revision_id, selected_operation_ids: [...operationIds],
        validation_receipt_id: proposal.validation_receipt.kind === "present"
          ? proposal.validation_receipt.validation_receipt_id : "",
        expected_authoritative_revision_id: headRevisionId, editor_session_id: editorSessionId, ...envelope } }),
      send: (command) => acceptProposal({ ...command, proposalId: proposal.proposal_id }) }),
  reject: ({ proposal, operationIds, headRevisionId }, { editorSessionId, ...call }) =>
    sendOwnedCommand<RejectProposalOperationsRequest, RejectProposalOperationsResponse>({ ...call,
      request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.rejectProposalOperations.requestSchema,
        reject_proposal_operations_input: {
          proposal_revision_id: proposal.revision_id, selected_pending_operation_ids: [...operationIds],
          expected_target_revisions: [headRevisionId],
          rejection_reason: { kind: "author_declined", note: { kind: "omitted" } },
          editor_session_id: editorSessionId, ...envelope } }),
      send: (command) => rejectProposalOperations({ ...command, proposalId: proposal.proposal_id }) }),
  withdraw: ({ proposal, headRevisionId }, { editorSessionId, ...call }) =>
    sendOwnedCommand<WithdrawProposalRequest, WithdrawProposalResponse>({ ...call,
      request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.withdrawProposal.requestSchema,
        withdraw_proposal_input: {
          cause: "author", proposal_revision_id: proposal.revision_id, expected_closure: "open",
          expected_target_revisions: [headRevisionId],
          withdrawal_reason: { kind: "author_withdrew", note: { kind: "omitted" } },
          editor_session_id: editorSessionId, ...envelope } }),
      send: (command) => withdrawProposal({ ...command, proposalId: proposal.proposal_id }) }),
};

/**
 * The keys of the decisions that run or got no answer. A later press for the same decision uses the same key, so a decision
 * that the Server applied gives its answer then, and has one effect.
 */
const flights = new Map<string, CommandFlight>();

/** Sends one decision until its result is known (`tryCommand`). The page keeps no record of it (ADR 0123). */
export async function sendDecision<Kind extends DecisionKind>(kind: Kind, decision: ProposalDecision, { fetchImpl, ...page }:
  Pick<Call, "baseUrl" | "projectId" | "fetchImpl" | "cryptoImpl" | "editorSessionId">)
  : Promise<{ answer: DecisionAnswers[Kind] } | DecisionFailure> {
  const { proposal, headRevisionId } = decision;
  const operationIds = [...decision.operationIds].sort();
  // A Withdrawal is of the whole Proposal, so each card of it sends the same decision.
  const whole = kind === "withdraw";
  const identity = JSON.stringify([kind, proposal.revision_id, whole ? "*" : operationIds, headRevisionId, page.editorSessionId]);
  let read: BlockProposalInspect | undefined;
  const end = await tryCommand((limitMs) => SENDS[kind]({ ...decision, operationIds }, { ...page, flights, identity,
    fetchImpl: limitedFetch(fetchImpl, limitMs, () => {}), endsCommand: () => true }), async () => {
    read = await getProposal({ baseUrl: page.baseUrl, projectId: page.projectId, proposalId: proposal.proposal_id,
      fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) }).then((answer) => answer.proposal, () => undefined);
    return read !== undefined;
  });
  if ("answer" in end) return end;
  if (end.lost) {
    const now = read;
    const waits = now === undefined || now.closure === "open" && (whole || now.operations.some((item) =>
      operationIds.includes(item.operation_id) && item.resolution === "pending"));
    if (waits) return { failure: "no_answer", answers: now !== undefined };
    flights.delete(identity);
    return { failure: "closed" };
  }
  flights.delete(identity);
  const code = commandRefusalCode(end.error);
  return { failure: historicalAcknowledgementUnavailable(end.error) ? "historical"
    : code === "acceptance_session_ineligible" ? "session"
      // The Chapter has a later Revision than an Acceptance expects. A Rejection has a stored conflict then.
      : kind === "accept" && code === "idempotency_binding_conflict" ? "later_revision" : "refused" };
}

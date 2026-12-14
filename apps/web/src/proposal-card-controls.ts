import { authorWithdrawControlReady } from "./withdraw-block-proposal.ts";

/** The codes of an Acceptance problem that prove the request did nothing: the author can decide again (#2183). */
export const NO_EFFECT_PROBLEM_CODES: readonly string[] = ["challenge_invalid", "authentication_required",
  "request_site_refused"];

/** The facts of one pending Operation of a Proposal card, as plain values (#2263). */
export type ProposalCardFacts = {
  proposal: {
    generation: string;
    validation: string;
    closure: string;
    /** The kind of `proposalConditionKind`. */
    condition: string;
    /** The base of the Proposal is the Authoritative Revision of the Chapter. */
    exactBase: boolean;
    /** The result of the validation receipt, or `undefined` when the Proposal has no receipt. */
    receiptResult: string | undefined;
    /** The code of the known problem of the last decision, or `undefined` when there is none. */
    problemCode: string | undefined;
  };
  operation: {
    reservationState: string;
    removal: boolean;
    candidateEmpty: boolean;
  };
  local: {
    /** The page read each listed Proposal. */
    allRead: boolean;
    /** The Journal check of this Proposal, and of each Proposal of a decision that is not settled, ended. */
    journalChecked: boolean;
    recoveryUnavailable: boolean;
    /** The Journal has a Proposal decision that is not settled. */
    journalPending: boolean;
    sessionOpen: boolean;
    sessionBlocked: boolean;
    editable: boolean;
    /** A decision click of this Proposal is in flight. */
    clickInFlight: boolean;
    /** The page has a current read of each listed Proposal head. */
    allHeadsKnown: boolean;
    pendingAcceptance: boolean;
    pendingRejection: boolean;
    pendingWithdraw: boolean;
  };
};

export type ProposalCardControls = {
  eligible: boolean;
  candidateEditable: boolean;
  retryPending: boolean;
  rejectEligible: boolean;
  retryRejection: boolean;
  earlierBase: boolean;
  withdrawEligible: boolean;
  copyEligible: boolean;
  sessionEligible: boolean;
};

/** Acceptance of a Proposal on an earlier base replaces the current text of its target (ADR 0064). */
const acceptableValidation = (result: string | undefined) => result === "valid" || result === "conflicted";

/**
 * The controls of one Operation of a Proposal card. The display gives only pending Operations, so the function does
 * not read the resolution of the Operation.
 */
export function proposalCardControls({ proposal, operation, local }: ProposalCardFacts): ProposalCardControls {
  const editReady = local.allRead && local.journalChecked && !local.recoveryUnavailable && !local.journalPending
    && local.sessionOpen && !local.sessionBlocked && local.editable && !local.clickInFlight;
  const controlsReady = editReady && local.allHeadsKnown;
  const open = proposal.closure === "open";
  const recoveryConflict = proposal.condition === "proposal_recovery_conflict";
  const eligible = controlsReady
    && proposal.generation === "ready" && acceptableValidation(proposal.validation)
    && !recoveryConflict && open
    && operation.reservationState === "unresolved"
    && acceptableValidation(proposal.receiptResult)
    && (proposal.problemCode === undefined || proposal.problemCode === "acceptance_session_ineligible"
      || NO_EFFECT_PROBLEM_CODES.includes(proposal.problemCode))
    && !local.pendingAcceptance;
  return {
    eligible,
    // A removal has no candidate to edit (decision 13 of #2215).
    candidateEditable: editReady && open && !operation.removal && !recoveryConflict
      && proposal.generation === "ready" && proposal.validation !== "invalid" && !local.pendingAcceptance,
    retryPending: local.pendingAcceptance && proposal.problemCode === undefined && !local.clickInFlight,
    rejectEligible: controlsReady && open,
    retryRejection: local.pendingRejection && !local.clickInFlight,
    // The note of a removal says that Accept removes the current text of its Block (ADR 0064).
    earlierBase: eligible && !proposal.exactBase,
    withdrawEligible: authorWithdrawControlReady({
      controlsReady, condition: proposal.condition, closure: proposal.closure, resolution: "pending",
      pendingAcceptance: local.pendingAcceptance, pendingRejection: local.pendingRejection,
      pendingWithdraw: local.pendingWithdraw,
    }),
    copyEligible: !operation.candidateEmpty
      && (proposal.condition !== "absent" || proposal.validation === "invalid" || !local.sessionOpen
        || local.sessionBlocked),
    sessionEligible: local.sessionOpen && !local.sessionBlocked,
  };
}

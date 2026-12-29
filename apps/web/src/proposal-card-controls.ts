import type { ProposalConditionKind } from "./proposal-recovery-surface.ts";

/** The facts of one pending Operation of a Proposal card, as plain values (#2263). */
export type ProposalCardFacts = {
  proposal: {
    generation: string;
    validation: string;
    closure: string;
    condition: ProposalConditionKind;
    /** The result of the validation receipt, or `undefined` when the Proposal has no receipt. */
    receiptResult: string | undefined;
  };
  operation: {
    reservationState: string;
    removal: boolean;
    candidateEmpty: boolean;
    /** The text of the target Block is not its text in the base Revision of the Proposal. */
    targetChanged: boolean;
  };
  local: {
    /** The page read each listed Proposal. A decision waits for this, and a letter in the candidate does not. */
    allRead: boolean;
    sessionOpen: boolean;
    editable: boolean;
  };
};

export type ProposalCardControls = {
  eligible: boolean;
  candidateEditable: boolean;
  rejectEligible: boolean;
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
  // A click with a read that is not current reads its Proposal itself (#2541).
  const inputReady = local.sessionOpen && local.editable;
  const controlsReady = inputReady && local.allRead;
  const open = proposal.closure === "open";
  const recoveryConflict = proposal.condition === "proposal_recovery_conflict";
  const eligible = controlsReady
    && proposal.generation === "ready" && acceptableValidation(proposal.validation)
    && !recoveryConflict && open
    && operation.reservationState === "unresolved"
    && acceptableValidation(proposal.receiptResult);
  return {
    eligible,
    // A removal has no candidate to edit (decision 13 of #2215).
    candidateEditable: inputReady && open && !operation.removal && !recoveryConflict
      && proposal.generation === "ready" && proposal.validation !== "invalid",
    rejectEligible: controlsReady && open,
    // The note of a removal says that Accept removes the current text of its Block (ADR 0064).
    earlierBase: eligible && operation.targetChanged,
    withdrawEligible: controlsReady && recoveryConflict && open,
    copyEligible: !operation.candidateEmpty
      && (proposal.condition !== "absent" || proposal.validation === "invalid" || !local.sessionOpen),
    sessionEligible: local.sessionOpen,
  };
}

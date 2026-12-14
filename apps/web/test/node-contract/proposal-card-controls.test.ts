import assert from "node:assert/strict";
import { test } from "vitest";

import { proposalCardControls, type ProposalCardControls, type ProposalCardFacts }
  from "../../src/proposal-card-controls.ts";

type Change = { proposal?: Partial<ProposalCardFacts["proposal"]>; operation?: Partial<ProposalCardFacts["operation"]>;
  local?: Partial<ProposalCardFacts["local"]> };

/** A ready replacement on the exact base, with no condition, no problem, and no local decision in work. */
const READY: ProposalCardFacts = {
  proposal: { generation: "ready", validation: "valid", closure: "open", condition: "absent", exactBase: true,
    receiptResult: "valid", problemCode: undefined },
  operation: { reservationState: "unresolved", removal: false, candidateEmpty: false },
  local: { allRead: true, journalChecked: true, recoveryUnavailable: false, journalPending: false, sessionOpen: true,
    sessionBlocked: false, editable: true, clickInFlight: false, allHeadsKnown: true, pendingAcceptance: false,
    pendingRejection: false, pendingWithdraw: false },
};
const READY_CONTROLS: ProposalCardControls = { eligible: true, candidateEditable: true, retryPending: false,
  rejectEligible: true, retryRejection: false, earlierBase: false, withdrawEligible: false, copyEligible: false,
  sessionEligible: true };
const RECOVERY: Change = { proposal: { condition: "proposal_recovery_conflict" } };
/** A recovery conflict gives Withdraw and Copy in place of Accept and the candidate input. */
const RECOVERY_CONTROLS: Partial<ProposalCardControls> = { eligible: false, candidateEditable: false,
  withdrawEligible: true, copyEligible: true };
/** A local fact that stops each decision and the candidate input. */
const NOT_READY: Partial<ProposalCardControls> = { eligible: false, candidateEditable: false, rejectEligible: false };

const facts = (...changes: Change[]): ProposalCardFacts => changes.reduce<ProposalCardFacts>((result, change) => ({
  proposal: { ...result.proposal, ...change.proposal },
  operation: { ...result.operation, ...change.operation },
  local: { ...result.local, ...change.local },
}), READY);

const rows: [name: string, input: ProposalCardFacts, controls: Partial<ProposalCardControls>][] = [
  ["a replacement on the exact base", READY, {}],
  ["a removal on the exact base", facts({ operation: { removal: true } }), { candidateEditable: false }],
  ["a replacement on an earlier base", facts({ proposal: { exactBase: false } }), { earlierBase: true }],
  ["a removal on an earlier base", facts({ operation: { removal: true }, proposal: { exactBase: false } }),
    { candidateEditable: false, earlierBase: true }],
  ["a replacement with a recovery conflict", facts(RECOVERY), RECOVERY_CONTROLS],
  ["a removal on an earlier base with a recovery conflict",
    facts(RECOVERY, { operation: { removal: true }, proposal: { exactBase: false } }), RECOVERY_CONTROLS],
  ["a proposal conflict", facts({ proposal: { condition: "proposal_conflict" } }), { copyEligible: true }],
  ["a withdrawn Proposal", facts({ proposal: { closure: "withdrawn" } }),
    { eligible: false, candidateEditable: false, rejectEligible: false }],
  ["a withdrawn Proposal with a recovery conflict", facts(RECOVERY, { proposal: { closure: "withdrawn" } }),
    { ...RECOVERY_CONTROLS, rejectEligible: false, withdrawEligible: false }],
  ["a generation that is not ready", facts({ proposal: { generation: "pending" } }),
    { eligible: false, candidateEditable: false }],
  ["a conflicted validation", facts({ proposal: { validation: "conflicted" } }), {}],
  ["an invalid validation", facts({ proposal: { validation: "invalid" } }),
    { eligible: false, candidateEditable: false, copyEligible: true }],
  ["a validation that is not done", facts({ proposal: { validation: "pending" } }), { eligible: false }],
  ["no validation receipt", facts({ proposal: { receiptResult: undefined } }), { eligible: false }],
  ["a conflicted validation receipt", facts({ proposal: { receiptResult: "conflicted" } }), {}],
  ["an invalid validation receipt", facts({ proposal: { receiptResult: "invalid" } }), { eligible: false }],
  ["a resolved reservation", facts({ operation: { reservationState: "resolved" } }), { eligible: false }],
  ["a session-ineligible problem", facts({ proposal: { problemCode: "acceptance_session_ineligible" } }), {}],
  ["a no-effect problem", facts({ proposal: { problemCode: "challenge_invalid" } }), {}],
  ["another problem", facts({ proposal: { problemCode: "acceptance_unknown" } }), { eligible: false }],
  ["an empty candidate with a recovery conflict", facts(RECOVERY, { operation: { candidateEmpty: true } }),
    { ...RECOVERY_CONTROLS, copyEligible: false }],
  ["a listed Proposal that is not read", facts({ local: { allRead: false } }), NOT_READY],
  ["a Journal check that did not end", facts({ local: { journalChecked: false } }), NOT_READY],
  ["an unavailable recovery", facts({ local: { recoveryUnavailable: true } }), NOT_READY],
  ["a Journal decision that is not settled", facts({ local: { journalPending: true } }), NOT_READY],
  ["no open session", facts({ local: { sessionOpen: false } }),
    { ...NOT_READY, copyEligible: true, sessionEligible: false }],
  ["a blocked session", facts({ local: { sessionBlocked: true } }),
    { ...NOT_READY, copyEligible: true, sessionEligible: false }],
  ["an editor that is not editable", facts({ local: { editable: false } }), NOT_READY],
  ["a click in flight", facts({ local: { clickInFlight: true } }), NOT_READY],
  ["a head that is not known", facts({ local: { allHeadsKnown: false } }), { eligible: false, rejectEligible: false }],
  ["a head that is not known with a recovery conflict", facts(RECOVERY, { local: { allHeadsKnown: false } }),
    { ...RECOVERY_CONTROLS, rejectEligible: false, withdrawEligible: false }],
  ["a pending Acceptance", facts({ local: { pendingAcceptance: true } }),
    { eligible: false, candidateEditable: false, retryPending: true }],
  ["a pending Acceptance on an earlier base",
    facts({ local: { pendingAcceptance: true }, proposal: { exactBase: false } }),
    { eligible: false, candidateEditable: false, retryPending: true }],
  ["a pending Acceptance with a known problem",
    facts({ local: { pendingAcceptance: true }, proposal: { problemCode: "challenge_invalid" } }),
    { eligible: false, candidateEditable: false }],
  ["a pending Acceptance with a click in flight", facts({ local: { pendingAcceptance: true, clickInFlight: true } }),
    NOT_READY],
  ["a pending Acceptance with a recovery conflict", facts(RECOVERY, { local: { pendingAcceptance: true } }),
    { ...RECOVERY_CONTROLS, withdrawEligible: false, retryPending: true }],
  ["a pending rejection", facts({ local: { pendingRejection: true } }), { retryRejection: true }],
  ["a pending rejection with a click in flight", facts({ local: { pendingRejection: true, clickInFlight: true } }),
    NOT_READY],
  ["a pending rejection with a recovery conflict", facts(RECOVERY, { local: { pendingRejection: true } }),
    { ...RECOVERY_CONTROLS, withdrawEligible: false, retryRejection: true }],
  ["a pending Withdraw with a recovery conflict", facts(RECOVERY, { local: { pendingWithdraw: true } }),
    { ...RECOVERY_CONTROLS, withdrawEligible: false }],
];

for (const [name, input, controls] of rows) {
  test(`controls of ${name}`, () => {
    assert.deepEqual(proposalCardControls(input), { ...READY_CONTROLS, ...controls });
  });
}

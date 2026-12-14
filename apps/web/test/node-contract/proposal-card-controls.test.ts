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
/** A removal has the empty candidate text (migration 0008). */
const REMOVAL: Change = { operation: { removal: true, candidateEmpty: true } };
const EARLIER: Change = { proposal: { exactBase: false } };
/** A Proposal with a condition has the validation `conflicted` (`proposal_validation_conditions`). */
const RECOVERY: Change = { proposal: { condition: "proposal_recovery_conflict", validation: "conflicted",
  receiptResult: "conflicted" } };
/** A recovery conflict gives Withdraw and Copy in place of Accept and the candidate input. */
const RECOVERY_CONTROLS: Partial<ProposalCardControls> = { eligible: false, candidateEditable: false,
  withdrawEligible: true, copyEligible: true };
/** A local fact that stops each decision and the candidate input. */
const NOT_READY: Partial<ProposalCardControls> = { eligible: false, candidateEditable: false, rejectEligible: false };
/** A pending Acceptance or rejection of the Journal is also a Journal decision that is not settled. */
const JOURNAL_ACCEPTANCE: Change = { local: { pendingAcceptance: true, journalPending: true } };
const JOURNAL_REJECTION: Change = { local: { pendingRejection: true, journalPending: true } };
/**
 * The Journal check of the display also gives a pending Acceptance that the Journal does not list: an Acceptance that
 * the Server applied before the Chapter shows it, and each read after a failed check.
 */
const UNLISTED_ACCEPTANCE: Change = { local: { pendingAcceptance: true } };

const facts = (...changes: Change[]): ProposalCardFacts => changes.reduce<ProposalCardFacts>((result, change) => ({
  proposal: { ...result.proposal, ...change.proposal },
  operation: { ...result.operation, ...change.operation },
  local: { ...result.local, ...change.local },
}), READY);

const rows: [name: string, input: ProposalCardFacts, controls: Partial<ProposalCardControls>][] = [
  ["a replacement on the exact base", READY, {}],
  ["a removal on the exact base", facts(REMOVAL), { candidateEditable: false }],
  ["a replacement on an earlier base", facts(EARLIER), { earlierBase: true }],
  ["a removal on an earlier base", facts(REMOVAL, EARLIER), { candidateEditable: false, earlierBase: true }],
  ["a replacement on the exact base with a recovery conflict", facts(RECOVERY), RECOVERY_CONTROLS],
  ["a removal on the exact base with a recovery conflict", facts(REMOVAL, RECOVERY),
    { ...RECOVERY_CONTROLS, copyEligible: false }],
  ["a replacement on an earlier base with a recovery conflict", facts(EARLIER, RECOVERY), RECOVERY_CONTROLS],
  ["a removal on an earlier base with a recovery conflict", facts(REMOVAL, EARLIER, RECOVERY),
    { ...RECOVERY_CONTROLS, copyEligible: false }],
  ["a proposal conflict", facts({ proposal: { condition: "proposal_conflict", validation: "conflicted",
    receiptResult: "conflicted" } }), { copyEligible: true }],
  ["a withdrawn Proposal", facts({ proposal: { closure: "withdrawn" } }),
    { eligible: false, candidateEditable: false, rejectEligible: false }],
  ["a withdrawn Proposal with a recovery conflict", facts(RECOVERY, { proposal: { closure: "withdrawn" } }),
    { ...RECOVERY_CONTROLS, rejectEligible: false, withdrawEligible: false }],
  ["a generation that is not ready", facts({ proposal: { generation: "pending" } }),
    { eligible: false, candidateEditable: false }],
  ["an invalid validation", facts({ proposal: { validation: "invalid" } }),
    { eligible: false, candidateEditable: false, copyEligible: true }],
  ["a validation that is not done", facts({ proposal: { validation: "pending" } }), { eligible: false }],
  ["no validation receipt", facts({ proposal: { receiptResult: undefined } }), { eligible: false }],
  ["an invalid validation receipt", facts({ proposal: { receiptResult: "invalid" } }), { eligible: false }],
  ["a resolved reservation", facts({ operation: { reservationState: "resolved" } }), { eligible: false }],
  ["a session-ineligible problem", facts({ proposal: { problemCode: "acceptance_session_ineligible" } }), {}],
  ["a no-effect problem", facts({ proposal: { problemCode: "challenge_invalid" } }), {}],
  ["another problem", facts({ proposal: { problemCode: "acceptance_unknown" } }), { eligible: false }],
  ["an empty replacement candidate with a recovery conflict", facts(RECOVERY, { operation: { candidateEmpty: true } }),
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
  ["a pending Acceptance of the Journal", facts(JOURNAL_ACCEPTANCE), { ...NOT_READY, retryPending: true }],
  ["a pending Acceptance of the Journal with a known problem",
    facts(JOURNAL_ACCEPTANCE, { proposal: { problemCode: "challenge_invalid" } }), NOT_READY],
  ["a pending Acceptance of the Journal with a click in flight",
    facts(JOURNAL_ACCEPTANCE, { local: { clickInFlight: true } }), NOT_READY],
  ["a pending Acceptance that the Journal does not list", facts(UNLISTED_ACCEPTANCE),
    { eligible: false, candidateEditable: false, retryPending: true }],
  ["a pending Acceptance that the Journal does not list on an earlier base", facts(UNLISTED_ACCEPTANCE, EARLIER),
    { eligible: false, candidateEditable: false, retryPending: true }],
  ["a pending Acceptance that the Journal does not list with a recovery conflict",
    facts(UNLISTED_ACCEPTANCE, RECOVERY), { ...RECOVERY_CONTROLS, withdrawEligible: false, retryPending: true }],
  ["a pending rejection of the Journal", facts(JOURNAL_REJECTION), { ...NOT_READY, retryRejection: true }],
  ["a pending rejection of the Journal with a click in flight",
    facts(JOURNAL_REJECTION, { local: { clickInFlight: true } }), NOT_READY],
  ["a pending Withdraw with a recovery conflict", facts(RECOVERY, { local: { pendingWithdraw: true } }),
    { ...RECOVERY_CONTROLS, withdrawEligible: false }],
];

for (const [name, input, controls] of rows) {
  test(`controls of ${name}`, () => {
    assert.deepEqual(proposalCardControls(input), { ...READY_CONTROLS, ...controls });
  });
}

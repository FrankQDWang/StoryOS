import assert from "node:assert/strict";
import { test } from "vitest";

import { proposalCardControls, type ProposalCardControls, type ProposalCardFacts }
  from "../../src/proposal-card-controls.ts";

type Change = { proposal?: Partial<ProposalCardFacts["proposal"]>; operation?: Partial<ProposalCardFacts["operation"]>;
  local?: Partial<ProposalCardFacts["local"]> };

/** A ready replacement on the exact base, with no condition and no local decision in work. */
const READY: ProposalCardFacts = {
  proposal: { generation: "ready", validation: "valid", closure: "open", condition: "absent",
    receiptResult: "valid" },
  operation: { reservationState: "unresolved", removal: false, candidateEmpty: false, targetChanged: false },
  local: { allRead: true, sessionOpen: true, editable: true, clickInFlight: false },
};
const READY_CONTROLS: ProposalCardControls = { eligible: true, candidateEditable: true, rejectEligible: true, earlierBase: false, withdrawEligible: false, copyEligible: false,
  sessionEligible: true };
/** A removal has the empty candidate text (migration 0008). */
const REMOVAL: Change = { operation: { removal: true, candidateEmpty: true } };
const EARLIER: Change = { operation: { targetChanged: true } };
/** A Proposal with a condition has the validation `conflicted` (`proposal_validation_conditions`). */
const RECOVERY: Change = { proposal: { condition: "proposal_recovery_conflict", validation: "conflicted",
  receiptResult: "conflicted" } };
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
  ["an empty replacement candidate with a recovery conflict", facts(RECOVERY, { operation: { candidateEmpty: true } }),
    { ...RECOVERY_CONTROLS, copyEligible: false }],
  ["a listed Proposal that is not read", facts({ local: { allRead: false } }), NOT_READY],
  ["no open session", facts({ local: { sessionOpen: false } }),
    { ...NOT_READY, copyEligible: true, sessionEligible: false }],
  ["an editor that is not editable", facts({ local: { editable: false } }), NOT_READY],
  ["a click in flight", facts({ local: { clickInFlight: true } }), NOT_READY],
  ["a listed Proposal that is not read, with a recovery conflict", facts(RECOVERY, { local: { allRead: false } }),
    { ...RECOVERY_CONTROLS, rejectEligible: false, withdrawEligible: false }],
];

for (const [name, input, controls] of rows) {
  test(`controls of ${name}`, () => {
    assert.deepEqual(proposalCardControls(input), { ...READY_CONTROLS, ...controls });
  });
}

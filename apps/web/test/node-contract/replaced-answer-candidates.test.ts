import { expect, it } from "vitest";

import { replacedAway, replacedCandidates, type ReplacedCandidates } from "../../src/replaced-answer-candidates.ts";

// The candidates of the versions of a turn from the click of 重新生成 to its answer (ADR 0139, #2407).
const [R1, R2, R3] = ["run-1", "run-2", "run-3"];
const edit = (proposal_id: string, run_id: string, kind = "block_edit") => ({ proposal_id, kind, source: { run_id } });
const PROPOSALS = [edit("p1", R1), edit("p2", R2), edit("p3", R1, "reversal"), edit("p4", R3)];
const away = (entries: readonly ReplacedCandidates[]) =>
  PROPOSALS.filter((proposal) => replacedAway(entries, proposal)).map((proposal) => proposal.proposal_id);
const START = replacedCandidates([], { kind: "start", turnRunId: R2, sourceRunIds: [R1, R2] });

it.each([
  ["the click", START, ["p1", "p2"]],
  ["the answer", replacedCandidates(START, { kind: "settled", turnRunId: R2, closedProposalIds: ["p2"] }), ["p2"]],
  ["a found Run", replacedCandidates(START, { kind: "found", turnRunId: R2 }), ["p1", "p2"]],
  ["a refusal", replacedCandidates(START, { kind: "ended", turnRunId: R2 }), []],
  ["a refusal after the answer of an earlier 重新生成", replacedCandidates(replacedCandidates(
    replacedCandidates(START, { kind: "settled", turnRunId: R2, closedProposalIds: ["p1", "p2"] }),
    { kind: "start", turnRunId: R3, sourceRunIds: [R1, R2, R3] }), { kind: "ended", turnRunId: R3 }), ["p1", "p2"]],
])("takes away the candidates of the versions after %s, but no Reversal Proposal", (_, entries, expected) => {
  expect(away(entries)).toEqual(expected);
});

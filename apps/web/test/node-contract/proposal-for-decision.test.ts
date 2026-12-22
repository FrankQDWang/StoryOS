import assert from "node:assert/strict";
import { test } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json" with { type: "json" };
import type { BlockProposalInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { proposalForDecision } from "../../src/proposal-for-decision.ts";

// The check of the Proposal that a decision read (#2541): one row for each state of the read.
type Operation = BlockProposalInspect["operations"][number];
type Row = [name: string, bundle: "none" | "atomic", target: { operationIds?: string[]; texts?: Record<string, string> },
  next: (proposal: BlockProposalInspect) => Partial<BlockProposalInspect>, goes: boolean, permitted?: (item: Operation) => boolean];

const FIRST = proposalFixture.proposal as BlockProposalInspect;
const operation = (id: string, change: Partial<Operation> = {}): Operation => ({ ...FIRST.operations[0]!, operation_id: id,
  manuscript_block_id: `block ${id}`, candidate_text: `Text ${id}.`, ...change });
const part = (id: string, change: Partial<Operation>) => ({ operations }: BlockProposalInspect) => ({
  operations: operations.map((item) => item.operation_id === id ? { ...item, ...change } : item) });
const ENDED: Partial<Operation> = { resolution: "applied" };
const A = { texts: { a: "Text a." } };
const BOTH = { operationIds: ["a", "b"], texts: { a: "Text a.", b: "Text b." } };
const same = () => ({});

const ROWS: Row[] = [
  ["the same text", "none", A, same, true],
  ["another text", "none", A, part("a", { candidate_text: "Other." }), false],
  ["no text at the press, and the text of the shown Revision", "none", {}, same, true],
  ["no text at the press, and another text than the shown Revision", "none", {}, part("a", { candidate_text: "Other." }), false],
  ["no text at the press for one part of the bundle, and another text of it", "atomic", { ...BOTH, ...A },
    part("b", { candidate_text: "Other." }), false],
  ["a part with no text to compare", "atomic", { operationIds: ["a", "b", "c"], texts: BOTH.texts },
    ({ operations }) => ({ operations: [...operations, operation("c")] }), false],
  ["the text at the press, which the author saved after the shown Revision", "none", { texts: { a: "Typed." } },
    part("a", { candidate_text: "Typed." }), true],
  ["the pressed part ended", "none", A, part("a", ENDED), false],
  ["the pressed part is gone", "none", A, ({ operations }) => ({ operations: operations.slice(1) }), false],
  ["the pressed part is a removal now", "none", A, part("a", { operation_kind: "removal" }), false],
  ["the pressed part has another paragraph now", "none", A, part("a", { manuscript_block_id: "block c" }), false],
  ["a press on one part, then a Growth", "none", A, ({ operations }) => ({ bundle_policy: "atomic",
    operations: [...operations, operation("c")] }), false],
  ["the same bundle", "atomic", BOTH, same, true],
  ["a bundle with a part more", "atomic", BOTH, ({ operations }) => ({ operations: [...operations, operation("c")] }), false],
  ["a bundle with a part less", "atomic", BOTH, part("b", ENDED), false],
  ["撤回 of independent parts with a part less", "none", BOTH, part("b", ENDED), false],
  ["another text of another independent part", "none", A, part("b", { candidate_text: "Other." }), true],
  ["another independent part that ended: 接受 of B, a new text of A, 接受 of A", "none", { texts: { a: "Typed." } },
    ({ operations }) => ({ operations: [{ ...operations[0]!, candidate_text: "Typed." }, { ...operations[1]!, ...ENDED }] }), true],
  ["a Proposal that is not open", "none", A, () => ({ closure: "withdrawn" }), false],
  ["a control that is not available for a covered part", "atomic", BOTH, same, false, (item) => item.operation_id !== "b"],
  ["a control that is not available for another part", "none", A, same, true, (item) => item.operation_id !== "b"],
];

test.each(ROWS)("proposalForDecision: %s", (_name, bundle, target, next, goes, permitted = () => true) => {
  const shown = { ...FIRST, bundle_policy: bundle, operations: [operation("a"), operation("b")] };
  const read = { ...shown, revision_id: "the read", ...next(shown) };
  assert.equal(proposalForDecision({ target: { operationId: "a", ...target }, shown, read, permitted }), goes ? read : undefined);
});

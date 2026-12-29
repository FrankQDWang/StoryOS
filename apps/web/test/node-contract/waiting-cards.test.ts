import assert from "node:assert/strict";
import { test } from "vitest";

import type { BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import { cardAtClick, keptCard, ofDecision, otherCards, undoneCard, withKeptCards } from "../../src/waiting-cards.ts";

const CARD: BlockProposalProjection = { proposalId: "p1", operationId: "o1", revisionId: "r1", blockId: "b1", sourceRunId: "",
  sourceDecisionId: "", text: "New.", eligible: true, rejectEligible: true, candidateEditable: true,
  pendingOperationIds: ["o1", "o2"] };
const NO_BUTTON = { ...CARD, eligible: false, rejectEligible: false, candidateEditable: false };
const BOTH = { accept: true, reject: true, withdraw: false, copy: false, note: false };

test.each([
  ["both buttons", CARD, BOTH],
  ["only 拒绝", { ...CARD, eligible: false }, { ...BOTH, accept: false }],
  ["the note", { ...CARD, earlierBase: true }, { ...BOTH, note: true }],
  ["a recovery conflict", { ...CARD, eligible: false, withdrawEligible: true, copyEligible: true },
    { ...BOTH, accept: false, withdraw: true, copy: true }],
  ["no button", NO_BUTTON, undefined],
  ["its waiting form", { ...NO_BUTTON, waits: BOTH }, BOTH],
])("records a card with %s", (_name, card, shown) => {
  assert.deepEqual(cardAtClick(card), shown);
});

test("a waiting card shows what it showed at the click", () => {
  const waits = { ...BOTH, accept: false, withdraw: true, copy: true, note: true };
  // A read from before the Author Undo gives its buttons, and it stays in its waiting form.
  for (const card of [CARD, NO_BUTTON]) {
    assert.deepEqual(withKeptCards({ cards: [card], kept: [], undone: [{ ...NO_BUTTON, waits }], openCandidates: [CARD], stopped: false, stops: false,
      isGone: () => false }).cards, [{ ...NO_BUTTON, copyEligible: true, withdrawEligible: false, earlierBase: true, waits }]);
  }
});

test("each card waits while the page does not know the text of an Undo", () => {
  assert.deepEqual(withKeptCards({ cards: [CARD], kept: [], undone: [], openCandidates: [CARD], stopped: false, stops: true,
    isGone: () => false }).cards, [{ ...NO_BUTTON, withdrawEligible: false, copyEligible: false, earlierBase: false, waits: BOTH }]);
});

test("a kept card takes no input and no decision, and in 需要处理 it has no button of a decision", () => {
  const conflict = { ...CARD, withdrawEligible: true, copyEligible: true, focused: true };
  const kept = { ...conflict, focused: false, eligible: false, candidateEditable: false, rejectEligible: false,
    withdrawEligible: false };
  assert.deepEqual(keptCard(conflict, false), { ...kept, waits: { ...BOTH, withdraw: true, copy: true } });
  assert.deepEqual(keptCard(conflict, true), { ...kept, waits: undefined });
});

test("a kept card that no read gives takes input as before, and none in 需要处理 or while it waits", () => {
  const kept = (card: BlockProposalProjection, fields: object) => withKeptCards({ cards: [], kept: [card], undone: [], openCandidates: [], stopped: false,
    stops: false, isGone: () => false, ...fields }).cards.map((item) => item.candidateEditable);
  assert.deepEqual([kept(CARD, {}), kept({ ...CARD, candidateEditable: false }, {}), kept(CARD, { stopped: true }), kept(CARD, { stops: true }),
    kept(CARD, { undone: [CARD] })], [[true], [false], [false], [false], [false]]);
});

test("a decision leaves the other cards, with no decided Operation in their lists", () => {
  const other = { ...CARD, operationId: "o2", blockId: "b2" };
  const cards = [CARD, other, { ...CARD, proposalId: "p2" }];
  assert.deepEqual(otherCards(cards, ofDecision({ proposalId: "p1", operationIds: ["o1"] })).map((card) =>
    [card.proposalId, card.operationId, card.pendingOperationIds]), [["p1", "o2", ["o2"]], ["p2", "o1", ["o2"]]]);
  assert.deepEqual(otherCards(cards, ofDecision({ proposalId: "p1", operationIds: "*" })).map((card) => card.proposalId), ["p2"]);
});

test("a card that ⌘Z gives back has its two buttons and no note", () => {
  assert.deepEqual(cardAtClick(undoneCard({ ...NO_BUTTON, earlierBase: true })), BOTH);
});

test("adds each kept card that no read gives one time, and none on a Block with another open candidate", () => {
  const other = { ...CARD, operationId: "o2", blockId: "b2" };
  const undone = { ...CARD, operationId: "o3", blockId: "b3" };
  const shown = (change: Partial<Parameters<typeof withKeptCards>[0]> = {}) => withKeptCards({ cards: [CARD],
    kept: [CARD, other, undone], undone: [undone], openCandidates: [CARD], stopped: false, stops: false,
    isGone: () => false, ...change });
  const parts = ({ cards, added }: ReturnType<typeof shown>) => [cards, added].map((list) =>
    list.map((card) => [card.operationId, card.waits !== undefined]));
  assert.deepEqual(parts(shown()), [[["o1", false], ["o3", true], ["o2", false]], [["o3", true], ["o2", false]]]);
  assert.deepEqual(parts(shown({ stopped: true })), [[["o1", false], ["o3", false], ["o2", false]],
    [["o3", false], ["o2", false]]]);
  // The cards that a decision leaves keep their buttons, also before a read gives them.
  const pressed = shown({ cards: [NO_BUTTON] });
  assert.deepEqual(pressed.cards.map((card) => [card.operationId, cardAtClick(card)]), [["o1", BOTH], ["o3", BOTH], ["o2", BOTH]]);
  assert.deepEqual(parts(shown({ isGone: (card) => card.operationId === "o2" }))[1], [["o3", true]]);
  assert.deepEqual(parts(shown({ openCandidates: [CARD, { ...other, operationId: "o4" }] })), [[["o1", false]], []]);
});

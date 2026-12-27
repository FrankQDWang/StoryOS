import assert from "node:assert/strict";
import { test } from "vitest";

import type { BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import { cardAtClick, keptCard, ofDecision, otherCards, undoneCard, waitingCard, withKeptCards } from "../../src/waiting-cards.ts";

const CARD: BlockProposalProjection = { proposalId: "p1", operationId: "o1", revisionId: "r1", blockId: "b1", sourceRunId: "",
  sourceDecisionId: "", text: "New.", eligible: true, rejectEligible: true, candidateEditable: true, expectedHeads: [],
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
  const shown = { ...BOTH, accept: false, withdraw: true, copy: true, note: true };
  const waits = { eligible: false, rejectEligible: false, withdrawEligible: false, copyEligible: true, earlierBase: true,
    waits: { ...shown, pressOnly: false } };
  assert.deepEqual(waitingCard(CARD, shown, true, false), { ...CARD, ...waits });
  assert.deepEqual(waitingCard(NO_BUTTON, shown, false, false), { ...NO_BUTTON, ...waits });
  // It has buttons of its own again.
  assert.equal(waitingCard(CARD, shown, false, false), CARD);
  assert.equal(waitingCard(NO_BUTTON, undefined, true, true), NO_BUTTON);
  // During a press of ⌘Z that waits, it shows no button, and the page can still take a letter in it back.
  assert.deepEqual(waitingCard(CARD, shown, false, true), { ...CARD, ...waits, waits: { ...shown, pressOnly: true } });
});

test("a kept card takes no input and no decision, and in 需要处理 it has no button of a decision", () => {
  const conflict = { ...CARD, withdrawEligible: true, copyEligible: true, focused: true };
  const kept = { ...conflict, focused: false, eligible: false, candidateEditable: false, rejectEligible: false,
    withdrawEligible: false };
  assert.deepEqual(keptCard(conflict, false), { ...kept, waits: { ...BOTH, withdraw: true, copy: true } });
  assert.deepEqual(keptCard(conflict, true), { ...kept, waits: undefined });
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
    kept: [CARD, other, undone], undone: [undone], openCandidates: [CARD], runs: true, pressWaits: false, pressable: false, stopped: false,
    isGone: () => false, ...change });
  const parts = ({ cards, added }: ReturnType<typeof shown>) => [cards, added].map((list) =>
    list.map((card) => [card.operationId, card.waits !== undefined]));
  assert.deepEqual(parts(shown()), [[["o1", true], ["o3", true], ["o2", true]], [["o3", true], ["o2", true]]]);
  assert.deepEqual(parts(shown({ stopped: true, runs: false })), [[["o1", false], ["o3", false], ["o2", false]],
    [["o3", false], ["o2", false]]]);
  // The cards that a decision leaves keep their buttons, also before a read gives them.
  const pressed = shown({ cards: [NO_BUTTON], pressable: true, runs: false });
  assert.deepEqual(pressed.cards.map((card) => [card.operationId, cardAtClick(card)]), [["o1", BOTH], ["o3", BOTH], ["o2", BOTH]]);
  assert.deepEqual(parts({ ...pressed }), [[["o1", false], ["o3", false], ["o2", false]], [["o3", false], ["o2", false]]]);
  assert.deepEqual(parts(shown({ isGone: (card) => card.operationId === "o2" }))[1], [["o3", true]]);
  assert.deepEqual(parts(shown({ openCandidates: [CARD, { ...other, operationId: "o4" }] })), [[["o1", true]], []]);
});

import { useEffect, useEffectEvent } from "react";

import type { BlockProposalInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { BlockProposalProjection } from "./block-proposal-decoration.ts";

/**
 * What a card showed at the click of a decision, or at the press of ⌘Z: its note, and each of its buttons. A card that
 * waits shows the same at the same place, with 接受, 拒绝, and 撤回 disabled.
 */
export type CardAtClick = { readonly accept: boolean; readonly reject: boolean; readonly withdraw: boolean;
  readonly copy: boolean; readonly note: boolean };

type Card = BlockProposalProjection;
const decides = (card: Pick<Card, "eligible" | "rejectEligible" | "withdrawEligible">) => card.eligible || card.rejectEligible === true || card.withdrawEligible === true;

/** What `card` shows now, or `undefined` for a card with no button of a decision. */
export const cardAtClick = (card: Pick<Card, "eligible" | "rejectEligible" | "withdrawEligible" | "copyEligible"
  | "earlierBase" | "waits">): CardAtClick | undefined => !decides(card) ? card.waits
  : { accept: card.eligible, reject: card.rejectEligible === true, withdraw: card.withdrawEligible === true,
    copy: card.copyEligible === true, note: card.earlierBase === true };

/** A card that ⌘Z gave back, in its waiting form: the page does not have the Revision that the Undo made. */
const waitingCard = (card: Card, shown: CardAtClick | undefined): Card => shown === undefined ? card
  : { ...card, eligible: false, candidateEditable: false, rejectEligible: false, withdrawEligible: false, copyEligible: shown.copy,
    earlierBase: shown.note, waits: shown };

/** The card of an accepted Operation as its Author Undo gives it back. The Undo makes a new base, so it has no note. */
export const undoneCard = (card: Card): Card => ({ ...card, earlierBase: false,
  eligible: true, rejectEligible: true, withdrawEligible: false, copyEligible: false, waits: undefined });

/** The card of a rejected Operation as its Author Undo gives it back, as at the click. */
export const unrejectedCard = (card: Card): Card => {
  const shown = cardAtClick(card);
  return { ...card, focused: false, waits: undefined, rejectEligible: true,
    eligible: shown?.accept === true, withdrawEligible: shown?.withdraw === true, copyEligible: shown?.copy === true,
    earlierBase: shown?.note === true };
};

/** True for the cards of a decision on `operationIds`, or on each Operation of the Proposal. */
export const ofDecision = ({ proposalId, operationIds }: { proposalId: string; operationIds: readonly string[] | "*" }) =>
  (card: Card) => card.proposalId === proposalId && (operationIds === "*" || operationIds.includes(card.operationId));

/**
 * `card` with the buttons that it had at the click of a decision, until its read gives them: the next decision goes after
 * that one, and it reads the Proposal at its turn if it is necessary.
 */
const pressableCard = (card: Card, shown: CardAtClick | undefined): Card => shown === undefined || decides(card) ? card
  : { ...card, eligible: shown.accept, rejectEligible: shown.reject, withdrawEligible: shown.withdraw, copyEligible: shown.copy,
    earlierBase: shown.note, waits: undefined };

/** The cards that a decision on `decided` leaves. */
export const otherCards = (cards: readonly Card[], decided: (card: Card) => boolean): readonly Card[] => {
  const ended = cards.filter(decided).map((card) => card.operationId);
  return cards.filter((card) => !decided(card)).map((card) => ({ ...card,
    pendingOperationIds: (card.pendingOperationIds ?? []).filter((id) => !ended.includes(id)) }));
};

/** A kept card that no read gives now: it takes no input and no decision (`withKeptCards` gives them back). In 需要处理 (`stopped`) it has no button. */
export const keptCard = (card: Card, stopped: boolean): Card => ({ ...card, focused: false, eligible: false,
  candidateEditable: false, rejectEligible: false, withdrawEligible: false,
  waits: stopped ? undefined : cardAtClick(card) });

/** True when a read ended the Operation of `card`. An applied Operation can be one that ⌘Z took back after the read. */
export const endedInRead = (card: Card, proposal: BlockProposalInspect | undefined): boolean =>
  !["pending", "applied", undefined].includes(proposal?.operations.find((item) =>
    item.operation_id === card.operationId)?.resolution);

export const samePart = (left: Card) => (right: Card) => left.blockId === right.blockId && left.operationId === right.operationId;

/**
 * The cards of the reads, and the kept cards that no read gives (`added`). A card that a decision kept has its buttons and
 * takes input: with no answer of the read after a decision, it stays for a long time. The
 * cards of a decision that ⌘Z took back (`undone`) show at once, and they wait for a read from after the Undo. With `stops`,
 * each card waits: the page takes no decision before the end of an Undo whose text it does not know. The
 * Server gives no card back while another open candidate has one of its Blocks. It can give a new Proposal with the same Operations (`undo_acceptance_link`).
 */
export function withKeptCards({ cards, kept, undone, openCandidates, stopped, stops, isGone }: {
  cards: readonly Card[]; kept: readonly Card[]; undone: readonly Card[];
  openCandidates: readonly { blockId: string; operationId: string }[];
  stopped: boolean; stops: boolean; isGone: (card: Card) => boolean;
}): { cards: Card[]; added: Card[] } {
  const all = [...undone, ...kept].filter((card, at, list) => !isGone(card) && list.findIndex(samePart(card)) === at);
  const waits = (card: Card) => stops || undone.some(samePart(card));
  const waiting = stopped ? cards : cards.map((card) => {
    const shown = all.find(samePart(card));
    return shown === undefined && !stops ? card : (waits(card) ? waitingCard : pressableCard)(card, cardAtClick(shown ?? card));
  });
  const notRead = all.filter((card) => !cards.some(samePart(card)));
  const taken = notRead.some((card) => openCandidates.some((other) => other.blockId === card.blockId
    && other.operationId !== card.operationId));
  const added = taken ? [] : notRead.map((card) => {
    const kept = keptCard(card, stopped);
    return waits(card) || stopped ? kept : { ...pressableCard(kept, kept.waits), candidateEditable: card.candidateEditable === true };
  });
  return { cards: [...waiting, ...added], added };
}

/**
 * After a failed read of the candidates, the return to the tab and the return of the network start the next one, as
 * each save does.
 */
export function useReadAfterFailure(failed: boolean, read: () => void): void {
  const readAgain = useEffectEvent(read);
  useEffect(() => {
    if (!failed) return undefined;
    const front = () => { if (document.visibilityState === "visible") readAgain(); };
    document.addEventListener("visibilitychange", front);
    globalThis.addEventListener("online", front);
    return () => {
      document.removeEventListener("visibilitychange", front);
      globalThis.removeEventListener("online", front);
    };
  }, [failed]);
}

import type { BlockProposalInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { HeldBlock } from "./accepted-at-click.ts";
import type { DecisionEntry } from "./author-queue.ts";
import type { BlockProposalProjection } from "./block-proposal-decoration.ts";
import type { OpenCandidate } from "./candidate-input-rule.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";
import { proposalCardControls, type ProposalCardFacts } from "./proposal-card-controls.ts";
import type { ProposalFocus } from "./proposal-focus.ts";
import { proposalConditionKind } from "./proposal-recovery-surface.ts";

type Operation = BlockProposalInspect["operations"][number];

/** The Chapter around its cards: the open one, or an Arriving Chapter with the open suggestions of its copy. */
export interface CardPage {
  readonly chapterId: string;
  readonly blocks: readonly ManuscriptParagraph[];
  /** The Revision of `blocks`. */
  readonly revisionId: string | undefined;
  readonly focus: ProposalFocus | undefined;
  readonly local: ProposalCardFacts["local"];
  /** A decision of this page took the Operation, also one with no answer yet. */
  isTaken(proposal: BlockProposalInspect, operationId: string): boolean;
  /** A 重新生成 hides the Operation. */
  isReplaced(proposal: BlockProposalInspect, operationId: string): boolean;
  /** The candidate text with the letters of the author, when it has some. */
  lettersOf(proposal: BlockProposalInspect, operationId: string): string | undefined;
}

/** The Operations of a Proposal that wait for the author on the page. A closed Proposal has none: a superseded Operation stays pending (ADR 0139). */
export const shownOperations = (proposal: BlockProposalInspect, page: CardPage): readonly Operation[] =>
  proposal.closure !== "open" ? [] : proposal.operations.filter((item) => item.resolution === "pending"
    && !page.isTaken(proposal, item.operation_id) && !page.isReplaced(proposal, item.operation_id));

/** The controls of one pending Operation. A decision at its turn has its own `local`. */
export function controlsOf(proposal: BlockProposalInspect, operation: Operation, { blocks, revisionId, local }: Pick<CardPage, "blocks" | "revisionId" | "local">) {
  return proposalCardControls({
    proposal: {
      generation: proposal.generation, validation: proposal.validation, closure: proposal.closure, condition: proposalConditionKind(proposal),
      receiptResult: proposal.validation_receipt.kind === "present" ? proposal.validation_receipt.result : undefined,
    },
    operation: { reservationState: operation.reservation_state, removal: operation.operation_kind === "removal",
      candidateEmpty: operation.candidate_text.length === 0,
      targetChanged: proposal.base_authoritative_revision_id !== revisionId
        && operation.base_text !== blocks.find((block) => block.manuscript_block_id === operation.manuscript_block_id)?.text },
    local,
  });
}

/** The card of one Operation of `shownOperations`. */
export function cardOf(proposal: BlockProposalInspect, operation: Operation, page: CardPage): BlockProposalProjection {
  const { source } = proposal;
  const letters = page.lettersOf(proposal, operation.operation_id);
  return {
    proposalId: proposal.proposal_id,
    operationId: operation.operation_id,
    focused: page.focus?.proposalId === proposal.proposal_id && page.focus.operationId === operation.operation_id,
    pendingOperationIds: shownOperations(proposal, page).map((item) => item.operation_id).sort(),
    atomicBundle: proposal.bundle_policy === "atomic",
    ...(operation.operation_kind === "removal" ? { removal: true, explanation: operation.explanation } : {}),
    revisionId: proposal.revision_id,
    blockId: operation.manuscript_block_id,
    sourceRunId: source.kind === "agent_run_decision" ? source.run_id : "",
    sourceDecisionId: source.kind === "agent_run_decision" ? source.decision_id : "",
    text: letters ?? operation.candidate_text,
    ...controlsOf(proposal, operation, page),
    reversal: proposal.kind === "reversal",
    conditionKind: proposalConditionKind(proposal),
    validity: proposal.validation,
    localPending: letters !== undefined,
  };
}

/**
 * The candidates that the Server counts as Proposal heads of an Author Edit, also while the page draws no card. The Server
 * counts a Proposal that is not a Block edit, for example a Reversal Proposal, as a head of each Author Edit of its
 * Chapter, so it names each Block of the Chapter, with the card of its Operation (ADR 0158).
 */
export const openCandidatesOf = (proposals: readonly BlockProposalInspect[], { chapterId, blocks, isTaken }: Pick<CardPage, "chapterId" | "blocks" | "isTaken">)
  : OpenCandidate[] => proposals.flatMap((proposal) => {
  if (proposal.chapter_id !== chapterId || proposal.closure !== "open") return [];
  const pending = proposal.operations.filter((item) => item.resolution === "pending" && item.reservation_state === "unresolved"
    && !isTaken(proposal, item.operation_id));
  const candidate = (blockId: string, operationId: string) => ({ blockId, proposalId: proposal.proposal_id, operationId });
  if (proposal.kind === "block_edit" || pending.length === 0) return pending.map((item) => candidate(item.manuscript_block_id, item.operation_id));
  return blocks.map(({ manuscript_block_id: blockId }) =>
    candidate(blockId, (pending.find((item) => item.manuscript_block_id === blockId) ?? pending[0]!).operation_id));
});

/** True when an Operation can have a card in the text: its Block is there one time, and the page knows the kind of its Proposal. */
export const hasPlace = ({ kind }: BlockProposalInspect, operation: Operation, blocks: CardPage["blocks"]): boolean =>
  (kind === "block_edit" || kind === "reversal")
  && blocks.filter((block) => block.manuscript_block_id === operation.manuscript_block_id).length === 1;

/** The cards of an Arriving Chapter. */
export const cardsOf = (proposals: readonly BlockProposalInspect[], page: CardPage): BlockProposalProjection[] =>
  proposals.filter((proposal) => proposal.chapter_id === page.chapterId).flatMap((proposal) => shownOperations(proposal, page)
    .filter((item) => hasPlace(proposal, item, page.blocks))
    .map((operation) => cardOf(proposal, operation, page)));

/** The text of an Acceptance on the page from its press. After its answer only the accepted Operations have it. */
export const heldByAcceptance = ({ act, accepted }: Pick<DecisionEntry, "act" | "accepted">): HeldBlock[] =>
  act.cards.filter(({ operationId }) => accepted?.operationIds.includes(operationId) !== false).map((card) => card.removal === true
    ? { blockId: card.blockId, removal: true } : { blockId: card.blockId, text: card.text });
/** True for a decision whose accepted text the document on `revisionId` does not have. */
export const isNotInDocument = ({ act, accepted }: Pick<DecisionEntry, "act" | "accepted">, revisionId: string): boolean => act.kind === "accept"
  && (accepted === undefined || accepted.shownRevisionId === revisionId && accepted.revisionId !== revisionId);
/** `blocks` with the text of `held`. */
export const withHeld = (blocks: readonly ManuscriptParagraph[], held: readonly HeldBlock[]): readonly ManuscriptParagraph[] =>
  held.length === 0 ? blocks : blocks.flatMap((block) => {
    const own = held.find(({ blockId }) => blockId === block.manuscript_block_id);
    return own === undefined ? [block] : "removal" in own ? [] : [{ ...block, text: own.text }];
  });

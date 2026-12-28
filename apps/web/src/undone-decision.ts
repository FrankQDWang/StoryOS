import { chapterEditLimit } from "./author-edit-limit.ts";
import type { BlockProposalProjection } from "./block-proposal-decoration.ts";
import type { OpenCandidate } from "./candidate-input-rule.ts";
import { changedBlocks, indexIn, replaced, type ChapterHistory, type HistoryStep } from "./chapter-edit-history.ts";
import { captureManuscriptChange, namedBlockIds, type CapturedManuscriptEdit, type ManuscriptParagraph } from "./manuscript-doc.ts";

type Blocks = readonly ManuscriptParagraph[];

/**
 * An applied Acceptance or a resolved Rejection of this page: ⌘Z shows its cards again at the press, and the Blocks from
 * before an Acceptance (ADR 0153).
 */
export interface DecidedChange {
  /** The cards of the decided Operations at the click. */
  readonly cards: readonly BlockProposalProjection[];
  /** The Blocks that an Acceptance changed. A Rejection changes none. */
  readonly text?: { readonly before: Blocks; readonly after: Blocks };
}

/** The text from before `change`, or `undefined` when `blocks` does not have the text that the Acceptance gave. */
export function beforeChange(blocks: Blocks, { text }: DecidedChange): ManuscriptParagraph[] | undefined {
  if (text === undefined) return [...blocks];
  const { anchor, before, after } = changedBlocks(text.after, text.before);
  return replaced(blocks, indexIn(blocks, anchor, before), before, after);
}

/** An open candidate, or a card that opens again. */
export type OpenCard = Pick<OpenCandidate, "blockId" | "operationId"> & { readonly reversal?: boolean | undefined };
/** True when `card` stops input in the Block. The card of a Reversal Proposal stops it in each Block (ADR 0158). */
export const holdsBlock = (card: OpenCard, blockId: string): boolean => card.reversal === true || card.blockId === blockId;

/** What one press of ⌘Z takes back, and the text after it. An `act` goes through the Server, and a `step` is a save. */
export type BackAtPress = { readonly blocks: ManuscriptParagraph[] } & (
  | { readonly kind: "act"; readonly act: bigint; readonly change: DecidedChange }
  | { readonly kind: "step"; readonly step: HistoryStep; readonly edit: CapturedManuscriptEdit });

/**
 * What the next `count` presses take back from the text `blocks`, each one on the text after the one before it. It ends
 * at the first press whose result the page does not know (ADR 0153). `open` has the open candidates of the text, and
 * `heads` is the count of the open Proposals that a save names.
 */
export function backsAtPresses(history: ChapterHistory, count: number, blocks: Blocks,
  open: readonly OpenCard[], heads: number): BackAtPress[] {
  const backs: BackAtPress[] = [];
  const cards = [...open];
  let { saves } = history;
  const taken = new Set<bigint>();
  let steps = 0;
  for (let shown = blocks; backs.length < count; shown = backs.at(-1)!.blocks) {
    const step = history.edits.steps("undo").at(-1 - steps);
    const act = history.edits.actBefore(step, taken);
    saves = saves.upTo(shown);
    if (act !== undefined) {
      const change = history.decisions.get(String(act));
      if (change === undefined || history.noWayBack.has(String(act)) || history.laterOutside(act)
        || saves.opensAfter(act) && saves.cancels(shown, act) === undefined
        // The Server gives no card back while another open candidate has its Block.
        || change.cards.some((card) => cards.some((other) => holdsBlock(other, card.blockId)
          && other.operationId !== card.operationId))) return backs;
      const next = beforeChange(shown, change);
      if (next === undefined) return backs;
      backs.push({ kind: "act", act, change, blocks: next });
      taken.add(act);
      saves = saves.before(act);
      cards.push(...change.cards);
      continue;
    }
    // The text does not have the letters of a candidate. They need the Revision that the Undo before them makes.
    if (step === undefined) return backs;
    const next = replaced(shown, indexIn(shown, step.anchor, step.after), step.after, step.before);
    const edit = next === undefined ? undefined : captureManuscriptChange(shown, next);
    if (next === undefined || edit === undefined || chapterEditLimit(heads, shown, edit) !== undefined
      || namedBlockIds(edit).some((id) => cards.some((card) => holdsBlock(card, id)))) return backs;
    backs.push({ kind: "step", step, edit, blocks: next });
    steps += 1;
  }
  return backs;
}

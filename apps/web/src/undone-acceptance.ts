import type { BlockProposalProjection } from "./block-proposal-decoration.ts";
import { changedBlocks, indexIn, replaced } from "./chapter-edit-history.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";

type Blocks = readonly ManuscriptParagraph[];

/** An applied Acceptance of this page: ⌘Z shows its earlier Blocks and its cards again at the press (ADR 0153). */
export interface AcceptedChange {
  /** The cards of the accepted Operations at the click. */
  readonly cards: readonly BlockProposalProjection[];
  readonly before: Blocks;
  readonly after: Blocks;
}

/** The text from before `change`, or `undefined` when `blocks` does not have the text that the Acceptance gave. */
export function beforeChange(blocks: Blocks, change: AcceptedChange): ManuscriptParagraph[] | undefined {
  const { anchor, before, after } = changedBlocks(change.after, change.before);
  return replaced(blocks, indexIn(blocks, anchor, before), before, after);
}

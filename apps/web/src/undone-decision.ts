import type { BlockProposalProjection } from "./block-proposal-decoration.ts";
import { changedBlocks, indexIn, replaced } from "./chapter-edit-history.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";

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

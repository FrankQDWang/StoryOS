import type { HeldBlock } from "./accepted-at-click.ts";
import type { UndoEntry } from "./author-queue.ts";
import type { BlockProposalProjection } from "./block-proposal-decoration.ts";
import { type ManuscriptParagraph, paragraphsEqual } from "./manuscript-doc.ts";

type Blocks = readonly ManuscriptParagraph[];

/**
 * An applied Acceptance or a resolved Rejection of this page: ⌘Z shows its cards again at the press, and the Blocks from
 * before an Acceptance (ADR 0151).
 */
export interface DecidedChange {
  /** The cards of the decided Operations at the click. */
  readonly cards: readonly BlockProposalProjection[];
  /** The Blocks that an Acceptance changed. A Rejection changes none. */
  readonly text?: { readonly before: Blocks; readonly after: Blocks } | undefined;
  /** The cards of a Withdrawal do not show before the answer: the page does not know which ones come back. */
  readonly hidden?: true | undefined;
}

/** What the Undo `entry` takes back, with the text of its decision when that has its answer. */
export const changeOf = ({ action, change }: Pick<UndoEntry, "action" | "change">, decisions: ReadonlyMap<string, DecidedChange> | undefined):
  DecidedChange | undefined => change && { ...change, text: change.text ?? decisions?.get(String(action))?.text };

/**
 * `blocks` with the Blocks from before an Acceptance in the place of the ones that it changed. The other Blocks stay, also
 * with later letters. `undefined` when a changed Block does not have the text that the Acceptance gave.
 */
export function beforeChange(blocks: Blocks, { text }: DecidedChange): ManuscriptParagraph[] | undefined {
  if (text === undefined) return [...blocks];
  const { before, after } = text;
  const of = (list: Blocks, id: string) => list.find((block) => block.manuscript_block_id === id);
  const back: ManuscriptParagraph[] = [];
  for (const block of blocks) {
    const [had, got] = [of(before, block.manuscript_block_id), of(after, block.manuscript_block_id)];
    const same = had !== undefined && got !== undefined && paragraphsEqual([had], [got]);
    if (got !== undefined && !same && !paragraphsEqual([got], [block])) return undefined;
    if (got === undefined || same) back.push(block);
    else if (had !== undefined) back.push(had);
  }
  for (const [at, block] of before.entries()) {
    if (of(after, block.manuscript_block_id) !== undefined || of(back, block.manuscript_block_id) !== undefined) continue;
    const previous = before[at - 1]?.manuscript_block_id;
    back.splice(back.findIndex((item) => item.manuscript_block_id === previous) + 1, 0, block);
  }
  return back;
}

/** How the page shows the text `shown` on the document `blocks`: each Block that is another one there. */
export function heldAs(blocks: Blocks, shown: Blocks): HeldBlock[] {
  const now = new Map(shown.map((block) => [block.manuscript_block_id, block]));
  const held = blocks.flatMap((block): HeldBlock[] => {
    const other = now.get(block.manuscript_block_id);
    return other === undefined ? [{ blockId: block.manuscript_block_id, removal: true }]
      : other.text === block.text ? [] : [{ blockId: block.manuscript_block_id, text: other.text }];
  });
  const own = new Set(blocks.map((block) => block.manuscript_block_id));
  shown.forEach(({ manuscript_block_id: blockId, text, block_kind: kind }, at) => {
    if (!own.has(blockId)) held.push({ blockId, text, heading: kind === "heading", after: shown[at - 1]?.manuscript_block_id });
  });
  return held;
}

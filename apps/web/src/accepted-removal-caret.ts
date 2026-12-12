type Block = { manuscript_block_id: string; text: string };

/** A caret in one manuscript Block: its ID and an offset in its text. */
export type BlockCaret = { blockId: string; offset: number };

/**
 * The caret after an applied Acceptance that removed the Blocks `removed` (ADR 0116), as after a Block Join: at the
 * end of the Block before the first removed Block, also when the Acceptance split that Block into new Blocks, or at the
 * start of the first Block when no Block is before it. A removed Block that stays, the only Block of its Chapter with
 * empty text, is the first Block and takes the caret at its start. `before` and `after` are the Blocks before and
 * after the Acceptance.
 */
export function acceptedRemovalCaret(before: readonly Block[], after: readonly Block[],
  removed: readonly string[]): BlockCaret | undefined {
  const first = before.findIndex((block) => removed.includes(block.manuscript_block_id));
  if (first < 0 || after.length === 0) return undefined;
  const earlier = new Set(before.map((block) => block.manuscript_block_id));
  const previous = before.slice(0, first).reverse().find((block) => !removed.includes(block.manuscript_block_id));
  let index = after.findIndex((block) => block.manuscript_block_id === previous?.manuscript_block_id);
  if (index < 0) return { blockId: after[0]!.manuscript_block_id, offset: 0 };
  // The new Blocks of a split follow the Block that keeps its ID.
  while (index + 1 < after.length && !earlier.has(after[index + 1]!.manuscript_block_id)) index += 1;
  return { blockId: after[index]!.manuscript_block_id, offset: after[index]!.text.length };
}

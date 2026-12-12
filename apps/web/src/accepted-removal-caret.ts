import type { EditorSelection } from "./arrival-input.ts";

type Block = { manuscript_block_id: string; text: string };

/**
 * The caret after an applied Acceptance that removed Blocks (ADR 0116): as after a Block Join, at the end of the kept
 * Block before the first removed Block, or at the start of the Chapter when no Block is before it. An Acceptance that
 * removed no Block gives none. `before` and `after` are the Blocks of the editor before and after the Acceptance.
 */
export function acceptedRemovalCaret(before: readonly Block[], after: readonly Block[]): EditorSelection | undefined {
  const kept = new Set(after.map((block) => block.manuscript_block_id));
  const first = before.findIndex((block) => !kept.has(block.manuscript_block_id));
  if (first < 0) return undefined;
  const previous = before.slice(0, first).at(-1)?.manuscript_block_id;
  const index = after.findIndex((block) => block.manuscript_block_id === previous);
  // Each Block of the document has one position before its text and one after it.
  const end = index < 0 ? 1 : after.slice(0, index + 1).reduce((size, block) => size + block.text.length + 2, 0) - 1;
  return { anchor: end, head: end };
}

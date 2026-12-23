import type { BlockProposalProjection } from "./block-proposal-decoration.ts";
import { changedBlocks, indexIn, replaced, type ChapterHistory } from "./chapter-edit-history.ts";
import type { JournalAuthorEdit } from "./local-edit-journal.ts";
import { flattenChapterBody, type ManuscriptParagraph } from "./manuscript-doc.ts";

type Blocks = readonly ManuscriptParagraph[];

/** An applied Acceptance of this page: ⌘Z shows its earlier Blocks and its cards again at the press (ADR 0153). */
export interface AcceptedChange {
  /** The cards of the accepted Operations at the click. */
  readonly cards: readonly BlockProposalProjection[];
  readonly before: Blocks;
  readonly after: Blocks;
}

/** `blocks` with the Blocks that changed from `from` to `to`, or `undefined` when `blocks` does not have them. */
function moved(blocks: Blocks, from: Blocks, to: Blocks): ManuscriptParagraph[] | undefined {
  const { anchor, before, after } = changedBlocks(from, to);
  return replaced(blocks, indexIn(blocks, anchor, before), before, after);
}

/** The text from before `change`, or `undefined` when the page does not show the text that the Acceptance gave. */
export const beforeChange = (blocks: Blocks, change: AcceptedChange) => moved(blocks, change.after, change.before);

/** The text of the page at the open of an editor part after ⌘Z during an Acceptance: the text from before it. */
export function undoneAtOpen(shown: Blocks, history: ChapterHistory | undefined) {
  const act = history === undefined || history.undoAtOpen === 0 ? undefined
    : history.acts.shownBack ?? history.edits.act();
  const change = act === undefined ? undefined : history!.accepted.get(String(act));
  const blocks = change === undefined ? undefined : beforeChange(shown, change);
  return blocks === undefined ? undefined : { act: act!, change: change!, blocks };
}

type Input = { edit: JournalAuthorEdit };
/** The text of the Chapter after the last input of `items` that changes it. */
export const inputText = (items: readonly Input[]): ManuscriptParagraph[] | undefined =>
  items.flatMap(({ edit }) => "resultingBlocks" in edit && edit.resultingBlocks !== undefined ? [edit.resultingBlocks] : [])
    .at(-1);

/**
 * The input that the author made on the text `shown`, for the text `onto`. An input names its Blocks by their
 * identity, so only its result changes. No input is in a Block that the Acceptance changed (ADR 0125). The input ends
 * at the first one that has no place in `onto`.
 */
export function placeInput<Item extends Input>(items: readonly Item[], shown: Blocks, onto: Blocks): Item[] {
  const placed: Item[] = [];
  let [from, text]: [Blocks, Blocks] = [shown, onto];
  for (const item of items) {
    const { edit } = item;
    if (!("resultingBlocks" in edit) || edit.resultingBlocks === undefined) {
      placed.push(item);
      continue;
    }
    const next = moved(text, from, edit.resultingBlocks);
    if (next === undefined) return placed;
    placed.push({ ...item, edit: { ...edit, resultingBlocks: next, resultingBody: flattenChapterBody(next),
      ...edit.kind !== "move_block" ? {}
        : { to_index: next.findIndex((block) => block.manuscript_block_id === edit.manuscript_block_id) } } });
    [from, text] = [edit.resultingBlocks, next];
  }
  return placed;
}

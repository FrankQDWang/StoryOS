import type { ReplaceAllMatchesResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { HeldBlock } from "./accepted-at-click.ts";
import { type Entry, isDecision, isReplace, isUndo, type UndoEntry, undosOf } from "./author-queue.ts";
import type { BlockProposalProjection } from "./block-proposal-decoration.ts";
import { type ManuscriptParagraph, paragraphsEqual } from "./manuscript-doc.ts";
import type { ReplaceAct } from "./tree-acts.ts";
import { heldByAcceptance, isNotInDocument, withHeld } from "./proposal-cards.ts";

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

/** A change that shows in no text and in no card of a candidate: 不换 on a replacement of the assistant. */
export const NO_CHANGE: DecidedChange = { cards: [] };

/** The change of `search` to `replacement` in each of `blocks`, apart from the ones that `keeps` names and from the matches that `stays` names. */
export function replacedText(blocks: Blocks, search: string, replacement: string, keeps: (blockId: string) => boolean,
  stays: (block: ManuscriptParagraph) => (at: number) => boolean): NonNullable<DecidedChange["text"]> {
  const [before, after]: [ManuscriptParagraph[], ManuscriptParagraph[]] = [[], []];
  for (const block of blocks) {
    const [first, ...rest] = block.text.split(search);
    const kept = stays(block);
    if (keeps(block.manuscript_block_id) || rest.every((_part, at) => kept(at))) continue;
    before.push(block);
    after.push({ ...block, text: rest.reduce((text, part, at) => `${text}${kept(at) ? search : replacement}${part}`, first!) });
  }
  return { before, after };
}

/** An applied replacement. `matches` are the ones of the list of the page that the Server changed, and `hasEach` tells that it changed no other one. */
export interface AppliedReplacement extends Pick<ReplaceAct, "pairs" | "matches"> { readonly hasEach: boolean }
/**
 * What `act` did by its answer. The Server keeps a paragraph with a suggestion that the list does not know. For a card, the Server can
 * choose by a later text than the list, so an equal count does not prove its places.
 */
export const appliedReplacement = ({ source, pairs, matches }: ReplaceAct,
  { replaced_count: count, kept_block_ids: kept }: Extract<ReplaceAllMatchesResponse["effect"], { kind: "authoritative_applied" }>): AppliedReplacement => {
  const changed = matches.filter((match) => !kept.includes(match.blockId));
  return { pairs, matches: changed, hasEach: source.kind === "search" && changed.length === Number(count) };
};

/**
 * The change of a replacement in the Chapter `chapterId` with the text `blocks` from after it. `undefined` when the text does not prove
 * it: the new words do not stand at each place of the list, or the list does not have each changed match and new words
 * stand also at another place. A short name inside the full name that a match became is at the place of this match. Empty new words
 * stand at each place, so they prove nothing about a match.
 */
export function replacedAt(blocks: Blocks, { pairs, matches, hasEach }: AppliedReplacement, chapterId: string): DecidedChange | undefined {
  const own = matches.filter((match) => match.chapterId === chapterId);
  if (hasEach ? own.some(({ pair }) => pairs[pair]!.replacement === "") : pairs.some(({ replacement }) => replacement === "")) return undefined;
  const [before, after]: [ManuscriptParagraph[], ManuscriptParagraph[]] = [[], []];
  let found = 0;
  for (const block of blocks) {
    const { text } = block;
    // Each match moves the later ones of its paragraph.
    let moved = 0;
    const places = own.filter(({ blockId }) => blockId === block.manuscript_block_id).map(({ start, pair }) => {
      const { text: old, replacement } = pairs[pair]!;
      const at = start + moved;
      moved += replacement.length - old.length;
      return { at, old, replacement };
    });
    if (!places.every(({ at, replacement }) => text.startsWith(replacement, at))) return undefined;
    for (let at = 0; !hasEach && at < text.length; at += 1) {
      const isWritten = (end: number) => places.some((place) => place.at <= at && end <= place.at + place.replacement.length);
      if (pairs.some(({ replacement }) => text.startsWith(replacement, at) && !isWritten(at + replacement.length))) return undefined;
    }
    if (places.length === 0) continue;
    found += places.length;
    after.push(block);
    before.push({ ...block, text: places.reduceRight((now, { at, old, replacement }) => now.slice(0, at) + old + now.slice(at + replacement.length), text) });
  }
  return found === own.length ? { cards: [], text: { before, after } } : undefined;
}

/**
 * The text that the page shows on the text `blocks` of the Revision `revisionId` of the Chapter `chapterId`: with each accepted
 * text and each 全部替换 that `blocks` does not have, and without each change that ⌘Z takes back, in the order of the presses.
 */
export const textWith = (blocks: Blocks, revisionId: string, entries: readonly Entry[], chapterId: string,
  decisions: ReadonlyMap<string, DecidedChange> | undefined): Blocks => entries.reduce<Blocks>((shown, entry) => {
  if (isDecision(entry)) {
    return entry.act.chapterId !== chapterId || entry.phase === "back" || undosOf(entries).some(({ of }) => of === entry.key)
      || !isNotInDocument(entry, revisionId) ? shown : withHeld(shown, heldByAcceptance(entry));
  }
  const { before, after } = isReplace(entry) && entry.act.target === chapterId ? entry.act.text : {};
  const change = before !== undefined && after !== undefined ? { cards: [], text: { before: after, after: before } }
    : isUndo(entry) ? changeOf(entry, decisions) : undefined;
  return change === undefined ? shown : beforeChange(shown, change) ?? shown;
}, blocks);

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

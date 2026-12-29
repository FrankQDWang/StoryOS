import { contiguousUtf16Replace, type ManuscriptParagraph } from "./manuscript-doc.ts";
import type { AuthorEditPrimitive }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/** The text of a tab with an earlier base: the blocks of that base, and the blocks that the tab shows. */
export interface EarlierBaseText {
  readonly base: readonly ManuscriptParagraph[];
  readonly shown: readonly ManuscriptParagraph[];
}

const kind = (block: ManuscriptParagraph) => block.block_kind ?? "paragraph";
/** The text and the kind decide a change of a Block (ADR 0107). The first line is a field of its own (ADR 0126). */
const same = (left: ManuscriptParagraph, right: ManuscriptParagraph) =>
  left.text === right.text && kind(left) === kind(right);
const copy = (block: ManuscriptParagraph): ManuscriptParagraph => ({ manuscript_block_id: block.manuscript_block_id,
  text: block.text, block_kind: kind(block), ...block.first_line === undefined ? {} : { first_line: block.first_line } });
/** `block` with the first line `firstLine`, which only a paragraph has. */
const withFirstLine = (block: ManuscriptParagraph, firstLine: ManuscriptParagraph["first_line"]) => {
  const { first_line: _first, ...rest } = copy(block);
  return kind(block) === "paragraph" && firstLine !== undefined ? { ...rest, first_line: firstLine } : rest;
};
/** A paragraph that goes in again with a new Block ID keeps the first line of the tab. */
const paragraph = (manuscriptBlockId: string, text: string, firstLine?: ManuscriptParagraph["first_line"])
  : ManuscriptParagraph => ({ manuscript_block_id: manuscriptBlockId, text, block_kind: "paragraph",
  ...firstLine === undefined ? {} : { first_line: firstLine } });
/**
 * The text of a Block with the change of the tab and the one of the current Chapter, or `undefined` when the two rewrote
 * the same words. Two additions at one place stay one after the other, the saved one first. A change that has the whole
 * other one stays alone, so no text comes two times. A removal gives way to new words at its place.
 */
function mergedText(before: string, mine: string, there: string): string | undefined {
  if (mine === before) return there;
  if (there === before) return mine;
  const [own, other] = [contiguousUtf16Replace(before, mine), contiguousUtf16Replace(before, there)];
  if (own === undefined || other === undefined) return undefined;
  const samePlace = own.from === other.from && own.to === other.to;
  if (samePlace ? own.text.includes(other.text) : other.text !== "" && mine.includes(there)) return mine;
  // An addition of the tab keeps each word of the base, so a text with all of it has each word of the tab.
  if (samePlace ? other.text.includes(own.text) : own.from === own.to && there.includes(mine)) return there;
  const [first, last] = other.to <= own.from ? [other, own] : [own, other];
  if (first.to > last.from) return other.text === "" ? mine : own.text === "" ? there : undefined;
  return before.slice(0, first.from) + first.text + before.slice(first.to, last.from) + last.text + before.slice(last.to);
}
/**
 * The Blocks of the result for a Block that the tab and the current Chapter have (ADR 0107). The kind and the first line
 * (ADR 0126) come from the tab when it changed them, else from the current Block. When the two rewrote the same words, the
 * text of the tab stays, and the other one goes after it as a paragraph with `mintId()`.
 */
const onCurrent = (mine: ManuscriptParagraph, before: ManuscriptParagraph | undefined, there: ManuscriptParagraph,
  mintId: () => string): ManuscriptParagraph[] => {
  // The base has no Block that the tab added, and the current one is then from an earlier save of the tab.
  const text = before === undefined ? mine.text : mergedText(before.text, mine.text, there.text);
  const own = before === undefined || kind(before) !== kind(mine) ? mine : there;
  const merged = withFirstLine({ ...copy(own), text: text ?? mine.text },
    mine.first_line !== before?.first_line ? mine.first_line : there.first_line);
  return text === undefined ? [merged, paragraph(mintId(), there.text, there.first_line)] : [merged];
};

/**
 * The Block IDs that the tab moved: of the blocks that the base and the tab both have, the blocks out of the longest
 * run that keeps the order of the base.
 */
export function movedBlocks(base: readonly ManuscriptParagraph[], shown: readonly ManuscriptParagraph[]): Set<string> {
  const at = new Map(base.map((block, index) => [block.manuscript_block_id, index]));
  const common = shown.filter((block) => at.has(block.manuscript_block_id));
  // The longest increasing run of base positions, by patience sorting.
  const tails: number[] = [];
  const previous: number[] = [];
  for (const [index, block] of common.entries()) {
    const position = at.get(block.manuscript_block_id)!;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (at.get(common[tails[middle]!]!.manuscript_block_id)! < position) low = middle + 1;
      else high = middle;
    }
    previous[index] = low > 0 ? tails[low - 1]! : -1;
    tails[low] = index;
  }
  const kept = new Set<string>();
  for (let index = tails.at(-1) ?? -1; index !== -1; index = previous[index]!) {
    kept.add(common[index]!.manuscript_block_id);
  }
  return new Set(common.filter((block) => !kept.has(block.manuscript_block_id)).map((block) =>
    block.manuscript_block_id));
}

/** The Blocks that an edit of the Chapter names. */
export const primitiveBlocks = (primitive: AuthorEditPrimitive): string[] => primitive.kind === "split_block"
  ? [primitive.manuscript_block_id, primitive.new_manuscript_block_id]
  : primitive.kind === "join_blocks" ? [primitive.left_manuscript_block_id, primitive.right_manuscript_block_id]
    : primitive.kind === "replace_selection" ? [] : [primitive.manuscript_block_id];

/** The text that the tab showed in place of the Server text of a Block or of adjacent Blocks (ADR 0158). */
export interface KeptRun {
  /** The first Block of the run in the text of the tab. */
  readonly manuscript_block_id: string;
  readonly text: string;
}

/** The runs of adjacent Blocks of `shown` that are new or have other text than in `base`, without a run with no text. */
export function changedRuns(base: readonly ManuscriptParagraph[], shown: readonly ManuscriptParagraph[]): KeptRun[] {
  const texts = new Map(base.map((block) => [block.manuscript_block_id, block.text]));
  const runs: KeptRun[] = [];
  let run: ManuscriptParagraph[] = [];
  for (const block of [...shown, undefined]) {
    if (block !== undefined && texts.get(block.manuscript_block_id) !== block.text) {
      run.push(block);
      continue;
    }
    if (run.some(({ text }) => text !== "")) {
      runs.push({ manuscript_block_id: run[0]!.manuscript_block_id, text: run.map((item) => item.text).join("\n") });
    }
    run = [];
  }
  return runs;
}

/**
 * The text of a tab that an open candidate stopped (ADR 0158). When the tab has the Blocks of its base (the same IDs,
 * kinds, and order), each Block of `refused` gets the base text, and each such Block with other text in the tab is a
 * run; the other changed Blocks stay, so they go again. Else no text goes again: the result is the base, and each run of
 * adjacent Blocks that are new or have other text in the tab is a run.
 */
export function keepCandidateText(text: EarlierBaseText, refused: ReadonlySet<string>)
  : { text: EarlierBaseText; runs: KeptRun[] } {
  const base = new Map(text.base.map((block) => [block.manuscript_block_id, block]));
  const sameBlocks = text.base.length === text.shown.length && text.base.every((block, index) =>
    block.manuscript_block_id === text.shown[index]!.manuscript_block_id && kind(block) === kind(text.shown[index]!));
  if (sameBlocks) {
    const kept = text.shown.filter((block) => refused.has(block.manuscript_block_id)
      && block.text !== base.get(block.manuscript_block_id)!.text);
    return { text: { base: text.base, shown: text.shown.map((block) =>
      copy(refused.has(block.manuscript_block_id) ? base.get(block.manuscript_block_id)! : block)) },
    runs: kept.map((block) => ({ manuscript_block_id: block.manuscript_block_id, text: block.text })) };
  }
  return { text: { base: text.base, shown: text.base.map(copy) }, runs: changedRuns(text.base, text.shown) };
}

/**
 * Puts the text of a tab with an earlier base on the current Chapter, block by block (ADR 0107). A block that the two
 * changed has the two changes (`onCurrent`), and a block that only one of them changed has that change. A block that the tab
 * added or moved goes after the nearest earlier block of the tab, with its Block ID. A changed block that the other tab
 * deleted goes in as a paragraph at its place with `mintId()`, when it has text. A block that the tab deleted leaves only
 * when the other tab did not change it. A Chapter has one block or more: when the two tabs each removed the blocks that the
 * other kept, the result is the blocks of the tab, and each one that the current Chapter does not have goes in as a
 * paragraph with `mintId()`. A paragraph that goes in again keeps the first line of the tab.
 */
export function blocksOnCurrent(text: EarlierBaseText, current: readonly ManuscriptParagraph[],
  mintId: () => string): ManuscriptParagraph[] {
  const base = new Map(text.base.map((block) => [block.manuscript_block_id, block]));
  const shown = new Map(text.shown.map((block) => [block.manuscript_block_id, block]));
  const now = new Map(current.map((block) => [block.manuscript_block_id, block]));
  const moved = movedBlocks(text.base, text.shown);
  const changed = (block: ManuscriptParagraph) => {
    const before = base.get(block.manuscript_block_id);
    return before === undefined || !same(before, block);
  };
  const result = current.filter((block) => {
    if (moved.has(block.manuscript_block_id)) return false;
    const before = base.get(block.manuscript_block_id);
    return shown.has(block.manuscript_block_id) || before === undefined || !same(before, block);
  }).flatMap((block) => {
    const mine = shown.get(block.manuscript_block_id);
    return mine === undefined ? [copy(block)] : onCurrent(mine, base.get(block.manuscript_block_id), block, mintId);
  });
  // The Block ID in the result of each block of the tab that the result has.
  const placed = new Map(result.map((block) => [block.manuscript_block_id, block.manuscript_block_id]));
  for (const [index, block] of text.shown.entries()) {
    if (placed.has(block.manuscript_block_id)) continue;
    const there = now.get(block.manuscript_block_id);
    let entries: ManuscriptParagraph[];
    if (there !== undefined) entries = onCurrent(block, base.get(block.manuscript_block_id), there, mintId);
    else if (!base.has(block.manuscript_block_id)) entries = [copy(block)];
    else if (changed(block) && block.text !== "") {
      entries = [paragraph(mintId(), block.text, kind(block) === "paragraph" ? block.first_line : undefined)];
    } else continue;
    const earlier = text.shown.slice(0, index).reverse().find((item) => placed.has(item.manuscript_block_id));
    const at = earlier === undefined ? 0
      : result.findIndex((item) => item.manuscript_block_id === placed.get(earlier.manuscript_block_id)) + 1;
    placed.set(block.manuscript_block_id, entries[0]!.manuscript_block_id);
    result.splice(at, 0, ...entries);
  }
  return result.length > 0 ? result : text.shown.map((block) => now.has(block.manuscript_block_id) ? copy(block)
    : paragraph(mintId(), block.text, kind(block) === "paragraph" ? block.first_line : undefined));
}

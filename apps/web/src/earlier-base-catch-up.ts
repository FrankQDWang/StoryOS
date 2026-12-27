import { captureManuscriptChange, paragraphsEqual } from "./manuscript-doc.ts";
import type { CapturedManuscriptEdit, ManuscriptParagraph } from "./manuscript-doc.ts";
import type { JournalSnapshot, JournalSubmissionGroup } from "./editor-types.ts";
import { closedByRemoval, retainedRecoverySequences } from "./local-recovery-record.ts";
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
/**
 * The Block of the result for a Block that the tab and the current Chapter have (ADR 0126). The text and the kind come
 * from the tab when it changed them, else from the current Block. The first line comes from the tab when it changed or
 * cleared it, else from the current Block.
 */
const onCurrent = (mine: ManuscriptParagraph, before: ManuscriptParagraph | undefined, there: ManuscriptParagraph) =>
  withFirstLine(before === undefined || !same(before, mine) ? mine : there,
    mine.first_line !== before?.first_line ? mine.first_line : there.first_line);
/** A retype gives a Block with no first line (ADR 0126). */
const withoutFirstLine = ({ first_line: _first, ...block }: ManuscriptParagraph): ManuscriptParagraph => block;
/** A paragraph that goes in again with a new Block ID keeps the first line of the tab. */
const paragraph = (manuscriptBlockId: string, text: string, firstLine?: ManuscriptParagraph["first_line"])
  : ManuscriptParagraph => ({ manuscript_block_id: manuscriptBlockId, text, block_kind: "paragraph",
  ...firstLine === undefined ? {} : { first_line: firstLine } });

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

/** True for a Chapter edit group that an open candidate stopped. */
function candidateConflict(group: JournalSubmissionGroup): boolean {
  const { settlement } = group;
  return group.frozen_request_body.proposal_target == null && settlement.kind === "zero_authority_receipt_settled"
    && settlement.effect.kind === "conflicted" && settlement.effect.reason === "proposal_head_present";
}

/**
 * The groups of the Chapter `chapterId` that the Server did not apply, with open work. A group whose records the author
 * retained for manual re-entry, or that the removal of its Chapter closed, has no open work.
 */
function stoppedGroups(snapshot: Pick<JournalSnapshot, "groups" | "localRecovery" | "removedChapters">,
  chapterId: string, stopped: (group: JournalSubmissionGroup) => boolean): JournalSubmissionGroup[] {
  const retained = retainedRecoverySequences(snapshot);
  return snapshot.groups.filter((group) => stopped(group) && group.frozen_request_body.chapter_id === chapterId
    && !group.ordered_coverage.every(({ local_intent_sequence: sequence }) => retained.has(sequence)
      || closedByRemoval(snapshot, chapterId, sequence)));
}

/** The groups with open work of the Chapter `chapterId` that an open candidate stopped. */
export const candidateConflicts = (snapshot: Parameters<typeof stoppedGroups>[0], chapterId: string) =>
  stoppedGroups(snapshot, chapterId, candidateConflict);

/** True for a group that the Server answered with a conflict or a refusal, or that has no Admission. */
export const notApplied = ({ settlement }: JournalSubmissionGroup): boolean =>
  settlement.kind === "outcome_query_rejected_no_admission" || settlement.kind === "zero_authority_receipt_settled"
    && (settlement.effect.kind === "conflicted" || settlement.effect.kind === "refused");

/**
 * True when the Server did not apply a save of the Chapter `chapterId`, and its text is open. The Session cannot save that
 * text, so the tab opens a new Session, which saves it again or puts it into local recovery (ADR 0158).
 */
export const hasStoppedSave = (snapshot: Parameters<typeof stoppedGroups>[0], chapterId: string): boolean =>
  stoppedGroups(snapshot, chapterId, notApplied).length > 0;

/** The Blocks that an edit of the Chapter names. */
export const primitiveBlocks = (primitive: AuthorEditPrimitive): string[] => primitive.kind === "split_block"
  ? [primitive.manuscript_block_id, primitive.new_manuscript_block_id]
  : primitive.kind === "join_blocks" ? [primitive.left_manuscript_block_id, primitive.right_manuscript_block_id]
    : primitive.kind === "replace_selection" ? [] : [primitive.manuscript_block_id];

/** The Blocks that the edits of `groups` name, or `undefined` when the Journal collected the payload of one of them. */
export function namedBlockIds(groups: readonly JournalSubmissionGroup[]): Set<string> | undefined {
  if (groups.some((group) => group.payload_collection !== undefined)) return undefined;
  return new Set(groups.flatMap((group) => group.frozen_request_body.author_edit_units.flatMap((unit) =>
    unit.normalized_primitives.flatMap(primitiveBlocks))));
}

/** The text that the tab showed in place of the Server text of a Block or of adjacent Blocks (ADR 0135). */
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
 * The text of a tab that an open candidate stopped (ADR 0135). When the tab has the Blocks of its base (the same IDs,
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
 * Puts the text of a tab with an earlier base on the current Chapter, block by block (ADR 0107). A block that
 * the tab changed replaces the current block, so the later edit of a block wins. A block that only the other tab
 * changed keeps its current text. A block that the tab added or moved goes after the nearest earlier block of the tab,
 * with its Block ID. A changed block that the other tab deleted goes in as a paragraph at its place with `mintId()`,
 * when it has text. A block that the tab deleted leaves only when the other tab did not change it. A Chapter has one
 * block or more: when the two tabs each removed the blocks that the other kept, the result is the blocks of the tab, and
 * each one that the current Chapter does not have goes in as a paragraph with `mintId()`. The first line of a Block
 * follows `onCurrent`, and a paragraph that goes in again keeps the first line of the tab.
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
  }).map((block) => {
    const mine = shown.get(block.manuscript_block_id);
    return mine === undefined ? copy(block) : onCurrent(mine, base.get(block.manuscript_block_id), block);
  });
  // The Block ID in the result of each block of the tab that the result has.
  const placed = new Map(result.map((block) => [block.manuscript_block_id, block.manuscript_block_id]));
  for (const [index, block] of text.shown.entries()) {
    if (placed.has(block.manuscript_block_id)) continue;
    const there = now.get(block.manuscript_block_id);
    let entry: ManuscriptParagraph;
    if (there !== undefined) entry = onCurrent(block, base.get(block.manuscript_block_id), there);
    else if (!base.has(block.manuscript_block_id)) entry = copy(block);
    else if (changed(block) && block.text !== "") {
      entry = paragraph(mintId(), block.text, kind(block) === "paragraph" ? block.first_line : undefined);
    } else continue;
    const earlier = text.shown.slice(0, index).reverse().find((item) => placed.has(item.manuscript_block_id));
    const at = earlier === undefined ? 0
      : result.findIndex((item) => item.manuscript_block_id === placed.get(earlier.manuscript_block_id)) + 1;
    placed.set(block.manuscript_block_id, entry.manuscript_block_id);
    result.splice(at, 0, entry);
  }
  return result.length > 0 ? result : text.shown.map((block) => now.has(block.manuscript_block_id) ? copy(block)
    : paragraph(mintId(), block.text, kind(block) === "paragraph" ? block.first_line : undefined));
}

/**
 * Gives the edits from the current blocks to `result` in the form that the editor captures. The Journal records them
 * as one replacement of the author, so they go in one Author Edit with one Revision and one Author Undo. A changed block
 * with the blocks after it that the result adds or removes is one replacement, as a paste is, and so is a run of new
 * blocks. The result is `undefined` when a change has no Author Edit form. `catchUpLimit` measures the steps.
 */
export function stepsOnCurrent(current: readonly ManuscriptParagraph[], result: readonly ManuscriptParagraph[])
  : CapturedManuscriptEdit[] | undefined {
  const steps: CapturedManuscriptEdit[] = [];
  let now = current.map(copy);
  const step = (next: ManuscriptParagraph[]) => {
    const edit = captureManuscriptChange(now, next);
    if (edit === undefined) return false;
    steps.push(edit);
    now = next;
    return true;
  };
  const indexOf = (manuscriptBlockId: string) => now.findIndex((item) =>
    item.manuscript_block_id === manuscriptBlockId);
  const kept = new Set(result.map((block) => block.manuscript_block_id));
  // A changed block, the blocks after it that leave, and the blocks after it that come in.
  for (const [index, block] of result.entries()) {
    const at = indexOf(block.manuscript_block_id);
    if (at === -1 || now[at]!.text === block.text) continue;
    let removed = 0;
    while (at + 1 + removed < now.length && !kept.has(now[at + 1 + removed]!.manuscript_block_id)) removed += 1;
    let added = 0;
    while (index + 1 + added < result.length && indexOf(result[index + 1 + added]!.manuscript_block_id) === -1) added += 1;
    if (removed + added === 0) continue;
    // A replacement with no form leaves its changes to the steps below.
    step([...now.slice(0, at), { ...now[at]!, text: block.text },
      ...result.slice(index + 1, index + 1 + added).map((item) => paragraph(item.manuscript_block_id, item.text)),
      ...now.slice(at + 1 + removed)]);
  }
  // The blocks before `index` are the blocks of the result. The blocks that leave stay after them.
  for (const [index, block] of result.entries()) {
    let at = indexOf(block.manuscript_block_id);
    const inserted = at === -1;
    if (inserted) {
      // As the editor does: a split at the end of the earlier block gives an empty paragraph. At the start, the split
      // is at the end of the first block, and the new block then moves to the start.
      const after = Math.max(index - 1, 0);
      if (now.length === 0 || !step([...now.slice(0, after + 1), paragraph(block.manuscript_block_id, ""),
        ...now.slice(after + 1)])) return undefined;
      at = after + 1;
    }
    if (at !== index) {
      const next = [...now];
      next.splice(index, 0, ...next.splice(at, 1));
      if (!step(next)) return undefined;
    }
    // The new blocks after an inserted block go in with their text as one replacement, as a paste does.
    let added = 0;
    while (inserted && index + 1 + added < result.length
      && indexOf(result[index + 1 + added]!.manuscript_block_id) === -1) added += 1;
    if (added > 0 && block.text !== "") {
      step([...now.slice(0, index), { ...now[index]!, text: block.text },
        ...result.slice(index + 1, index + 1 + added).map((item) => paragraph(item.manuscript_block_id, item.text)),
        ...now.slice(index + 1)]);
    }
    if (now[index]!.text !== block.text
      && !step(now.map((item, position) => position === index ? { ...item, text: block.text } : item))) {
      return undefined;
    }
    if (kind(now[index]!) !== kind(block)
      && !step(now.map((item, position) => position === index
        ? { ...withoutFirstLine(item), block_kind: kind(block) } : item))) {
      return undefined;
    }
    const firstLine = block.first_line;
    if (now[index]!.first_line !== firstLine
      && !step(now.map((item, position) => position === index ? withFirstLine(item, firstLine) : item))) {
      return undefined;
    }
  }
  // Each block that leaves is after the blocks of the result: its text goes, and it joins the block before it.
  while (now.length > result.length) {
    const at = now.length - 1;
    if (now[at]!.text !== "" && !step(now.map((item, position) => position === at ? { ...item, text: "" } : item))) {
      return undefined;
    }
    if (!step(now.slice(0, at))) return undefined;
  }
  return paragraphsEqual(now, result) ? steps : undefined;
}

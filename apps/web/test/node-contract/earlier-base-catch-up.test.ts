import assert from "node:assert/strict";
import { test } from "vitest";

import { blocksOnCurrent, candidateConflicts, changedRuns, keepCandidateText, namedBlockIds, stepsOnCurrent }
  from "../../src/earlier-base-catch-up.ts";
import { AUTHOR_EDIT_MAX_WIRE_BODY_BYTES, CHAPTER_STORED_MAX_BYTES, authorEditUnitOf, catchUpLimit, chapterBound }
  from "../../src/author-edit-limit.ts";
import type { JournalSubmissionGroup } from "../../src/editor-types.ts";
import type { LocalRecoveryMaterial } from "../../src/local-recovery-record.ts";
import type { ManuscriptParagraph } from "../../src/manuscript-doc.ts";

const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [A, B, C, ADDED, MINTED, EMPTY] = [id("e01"), id("e02"), id("e03"), id("e04"), id("e05"), id("e06")];
/** A Block ID of a list of many blocks. */
const many = (index: number) => `018f0000-0000-7001-8000-0000000e${index.toString(16).padStart(4, "0")}`;
const block = (blockId: string, text: string, kind: "paragraph" | "heading" = "paragraph"): ManuscriptParagraph =>
  ({ manuscript_block_id: blockId, text, block_kind: kind });
const mint = () => MINTED;

/** The blocks after the last step of `stepsOnCurrent`, and the kind of each step. */
function applySteps(current: ManuscriptParagraph[], result: ManuscriptParagraph[]) {
  const steps = stepsOnCurrent(current, result);
  assert.ok(steps !== undefined);
  return { kinds: steps.map((edit) => edit.kind), blocks: steps.at(-1)?.resultingBlocks };
}

test("a block that only the other tab changed keeps its text, and a block of the tab replaces its current text", () => {
  const base = [block(A, "雨夜。"), block(B, "渡口。")];
  const result = blocksOnCurrent({ base, shown: [block(A, "雨夜。"), block(B, "渡口无人。")] },
    [block(A, "雨夜，风起。"), block(B, "渡口。")], mint);

  assert.deepEqual(result, [block(A, "雨夜，风起。"), block(B, "渡口无人。")]);
  assert.deepEqual(applySteps([block(A, "雨夜，风起。"), block(B, "渡口。")], result),
    { kinds: ["replace_block_selection"], blocks: result });
});

test("the later edit of the same block wins", () => {
  assert.deepEqual(blocksOnCurrent({ base: [block(A, "雨夜。")], shown: [block(A, "雨夜，船来了。")] },
    [block(A, "雨夜，灯灭了。")], mint), [block(A, "雨夜，船来了。")]);
});

test("a changed block that the current Chapter does not have stays as a paragraph at its place", () => {
  const current = [block(A, "雨夜。"), block(C, "天亮了。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。", "heading"), block(C, "天亮了。")],
    shown: [block(A, "雨夜。"), block(B, "渡口无人。", "heading"), block(C, "天亮了。")] }, current, mint);

  assert.deepEqual(result, [block(A, "雨夜。"), block(MINTED, "渡口无人。"), block(C, "天亮了。")]);
  assert.deepEqual(applySteps(current, result),
    { kinds: ["split_block", "replace_block_selection"], blocks: result });
});

test("a block that the tab added keeps its Block ID, its kind, and its place, also when it is empty", () => {
  const current = [block(A, "雨夜，风起。"), block(B, "渡口。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜。"), block(ADDED, "船来了。", "heading"), block(EMPTY, ""), block(B, "渡口。")] },
  current, mint);

  assert.deepEqual(result,
    [block(A, "雨夜，风起。"), block(ADDED, "船来了。", "heading"), block(EMPTY, ""), block(B, "渡口。")]);
  assert.deepEqual(applySteps(current, result).blocks, result);
});

test("a block that the tab emptied and the other tab deleted does not go in", () => {
  assert.deepEqual(blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜。"), block(B, "")] }, [block(A, "雨夜，风起。")], mint), [block(A, "雨夜，风起。")]);
});

test("a block that the tab deleted leaves only when the other tab did not change it", () => {
  const text = { base: [block(A, "雨夜。"), block(B, "渡口。")], shown: [block(A, "雨夜。")] };
  const unchanged = [block(A, "雨夜，风起。"), block(B, "渡口。")];

  assert.deepEqual(blocksOnCurrent(text, unchanged, mint), [block(A, "雨夜，风起。")]);
  assert.deepEqual(applySteps(unchanged, [block(A, "雨夜，风起。")]), {
    kinds: ["replace_block_selection", "join_blocks"],
    blocks: [block(A, "雨夜，风起。")] });
  assert.deepEqual(blocksOnCurrent(text, [block(A, "雨夜。"), block(B, "渡口无人。")], mint),
    [block(A, "雨夜。"), block(B, "渡口无人。")]);
});

test("a block that the tab moved keeps its move and the text of the other tab", () => {
  const current = [block(A, "雨夜。"), block(B, "渡口，风起。"), block(C, "天亮了。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。"), block(C, "天亮了。")],
    shown: [block(B, "渡口。"), block(A, "雨夜。"), block(C, "天亮了。")] }, current, mint);

  assert.deepEqual(result, [block(B, "渡口，风起。"), block(A, "雨夜。"), block(C, "天亮了。")]);
  assert.deepEqual(applySteps(current, result), { kinds: ["move_block"], blocks: result });
});

test("a missing block at the start goes in before the first block, and each block keeps its Block ID", () => {
  const current = [block(B, "渡口。", "heading")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。", "heading")],
    shown: [block(A, "雨夜，船来了。"), block(B, "渡口。", "heading")] }, current, mint);

  assert.deepEqual(result, [block(MINTED, "雨夜，船来了。"), block(B, "渡口。", "heading")]);
  assert.deepEqual(applySteps(current, result),
    { kinds: ["split_block", "move_block", "replace_block_selection"], blocks: result });
});

test("a join of the tab applies when the other tab moved the joined block to the start", () => {
  const current = [block(B, "渡口。"), block(A, "雨夜。"), block(C, "天亮了。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。"), block(C, "天亮了。")],
    shown: [block(A, "雨夜。渡口。"), block(C, "天亮了。")] }, current, mint);

  assert.deepEqual(result, [block(A, "雨夜。渡口。"), block(C, "天亮了。")]);
  assert.deepEqual(applySteps(current, result), { kinds: ["move_block", "replace_block_selection", "move_block",
    "replace_block_selection", "join_blocks"], blocks: result });
});

test("a block that the other tab deleted replaces the only current block when the tab joined into it", () => {
  const current = [block(A, "雨夜。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(B, "渡口。雨夜。")] }, current, mint);

  assert.deepEqual(result, [block(MINTED, "渡口。雨夜。")]);
  assert.deepEqual(applySteps(current, result), { kinds: ["split_block", "move_block", "replace_block_selection",
    "replace_block_selection", "join_blocks"], blocks: result });
});

// The tab joined the empty block into the first block, and the other tab joined the first block into the empty block.
test("the result keeps the text of the tab when the two tabs joined the blocks in each direction", () => {
  const current = [block(B, "")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "")], shown: [block(A, "雨夜。")] }, current,
    mint);

  assert.deepEqual(result, [block(MINTED, "雨夜。")]);
  assert.deepEqual(applySteps(current, result).blocks, result);
});

test("a paste of many paragraphs is one replacement", () => {
  const pasted = Array.from({ length: 121 }, (_, index) => block(many(index), `第${index}段。`));
  const current = [block(A, "雨夜。"), block(B, "渡口，风起。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜。船来了。"), ...pasted, block(B, "渡口。")] }, current, mint);

  assert.deepEqual(result, [block(A, "雨夜。船来了。"), ...pasted, block(B, "渡口，风起。")]);
  assert.deepEqual(applySteps(current, result), { kinds: ["contiguous_replacement"], blocks: result });
});

test("a paste of many paragraphs is one replacement also when the other tab deleted the block of the paste", () => {
  const pasted = Array.from({ length: 121 }, (_, index) => block(many(index), `第${index}段。`));
  const current = [block(B, "渡口。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜。船来了。"), ...pasted, block(B, "渡口。")] }, current, mint);

  assert.deepEqual(result, [block(MINTED, "雨夜。船来了。"), ...pasted, block(B, "渡口。")]);
  assert.deepEqual(applySteps(current, result),
    { kinds: ["split_block", "move_block", "contiguous_replacement"], blocks: result });
});

/** The steps of a catch-up that its one measure takes (ADR 0136), or `undefined`. */
function measured(current: ManuscriptParagraph[], result: ManuscriptParagraph[]) {
  const steps = stepsOnCurrent(current, result);
  return steps === undefined || catchUpLimit(0, current, steps) !== undefined ? undefined : steps;
}

test("edits that are more than one Author Edit can have give no steps", () => {
  const current = Array.from({ length: 241 }, (_, index) => block(many(index), "雨夜。"));

  assert.equal(measured(current, current.map((item) => ({ ...item, text: "雨夜，风起。" })))?.length, undefined);
});

// ADR 0136: the Server counts the primitives of all steps of one Author Edit.
test("steps whose primitives are more than one Author Edit can have in all give no steps", () => {
  const current = [block(A, "雨夜。"), block(B, "渡口。")];
  const after = (first: number) => Array.from({ length: 1100 }, (_, index) => block(many(first + index), "风起。"));
  const result = [block(A, "雨夜，"), ...after(0), block(B, "渡口，"), ...after(1100)];
  const one = measured(current, [block(A, "雨夜，"), ...after(0), block(B, "渡口。")]);

  assert.deepEqual({ one: one?.map((edit) => edit.kind === "contiguous_replacement" ? edit.primitives.length : 1),
    both: measured(current, result) }, { one: [1101], both: undefined });
});

// #2389: the steps go as one request, so steps that each fit one Author Edit can be above its size limit together. A
// result that the store cannot hold gives no steps too.
test("steps whose request or whose Chapter is above the size limit give no steps", () => {
  const small = [block(A, "雨夜。"), block(B, "渡口。")];
  const quotes = "\"".repeat(400_000);
  // The request of 200,000 letters fits, and the Chapter with 900,000 more letters does not.
  const large = [block(A, "a".repeat(900_000)), block(B, "渡口。")];
  const rows: [ManuscriptParagraph[], ManuscriptParagraph[]][] = [[small, [block(A, quotes), block(B, "渡口。")]],
    [small, [block(A, quotes), block(B, quotes)]], [large, [large[0]!, block(B, "a".repeat(100_000))]],
    [large, [large[0]!, block(B, "a".repeat(200_000))]]];
  assert.deepEqual(rows.map(([current, result]) => measured(current, result)?.length), [1, undefined, 1, undefined]);
});

// #2389: 1,999 new paragraphs of 130 characters. The store holds the Chapter, but the splits make the request larger
// than the limit of one Author Edit.
test("steps whose Chapter the store holds and whose request is above the size limit give no steps", () => {
  const current = [block(A, "雨夜。")];
  const result = [current[0]!, ...Array.from({ length: 1999 }, (_, index) => block(many(index), "字".repeat(130)))];
  const steps = stepsOnCurrent(current, result)!;
  assert.deepEqual({ stored: chapterBound(result) <= CHAPTER_STORED_MAX_BYTES,
    request: new TextEncoder().encode(JSON.stringify(steps.map(authorEditUnitOf))).byteLength
      > AUTHOR_EDIT_MAX_WIRE_BODY_BYTES, limit: catchUpLimit(0, current, steps) },
  { stored: true, request: true, limit: "edit" });
});

// #2389: the steps change one Block after the other, so the Chapter between two steps can be larger than the Chapter
// before and after them.
test("a step whose Chapter is above the size limit gives no steps, also when the result is below it", () => {
  const current = [block(A, "a".repeat(100_000)), block(B, "b".repeat(900_000))];
  const result = [block(A, "c".repeat(900_000)), block(B, "d".repeat(100_000))];
  const steps = stepsOnCurrent(current, result)!;
  assert.deepEqual({ kinds: steps.map((step) => step.kind), result: chapterBound(result) <= CHAPTER_STORED_MAX_BYTES,
    between: chapterBound(steps[0]!.resultingBlocks) > CHAPTER_STORED_MAX_BYTES, limit: catchUpLimit(0, current,
    steps) }, { kinds: ["replace_block_selection", "replace_block_selection"], result: true, between: true,
    limit: "chapter" });
});

// ADR 0135: the text that goes again when an open candidate stopped a group.
type Primitive = JournalSubmissionGroup["frozen_request_body"]["author_edit_units"][number]["normalized_primitives"][number];
const letterIn = (blockId: string): Primitive =>
  ({ kind: "replace_block_selection", manuscript_block_id: blockId, from: 0, to: 0, text: "无" });
const unit = (primitive: Primitive) => ({ normalized_primitives: [primitive], selection_snapshot: {
  coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 0, to: 0 } });
const REVISION = id("e10");
const CHAPTER = id("e20");
const group = (sequence: number, primitives: Primitive[], reason: string, body: object = {}, extra: object = {}) => ({
  journal_submission_group_id: `group-${sequence}`, covered_sequence_range: { first: sequence, last: sequence },
  ordered_coverage: [{ local_intent_sequence: sequence }], frozen_request_body: { chapter_id: CHAPTER,
    proposal_target: null, author_edit_units: primitives.map(unit), ...body },
  settlement: { kind: "zero_authority_receipt_settled", effect: { kind: "conflicted", reason,
    current_authoritative_revision_id: REVISION } }, ...extra }) as JournalSubmissionGroup;

/** The text after the catch-up of a tab that shows `shown` when the Server refused an edit of `refused`. */
function recovered(base: ManuscriptParagraph[], shown: ManuscriptParagraph[], refused: string[]) {
  const { text, runs } = keepCandidateText({ base, shown }, new Set(refused));
  return { runs: runs.map((run) => [run.manuscript_block_id, run.text]),
    server: applySteps(base, blocksOnCurrent(text, base, mint)).blocks ?? base };
}

test("a letter in the paragraph with the candidate keeps its Server text and its row, and a later letter in another "
  + "paragraph goes again", () => {
  assert.deepEqual(recovered([block(A, "雨夜。"), block(B, "渡口。")], [block(A, "雨夜无。"), block(B, "渡口无。")], [A]),
    { runs: [[A, "雨夜无。"]], server: [block(A, "雨夜。"), block(B, "渡口无。")] });
});

test("a new, removed, moved, or retyped Block sends nothing again, and each run of adjacent changed Blocks has its "
  + "row", () => {
  const base = [block(A, "雨夜。"), block(B, "渡口。"), block(C, "天亮了。")];
  const rows = (shown: ManuscriptParagraph[]) => recovered(base, shown, [A]);
  assert.deepEqual({
    // Enter in the paragraph with the candidate, and a later letter in the new paragraph.
    enter: rows([block(A, "雨夜"), block(ADDED, "无。"), block(B, "渡口。"), block(C, "天亮了。")]),
    // A join of the paragraph with the candidate and the next paragraph, and a later letter after it.
    join: rows([block(A, "雨夜无。渡口。"), block(C, "天亮了无。")]),
    // Enter in the next paragraph, and then a join with the paragraph with the candidate.
    enterThenJoin: rows([block(A, "雨夜无。渡"), block(ADDED, "口。"), block(C, "天亮了。")]),
    // A join of the two other paragraphs, and then a join with the paragraph with the candidate.
    twoJoins: rows([block(A, "雨夜无。渡口。天亮了。")]),
    // Enter in the next paragraph.
    split: rows([block(A, "雨夜无。"), block(B, "渡"), block(ADDED, "口。"), block(C, "天亮了。")]),
    move: rows([block(B, "渡口。"), block(A, "雨夜。"), block(C, "天亮了无。")]),
    retype: rows([block(A, "雨夜。", "heading"), block(B, "渡口。"), block(C, "天亮了。")]),
  }, {
    enter: { runs: [[A, "雨夜\n无。"]], server: base },
    join: { runs: [[A, "雨夜无。渡口。\n天亮了无。"]], server: base },
    enterThenJoin: { runs: [[A, "雨夜无。渡\n口。"]], server: base },
    twoJoins: { runs: [[A, "雨夜无。渡口。天亮了。"]], server: base },
    split: { runs: [[A, "雨夜无。\n渡\n口。"]], server: base },
    move: { runs: [[C, "天亮了无。"]], server: base },
    retype: { runs: [], server: base },
  });
});

test("a join of an empty paragraph with the candidate before 240 paragraphs sends nothing again", () => {
  const base = [block(EMPTY, ""), ...Array.from({ length: 240 }, (_, index) => block(many(index), `${index}。`))];
  const { text, runs } = keepCandidateText({ base, shown: [block(EMPTY, "0。"), ...base.slice(2)] }, new Set([EMPTY]));
  assert.deepEqual({ runs, steps: stepsOnCurrent(base, blocksOnCurrent(text, base, mint)) },
    { runs: [{ manuscript_block_id: EMPTY, text: "0。" }], steps: [] });
});

test("only an open Chapter edit group of the Chapter that an open candidate stopped starts the recovery, and a "
  + "collected one names no Block", () => {
  const refused = group(1, [letterIn(A)], "proposal_head_present");
  const groups = [refused, group(2, [letterIn(B)], "ownership_changed"), group(3, [letterIn(B)], "target_mismatch"),
    group(4, [letterIn(B)], "proposal_head_present", { proposal_target: { proposal_id: id("e11") } }),
    group(5, [letterIn(B)], "proposal_head_present", { chapter_id: id("e21") }),
    group(6, [letterIn(B)], "proposal_head_present"), group(7, [letterIn(C)], "proposal_head_present")];
  // The author retained the group 6 for manual re-entry, and the removal of the Chapter closes each group.
  const snapshot = { groups, localRecovery: [{ group: groups[5]!, records: [{ local_intent_sequence: 6 }] } as LocalRecoveryMaterial] };
  const open = (removed: Record<string, number>) => candidateConflicts({ ...snapshot, removedChapters: removed }, CHAPTER)
    .map((item) => item.journal_submission_group_id);
  assert.deepEqual({ open: open({}), removed: open({ [CHAPTER]: 7 }), named: namedBlockIds([refused, groups[6]!]),
    collected: namedBlockIds([{ ...refused, payload_collection: { kind: "collected", collection_fence_id: id("e12") } }]),
  }, { open: ["group-1", "group-7"], removed: [], named: new Set([A, C]), collected: undefined });
});

test("a run has the adjacent paragraphs with other text, and a run with no text is no run", () => {
  const base = [block(A, "雨夜。"), block(B, "渡口。"), block(C, "灯。")];
  const runs = (...shown: ManuscriptParagraph[]) => changedRuns(base, shown).map(({ text }) => text);
  assert.deepEqual(runs(block(A, "雨夜，风起。"), block(B, "渡口无人。"), block(C, "灯。")), ["雨夜，风起。\n渡口无人。"]);
  assert.deepEqual(runs(block(A, "雨。"), block(B, "渡口。"), block(C, "灯灭了。")), ["雨。", "灯灭了。"]);
  assert.deepEqual(runs(...base, block(ADDED, "")), []);
  assert.deepEqual(runs(block(A, "雨夜。"), block(B, ""), block(C, "灯。")), []);
  assert.deepEqual(runs(block(A, "雨夜。"), block(C, "灯。")), []);
});

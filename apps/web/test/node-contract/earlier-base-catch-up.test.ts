import assert from "node:assert/strict";
import { test } from "vitest";

import { blocksOnCurrent, ownershipConflict, stepsOnCurrent, withheldBlockIds, withholdBlocks }
  from "../../src/earlier-base-catch-up.ts";
import type { JournalIntentRecord, JournalSubmissionGroup } from "../../src/editor-types.ts";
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

test("edits that are more than one Author Edit can have give no steps", () => {
  const current = Array.from({ length: 241 }, (_, index) => block(many(index), "雨夜。"));

  assert.equal(stepsOnCurrent(current, current.map((item) => ({ ...item, text: "雨夜，风起。" })))?.length, undefined);
});

// ADR 0135: the Blocks that an open candidate stopped keep the Server text, and the tab text of each run goes to
// local recovery.
type Primitive = JournalSubmissionGroup["frozen_request_body"]["author_edit_units"][number]["normalized_primitives"][number];
const letterIn = (blockId: string): Primitive =>
  ({ kind: "replace_block_selection", manuscript_block_id: blockId, from: 0, to: 0, text: "无" });
const unit = (primitive: Primitive) => ({ normalized_primitives: [primitive], selection_snapshot: {
  coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 0, to: 0 } });
const group = (sequences: number[], primitives: Primitive[], effect: unknown, extra: object = {}) => ({
  journal_submission_group_id: `group-${sequences[0]}`, covered_sequence_range: { first: sequences[0]!,
    last: sequences.at(-1)! }, ordered_coverage: sequences.map((sequence) => ({ local_intent_sequence: sequence })),
  frozen_request_body: { proposal_target: null, author_edit_units: primitives.map(unit) },
  settlement: { kind: "zero_authority_receipt_settled", effect }, ...extra }) as JournalSubmissionGroup;
const record = (sequence: number, primitive?: Primitive) => ({ local_intent_sequence: sequence,
  ...(primitive === undefined ? {} : { author_edit_unit: unit(primitive) }) }) as JournalIntentRecord;
const conflict = (reason: string) => ({ kind: "conflicted", reason, current_authoritative_revision_id: REVISION });
const REVISION = id("e10");

test("a letter in the paragraph with the candidate keeps its Server text, and a later letter in another paragraph "
  + "goes on the current Chapter", () => {
  const refused = group([1], [letterIn(A)], conflict("proposal_head_present"));
  const withheld = withheldBlockIds([refused], [record(1, letterIn(A)), record(2, letterIn(B))]);
  assert.deepEqual(withheld, new Set([A]));
  const base = [block(A, "雨夜。"), block(B, "渡口。")];
  const { text, runs } = withholdBlocks({ base, shown: [block(A, "雨夜无。"), block(B, "渡口无。")] }, withheld!);
  assert.deepEqual({ shown: text.shown, runs }, { shown: [block(A, "雨夜。"), block(B, "渡口无。")],
    runs: [{ manuscript_block_id: A, text: "雨夜无。" }] });
  const current = [block(A, "雨夜。"), block(B, "渡口。")];
  assert.deepEqual(applySteps(current, blocksOnCurrent(text, current, mint)).blocks,
    [block(A, "雨夜。"), block(B, "渡口无。")]);
});

test("Enter in the paragraph with the candidate and a later letter in the new paragraph go to one run, with the "
  + "Server text of the paragraph", () => {
  const split: Primitive = { kind: "split_block", manuscript_block_id: A, offset: 2, new_manuscript_block_id: ADDED };
  const withheld = withheldBlockIds([group([1], [split], conflict("proposal_head_present"))],
    [record(1, split), record(2, letterIn(ADDED)), record(3, letterIn(B))]);
  assert.deepEqual(withheld, new Set([A, ADDED]));
  const { text, runs } = withholdBlocks({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜"), block(ADDED, "无。"), block(B, "渡口无。")] }, withheld!);
  assert.deepEqual({ shown: text.shown, runs }, { shown: [block(A, "雨夜。"), block(B, "渡口无。")],
    runs: [{ manuscript_block_id: A, text: "雨夜\n无。" }] });
});

test("a join of the paragraph with the candidate and the next paragraph keeps the Server text of both", () => {
  const join: Primitive = { kind: "join_blocks", left_manuscript_block_id: A, right_manuscript_block_id: B };
  const refused = group([1], [letterIn(A)], conflict("proposal_head_present"));
  const withheld = withheldBlockIds([refused], [record(1, letterIn(A)), record(2, join), record(3, letterIn(C))]);
  assert.deepEqual(withheld, new Set([A, B]));
  const base = [block(A, "雨夜。"), block(B, "渡口。"), block(C, "天亮了。")];
  const { text, runs } = withholdBlocks({ base, shown: [block(A, "雨夜无。渡口。"), block(C, "天亮了无。")] }, withheld!);
  assert.deepEqual({ shown: text.shown, runs }, { shown: [block(A, "雨夜。"), block(B, "渡口。"),
    block(C, "天亮了无。")], runs: [{ manuscript_block_id: A, text: "雨夜无。渡口。" }] });
});

test("a refused group of a Block with no change and a candidate group give no run, and a change of ownership keeps "
  + "the Server text of its Blocks", () => {
  const move: Primitive = { kind: "move_block", manuscript_block_id: A, to_index: 1 };
  assert.deepEqual(withholdBlocks({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(B, "渡口。"), block(A, "雨夜。")] }, withheldBlockIds([group([1], [move],
    conflict("proposal_head_present"))], [record(1, move)])!), { text: { base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜。"), block(B, "渡口。")] }, runs: [] });
  const candidate = group([1], [letterIn(A)], conflict("proposal_head_present"), { frozen_request_body: {
    proposal_target: { proposal_id: id("e11") }, author_edit_units: [unit(letterIn(A))] } });
  assert.deepEqual([ownershipConflict(candidate), withheldBlockIds([candidate], [record(1, letterIn(A))])],
    [undefined, new Set()]);
  const ownership = group([1], [letterIn(A)], conflict("ownership_changed"));
  assert.deepEqual([ownershipConflict(ownership), withheldBlockIds([ownership], [record(1, letterIn(A))])],
    ["ownership_changed", new Set([A])]);
});

test("a refused group whose payload the Journal collected, or a later record with no edit unit, gives no result", () => {
  const refused = group([1], [letterIn(A)], conflict("proposal_head_present"));
  assert.deepEqual([withheldBlockIds([{ ...refused, payload_collection: { kind: "collected",
    collection_fence_id: id("e12") } }], [record(1, letterIn(A))]),
  withheldBlockIds([refused], [record(1, letterIn(A)), record(2)])], [undefined, undefined]);
});

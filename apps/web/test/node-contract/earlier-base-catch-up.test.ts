import assert from "node:assert/strict";
import { test } from "vitest";

import { blocksOnCurrent, changedRuns, keepCandidateText } from "../../src/earlier-base-catch-up.ts";
import { AUTHOR_EDIT_MAX_WIRE_BODY_BYTES, CHAPTER_STORED_MAX_BYTES, authorEditUnitOf, catchUpLimit, chapterBound }
  from "../../src/author-edit-limit.ts";
import type { ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { unitsBetween } from "../../src/text-difference.ts";

const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [A, B, C, ADDED, MINTED, EMPTY] = [id("e01"), id("e02"), id("e03"), id("e04"), id("e05"), id("e06")];
/** A Block ID of a list of many blocks. */
const many = (index: number) => `018f0000-0000-7001-8000-0000000e${index.toString(16).padStart(4, "0")}`;
const block = (blockId: string, text: string, kind: "paragraph" | "heading" = "paragraph"): ManuscriptParagraph =>
  ({ manuscript_block_id: blockId, text, block_kind: kind });
const mint = () => MINTED;

test("a block that only the other tab changed keeps its text, and a block of the tab replaces its current text", () => {
  const base = [block(A, "雨夜。"), block(B, "渡口。")];
  const result = blocksOnCurrent({ base, shown: [block(A, "雨夜。"), block(B, "渡口无人。")] },
    [block(A, "雨夜，风起。"), block(B, "渡口。")], mint);

  assert.deepEqual(result, [block(A, "雨夜，风起。"), block(B, "渡口无人。")]);
});

// Each row: the text of the base, of the tab, and of the current Chapter, and the result.
const BOTH_CHANGED: Record<string, [string, string, string, ...string[]]> = {
  "a change after the one of the other tab": ["雨夜。渡口。", "雨夜。渡口无人。", "大雨夜。渡口。", "大雨夜。渡口无人。"],
  "a change before the one of the other tab": ["雨夜。渡口。", "大雨夜。渡口。", "雨夜。渡口无人。", "大雨夜。渡口无人。"],
  "a change directly after the words that the other tab rewrote": ["雨夜。", "雨夜！", "雪天。", "雪天！"],
  "two additions at one place, the saved one first": ["雨夜。", "雨夜。船来了。", "雨夜。灯灭了。", "雨夜。灯灭了。船来了。"],
  "an earlier save of the tab with no answer, and later letters": ["雨夜。", "雨夜。船来了。", "雨夜。船", "雨夜。船来了。"],
  "an earlier save of the tab with no answer, and a letter before it": ["雨夜。", "大雨夜。船来了。", "雨夜。船来了。", "大雨夜。船来了。"],
  "the same text": ["雨夜。", "雨夜。船来了。", "雨夜。船来了。", "雨夜。船来了。"],
  "a text of the other tab that has the one of the tab": ["雨夜。", "雨夜。船", "雨夜。船来了。", "雨夜。船来了。"],
  "the same words rewritten": ["雨夜。", "雪夜。", "风夜。", "雪夜。", "风夜。"],
  "a removal of words of the other tab": ["雨夜，灯灭了。", "雨夜。", "雨夜，灯亮了。", "雨夜，灯亮了。"],
  "words that the other tab removed": ["雨夜，灯灭了。", "雨夜，灯亮了。", "雨夜。", "雨夜，灯亮了。"],
  "no change of the tab, and the two ends that the other tab removed": ["“你来了。”", "“你来了。”", "你来了。", "你来了。"],
  "the two ends that the tab removed, and no change of the other tab": ["“你来了。”", "你来了。", "“你来了。”", "你来了。"],
  "an addition with the one of the other tab in it": ["他走了。", "他慢慢走了。", "他慢走了。", "他慢慢走了。"],
  "an addition that the one of the other tab has in it": ["他走了。", "他很走了。", "他很快走了。", "他很快走了。"],
  "an addition that the other tab saved with a letter before it": ["雨夜。", "雨夜。船", "大雨夜。船", "大雨夜。船"],
  "a rewrite of all words, and an addition with the new word in it": ["他走了。", "雨", "他走了。外面下雨。", "雨外面下雨。"],
  "a removal, and a removal of the other tab at another place": ["大雨夜，灯灭了。", "雨夜，灯灭了。", "大雨夜。", "雨夜。"],
};
test.each(Object.entries(BOTH_CHANGED))("a block that the two tabs changed has the two changes: %s", (_, [before, mine, there, ...after]) => {
  assert.deepEqual(blocksOnCurrent({ base: [block(A, before), block(B, "渡口。")], shown: [block(A, mine), block(B, "渡口。")] },
    [block(A, there), block(B, "渡口。")], mint),
  [...after.map((text, index) => block(index === 0 ? A : MINTED, text)), block(B, "渡口。")]);
});

test("a block whose kind the tab changed keeps the text of the other tab, and the other way round", () => {
  const [plain, heading] = [block(A, "雨夜。"), block(A, "雨夜。", "heading")];
  assert.deepEqual(blocksOnCurrent({ base: [plain], shown: [heading] }, [block(A, "雨夜，灯灭了。")], mint),
    [block(A, "雨夜，灯灭了。", "heading")]);
  assert.deepEqual(blocksOnCurrent({ base: [block(A, "“雨夜。”")], shown: [block(A, "“雨夜。”", "heading")] }, [plain], mint), [heading]);
  assert.deepEqual(blocksOnCurrent({ base: [plain], shown: [block(A, "雨夜，灯灭了。")] }, [heading], mint),
    [block(A, "雨夜，灯灭了。", "heading")]);
});

test("the other text of the same words goes in after a block that the tab moved", () => {
  assert.deepEqual(blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。"), block(C, "天亮了。")],
    shown: [block(C, "天黑了。"), block(A, "雨夜。"), block(B, "渡口。")] },
  [block(A, "雨夜。"), block(B, "渡口。"), block(C, "天晴了。")], mint),
  [block(C, "天黑了。"), block(MINTED, "天晴了。"), block(A, "雨夜。"), block(B, "渡口。")]);
});

test("a changed block that the current Chapter does not have stays as a paragraph at its place", () => {
  const current = [block(A, "雨夜。"), block(C, "天亮了。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。", "heading"), block(C, "天亮了。")],
    shown: [block(A, "雨夜。"), block(B, "渡口无人。", "heading"), block(C, "天亮了。")] }, current, mint);

  assert.deepEqual(result, [block(A, "雨夜。"), block(MINTED, "渡口无人。"), block(C, "天亮了。")]);
});

test("a block that the tab added keeps its Block ID, its kind, and its place, also when it is empty", () => {
  const current = [block(A, "雨夜，风起。"), block(B, "渡口。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜。"), block(ADDED, "船来了。", "heading"), block(EMPTY, ""), block(B, "渡口。")] },
  current, mint);

  assert.deepEqual(result,
    [block(A, "雨夜，风起。"), block(ADDED, "船来了。", "heading"), block(EMPTY, ""), block(B, "渡口。")]);
});

test("a block that the tab emptied and the other tab deleted does not go in", () => {
  assert.deepEqual(blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜。"), block(B, "")] }, [block(A, "雨夜，风起。")], mint), [block(A, "雨夜，风起。")]);
});

test("a block that the tab deleted leaves only when the other tab did not change it", () => {
  const text = { base: [block(A, "雨夜。"), block(B, "渡口。")], shown: [block(A, "雨夜。")] };
  const unchanged = [block(A, "雨夜，风起。"), block(B, "渡口。")];

  assert.deepEqual(blocksOnCurrent(text, unchanged, mint), [block(A, "雨夜，风起。")]);
  assert.deepEqual(blocksOnCurrent(text, [block(A, "雨夜。"), block(B, "渡口无人。")], mint),
    [block(A, "雨夜。"), block(B, "渡口无人。")]);
});

test("a block that the tab moved keeps its move and the text of the other tab", () => {
  const current = [block(A, "雨夜。"), block(B, "渡口，风起。"), block(C, "天亮了。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。"), block(C, "天亮了。")],
    shown: [block(B, "渡口。"), block(A, "雨夜。"), block(C, "天亮了。")] }, current, mint);

  assert.deepEqual(result, [block(B, "渡口，风起。"), block(A, "雨夜。"), block(C, "天亮了。")]);
});

test("a missing block at the start goes in before the first block, and each block keeps its Block ID", () => {
  const current = [block(B, "渡口。", "heading")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。", "heading")],
    shown: [block(A, "雨夜，船来了。"), block(B, "渡口。", "heading")] }, current, mint);

  assert.deepEqual(result, [block(MINTED, "雨夜，船来了。"), block(B, "渡口。", "heading")]);
});

test("a join of the tab applies when the other tab moved the joined block to the start", () => {
  const current = [block(B, "渡口。"), block(A, "雨夜。"), block(C, "天亮了。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。"), block(C, "天亮了。")],
    shown: [block(A, "雨夜。渡口。"), block(C, "天亮了。")] }, current, mint);

  assert.deepEqual(result, [block(A, "雨夜。渡口。"), block(C, "天亮了。")]);
});

test("a block that the other tab deleted replaces the only current block when the tab joined into it", () => {
  const current = [block(A, "雨夜。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(B, "渡口。雨夜。")] }, current, mint);

  assert.deepEqual(result, [block(MINTED, "渡口。雨夜。")]);
});

// The tab joined the empty block into the first block, and the other tab joined the first block into the empty block.
test("the result keeps the text of the tab when the two tabs joined the blocks in each direction", () => {
  const current = [block(B, "")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "")], shown: [block(A, "雨夜。")] }, current,
    mint);

  assert.deepEqual(result, [block(MINTED, "雨夜。")]);
});

test("a paste of many paragraphs is one replacement", () => {
  const pasted = Array.from({ length: 121 }, (_, index) => block(many(index), `第${index}段。`));
  const current = [block(A, "雨夜。"), block(B, "渡口，风起。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜。船来了。"), ...pasted, block(B, "渡口。")] }, current, mint);

  assert.deepEqual(result, [block(A, "雨夜。船来了。"), ...pasted, block(B, "渡口，风起。")]);
});

test("a paste of many paragraphs is one replacement also when the other tab deleted the block of the paste", () => {
  const pasted = Array.from({ length: 121 }, (_, index) => block(many(index), `第${index}段。`));
  const current = [block(B, "渡口。")];
  const result = blocksOnCurrent({ base: [block(A, "雨夜。"), block(B, "渡口。")],
    shown: [block(A, "雨夜。船来了。"), ...pasted, block(B, "渡口。")] }, current, mint);

  assert.deepEqual(result, [block(MINTED, "雨夜。船来了。"), ...pasted, block(B, "渡口。")]);
});

/** The steps of a catch-up that its one measure takes (ADR 0136), or `undefined`. */
function measured(current: ManuscriptParagraph[], result: ManuscriptParagraph[]) {
  const steps = unitsBetween(current, result);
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
  const steps = unitsBetween(current, result)!;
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
  const steps = unitsBetween(current, result)!;
  assert.deepEqual({ kinds: steps.map((step) => step.kind), result: chapterBound(result) <= CHAPTER_STORED_MAX_BYTES,
    between: chapterBound(steps[0]!.resultingBlocks) > CHAPTER_STORED_MAX_BYTES, limit: catchUpLimit(0, current,
    steps) }, { kinds: ["replace_block_selection", "replace_block_selection"], result: true, between: true,
    limit: "chapter" });
});

// ADR 0158: the text that goes again when an open candidate stopped a save.
/** The text after the catch-up of a tab that shows `shown` when the Server refused an edit of `refused`. */
function recovered(base: ManuscriptParagraph[], shown: ManuscriptParagraph[], refused: string[]) {
  const { text, runs } = keepCandidateText({ base, shown }, new Set(refused));
  return { runs: runs.map((run) => [run.manuscript_block_id, run.text]),
    server: blocksOnCurrent(text, base, mint) };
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
  assert.deepEqual({ runs, server: blocksOnCurrent(text, base, mint) },
    { runs: [{ manuscript_block_id: EMPTY, text: "0。" }], server: base });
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

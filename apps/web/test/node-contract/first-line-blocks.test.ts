import assert from "node:assert/strict";
import { test } from "vitest";

import type { FirstLine, ManuscriptBlock }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyAuthorEditPrimitive } from "../../src/author-edit-primitive.ts";
import { editorParagraphs } from "../../src/chapter-copies.ts";
import { blocksOnCurrent, keepCandidateText, stepsOnCurrent } from "../../src/earlier-base-catch-up.ts";
import { captureManuscriptChange, editPrimitives, paragraphsEqual, type ManuscriptParagraph }
  from "../../src/manuscript-doc.ts";

// ADR 0126: a Block keeps its first line in each copy, and each comparison of Blocks reads it.

const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [A, B, C] = [id("f01"), id("f02"), id("f03")];
const block = (blockId: string, text: string, firstLine?: FirstLine,
  kind: "paragraph" | "heading" = "paragraph"): ManuscriptParagraph =>
  ({ manuscript_block_id: blockId, text, block_kind: kind, ...firstLine === undefined ? {} : { first_line: firstLine } });
const heading = (blockId: string, text: string) => block(blockId, text, undefined, "heading");
const firstLines = (blocks: readonly ManuscriptParagraph[] | undefined) =>
  blocks?.map((item) => `${item.text}:${item.first_line ?? "-"}`);

test("the capture of each edit gives the first lines that its primitives give, and refuses an edit that does not", () => {
  const before = [block(A, "甲。", "flush"), block(B, "乙。")];
  const rows = {
    set: [block(A, "甲。", "flush"), block(B, "乙。", "flush")],
    text: [block(A, "甲，风。", "flush"), block(B, "乙。")],
    split: [block(A, "甲", "flush"), block(C, "。"), block(B, "乙。")],
    join: [block(A, "甲。乙。", "flush")],
    move: [block(B, "乙。"), block(A, "甲。", "flush")],
    retype: [heading(A, "甲。"), block(B, "乙。")],
    // The first Block takes the place of the second one, its kind, and the first line that it showed.
    takesPlace: [block(A, "乙。", "indented")],
    // A split that gives the new Block the first line of the first one, a set to no value, and a set of two Blocks.
    splitWithValue: [block(A, "甲", "flush"), block(C, "。", "flush"), block(B, "乙。")],
    clear: [block(A, "甲。"), block(B, "乙。")],
    two: [block(A, "甲。", "indented"), block(B, "乙。", "flush")],
  };
  const captured = Object.fromEntries(Object.entries(rows).map(([name, next]) => {
    const edit = captureManuscriptChange(before, next);
    return [name, edit === undefined ? "refused"
      : `${editPrimitives(edit).map((primitive) => primitive.kind).join(",")} ${firstLines(edit.resultingBlocks)}`];
  }));
  assert.deepEqual(captured, {
    set: "set_first_line 甲。:flush,乙。:flush",
    text: "replace_block_selection 甲，风。:flush,乙。:-",
    split: "split_block 甲:flush,。:-,乙。:-",
    join: "join_blocks 甲。乙。:flush",
    move: "move_block 乙。:-,甲。:flush",
    retype: "retype_block 甲。:-,乙。:-",
    takesPlace: "join_blocks,replace_block_selection,set_first_line 乙。:indented",
    splitWithValue: "refused",
    clear: "refused",
    two: "refused",
  });
});

test("the comparison of Blocks reads the first line", () => {
  assert.equal(paragraphsEqual([block(A, "甲。")], [block(A, "甲。", "flush")]), false);
  assert.equal(paragraphsEqual([block(A, "甲。", "flush")], [block(A, "甲。", "flush")]), true);
});

test("each primitive keeps, moves, or removes the first line as the Server does", () => {
  const blocks: ManuscriptBlock[] = [{ manuscript_block_id: A, block_kind: "paragraph", text: "甲乙", first_line: "flush" }];
  applyAuthorEditPrimitive(blocks, { kind: "split_block", manuscript_block_id: A, offset: 1, new_manuscript_block_id: B });
  applyAuthorEditPrimitive(blocks, { kind: "set_first_line", manuscript_block_id: B, first_line: "indented" });
  const split = firstLines(blocks);
  applyAuthorEditPrimitive(blocks, { kind: "retype_block", manuscript_block_id: A, block_kind: "heading" });
  applyAuthorEditPrimitive(blocks, { kind: "join_blocks", left_manuscript_block_id: A, right_manuscript_block_id: B });
  assert.deepEqual({ split, joined: firstLines(blocks) }, { split: ["甲:flush", "乙:indented"], joined: ["甲乙:-"] });
  assert.throws(() => applyAuthorEditPrimitive(blocks,
    { kind: "set_first_line", manuscript_block_id: A, first_line: "flush" }));
});

test("the copy of a Chapter Revision for the editor keeps the first line", () => {
  assert.deepEqual(editorParagraphs([
    { manuscript_block_id: A, block_kind: "paragraph", text: "甲。", first_line: "flush" },
    { manuscript_block_id: B, block_kind: "heading", text: "乙" },
  ]), [block(A, "甲。", "flush"), heading(B, "乙")]);
});

test("the recovery keeps the first line of each Block, and a later first line of the other tab stays", () => {
  const base = [block(A, "雨夜。"), block(B, "渡口。")];
  // The tab changed the text of A, and the other tab changed the first line of A: both stay.
  const both = blocksOnCurrent({ base, shown: [block(A, "雨夜，风起。"), block(B, "渡口。")] },
    [block(A, "雨夜。", "flush"), block(B, "渡口。")], () => C);
  // The tab changed only the first line of B, so B is a changed Block of the tab.
  const tabFirstLine = blocksOnCurrent({ base, shown: [block(A, "雨夜。"), block(B, "渡口。", "flush")] },
    [block(A, "雨夜。"), block(B, "渡口。")], () => C);
  // The Blocks of the recovery keep the first line, and a refused Block takes the first line of the base.
  const kept = keepCandidateText({ base: [block(A, "雨夜。", "flush"), block(B, "渡口。")],
    shown: [block(A, "雨夜，风。", "flush"), block(B, "渡口。", "indented")] }, new Set([A]));
  assert.deepEqual({ both, tabFirstLine, kept: kept.text.shown }, {
    both: [block(A, "雨夜，风起。", "flush"), block(B, "渡口。")],
    tabFirstLine: [block(A, "雨夜。"), block(B, "渡口。", "flush")],
    kept: [block(A, "雨夜。", "flush"), block(B, "渡口。", "indented")],
  });
});

test("the steps of the recovery give each first line of the result in the form that the editor captures", () => {
  const steps = (current: ManuscriptParagraph[], result: ManuscriptParagraph[]) => {
    const edits = stepsOnCurrent(current, result);
    return edits === undefined ? "none"
      : `${edits.map((edit) => edit.kind).join(",")} ${firstLines(edits.at(-1)?.resultingBlocks)}`;
  };
  assert.deepEqual({
    set: steps([block(A, "甲。"), block(B, "乙。")], [block(A, "甲。"), block(B, "乙。", "flush")]),
    textAndSet: steps([block(A, "甲。")], [block(A, "甲，风。", "indented")]),
    retypeThenSet: steps([heading(A, "甲。")], [block(A, "甲。", "flush")]),
    added: steps([block(A, "甲。")], [block(A, "甲。"), block(B, "乙。", "flush")]),
    // The Server has no clear, so a result with no first line where the current Block has one has no steps.
    clear: steps([block(A, "甲。", "flush")], [block(A, "甲。")]),
  }, {
    set: "set_first_line 甲。:-,乙。:flush",
    textAndSet: "replace_block_selection,set_first_line 甲，风。:indented",
    retypeThenSet: "retype_block,set_first_line 甲。:flush",
    added: "split_block,replace_block_selection,set_first_line 甲。:-,乙。:flush",
    clear: "none",
  });
});

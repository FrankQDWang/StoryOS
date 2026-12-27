import assert from "node:assert/strict";
import { test } from "vitest";

import type { AuthorEditPrimitive, FirstLine, ManuscriptBlock }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyAuthorEditPrimitive } from "../../src/author-edit-primitive.ts";
import { editorParagraphs } from "../../src/chapter-copies.ts";
import { blocksOnCurrent, keepCandidateText } from "../../src/earlier-base-catch-up.ts";
import { captureManuscriptChange, editPrimitives, paragraphsEqual, type ManuscriptParagraph }
  from "../../src/manuscript-doc.ts";
import { unitsBetween } from "../../src/text-difference.ts";

// ADR 0126: a Block keeps its first line in each copy, and each comparison of Blocks reads it.

const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [A, B, C, MINTED] = [id("f01"), id("f02"), id("f03"), id("f04")];
const block = (blockId: string, text: string, firstLine?: FirstLine,
  kind: "paragraph" | "heading" = "paragraph"): ManuscriptParagraph =>
  ({ manuscript_block_id: blockId, text, block_kind: kind, ...firstLine === undefined ? {} : { first_line: firstLine } });
const heading = (blockId: string, text: string) => block(blockId, text, undefined, "heading");
const mint = () => MINTED;

test("the capture of each edit gives the primitives and the first lines that the Server gives", () => {
  const before = [block(A, "甲。", "flush"), block(B, "乙。")];
  const capture = (next: ManuscriptParagraph[]) => {
    const edit = captureManuscriptChange(before, next);
    return edit === undefined ? "refused" : { primitives: editPrimitives(edit), blocks: edit.resultingBlocks };
  };
  assert.deepEqual({
    set: capture([block(A, "甲。", "flush"), block(B, "乙。", "flush")]),
    split: capture([block(A, "甲", "flush"), block(C, "。"), block(B, "乙。")]),
    join: capture([block(A, "甲。乙。", "flush")]),
    retype: capture([heading(A, "甲。"), block(B, "乙。")]),
    // The first Block takes the place, the kind, and the shown first line of the second one (删除段落 on the first).
    takesPlace: capture([block(A, "乙。", "indented")]),
  }, {
    set: { primitives: [{ kind: "set_first_line", manuscript_block_id: B, first_line: "flush" }],
      blocks: [block(A, "甲。", "flush"), block(B, "乙。", "flush")] },
    split: { primitives: [{ kind: "split_block", manuscript_block_id: A, offset: 1, new_manuscript_block_id: C }],
      blocks: [block(A, "甲", "flush"), block(C, "。"), block(B, "乙。")] },
    join: { primitives: [{ kind: "join_blocks", left_manuscript_block_id: A, right_manuscript_block_id: B }],
      blocks: [block(A, "甲。乙。", "flush")] },
    retype: { primitives: [{ kind: "retype_block", manuscript_block_id: A, block_kind: "heading" }],
      blocks: [heading(A, "甲。"), block(B, "乙。")] },
    takesPlace: { primitives: [
      { kind: "join_blocks", left_manuscript_block_id: A, right_manuscript_block_id: B },
      { kind: "replace_block_selection", manuscript_block_id: A, from: 0, to: 2, text: "" },
      { kind: "set_first_line", manuscript_block_id: A, first_line: "indented" },
    ], blocks: [block(A, "乙。", "indented")] },
  });
  // An undo takes the value away (#2586), and one edit sets one Block.
  assert.deepEqual({
    clear: capture([block(A, "甲。"), block(B, "乙。")]),
    clearWithText: capture([block(A, "乙。")]),
    two: capture([block(A, "甲。", "indented"), block(B, "乙。", "flush")]),
  }, {
    clear: { primitives: [{ kind: "set_first_line", manuscript_block_id: A }], blocks: [block(A, "甲。"), block(B, "乙。")] },
    clearWithText: { primitives: [
      { kind: "join_blocks", left_manuscript_block_id: A, right_manuscript_block_id: B },
      { kind: "replace_block_selection", manuscript_block_id: A, from: 0, to: 2, text: "" },
      { kind: "set_first_line", manuscript_block_id: A },
    ], blocks: [block(A, "乙。")] },
    two: "refused",
  });
});

test("the undo of an edit that removed a Block gives the Block back with its kind and its first line", () => {
  const texts = { heading: [block(A, "甲。"), heading(B, "乙。"), block(C, "丙。")],
    ownFirstLine: [block(A, "甲。", "flush"), block(B, "乙。", "flush"), block(C, "丙。")],
    first: [heading(A, "甲。"), block(B, "乙。", "flush"), block(C, "丙。")] };
  const removals = { join: ([first, second, third]: ManuscriptParagraph[]) =>
    [{ ...first!, text: first!.text + second!.text }, third!],
  cut: ([first, , third]: ManuscriptParagraph[]) => [{ ...first!, text: `甲${third!.text}` }],
  removeSecond: ([first, , third]: ManuscriptParagraph[]) => [first!, third!],
  // 删除段落 on the first Block: it takes the text and the look of the second one.
  removeFirst: ([first, second, third]: ManuscriptParagraph[]) =>
    [{ ...second!, manuscript_block_id: first!.manuscript_block_id }, third!] };
  for (const [name, before] of Object.entries(texts)) {
    for (const [removal, remove] of Object.entries(removals)) {
      const after = remove(before);
      for (const [from, to] of [[before, after], [after, before]] as const) {
        const edit = captureManuscriptChange(from, to);
        assert.ok(edit !== undefined, `${name}, ${removal}`);
        const blocks = from.map((item) => ({ ...item })) as ManuscriptBlock[];
        for (const primitive of editPrimitives(edit)) applyAuthorEditPrimitive(blocks, primitive as AuthorEditPrimitive);
        assert.deepEqual(blocks, to, `${name}, ${removal}`);
      }
    }
  }
});

// An edit that the capture refuses is an input that the author loses, so the check of all Blocks must not refuse one.
test("the capture refuses no single edit in a Chapter of small headings and paragraphs with and without a first line", () => {
  const looks: Partial<ManuscriptParagraph>[] = [{}, { block_kind: "paragraph" }, { first_line: "flush" },
    { block_kind: "paragraph", first_line: "indented" }, { block_kind: "heading" }];
  const refused: string[] = [];
  let count = 0;
  for (const first of looks) for (const second of looks) for (const third of looks) {
    const [x, y, z]: ManuscriptParagraph[] = [{ manuscript_block_id: A, text: "甲。", ...first },
      { manuscript_block_id: B, text: "乙。", ...second }, { manuscript_block_id: C, text: "丙。", ...third }];
    const edits: Record<string, ManuscriptParagraph[]> = {
      type: [x!, { ...y!, text: "乙一。" }, z!], split: [x!, { ...y!, text: "乙" }, block(MINTED, "。"), z!],
      join: [{ ...x!, text: "甲。乙。" }, z!], remove: [x!, z!], move: [y!, x!, z!],
      paste: [x!, { ...y!, text: "乙新" }, block(MINTED, "文。"), z!], cut: [{ ...x!, text: "甲丙。" }],
      ...second.block_kind === "heading" ? { retype: [x!, block(B, "乙。"), z!] }
        : { retype: [x!, heading(B, "乙。"), z!],
          ...second.first_line === "flush" ? {} : { firstLine: [x!, { ...y!, first_line: "flush" as const }, z!] } },
    };
    for (const [name, next] of Object.entries(edits)) {
      count += 1;
      if (captureManuscriptChange([x!, y!, z!], next) === undefined) refused.push(`${name} ${JSON.stringify([x, y, z])}`);
    }
  }
  assert.deepEqual({ refused, count }, { refused: [], count: 1075 });
});

test("the comparison of Blocks reads the first line", () => {
  assert.deepEqual([
    paragraphsEqual([block(A, "甲。")], [block(A, "甲。", "flush")]),
    paragraphsEqual([block(A, "甲。", "flush")], [block(A, "甲。", "flush")]),
  ], [false, true]);
});

test("each primitive keeps, moves, or removes the first line as the Server does", () => {
  const blocks: ManuscriptBlock[] = [{ manuscript_block_id: A, block_kind: "paragraph", text: "甲乙", first_line: "flush" }];
  const after = (primitive: AuthorEditPrimitive) => {
    applyAuthorEditPrimitive(blocks, primitive);
    return blocks.map((item) => ({ ...item }));
  };
  assert.deepEqual({
    split: after({ kind: "split_block", manuscript_block_id: A, offset: 1, new_manuscript_block_id: B }),
    set: after({ kind: "set_first_line", manuscript_block_id: B, first_line: "indented" }),
    clear: after({ kind: "set_first_line", manuscript_block_id: B }),
    again: after({ kind: "set_first_line", manuscript_block_id: B, first_line: "indented" }),
    retype: after({ kind: "retype_block", manuscript_block_id: A, block_kind: "heading" }),
    back: after({ kind: "retype_block", manuscript_block_id: A, block_kind: "paragraph" }),
    // A join keeps the first line of the left Block, here none.
    join: after({ kind: "join_blocks", left_manuscript_block_id: A, right_manuscript_block_id: B }),
  }, {
    split: [block(A, "甲", "flush"), block(B, "乙")],
    set: [block(A, "甲", "flush"), block(B, "乙", "indented")],
    clear: [block(A, "甲", "flush"), block(B, "乙")],
    again: [block(A, "甲", "flush"), block(B, "乙", "indented")],
    retype: [heading(A, "甲"), block(B, "乙", "indented")],
    back: [block(A, "甲"), block(B, "乙", "indented")],
    join: [block(A, "甲乙")],
  });
  applyAuthorEditPrimitive(blocks, { kind: "retype_block", manuscript_block_id: A, block_kind: "heading" });
  assert.throws(() => applyAuthorEditPrimitive(blocks,
    { kind: "set_first_line", manuscript_block_id: A, first_line: "flush" }), /reconstruction failed/);
});

test("the copy of a Chapter Revision for the editor keeps the first line", () => {
  assert.deepEqual(editorParagraphs([
    { manuscript_block_id: A, block_kind: "paragraph", text: "甲。", first_line: "flush" },
    { manuscript_block_id: B, block_kind: "heading", text: "乙" },
  ]), [block(A, "甲。", "flush"), heading(B, "乙")]);
});

test("the catch-up takes the first line as a field of its own", () => {
  const base = [block(A, "雨夜。"), block(B, "渡口。", "indented")];
  const onCurrent = (shown: ManuscriptParagraph[], current: ManuscriptParagraph[]) =>
    blocksOnCurrent({ base, shown }, current, mint);
  assert.deepEqual({
    // The tab changed only the first line of A: A keeps the text of the other tab and takes the first line of the tab.
    onlyFirstLine: onCurrent([block(A, "雨夜。", "flush"), base[1]!],
      [block(A, "雨夜，风起。"), base[1]!]),
    // The other tab joined B into A: the first line of the tab does not put B in again.
    onlyFirstLineJoined: onCurrent([base[0]!, block(B, "渡口。", "flush")], [block(A, "雨夜。渡口。")]),
    // The tab changed the text of A, and the other tab set its first line: both stay.
    textAndOtherFirstLine: onCurrent([block(A, "雨夜，风起。"), base[1]!], [block(A, "雨夜。", "flush"), base[1]!]),
    // The other tab deleted B, which the tab changed: B goes in again with a new ID and its first line.
    again: onCurrent([base[0]!, block(B, "渡口无人。", "flush")], [base[0]!]),
    // The tab took the value of B away (an undo, or a small heading and back): the value of the other tab leaves too.
    clear: onCurrent([base[0]!, block(B, "渡口。")], [base[0]!, block(B, "渡口。", "flush")]),
    // The two tabs set different first lines for A: the value of the tab stays.
    twoFirstLines: onCurrent([block(A, "雨夜。", "flush"), base[1]!], [block(A, "雨夜。", "indented"), base[1]!]),
    // The tab deleted B, and the other tab changed only its first line: B leaves.
    deletedFirstLine: onCurrent([base[0]!], [base[0]!, block(B, "渡口。", "flush")]),
  }, {
    onlyFirstLine: [block(A, "雨夜，风起。", "flush"), base[1]!],
    onlyFirstLineJoined: [block(A, "雨夜。渡口。")],
    textAndOtherFirstLine: [block(A, "雨夜，风起。", "flush"), base[1]!],
    again: [base[0]!, block(MINTED, "渡口无人。", "flush")],
    clear: [base[0]!, block(B, "渡口。")],
    twoFirstLines: [block(A, "雨夜。", "flush"), base[1]!],
    deletedFirstLine: [base[0]!],
  });
});

test("the steps of the catch-up give each first line of the result in the form that the editor captures", () => {
  const steps = (current: ManuscriptParagraph[], result: ManuscriptParagraph[]) => {
    const edits = unitsBetween(current, result);
    return edits === undefined ? "none"
      : { primitives: edits.flatMap(editPrimitives), blocks: edits.at(-1)?.resultingBlocks ?? current };
  };
  assert.deepEqual({
    set: steps([block(A, "甲。"), block(B, "乙。")], [block(A, "甲。"), block(B, "乙。", "flush")]),
    textAndSet: steps([block(A, "甲。")], [block(A, "甲，风。", "indented")]),
    retypeThenSet: steps([heading(A, "甲。")], [block(A, "甲。", "flush")]),
    clear: steps([block(A, "甲。", "flush")], [block(A, "甲，风。")]),
    added: steps([block(A, "甲。")], [block(A, "甲。"), block(B, "乙。", "flush")]),
    kept: steps([block(A, "甲。", "flush")], [block(A, "甲。", "flush")]),
  }, {
    set: { primitives: [{ kind: "set_first_line", manuscript_block_id: B, first_line: "flush" }],
      blocks: [block(A, "甲。"), block(B, "乙。", "flush")] },
    textAndSet: { primitives: [
      { kind: "replace_block_selection", manuscript_block_id: A, from: 1, to: 1, text: "，风" },
      { kind: "set_first_line", manuscript_block_id: A, first_line: "indented" },
    ], blocks: [block(A, "甲，风。", "indented")] },
    retypeThenSet: { primitives: [
      { kind: "replace_block_selection", manuscript_block_id: A, from: 2, to: 2, text: "" },
      { kind: "retype_block", manuscript_block_id: A, block_kind: "paragraph" },
      { kind: "set_first_line", manuscript_block_id: A, first_line: "flush" },
    ], blocks: [block(A, "甲。", "flush")] },
    clear: { primitives: [
      { kind: "replace_block_selection", manuscript_block_id: A, from: 1, to: 1, text: "，风" },
      { kind: "set_first_line", manuscript_block_id: A },
    ], blocks: [block(A, "甲，风。")] },
    added: { primitives: [
      { kind: "replace_block_selection", manuscript_block_id: A, from: 2, to: 2, text: "乙。" },
      { kind: "split_block", manuscript_block_id: A, offset: 2, new_manuscript_block_id: B },
      { kind: "set_first_line", manuscript_block_id: B, first_line: "flush" },
    ], blocks: [block(A, "甲。"), block(B, "乙。", "flush")] },
    kept: { primitives: [], blocks: [block(A, "甲。", "flush")] },
  });
});

test("a Block that an open candidate stopped takes the base text and the base first line", () => {
  // A change of only the first line of a stopped Block is not a run: it has no text to keep (ADR 0126).
  const kept = keepCandidateText({ base: [block(A, "雨夜。", "flush"), block(B, "渡口。")],
    shown: [block(A, "雨夜，风。", "indented"), block(B, "渡口。", "indented")] }, new Set([A]));
  assert.deepEqual({ shown: kept.text.shown, runs: kept.runs }, {
    shown: [block(A, "雨夜。", "flush"), block(B, "渡口。", "indented")],
    runs: [{ manuscript_block_id: A, text: "雨夜，风。" }],
  });
});

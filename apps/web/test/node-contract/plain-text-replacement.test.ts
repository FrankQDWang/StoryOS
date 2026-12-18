import assert from "node:assert/strict";
import { test } from "vitest";

import type { AuthorEditPrimitive, ManuscriptBlock }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyAuthorEditPrimitive } from "../../src/author-edit-primitive.ts";
import {
  captureManuscriptChange,
  paragraphsFromPlainTextReplacement,
  paragraphsEqual,
  type CapturedManuscriptEdit,
  type ManuscriptParagraph,
} from "../../src/manuscript-doc.ts";

const id = (suffix: number) => `018f0000-0000-7001-8000-00000000f${suffix.toString(16).padStart(3, "0")}`;

/** The primitives that an edit sends to the Server. */
function primitivesOf(edit: CapturedManuscriptEdit): AuthorEditPrimitive[] {
  if (edit.kind === "contiguous_replacement") return edit.primitives as AuthorEditPrimitive[];
  const { resultingBlocks: _blocks, resultingBody: _body, ...primitive } = edit;
  if (primitive.kind === "join_blocks") {
    return [{ kind: "join_blocks", left_manuscript_block_id: primitive.left_manuscript_block_id,
      right_manuscript_block_id: primitive.right_manuscript_block_id }];
  }
  return [primitive as AuthorEditPrimitive];
}

/** Each list of one to three Blocks of these texts, with a paragraph or a heading first. */
function blockLists(): ManuscriptParagraph[][] {
  const texts = ["", "一", "甲乙"];
  const lists: ManuscriptParagraph[][] = [];
  const grow = (list: string[]) => {
    if (list.length > 0) {
      for (const kind of ["paragraph", "heading"] as const) {
        lists.push(list.map((text, index) => ({ manuscript_block_id: id(index), text,
          block_kind: index === 0 ? kind : "paragraph" })));
      }
    }
    if (list.length < 3) for (const text of texts) grow([...list, text]);
  };
  grow([]);
  return lists;
}

// #2382: each change that a paste, a cut, or a drop of plain text can make gives one edit, and the rule of the Server
// (the local copy that the Journal uses) gives the same Blocks from it.
test("each plain text replacement over a selection of one to three Blocks gives an edit with the result of the Server",
  () => {
  const texts = ["", "x", "\n", "\n二", "二\n", "\n二\n三", "二\n三"];
  const failures: string[] = [];
  let changes = 0;
  for (const blocks of blockLists()) {
    const places = blocks.flatMap((block, index) =>
      Array.from({ length: block.text.length + 1 }, (_, offset) => [index, offset] as const));
    for (const [startIndex, startOffset] of places) {
      for (const [endIndex, endOffset] of places) {
        if (endIndex < startIndex || endIndex === startIndex && endOffset < startOffset) continue;
        for (const text of texts) {
          let minted = 100;
          const next = paragraphsFromPlainTextReplacement(blocks, startIndex, startOffset, endIndex, endOffset, text,
            () => id(minted++));
          if (next === undefined || paragraphsEqual(blocks, next)) continue;
          changes += 1;
          const name = `${JSON.stringify(blocks.map((block) => [block.block_kind, block.text]))} `
            + `[${startIndex},${startOffset}]-[${endIndex},${endOffset}] ${JSON.stringify(text)}`;
          const edit = captureManuscriptChange(blocks, next);
          if (edit === undefined) {
            failures.push(`${name}: no edit`);
            continue;
          }
          const applied: ManuscriptBlock[] = blocks.map((block) => ({ ...block,
            block_kind: block.block_kind ?? "paragraph" }));
          try {
            for (const primitive of primitivesOf(edit)) applyAuthorEditPrimitive(applied, primitive);
          } catch {
            failures.push(`${name}: the Server refuses the edit`);
            continue;
          }
          const shape = (list: readonly ManuscriptParagraph[]) => JSON.stringify(list.map((block) =>
            [block.manuscript_block_id, block.block_kind ?? "paragraph", block.text]));
          if (shape(applied) !== shape(next)) {
            failures.push(`${name}: another result`);
          }
        }
      }
    }
  }
  assert.deepEqual({ failures, searched: changes > 1000 }, { failures: [], searched: true });
});

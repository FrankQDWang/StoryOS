import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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

const MAIN = JSON.parse(readFileSync(new URL("./plain-text-replacement-main.json", import.meta.url), "utf8")) as
  { changes: number; no_edit_bitmap_base64: string; digest_of_edits: string };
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

/** Each list of one to three Blocks of these texts, each a paragraph or a small heading. */
function blockLists(): ManuscriptParagraph[][] {
  const texts = ["", "一", "甲乙"];
  const lists: ManuscriptParagraph[][] = [];
  const grow = (list: ManuscriptParagraph[]) => {
    if (list.length > 0) lists.push(list);
    if (list.length === 3) return;
    for (const text of texts) {
      for (const kind of ["paragraph", "heading"] as const) {
        grow([...list, { manuscript_block_id: id(list.length), text, block_kind: kind }]);
      }
    }
  };
  grow([]);
  return lists;
}

interface Change { index: number; name: string; blocks: ManuscriptParagraph[]; next: ManuscriptParagraph[] }

/** Each change that a paste, a cut, or a drop of these texts makes over a selection of a list of `blockLists`. */
function changes(): Change[] {
  const texts = ["", "x", "\n", "\n二", "二\n", "\n二\n三", "二\n三"];
  const found: Change[] = [];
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
          found.push({ index: found.length, blocks, next, name: `${JSON.stringify(blocks.map((block) =>
            [block.block_kind, block.text]))} [${startIndex},${startOffset}]-[${endIndex},${endOffset}] `
            + JSON.stringify(text) });
        }
      }
    }
  }
  return found;
}

const shape = (list: readonly ManuscriptParagraph[]) => JSON.stringify(list.map((block) =>
  [block.manuscript_block_id, block.block_kind ?? "paragraph", block.text]));

// #2382: each change that a paste, a cut, or a drop of plain text can make gives one edit, and
// `applyAuthorEditPrimitive` (the rule of the Server that the Journal uses) gives the same Blocks from it.
test("each plain text replacement over a selection of one to three Blocks gives an edit with the result of the Server",
  () => {
  const failures: string[] = [];
  const found = changes();
  for (const { name, blocks, next } of found) {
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
    if (shape(applied) !== shape(next)) failures.push(`${name}: another result`);
  }
  assert.deepEqual({ failures, changes: found.length }, { failures: [], changes: MAIN.changes });
});

// #2382: the new rule changes no edit of main. On main `3bffb665` (the fixture), a change gave either no edit (a bit in
// the bitmap) or an edit; the digest is the SHA-256 of `${index}:${JSON.stringify(edit)}\n` of each edit, in order.
test("each plain text replacement that gave an edit on main gives the same edit", () => {
  const bitmap = Buffer.from(MAIN.no_edit_bitmap_base64, "base64");
  const hash = createHash("sha256");
  let added = 0;
  for (const { index, blocks, next } of changes()) {
    const edit = captureManuscriptChange(blocks, next);
    if ((bitmap[index >> 3]! & (1 << (index & 7))) !== 0) added += 1;
    else hash.update(`${index}:${JSON.stringify(edit)}\n`);
  }
  assert.deepEqual({ changes: changes().length, added, digest: hash.digest("hex") },
    { changes: MAIN.changes, added: 5556, digest: MAIN.digest_of_edits });
});

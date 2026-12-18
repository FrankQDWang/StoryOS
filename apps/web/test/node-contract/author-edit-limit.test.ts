import assert from "node:assert/strict";
import { test } from "vitest";

import {
  AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES,
  AUTHOR_EDIT_MAX_WIRE_BODY_BYTES,
  exceedsAuthorEditLimit,
} from "../../src/local-edit-journal.ts";
import type { CapturedManuscriptEdit, ContiguousReplacementPrimitive } from "../../src/manuscript-doc.ts";

// ADR 0136: the limits of one Author Edit at their exact boundary.

const BLOCK = "018f0000-0000-7001-8000-000000002385";
// The room for the units in a request: 1 MiB minus the 32 KiB of the other fields.
const ROOM = AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - 32 * 1024;
const id = (index: number) => `018f0000-0000-7001-8000-2385${index.toString(16).padStart(8, "0")}`;

/** One replacement of `text` in one Block. */
const replace = (text: string): CapturedManuscriptEdit => ({ kind: "replace_block_selection", manuscript_block_id: BLOCK,
  from: 0, to: 0, text, resultingBody: text, resultingBlocks: [] });
/** A paste of `text` and `splits` new paragraphs: one replacement and the splits. */
const paste = (text: string, splits: number): CapturedManuscriptEdit => ({ kind: "contiguous_replacement", from: 0,
  to: 0, resultingBody: "", resultingBlocks: [], primitives: [
    { kind: "replace_block_selection", manuscript_block_id: BLOCK, from: 0, to: 0, text },
    ...Array.from({ length: splits }, (_, index): ContiguousReplacementPrimitive => ({ kind: "split_block",
      manuscript_block_id: index === 0 ? BLOCK : id(index - 1), offset: 0, new_manuscript_block_id: id(index) }))] });
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

test("an Author Edit has 2,000 primitives or less", () => {
  assert.deepEqual([AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES - 1, AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES].map((splits) =>
    exceedsAuthorEditLimit(paste("", splits))), [false, true]);
});

test("the size of one replacement is the JSON of its text, with quotes and control characters", () => {
  // JSON writes a double quote in 2 bytes and a control character in 6, and the text has its two quotes.
  const quotes = (ROOM - 256 - 2) / 2;
  const controls = Math.floor((ROOM - 256 - 2) / 6);
  const fill = ROOM - 256 - 2 - controls * 6;
  assert.deepEqual([
    bytes("\"".repeat(quotes)) + 256, exceedsAuthorEditLimit(replace("\"".repeat(quotes))),
    exceedsAuthorEditLimit(replace(`${"\"".repeat(quotes)}a`)),
    exceedsAuthorEditLimit(replace(`${"\u0001".repeat(controls)}${"a".repeat(fill)}`)),
    exceedsAuthorEditLimit(replace(`${"\u0001".repeat(controls)}${"a".repeat(fill + 1)}`)),
  ], [ROOM, false, true, false, true]);
});

test("the size of a paste is the JSON of its primitives", () => {
  const primitives = (text: string) => (paste(text, 1999) as { primitives: unknown }).primitives;
  // The control characters fill the room to less than 6 bytes, and letters fill the rest.
  const controls = "\u0001".repeat(Math.floor((ROOM - bytes(primitives(""))) / 6));
  const fill = ROOM - bytes(primitives(controls));
  assert.deepEqual([
    exceedsAuthorEditLimit(paste(`${controls}${"a".repeat(fill)}`, 1999)),
    exceedsAuthorEditLimit(paste(`${controls}${"a".repeat(fill + 1)}`, 1999)),
  ], [false, true]);
});

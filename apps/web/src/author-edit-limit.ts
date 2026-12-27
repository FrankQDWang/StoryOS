import type { AuthorEditUnit } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CapturedManuscriptEdit, ManuscriptParagraph } from "./manuscript-doc.ts";

// The limits of one Author Edit and of the stored Chapter (ADR 0136). The Server and the Core own the exact rules. The
// page measures upper bounds that are never smaller than the real number, so a request that the page sends is in the
// size limit of the Server, and above the bound the page takes only an edit that cannot make the stored form larger.
export const AUTHOR_EDIT_MAX_UNITS = 240;
/** The primitives of all units of one Author Edit (ADR 0136). */
export const AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES = 2000;
export const AUTHOR_EDIT_MAX_WIRE_BODY_BYTES = 1024 * 1024;
/** The pause after the last input before its save goes. */
export const AUTHOR_EDIT_BATCH_IDLE_MS = 250;
/** The largest stored form of one Chapter, in bytes: `CHAPTER_STORED_MAX_BYTES` of the Core. */
export const CHAPTER_STORED_MAX_BYTES = 1024 * 1024;
/**
 * The room for the fields of a request outside its units. These fields are below 2 KiB, and the rest holds the heads
 * of open Proposals that the page does not know yet, as for the input of an Arriving Chapter (about 800 heads).
 */
export const AUTHOR_EDIT_REQUEST_ROOM_BYTES = 32 * 1024;
/** One head of an open Proposal that the page knows: a UUID in quotes, and a comma. */
export const PROPOSAL_HEAD_BYTES = 39;
/**
 * The fields of one unit apart from its primitives, and of one primitive apart from its text: each is below 176 bytes
 * with UUID identities and numbers of 16 digits (the test "the bound of a request is not smaller than the request").
 */
const UNIT_ROOM_BYTES = 192;
const PRIMITIVE_ROOM_BYTES = 192;
/** The fields of one Block of the stored Chapter apart from its text, and the fields of the Chapter (see the Core). */
const CHAPTER_BLOCK_ROOM_BYTES = 128;
const CHAPTER_ROOM_BYTES = 128;
const COORDINATE_PROFILE = "storyos.editor.utf16-code-unit.v1";

/** The limit that an edit passes: the size of one Author Edit, or the size of the stored Chapter. */
export type EditLimit = "edit" | "chapter";

const encoder = new TextEncoder();
/** The UTF-8 bytes of `text` as JSON writes it, with its quotes. */
const jsonBytes = (text: string) => encoder.encode(JSON.stringify(text)).byteLength;
/** A bound of `jsonBytes` that reads no character: JSON writes a UTF-16 code unit in 6 bytes or less. */
const quickJsonBytes = (text: string) => text.length * 6 + 2;
const textOf = (primitive: AuthorEditUnit["normalized_primitives"][number]) => "text" in primitive ? primitive.text : "";

/** An upper bound of the UTF-8 bytes of a request with `units` and `heads` known heads of open Proposals. */
export function authorEditRequestBound(units: readonly AuthorEditUnit[], heads: number, bytes = jsonBytes): number {
  return AUTHOR_EDIT_REQUEST_ROOM_BYTES + heads * PROPOSAL_HEAD_BYTES + units.reduce((sum, unit) =>
    sum + UNIT_ROOM_BYTES + unit.normalized_primitives.reduce((part, primitive) =>
      part + PRIMITIVE_ROOM_BYTES + bytes(textOf(primitive)), 0), 0);
}

/**
 * True when one Author Edit can have `units`: the count of its units and of their primitives, and the bound of its
 * request with `heads` known heads of open Proposals. A short request reads no character of its texts.
 */
export function authorEditFits(units: readonly AuthorEditUnit[], heads: number): boolean {
  const primitives = units.reduce((count, unit) => count + unit.normalized_primitives.length, 0);
  if (units.length > AUTHOR_EDIT_MAX_UNITS || primitives > AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES) return false;
  return authorEditRequestBound(units, heads, quickJsonBytes) <= AUTHOR_EDIT_MAX_WIRE_BODY_BYTES
    || authorEditRequestBound(units, heads) <= AUTHOR_EDIT_MAX_WIRE_BODY_BYTES;
}

/** The unit that the Local Edit Journal stores for an edit that the editor captures. */
export function authorEditUnitOf(edit: CapturedManuscriptEdit): AuthorEditUnit {
  const unit = (normalized_primitives: AuthorEditUnit["normalized_primitives"], from = 0, to = from) =>
    ({ normalized_primitives, selection_snapshot: { coordinate_profile: COORDINATE_PROFILE, from, to } });
  switch (edit.kind) {
    case "replace_block_selection": return unit([{ kind: edit.kind, manuscript_block_id: edit.manuscript_block_id,
      from: edit.from, to: edit.to, text: edit.text }], edit.from, edit.to);
    case "split_block": return unit([{ kind: edit.kind, manuscript_block_id: edit.manuscript_block_id,
      offset: edit.offset, new_manuscript_block_id: edit.new_manuscript_block_id }], edit.offset);
    case "join_blocks": return unit([{ kind: edit.kind, left_manuscript_block_id: edit.left_manuscript_block_id,
      right_manuscript_block_id: edit.right_manuscript_block_id }], edit.caret);
    case "move_block": return unit([{ kind: edit.kind, manuscript_block_id: edit.manuscript_block_id,
      to_index: edit.to_index }]);
    case "retype_block": return unit([{ kind: edit.kind, manuscript_block_id: edit.manuscript_block_id,
      block_kind: edit.block_kind }]);
    case "set_first_line": return unit([{ kind: edit.kind, manuscript_block_id: edit.manuscript_block_id,
      ...edit.first_line === undefined ? {} : { first_line: edit.first_line } }]);
    case "contiguous_replacement": return unit(edit.primitives, edit.from, edit.to);
  }
}

/** The unit of an input into the text of a candidate. */
export function candidateUnit(from: number, to: number, text: string): AuthorEditUnit {
  return { normalized_primitives: [{ kind: "replace_selection", from, to, text }],
    selection_snapshot: { coordinate_profile: COORDINATE_PROFILE, from, to } };
}

/**
 * The limit that an input into candidate text passes with `heads` known heads of open Proposals, or `undefined`. The
 * request has the input, and the Local Edit Journal keeps the whole `resultingText`, which is in no Chapter of the store
 * when its UTF-8 bytes are above the limit of the Chapter: an Acceptance cannot take it.
 */
export function candidateEditLimit(heads: number, from: number, to: number, text: string, resultingText: string)
  : EditLimit | undefined {
  if (!authorEditFits([candidateUnit(from, to, text)], heads)) return "edit";
  // UTF-8 writes a UTF-16 code unit in 3 bytes or less.
  return resultingText.length * 3 <= CHAPTER_STORED_MAX_BYTES
    || encoder.encode(resultingText).byteLength <= CHAPTER_STORED_MAX_BYTES ? undefined : "chapter";
}

/**
 * An upper bound of the stored form of the Chapter of `blocks`: the bytes of each text as JSON writes it, and a fixed
 * room for each Block and for the Chapter. The Block identities that StoryOS makes are UUIDs. The Core test
 * `the_bound_of_the_web_client_is_not_smaller_than_the_stored_form` proves the bound.
 */
export function chapterBound(blocks: readonly ManuscriptParagraph[], bytes = jsonBytes): number {
  return CHAPTER_ROOM_BYTES + blocks.reduce((sum, block) => sum + CHAPTER_BLOCK_ROOM_BYTES + bytes(block.text), 0);
}

const textBytes = (blocks: readonly ManuscriptParagraph[], bytes: (text: string) => number) =>
  blocks.reduce((sum, block) => sum + bytes(block.text), 0);
const utf8Bytes = (text: string) => encoder.encode(text).byteLength;
/** True when the Core stores `blocks` as the text itself and not in the JSON form: one paragraph with no first line. */
const storedAsText = (blocks: readonly ManuscriptParagraph[]) => blocks.length === 1
  && (blocks[0]!.block_kind ?? "paragraph") === "paragraph" && blocks[0]!.first_line === undefined;

/** The kind and the first line of a Block, which alone give the stored bytes of its fields. */
const look = (block: ManuscriptParagraph) => `${block.block_kind ?? "paragraph"} ${block.first_line ?? ""}`;

/** True when each look of `after` is a look of `before`, each one counted for each Block that has it. */
function looksArePart(before: readonly ManuscriptParagraph[], after: readonly ManuscriptParagraph[]): boolean {
  const left = new Map<string, number>();
  for (const block of before) left.set(look(block), (left.get(look(block)) ?? 0) + 1);
  for (const block of after) {
    const count = left.get(look(block)) ?? 0;
    if (count === 0) return false;
    left.set(look(block), count - 1);
  }
  return true;
}

/**
 * True when the page takes a change of the Chapter from `before` to `after`: the bound of `after` is in the store, or
 * the change cannot make the stored form larger, so that a Chapter above the limit can become smaller step by step.
 * Such a change adds no Block and no byte of the texts as JSON writes them, and the kind-and-first-line pairs of
 * `after` are a part of the pairs of `before`, with no regard to the identity of a Block. When the Core stores `after`
 * as its text, the UTF-8 bytes of the text do not grow either. A smaller bound alone does not pass: the room of a Block
 * in the bound is larger than in the store, so an edit that removes Blocks and adds text can make the bound smaller and
 * the stored form larger.
 */
export function chapterTakes(before: readonly ManuscriptParagraph[], after: readonly ManuscriptParagraph[]): boolean {
  if (chapterBound(after, quickJsonBytes) <= CHAPTER_STORED_MAX_BYTES
    || chapterBound(after) <= CHAPTER_STORED_MAX_BYTES) return true;
  return after.length <= before.length && textBytes(after, jsonBytes) <= textBytes(before, jsonBytes)
    && looksArePart(before, after)
    && (!storedAsText(after) || textBytes(after, utf8Bytes) <= textBytes(before, utf8Bytes));
}

/**
 * The limit that an edit of the Chapter `before` passes with `heads` known heads of open Proposals, or `undefined` when
 * one Author Edit and the Chapter can have it.
 */
export function chapterEditLimit(heads: number, before: readonly ManuscriptParagraph[], edit: CapturedManuscriptEdit)
  : EditLimit | undefined {
  if (!authorEditFits([authorEditUnitOf(edit)], heads)) return "edit";
  return chapterTakes(before, edit.resultingBlocks) ? undefined : "chapter";
}

/**
 * The limit of the steps of a catch-up from the Chapter `current`: one Author Edit has all the steps, and the Chapter
 * after each step passes the rule of the Chapter.
 */
export function catchUpLimit(heads: number, current: readonly ManuscriptParagraph[],
  steps: readonly CapturedManuscriptEdit[]): EditLimit | undefined {
  if (!authorEditFits(steps.map(authorEditUnitOf), heads)) return "edit";
  return steps.every((step) => chapterTakes(current, step.resultingBlocks)) ? undefined : "chapter";
}

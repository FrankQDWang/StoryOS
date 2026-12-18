import assert from "node:assert/strict";
import { test } from "vitest";

import type { ApplyAuthorEditRequest, AuthorEditUnit }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_OPERATIONS } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE }
  from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import {
  AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES,
  AUTHOR_EDIT_MAX_WIRE_BODY_BYTES,
  AUTHOR_EDIT_REQUEST_ROOM_BYTES,
  CHAPTER_STORED_MAX_BYTES,
  PROPOSAL_HEAD_BYTES,
  authorEditFits,
  authorEditRequestBound,
  authorEditUnitOf,
  candidateEditLimit,
  candidateUnit,
  chapterBound,
  chapterEditLimit,
} from "../../src/author-edit-limit.ts";
import { SECURITY_POLICY_REVISION } from "../../src/client-identity.ts";
import type { CapturedManuscriptEdit, ContiguousReplacementPrimitive, ManuscriptParagraph }
  from "../../src/manuscript-doc.ts";

// ADR 0136: the page measures upper bounds of one Author Edit and of the stored Chapter. A bound is never smaller than
// the real number, and the page refuses an edit only above the limit of the bound.

const BLOCK = "018f0000-0000-7001-8000-000000002389";
const id = (index: number) => `018f0000-0000-7001-8000-2389${index.toString(16).padStart(8, "0")}`;
/** The largest number of a coordinate, and the largest sequence of the Journal as the request writes it. */
const LARGEST = Number.MAX_SAFE_INTEGER;
const LARGEST_SEQUENCE = "18446744073709551615";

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
const block = (blockId: string, text: string, kind: "paragraph" | "heading" = "paragraph"): ManuscriptParagraph =>
  ({ manuscript_block_id: blockId, text, block_kind: kind });
/** An edit of the Chapter whose result is `blocks`. */
const resulting = (blocks: ManuscriptParagraph[]): CapturedManuscriptEdit =>
  ({ ...replace("a"), resultingBlocks: blocks });

/** The units of each kind of primitive with the largest numbers, and the text of a paste. */
const LARGEST_UNITS: AuthorEditUnit[] = [
  { kind: "replace_block_selection", manuscript_block_id: BLOCK, from: LARGEST, to: LARGEST, text: "雨\"\u0001" },
  { kind: "split_block", manuscript_block_id: BLOCK, offset: LARGEST, new_manuscript_block_id: id(1) },
  { kind: "join_blocks", left_manuscript_block_id: BLOCK, right_manuscript_block_id: id(1) },
  { kind: "move_block", manuscript_block_id: BLOCK, to_index: LARGEST },
  { kind: "retype_block", manuscript_block_id: BLOCK, block_kind: "paragraph" },
  { kind: "replace_selection", from: LARGEST, to: LARGEST, text: "雨\"\u0001" },
  { kind: "set_first_line", manuscript_block_id: BLOCK, first_line: "indented" },
].map((primitive) => ({ normalized_primitives: [primitive as AuthorEditUnit["normalized_primitives"][number]],
  selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: LARGEST, to: LARGEST } }));

/** The request that the freeze sends with `units`, from the fields of a Session that names `heads` heads. */
function request(units: AuthorEditUnit[], heads: number, candidate: boolean): ApplyAuthorEditRequest {
  return {
    command_schema: RELEASE_1_OPERATIONS.applyAuthorEdit.requestSchema,
    client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
    security_policy_revision: SECURITY_POLICY_REVISION, correlation_id: id(2), editor_session_id: id(3),
    chapter_id: id(4), expected_authoritative_revision_id: id(5),
    expected_proposal_head_revision_ids: Array.from({ length: heads }, (_, index) => id(100 + index)),
    ...(candidate ? { proposal_target: { proposal_id: id(6), operation_id: id(7), revision_id: id(8),
      manuscript_block_id: BLOCK } } : {}),
    target_refs: [`manuscript:${id(4)}`], observed_ownership_partition: candidate ? "mixed" : "authoritative",
    editor_contract_revision: "storyos.editor-contract.release-1.v3", undo_group_id: id(9),
    completed_intent_record_id: id(10), local_intent_sequence: LARGEST_SEQUENCE, author_edit_units: units,
  };
}

// The fields of each source: a Session of the Chapter names no head, an Arriving Chapter has no Session yet and the
// page knows no head, a rebind gives new IDs of the same length, and an input into a candidate names the heads that its
// candidate shows.
test.each([
  { source: "a Session of the Chapter", known: 0, heads: 0, candidate: false },
  { source: "an Arriving Chapter", known: 0, heads: 0, candidate: false },
  { source: "a Session after a rebind", known: 0, heads: 0, candidate: false },
  { source: "an input into a candidate with one head", known: 1, heads: 1, candidate: true },
  { source: "an input into a candidate with 800 heads", known: 800, heads: 800, candidate: true },
  { source: "a head that the page does not know", known: 0, heads: 1, candidate: true },
])("the bound of a request is not smaller than the request of $source", ({ known, heads, candidate }) => {
  // 240 units: one of each kind and the rest replacements. And one unit of 2,000 splits, the longest primitive.
  const splits: AuthorEditUnit = { ...LARGEST_UNITS[1]!, normalized_primitives: Array.from({ length: 2000 },
    () => LARGEST_UNITS[1]!.normalized_primitives[0]!) };
  for (const units of [[...LARGEST_UNITS, ...Array.from({ length: 240 - LARGEST_UNITS.length }, () => LARGEST_UNITS[0]!)], [splits]]) {
    const sent = request(units, heads, candidate);
    assert.ok(bytes(sent) <= authorEditRequestBound(units, known), `${bytes(sent)}`);
  }
});

test("the fields outside the units are below 2 KiB, and the rest of the room holds about 800 heads", () => {
  const fields = bytes(request([], 0, true));
  assert.deepEqual({ fields: fields < 2048,
    heads: Math.floor((AUTHOR_EDIT_REQUEST_ROOM_BYTES - 2048) / PROPOSAL_HEAD_BYTES) }, { fields: true, heads: 787 });
});

test("an Author Edit has 2,000 primitives or less", () => {
  assert.deepEqual([AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES - 1, AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES].map((splits) =>
    chapterEditLimit(0, [], paste("", splits))), [undefined, "edit"]);
});

test("the bound of a request counts the JSON of its text, with quotes and control characters", () => {
  // JSON writes a double quote in 2 bytes and a control character in 6.
  const bound = (text: string) => authorEditRequestBound([authorEditUnitOf(replace(text))], 0);
  const fill = (text: string) => `${text}${"a".repeat(AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - bound(text))}`;
  const texts = [fill("\"".repeat(200_000)), fill("\u0001".repeat(100_000)), fill(""), fill("雨".repeat(100_000))];
  assert.deepEqual(texts.flatMap((text) => [bound(text), chapterEditLimit(0, [], replace(text)),
    chapterEditLimit(0, [], replace(`${text}a`))]), texts.flatMap(() => [AUTHOR_EDIT_MAX_WIRE_BODY_BYTES, undefined,
    "edit"]));
});

test("the bound of a paste counts each primitive", () => {
  const bound = (text: string) => authorEditRequestBound([authorEditUnitOf(paste(text, 1999))], 0);
  const text = "a".repeat(AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - bound(""));
  assert.deepEqual([bound(text), chapterEditLimit(0, [], paste(text, 1999)),
    chapterEditLimit(0, [], paste(`${text}a`, 1999))], [AUTHOR_EDIT_MAX_WIRE_BODY_BYTES, undefined, "edit"]);
});

test("each known head of an open Proposal counts in the bound of the request", () => {
  const text = "a".repeat(AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - authorEditRequestBound([authorEditUnitOf(replace(""))], 0));
  const unit = authorEditUnitOf(replace(text));
  assert.deepEqual([chapterEditLimit(0, [], replace(text)), chapterEditLimit(1, [], replace(text)),
    authorEditRequestBound([unit], 64) - authorEditRequestBound([unit], 0)], [undefined, "edit", 64 * 39]);
});

// The JSON of the first text is 16 bytes: the quotes, 雨 and 夜 in 3 bytes each, \" in 2, and \u0001 in 6. The Core
// test `the_bound_of_the_web_client_is_not_smaller_than_the_stored_form` proves the bound of the Chapter.
test("the bound of a Chapter is the JSON of each text and 128 bytes for each Block and for the Chapter", () => {
  assert.deepEqual([chapterBound([]), chapterBound([block(id(10), "雨\"夜\u0001")]),
    chapterBound([block(id(10), "雨\"夜\u0001"), block(id(11), "渡口", "heading")])], [128, 128 + 128 + 16,
    128 + 128 + 16 + 128 + 8]);
});

const FULL = (() => {
  const head = [block(id(20), "雨夜。")];
  const text = "\"".repeat(Math.floor((CHAPTER_STORED_MAX_BYTES - chapterBound([...head, block(id(21), "")])) / 2));
  return [...head, block(id(21), `${text}${"a".repeat(CHAPTER_STORED_MAX_BYTES
    - chapterBound([...head, block(id(21), text)]))}`)];
})();
const withText = (text: string) => [FULL[0]!, block(id(21), text)];
/** A Chapter of two paragraphs above the bound. */
const over = () => withText(`${FULL[1]!.text}abcdef`);

test("the page takes a Chapter whose bound is 1 MiB and not one byte more", () => {
  assert.deepEqual([chapterBound(FULL), chapterEditLimit(0, [], resulting(FULL)),
    chapterEditLimit(0, FULL, resulting(withText(`${FULL[1]!.text}a`)))],
  [CHAPTER_STORED_MAX_BYTES, undefined, "chapter"]);
});

// #2389: a Chapter above the limit of the bound can become smaller step by step. An edit that removes Blocks and adds
// text makes the bound smaller and the stored form larger (the store has about 96 bytes for a Block, the bound 130), so
// it does not pass.
test("an edit that adds no Block and no byte of the texts passes above the limit", () => {
  const over = withText(`${FULL[1]!.text}abcdef`);
  const empty = [block(id(30), ""), block(id(31), "")];
  const limits = [withText(`${FULL[1]!.text}abcde`), withText(`${FULL[1]!.text}abcdeg`),
    withText(`${FULL[1]!.text}abcdefg`), []].map((after) => chapterEditLimit(0, over, resulting(after)));
  const joined = [[...over, ...empty], withText(`${FULL[1]!.text}abcdef${"a".repeat(64)}`)] as const;
  const removed = [[...over, ...empty], over] as const;
  assert.deepEqual({ over: chapterBound(over) > CHAPTER_STORED_MAX_BYTES, limits,
    smallerBound: chapterBound(joined[1]) < chapterBound(joined[0]),
    joined: chapterEditLimit(0, joined[0], resulting(joined[1])),
    removed: chapterEditLimit(0, removed[0], resulting(removed[1])) },
  { over: true, limits: [undefined, undefined, "chapter", undefined], smallerBound: true, joined: "chapter",
    removed: undefined });
});

// #2389: above the bound, an edit that adds no text can still make the stored form larger: a first line, a heading that
// becomes a paragraph, and a Chapter of one plain paragraph, which the Core stores as its text and not in the JSON form. A join
// with no new text passes.
test.each([
  { name: "a first line", before: over(), after: [{ ...over()[0]!, first_line: "indented" as const }, over()[1]!],
    limit: "chapter" },
  { name: "a heading that becomes a paragraph", before: [{ ...over()[0]!, block_kind: "heading" as const }, over()[1]!],
    after: over(), limit: "chapter" },
  { name: "a quote of one plain paragraph that becomes two letters", before: [block(id(21), `"${over()[1]!.text}${"a".repeat(200)}`)],
    after: [block(id(21), `ab${over()[1]!.text}${"a".repeat(200)}`)], limit: "chapter" },
  { name: "a join with no new text", before: over(), after: [block(id(20), `${over()[0]!.text}${over()[1]!.text}`)],
    limit: undefined },
  // #2395: 删除段落 of the first Block gives it the look of the next Block. The pairs after the edit are a part of the
  // pairs before it, with no regard to the identity of a Block.
  { name: "a delete of a first small heading before a paragraph", before: [{ ...over()[0]!, block_kind: "heading" as const },
    over()[1]!], after: [block(id(20), over()[1]!.text)], limit: undefined },
  { name: "a delete of a first flush paragraph before an indented one",
    before: [{ ...over()[0]!, first_line: "flush" as const }, { ...over()[1]!, first_line: "indented" as const }],
    after: [{ ...block(id(20), over()[1]!.text), first_line: "indented" as const }], limit: undefined },
  { name: "a retype of a paragraph to a small heading", before: over(),
    after: [{ ...over()[0]!, block_kind: "heading" as const }, over()[1]!], limit: "chapter" },
])("an edit above the limit with $name gives the limit $limit", ({ before, after, limit }) => {
  assert.deepEqual([chapterBound(before) > CHAPTER_STORED_MAX_BYTES, chapterEditLimit(0, before, resulting(after))],
    [true, limit]);
});

test("an input into a candidate passes the limit of one request with the heads of its candidate", () => {
  const text = "a".repeat(AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - authorEditRequestBound([candidateUnit(0, 0, "")], 2));
  assert.deepEqual([2, 3].map((heads) => authorEditFits([candidateUnit(0, 0, text)], heads)), [true, false]);
});

// The Local Edit Journal keeps the whole candidate text, and no Chapter of the store can have a text above its limit.
test("an input into a candidate passes when its candidate text is in the limit of the Chapter", () => {
  const chinese = "中".repeat(Math.floor(CHAPTER_STORED_MAX_BYTES / 3));
  assert.deepEqual([
    "a".repeat(CHAPTER_STORED_MAX_BYTES),
    "a".repeat(CHAPTER_STORED_MAX_BYTES + 1),
    `${chinese}a`,
    `${chinese}中`,
  ].map((result) => candidateEditLimit(1, 0, 0, "a", result)), [undefined, "chapter", undefined, "chapter"]);
});

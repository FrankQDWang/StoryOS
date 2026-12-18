import assert from "node:assert/strict";
import { test } from "vitest";

import {
  AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES,
  AUTHOR_EDIT_MAX_WIRE_BODY_BYTES,
  CHAPTER_STORED_MAX_BYTES,
  authorEditRequest,
  authorEditUnitOf,
  candidateEditLimit,
  chapterEditLimit,
  chapterFitsStore,
  storedChapterBytes,
  type AuthorEditRequestFields,
} from "../../src/author-edit-limit.ts";
import type { CapturedManuscriptEdit, ContiguousReplacementPrimitive, ManuscriptParagraph }
  from "../../src/manuscript-doc.ts";

// ADR 0136: the limits of one Author Edit and of the stored Chapter at their exact boundary.

const BLOCK = "018f0000-0000-7001-8000-000000002389";
const id = (index: number) => `018f0000-0000-7001-8000-2389${index.toString(16).padStart(8, "0")}`;
/** The fields of a request with `heads` open Proposal heads. */
const fields = (heads = 0): AuthorEditRequestFields => ({
  command_schema: "storyos.command.apply-author-edit.request.v3", client_contract_revision: "storyos.web-client.release-1.v3",
  security_policy_revision: "storyos.security-policy.release-1.v1", correlation_id: id(1), editor_session_id: id(2),
  chapter_id: id(3), expected_authoritative_revision_id: id(4),
  expected_proposal_head_revision_ids: Array.from({ length: heads }, (_, index) => id(100 + index)),
  target_refs: [`manuscript:${id(3)}`], observed_ownership_partition: heads === 0 ? "authoritative" : "mixed",
  editor_contract_revision: "storyos.editor-contract.release-1.v3", undo_group_id: id(5),
  completed_intent_record_id: id(6), local_intent_sequence: "12",
});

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
/** The UTF-8 bytes of the request of `edit` with `heads` open Proposal heads. */
const requestBytes = (edit: CapturedManuscriptEdit, heads = 0) =>
  bytes(authorEditRequest(fields(heads), [authorEditUnitOf(edit)]));
const block = (blockId: string, text: string, kind: "paragraph" | "heading" = "paragraph"): ManuscriptParagraph =>
  ({ manuscript_block_id: blockId, text, block_kind: kind });

test("an Author Edit has 2,000 primitives or less", () => {
  assert.deepEqual([AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES - 1, AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES].map((splits) =>
    chapterEditLimit(fields(), paste("", splits))), [undefined, "edit"]);
});

test("the size of one replacement is the JSON of its whole request, with quotes and control characters", () => {
  // JSON writes a double quote in 2 bytes and a control character in 6.
  const room = AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - requestBytes(replace(""));
  const quotes = "\"".repeat(Math.floor(room / 2));
  const controls = "\u0001".repeat(Math.floor(room / 6));
  const fill = (text: string) => `${text}${"a".repeat(AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - requestBytes(replace(text)))}`;
  assert.deepEqual([fill(quotes), fill(controls)].flatMap((text) => [requestBytes(replace(text)),
    chapterEditLimit(fields(), replace(text)), chapterEditLimit(fields(), replace(`${text}a`))]),
  [AUTHOR_EDIT_MAX_WIRE_BODY_BYTES, undefined, "edit", AUTHOR_EDIT_MAX_WIRE_BODY_BYTES, undefined, "edit"]);
});

test("the size of a paste is the JSON of its whole request", () => {
  const controls = "\u0001".repeat(Math.floor((AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - requestBytes(paste("", 1999))) / 6));
  const text = `${controls}${"a".repeat(AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - requestBytes(paste(controls, 1999)))}`;
  assert.deepEqual([chapterEditLimit(fields(), paste(text, 1999)), chapterEditLimit(fields(), paste(`${text}a`, 1999))],
    [undefined, "edit"]);
});

// #2389 item 4: the list of open Proposal heads has no limit of its own, so the request measures it.
test("the open Proposal heads of the Chapter count in the size of the request", () => {
  const text = "a".repeat(AUTHOR_EDIT_MAX_WIRE_BODY_BYTES - requestBytes(replace("")));
  assert.deepEqual([chapterEditLimit(fields(), replace(text)), chapterEditLimit(fields(64), replace(text)),
    requestBytes(replace(text), 64) - requestBytes(replace(text))],
  // Each head is a quoted UUID with a comma between two heads, and "mixed" is 8 bytes shorter than "authoritative".
  [undefined, "edit", 64 * 38 + 63 - 8]);
});

// The Core test `stored_chapter_payload_has_the_bytes_that_the_web_client_measures` has the same Blocks and bytes.
test("the stored size of a Chapter is its raw text for one paragraph, and the versioned payload for more Blocks", () => {
  const two = [block(id(10), "雨\"夜\u0001"), block(id(11), "渡口", "heading")];
  const versioned = "{\"format\":\"storyos.manuscript-payload.v1\",\"schema_version\":1,\"coordinate_version\":1,\"blocks\":[]}";
  assert.deepEqual([storedChapterBytes([block(id(10), "雨\"夜\u0001")]), storedChapterBytes(two),
    storedChapterBytes([block(id(10), versioned)]), storedChapterBytes([block(id(10), "渡口", "heading")])],
  [8, 309, 299, 197]);
});

test("the store holds a Chapter of 1 MiB and not one byte more", () => {
  const head = [block(id(20), "雨夜。")];
  const text = "\"".repeat(Math.floor((CHAPTER_STORED_MAX_BYTES - storedChapterBytes([...head, block(id(21), "")])) / 2));
  const full = [...head, block(id(21), `${text}${"a".repeat(CHAPTER_STORED_MAX_BYTES
    - storedChapterBytes([...head, block(id(21), text)]))}`)];
  const over = [...head, block(id(21), `${full[1]!.text}a`)];
  const edit = (blocks: ManuscriptParagraph[]): CapturedManuscriptEdit => ({ ...replace("a"), resultingBlocks: blocks });
  assert.deepEqual([storedChapterBytes(full), chapterFitsStore(full), chapterFitsStore(over),
    chapterEditLimit(fields(), edit(full)), chapterEditLimit(fields(), edit(over))],
  [CHAPTER_STORED_MAX_BYTES, true, false, undefined, "chapter"]);
});

test("an input into a candidate is too large for one Author Edit or for its Block as a Chapter", () => {
  const candidate = (text: string, resultingText = text) => candidateEditLimit(fields(1),
    { blockId: BLOCK, from: 0, to: 0, text, resultingText });
  assert.deepEqual([candidate("雨"), candidate("\"".repeat(600_000), "\""), candidate("雨", "a".repeat(1_048_577)),
    candidate("雨", "a".repeat(1_048_576))], [undefined, "edit", "chapter", undefined]);
});

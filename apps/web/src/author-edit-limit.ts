import type { ApplyAuthorEditRequest, AuthorEditUnit }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CapturedManuscriptEdit, ManuscriptParagraph } from "./manuscript-doc.ts";

// The limits of one Author Edit and of the stored Chapter (ADR 0136). The Server and the Core own the same values.
export const AUTHOR_EDIT_MAX_UNITS = 240;
/** The primitives of all units of one Author Edit (ADR 0136). */
export const AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES = 2000;
export const AUTHOR_EDIT_MAX_WIRE_BODY_BYTES = 1024 * 1024;
/** The largest stored form of one Chapter, in bytes: `CHAPTER_STORED_MAX_BYTES` of the Core. */
export const CHAPTER_STORED_MAX_BYTES = 1024 * 1024;
const VERSIONED_PAYLOAD_FORMAT = "storyos.manuscript-payload.v1";
const COORDINATE_PROFILE = "storyos.editor.utf16-code-unit.v1";

/** The limit that an edit passes: the size of one Author Edit, or the size of the stored Chapter. */
export type EditLimit = "edit" | "chapter";

/** The fields of an Author Edit request apart from its units. */
export type AuthorEditRequestFields = Omit<ApplyAuthorEditRequest, "author_edit_units">;

const encoder = new TextEncoder();
const utf8Bytes = (text: string) => encoder.encode(text).byteLength;
const textOf = (primitive: AuthorEditUnit["normalized_primitives"][number]) => "text" in primitive ? primitive.text : "";

/**
 * The fields of a request when the editor has no writing controller, as an Arriving Chapter before its hand-over. The
 * Local Edit Journal and the freeze measure the real request again.
 */
export const NO_SESSION_FIELDS: AuthorEditRequestFields = {
  command_schema: "", client_contract_revision: "", security_policy_revision: "", correlation_id: "",
  editor_session_id: "", chapter_id: "", expected_authoritative_revision_id: "", expected_proposal_head_revision_ids: [],
  target_refs: [], observed_ownership_partition: "", editor_contract_revision: "", undo_group_id: "",
  completed_intent_record_id: "", local_intent_sequence: "",
};

/** The request of an Author Edit: the freeze sends it, and the limit measures it. */
export function authorEditRequest(fields: AuthorEditRequestFields, units: AuthorEditUnit[]): ApplyAuthorEditRequest {
  return { ...fields, author_edit_units: units };
}

/**
 * True when one Author Edit can have `units` with `fields`: the count of its units and of their primitives, and the
 * UTF-8 bytes of its request. A short request is not encoded: JSON writes a UTF-16 code unit in 6 bytes or less, a
 * primitive has less than 256 bytes apart from its text, and a unit less than 192 bytes apart from its primitives.
 */
export function authorEditFits(fields: AuthorEditRequestFields, units: AuthorEditUnit[]): boolean {
  const primitives = units.flatMap((unit) => unit.normalized_primitives);
  if (units.length > AUTHOR_EDIT_MAX_UNITS || primitives.length > AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES) return false;
  const envelope = utf8Bytes(JSON.stringify(authorEditRequest(fields, [])));
  const textUnits = primitives.reduce((length, primitive) => length + textOf(primitive).length, 0);
  if (envelope + textUnits * 6 + primitives.length * 256 + units.length * 192 <= AUTHOR_EDIT_MAX_WIRE_BODY_BYTES) {
    return true;
  }
  return utf8Bytes(JSON.stringify(authorEditRequest(fields, units))) <= AUTHOR_EDIT_MAX_WIRE_BODY_BYTES;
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
    case "contiguous_replacement": return unit(edit.primitives, edit.from, edit.to);
  }
}

/** The unit of an input into the text of a candidate. */
export function candidateUnit(from: number, to: number, text: string): AuthorEditUnit {
  return { normalized_primitives: [{ kind: "replace_selection", from, to, text }],
    selection_snapshot: { coordinate_profile: COORDINATE_PROFILE, from, to } };
}

const kindOf = (block: ManuscriptParagraph) => block.block_kind ?? "paragraph";

function isVersionedPayload(text: string): boolean {
  if (!text.startsWith("{")) return false;
  try {
    const value = JSON.parse(text) as { format?: unknown; schema_version?: unknown; coordinate_version?: unknown;
      blocks?: unknown };
    return value.format === VERSIONED_PAYLOAD_FORMAT && value.schema_version === 1 && value.coordinate_version === 1
      && Array.isArray(value.blocks);
  } catch {
    return false;
  }
}

/**
 * The UTF-8 bytes of the stored form of the Chapter of `blocks`, as `stored_chapter_payload` of the Core encodes it:
 * one paragraph is its raw text, and other Chapters are a versioned payload. The order of the keys does not change the
 * size, and the Core escapes the text as JSON does here.
 */
export function storedChapterBytes(blocks: readonly ManuscriptParagraph[]): number {
  const text = blocks[0]?.text ?? "";
  if (blocks.length <= 1 && blocks.every((block) => kindOf(block) === "paragraph") && !isVersionedPayload(text)) {
    return utf8Bytes(text);
  }
  return utf8Bytes(JSON.stringify({ format: VERSIONED_PAYLOAD_FORMAT, schema_version: 1, coordinate_version: 1,
    blocks: blocks.map((block) => ({ manuscript_block_id: block.manuscript_block_id, block_kind: kindOf(block),
      text: block.text })) }));
}

/**
 * True when the store holds the Chapter of `blocks` (`chapter_fits_store` of the Core). A Chapter far below the limit
 * is not encoded: JSON writes a UTF-16 code unit in 6 bytes or less, and the fields of one Block are below 128 bytes.
 */
export function chapterFitsStore(blocks: readonly ManuscriptParagraph[]): boolean {
  const textUnits = blocks.reduce((length, block) => length + block.text.length, 0);
  if (textUnits * 6 + (blocks.length + 1) * 128 <= CHAPTER_STORED_MAX_BYTES) return true;
  return storedChapterBytes(blocks) <= CHAPTER_STORED_MAX_BYTES;
}

/** The limit that an edit of the Chapter passes, or `undefined` when one Author Edit and the Chapter can have it. */
export function chapterEditLimit(fields: AuthorEditRequestFields, edit: CapturedManuscriptEdit)
  : EditLimit | undefined {
  if (!authorEditFits(fields, [authorEditUnitOf(edit)])) return "edit";
  return chapterFitsStore(edit.resultingBlocks) ? undefined : "chapter";
}

/**
 * The limit that an input into the text of a candidate passes. The candidate text becomes the text of its Block at an
 * Acceptance, so a text that the store cannot hold as a Chapter is too large.
 */
export function candidateEditLimit(fields: AuthorEditRequestFields,
  edit: { blockId: string; from: number; to: number; text: string; resultingText: string }): EditLimit | undefined {
  if (!authorEditFits(fields, [candidateUnit(edit.from, edit.to, edit.text)])) return "edit";
  return chapterFitsStore([{ manuscript_block_id: edit.blockId, text: edit.resultingText }]) ? undefined : "chapter";
}

/** The limit that the steps of a catch-up pass as one Author Edit, with the Chapter `result` after them. */
export function catchUpLimit(fields: AuthorEditRequestFields, steps: readonly CapturedManuscriptEdit[],
  result: readonly ManuscriptParagraph[]): EditLimit | undefined {
  if (!authorEditFits(fields, steps.map(authorEditUnitOf))) return "edit";
  return chapterFitsStore(result) ? undefined : "chapter";
}

import type { Node } from "@tiptap/pm/model";

import type { AuthorEditPrimitive, FirstLine, ManuscriptBlock }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyAuthorEditPrimitive } from "./author-edit-primitive.ts";
import type { InputOrigin } from "./editor-types.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface ManuscriptParagraph {
  manuscript_block_id: string;
  text: string;
  block_kind?: "paragraph" | "heading";
  /** The first line of a paragraph, absent when the paragraph follows the default of the Project (ADR 0126). */
  first_line?: FirstLine;
}

export type CapturedManuscriptEdit =
  | {
    kind: "replace_block_selection";
    manuscript_block_id: string;
    from: number;
    to: number;
    text: string;
    resultingBody: string;
    resultingBlocks: ManuscriptParagraph[];
  }
  | {
    kind: "split_block";
    manuscript_block_id: string;
    offset: number;
    new_manuscript_block_id: string;
    resultingBody: string;
    resultingBlocks: ManuscriptParagraph[];
  }
  | {
    kind: "join_blocks";
    left_manuscript_block_id: string;
    right_manuscript_block_id: string;
    caret: number;
    resultingBody: string;
    resultingBlocks: ManuscriptParagraph[];
  }
  | {
    kind: "contiguous_replacement";
    primitives: ContiguousReplacementPrimitive[];
    from: number;
    to: number;
    resultingBody: string;
    resultingBlocks: ManuscriptParagraph[];
  }
  | {
    kind: "move_block";
    manuscript_block_id: string;
    to_index: number;
    resultingBody: string;
    resultingBlocks: ManuscriptParagraph[];
  }
  | {
    kind: "retype_block";
    manuscript_block_id: string;
    block_kind: "paragraph" | "heading";
    resultingBody: string;
    resultingBlocks: ManuscriptParagraph[];
  }
  | {
    kind: "set_first_line";
    manuscript_block_id: string;
    /** With no value, the paragraph follows the default of the Project: an undo and a catch-up give this. */
    first_line?: FirstLine;
    resultingBody: string;
    resultingBlocks: ManuscriptParagraph[];
  };

export type ContiguousReplacementPrimitive =
  | {
    kind: "replace_block_selection";
    manuscript_block_id: string;
    from: number;
    to: number;
    text: string;
  }
  | {
    kind: "split_block";
    manuscript_block_id: string;
    offset: number;
    new_manuscript_block_id: string;
  }
  | {
    kind: "join_blocks";
    left_manuscript_block_id: string;
    right_manuscript_block_id: string;
  }
  | {
    kind: "move_block";
    manuscript_block_id: string;
    to_index: number;
  }
  | {
    kind: "retype_block";
    manuscript_block_id: string;
    block_kind: "paragraph" | "heading";
  }
  | {
    kind: "set_first_line";
    manuscript_block_id: string;
    first_line?: FirstLine;
  };

/** The ids of the Blocks that an edit names. */
export function namedBlockIds(edit: CapturedManuscriptEdit | ContiguousReplacementPrimitive): string[] {
  switch (edit.kind) {
    case "contiguous_replacement": return edit.primitives.flatMap(namedBlockIds);
    case "split_block": return [edit.manuscript_block_id, edit.new_manuscript_block_id];
    case "join_blocks": return [edit.left_manuscript_block_id, edit.right_manuscript_block_id];
    default: return [edit.manuscript_block_id];
  }
}

export function flattenChapterBody(blocks: readonly { text: string }[]): string {
  return blocks.map((block) => block.text).join("\n");
}

export function manuscriptBlocksJson(blocks: readonly ManuscriptParagraph[]) {
  return {
    type: "doc",
    content: blocks.map((block) => ({
      type: block.block_kind === "heading" ? "heading" : "paragraph",
      attrs: block.block_kind === "heading"
        ? { id: block.manuscript_block_id, level: 1 }
        : { id: block.manuscript_block_id, ...block.first_line === undefined ? {} : { firstLine: block.first_line } },
      ...(block.text.length === 0 ? {} : { content: [{ type: "text", text: block.text }] }),
    })),
  };
}

export function manuscriptJson(blockId: string, body: string) {
  return manuscriptBlocksJson([{ manuscript_block_id: blockId, text: body }]);
}

function isUtf16Boundary(body: string, offset: number): boolean {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > body.length) return false;
  if (offset === 0 || offset === body.length) return true;
  const prior = body.charCodeAt(offset - 1);
  const next = body.charCodeAt(offset);
  return !(prior >= 0xd800 && prior <= 0xdbff && next >= 0xdc00 && next <= 0xdfff);
}

function paragraphText(paragraph: Node): string | undefined {
  let text = "";
  for (let offset = 0; offset < paragraph.childCount; offset += 1) {
    const child = paragraph.child(offset);
    if (!child.isText || child.marks.length > 0) return undefined;
    text += child.text ?? "";
  }
  return text;
}

export function readManuscriptParagraphs(doc: Node): ManuscriptParagraph[] | undefined {
  if (doc.childCount < 1) return undefined;
  const blocks: ManuscriptParagraph[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < doc.childCount; index += 1) {
    const paragraph = doc.child(index);
    if (paragraph.type.name === "blockProposal") continue;
    if (paragraph.type.name !== "paragraph" && paragraph.type.name !== "heading") {
      return undefined;
    }
    const id: unknown = paragraph.attrs.id;
    const text = paragraphText(paragraph);
    if (typeof id !== "string" || !UUID.test(id) || text === undefined || seen.has(id)) {
      return undefined;
    }
    seen.add(id);
    const firstLine: unknown = paragraph.attrs.firstLine;
    blocks.push({
      manuscript_block_id: id,
      text,
      block_kind: paragraph.type.name === "heading" ? "heading" : "paragraph",
      ...paragraph.type.name === "paragraph" && (firstLine === "indented" || firstLine === "flush")
        ? { first_line: firstLine } : {},
    });
  }
  return blocks;
}

export function paragraphsEqual(
  left: readonly ManuscriptParagraph[],
  right: readonly ManuscriptParagraph[],
): boolean {
  return left.length === right.length
    && left.every((block, index) =>
      block.manuscript_block_id === right[index]?.manuscript_block_id
      && block.text === right[index]?.text
      && (block.block_kind ?? "paragraph") === (right[index]?.block_kind ?? "paragraph")
      && block.first_line === right[index]?.first_line);
}

export function contiguousUtf16Replace(
  before: string,
  after: string,
): { readonly from: number; readonly to: number; readonly text: string; readonly resultingBody: string } | undefined {
  let from = 0;
  const shared = Math.min(before.length, after.length);
  while (from < shared && before.charCodeAt(from) === after.charCodeAt(from)) from += 1;
  if (!isUtf16Boundary(before, from) || !isUtf16Boundary(after, from)) {
    from -= 1;
    if (!isUtf16Boundary(before, from) || !isUtf16Boundary(after, from)) return undefined;
  }
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (beforeEnd > from && afterEnd > from
    && before.charCodeAt(beforeEnd - 1) === after.charCodeAt(afterEnd - 1)) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }
  if (!isUtf16Boundary(before, beforeEnd) || !isUtf16Boundary(after, afterEnd)) {
    beforeEnd += 1;
    afterEnd += 1;
    if (!isUtf16Boundary(before, beforeEnd) || !isUtf16Boundary(after, afterEnd)) {
      return undefined;
    }
  }
  const text = after.slice(from, afterEnd);
  const expected = `${before.slice(0, from)}${text}${before.slice(beforeEnd)}`;
  if (expected !== after) return undefined;
  return { from, to: beforeEnd, text, resultingBody: after };
}

/**
 * The one edit that changes `previous` to `next`, or undefined when no edit does. The primitives of the edit give each
 * Block of `next` with its kind and its first line, so the editor and the Server do not differ.
 */
export function captureManuscriptChange(
  previous: readonly ManuscriptParagraph[],
  next: readonly ManuscriptParagraph[],
): CapturedManuscriptEdit | undefined {
  if (paragraphsEqual(previous, next) || previous.length === 0 || next.length === 0) return undefined;
  for (const capture of [captureBlockChange, encodeContiguousReplacement]) {
    const edit = capture(previous, next);
    if (edit !== undefined && givesBlocks(previous, edit, next)) return edit;
  }
  return undefined;
}

/** The primitives of a captured edit. */
export function editPrimitives(edit: CapturedManuscriptEdit): ContiguousReplacementPrimitive[] {
  if (edit.kind === "contiguous_replacement") return edit.primitives;
  const { resultingBody: _body, resultingBlocks: _blocks, ...primitive } = edit;
  if (primitive.kind === "join_blocks") {
    return [{ kind: "join_blocks", left_manuscript_block_id: primitive.left_manuscript_block_id,
      right_manuscript_block_id: primitive.right_manuscript_block_id }];
  }
  return [primitive];
}

/** True when `edit` changes `previous` to `next`. */
export function givesBlocks(
  previous: readonly ManuscriptParagraph[],
  edit: CapturedManuscriptEdit,
  next: readonly ManuscriptParagraph[],
): boolean {
  const blocks: ManuscriptBlock[] = previous.map((block) => ({ ...block, block_kind: blockKind(block) }));
  try {
    for (const primitive of editPrimitives(edit)) applyAuthorEditPrimitive(blocks, primitive as AuthorEditPrimitive);
  } catch {
    return false;
  }
  return paragraphsEqual(blocks, next);
}

/** The edit of one primitive that changes `previous` to `next`. */
function captureBlockChange(
  previous: readonly ManuscriptParagraph[],
  next: readonly ManuscriptParagraph[],
): CapturedManuscriptEdit | undefined {
  if (next.length === previous.length) {
    let changed = -1;
    let identitiesMatch = true;
    for (let index = 0; index < previous.length; index += 1) {
      const before = previous[index];
      const after = next[index];
      if (before === undefined || after === undefined) return undefined;
      if (before.manuscript_block_id !== after.manuscript_block_id) {
        identitiesMatch = false;
        break;
      }
      if (before.text === after.text) continue;
      if (changed !== -1) {
        identitiesMatch = false;
        break;
      }
      changed = index;
    }
    if (identitiesMatch && changed !== -1) {
      const before = previous[changed]!;
      const after = next[changed]!;
      const replace = contiguousUtf16Replace(before.text, after.text);
      if (replace === undefined) return undefined;
      const resultingBlocks = next.map((block) => ({ ...block }));
      return {
        kind: "replace_block_selection",
        manuscript_block_id: before.manuscript_block_id,
        from: replace.from,
        to: replace.to,
        text: replace.text,
        resultingBlocks,
        resultingBody: flattenChapterBody(resultingBlocks),
      };
    }
  }
  if (next.length === previous.length + 1) {
    for (let index = 0; index < previous.length; index += 1) {
      const before = previous[index]!;
      const left = next[index];
      const right = next[index + 1];
      if (left === undefined || right === undefined) return undefined;
      if (left.manuscript_block_id !== before.manuscript_block_id) continue;
      if (right.manuscript_block_id === before.manuscript_block_id) continue;
      if (left.text + right.text !== before.text) continue;
      const prefix = previous.slice(0, index);
      const suffix = previous.slice(index + 1);
      const nextPrefix = next.slice(0, index);
      const nextSuffix = next.slice(index + 2);
      if (!paragraphsEqual(prefix, nextPrefix) || !paragraphsEqual(suffix, nextSuffix)) {
        continue;
      }
      if (next.some((block, blockIndex) =>
        blockIndex !== index + 1 && block.manuscript_block_id === right.manuscript_block_id)) {
        continue;
      }
      const resultingBlocks = next.map((block) => ({ ...block }));
      return {
        kind: "split_block",
        manuscript_block_id: before.manuscript_block_id,
        offset: left.text.length,
        new_manuscript_block_id: right.manuscript_block_id,
        resultingBlocks,
        resultingBody: flattenChapterBody(resultingBlocks),
      };
    }
  }
  if (next.length === previous.length - 1) {
    for (let index = 0; index < next.length; index += 1) {
      const left = previous[index];
      const right = previous[index + 1];
      const joined = next[index];
      if (left === undefined || right === undefined || joined === undefined) return undefined;
      if (joined.manuscript_block_id !== left.manuscript_block_id) continue;
      if (joined.text !== left.text + right.text || blockKind(joined) !== blockKind(left)
        || joined.first_line !== left.first_line) continue;
      const prefix = previous.slice(0, index);
      const suffix = previous.slice(index + 2);
      const nextPrefix = next.slice(0, index);
      const nextSuffix = next.slice(index + 1);
      if (!paragraphsEqual(prefix, nextPrefix) || !paragraphsEqual(suffix, nextSuffix)) {
        continue;
      }
      const resultingBlocks = next.map((block) => ({ ...block }));
      return {
        kind: "join_blocks",
        left_manuscript_block_id: left.manuscript_block_id,
        right_manuscript_block_id: right.manuscript_block_id,
        caret: left.text.length,
        resultingBlocks,
        resultingBody: flattenChapterBody(resultingBlocks),
      };
    }
  }
  const moved = captureMove(previous, next);
  if (moved !== undefined) return moved;
  const retyped = captureRetype(previous, next);
  if (retyped !== undefined) return retyped;
  return captureSetFirstLine(previous, next);
}

function blockKind(block: ManuscriptParagraph): "paragraph" | "heading" {
  return block.block_kind ?? "paragraph";
}

function captureMove(
  previous: readonly ManuscriptParagraph[],
  next: readonly ManuscriptParagraph[],
): CapturedManuscriptEdit | undefined {
  if (previous.length !== next.length || previous.length < 2) return undefined;
  const previousById = new Map(
    previous.map((block) => [block.manuscript_block_id, block] as const),
  );
  if (next.some((block) => {
    const before = previousById.get(block.manuscript_block_id);
    return before === undefined
      || before.text !== block.text
      || blockKind(before) !== blockKind(block);
  })) {
    return undefined;
  }
  if (previous.every((block, index) =>
    block.manuscript_block_id === next[index]?.manuscript_block_id)) {
    return undefined;
  }
  const movedId = next.find((block, index) =>
    block.manuscript_block_id !== previous[index]?.manuscript_block_id)?.manuscript_block_id;
  if (movedId === undefined) return undefined;
  const fromIndex = previous.findIndex((block) => block.manuscript_block_id === movedId);
  const toIndex = next.findIndex((block) => block.manuscript_block_id === movedId);
  if (fromIndex < 0 || toIndex < 0) return undefined;
  const simulated = previous.map((block) => ({ ...block }));
  const [block] = simulated.splice(fromIndex, 1);
  if (block === undefined) return undefined;
  simulated.splice(toIndex, 0, block);
  if (!paragraphsEqual(simulated, next)) return undefined;
  const resultingBlocks = next.map((item) => ({ ...item }));
  return {
    kind: "move_block",
    manuscript_block_id: movedId,
    to_index: toIndex,
    resultingBlocks,
    resultingBody: flattenChapterBody(resultingBlocks),
  };
}

function captureRetype(
  previous: readonly ManuscriptParagraph[],
  next: readonly ManuscriptParagraph[],
): CapturedManuscriptEdit | undefined {
  if (previous.length !== next.length) return undefined;
  let changed = -1;
  for (let index = 0; index < previous.length; index += 1) {
    const before = previous[index];
    const after = next[index];
    if (before === undefined || after === undefined
      || before.manuscript_block_id !== after.manuscript_block_id
      || before.text !== after.text) {
      return undefined;
    }
    if (blockKind(before) === blockKind(after)) continue;
    if (changed !== -1) return undefined;
    changed = index;
  }
  if (changed === -1) return undefined;
  const after = next[changed]!;
  const resultingBlocks = next.map((block) => ({ ...block }));
  return {
    kind: "retype_block",
    manuscript_block_id: after.manuscript_block_id,
    block_kind: blockKind(after),
    resultingBlocks,
    resultingBody: flattenChapterBody(resultingBlocks),
  };
}

/** A change of the first line of one paragraph, with no other change (ADR 0126). */
function captureSetFirstLine(
  previous: readonly ManuscriptParagraph[],
  next: readonly ManuscriptParagraph[],
): CapturedManuscriptEdit | undefined {
  if (previous.length !== next.length) return undefined;
  let changed: ManuscriptParagraph | undefined;
  for (let index = 0; index < previous.length; index += 1) {
    const before = previous[index]!;
    const after = next[index]!;
    if (before.manuscript_block_id !== after.manuscript_block_id || before.text !== after.text
      || blockKind(before) !== blockKind(after)) return undefined;
    if (before.first_line === after.first_line) continue;
    if (changed !== undefined || blockKind(after) !== "paragraph") return undefined;
    changed = after;
  }
  if (changed === undefined) return undefined;
  const resultingBlocks = next.map((block) => ({ ...block }));
  return {
    kind: "set_first_line",
    manuscript_block_id: changed.manuscript_block_id,
    ...changed.first_line === undefined ? {} : { first_line: changed.first_line },
    resultingBlocks,
    resultingBody: flattenChapterBody(resultingBlocks),
  };
}

function encodeContiguousReplacement(
  previous: readonly ManuscriptParagraph[],
  next: readonly ManuscriptParagraph[],
): CapturedManuscriptEdit | undefined {
  let prefix = 0;
  const shared = Math.min(previous.length, next.length);
  while (prefix < shared && paragraphsEqual([previous[prefix]!], [next[prefix]!])) prefix += 1;
  let suffix = 0;
  while (prefix + suffix < previous.length
    && prefix + suffix < next.length
    && paragraphsEqual([previous.at(-1 - suffix)!], [next.at(-1 - suffix)!])) {
    suffix += 1;
  }
  // A change that does not start at the same block on both sides has the last unchanged block as its anchor (#2382).
  if (prefix > 0 && (prefix + suffix === previous.length || prefix + suffix === next.length
    || previous[prefix]!.manuscript_block_id !== next[prefix]!.manuscript_block_id)) prefix -= 1;
  const prevMiddle = previous.slice(prefix, previous.length - suffix);
  const nextMiddle = next.slice(prefix, next.length - suffix);
  const left = prevMiddle[0];
  const nextLeft = nextMiddle[0];
  if (left === undefined || nextLeft === undefined
    || left.manuscript_block_id !== nextLeft.manuscript_block_id) {
    return undefined;
  }
  const previousIds = new Set(previous.map((block) => block.manuscript_block_id));
  if (nextMiddle.slice(1).some((block) => previousIds.has(block.manuscript_block_id))) return undefined;
  const primitives: ContiguousReplacementPrimitive[] = [];
  let joined = left.text;
  for (const removed of prevMiddle.slice(1)) {
    primitives.push({
      kind: "join_blocks",
      left_manuscript_block_id: left.manuscript_block_id,
      right_manuscript_block_id: removed.manuscript_block_id,
    });
    joined += removed.text;
  }
  const nextJoined = nextMiddle.map((block) => block.text).join("");
  const replace = contiguousUtf16Replace(joined, nextJoined);
  if (replace === undefined) return undefined;
  primitives.push({
    kind: "replace_block_selection",
    manuscript_block_id: left.manuscript_block_id,
    from: replace.from,
    to: replace.to,
    text: replace.text,
  });
  let splitTarget = left.manuscript_block_id;
  for (let index = 1; index < nextMiddle.length; index += 1) {
    const created = nextMiddle[index]!;
    primitives.push({
      kind: "split_block",
      manuscript_block_id: splitTarget,
      offset: nextMiddle[index - 1]!.text.length,
      new_manuscript_block_id: created.manuscript_block_id,
    });
    splitTarget = created.manuscript_block_id;
  }
  // A split makes a paragraph that follows the default. An undo gives a removed Block back with its own form (#2577).
  for (const created of nextMiddle.slice(1)) {
    if (blockKind(created) === "heading") {
      primitives.push({ kind: "retype_block", manuscript_block_id: created.manuscript_block_id, block_kind: "heading" });
    } else if (created.first_line !== undefined) {
      primitives.push({ kind: "set_first_line", manuscript_block_id: created.manuscript_block_id,
        first_line: created.first_line });
    }
  }
  // A Block that takes the place of the Blocks before it keeps its kind (删除段落 on the first Block), and the first
  // line that it showed (ADR 0126). A retype gives no first line.
  let firstLine = left.first_line;
  if (blockKind(nextLeft) !== blockKind(left)) {
    primitives.push({ kind: "retype_block", manuscript_block_id: left.manuscript_block_id,
      block_kind: blockKind(nextLeft) });
    firstLine = undefined;
  }
  if (nextLeft.first_line !== firstLine) {
    primitives.push({ kind: "set_first_line", manuscript_block_id: left.manuscript_block_id,
      ...nextLeft.first_line === undefined ? {} : { first_line: nextLeft.first_line } });
  }
  if (primitives.length <= 1) return undefined;
  const resultingBlocks = next.map((block) => ({ ...block }));
  return {
    kind: "contiguous_replacement",
    primitives,
    from: replace.from,
    to: replace.to,
    resultingBlocks,
    resultingBody: flattenChapterBody(resultingBlocks),
  };
}

export function paragraphsFromPlainTextReplacement(
  blocks: readonly ManuscriptParagraph[],
  startIndex: number,
  startOffset: number,
  endIndex: number,
  endOffset: number,
  text: string,
  mintId: () => string,
): ManuscriptParagraph[] | undefined {
  const start = blocks[startIndex];
  const end = blocks[endIndex];
  if (start === undefined || end === undefined
    || startIndex > endIndex
    || startOffset < 0 || startOffset > start.text.length
    || endOffset < 0 || endOffset > end.text.length) {
    return undefined;
  }
  const head = start.text.slice(0, startOffset);
  const tail = end.text.slice(endOffset);
  const parts = text.split(/\r\n|\n|\r/);
  const prefix = blocks.slice(0, startIndex).map((block) => ({ ...block }));
  const suffix = blocks.slice(endIndex + 1).map((block) => ({ ...block }));
  if (parts.length <= 1) {
    return [
      ...prefix,
      { ...start, text: head + (parts[0] ?? "") + tail },
      ...suffix,
    ];
  }
  return [
    ...prefix,
    { ...start, text: head + parts[0] },
    ...parts.slice(1, -1).map((part) => ({
      manuscript_block_id: mintId(),
      text: part,
    })),
    { manuscript_block_id: mintId(), text: `${parts[parts.length - 1] ?? ""}${tail}` },
    ...suffix,
  ];
}

/** The origin of an edit that puts `text` in the place of a range. */
export function originOfReplacement({ from, to, text }: { from: number; to: number; text: string }): InputOrigin {
  if (text.length === 0 && to > from) return "deletion";
  return to > from ? "selection_replacement" : "typing";
}

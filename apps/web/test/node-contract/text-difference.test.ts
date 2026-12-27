import { expect, test } from "vitest";

import { authorEditUnitOf } from "../../src/author-edit-limit.ts";
import { applyAuthorEditPrimitive } from "../../src/author-edit-primitive.ts";
import { primitiveBlocks } from "../../src/earlier-base-catch-up.ts";
import { captureManuscriptChange, paragraphsEqual, type CapturedManuscriptEdit, type ManuscriptParagraph }
  from "../../src/manuscript-doc.ts";
import { unitsBetween } from "../../src/text-difference.ts";

const TEXTS = ["", "a", "雨", "ab", "渡口。", "x\u{1F600}y"];
const SIZES = [1, 2, 3, 5, 8, 40];
/** Of 5,000 changes, some inputs change nothing, and some short Chapters come again. */
const DIFFERENT = 4_600;

/** The numbers of a fixed seed (mulberry32), so each run of the test has the same cases. */
function numbers(seed: number): (below: number) => number {
  return (below) => {
    seed = seed + 0x6d2b79f5 | 0;
    let mixed = Math.imul(seed ^ seed >>> 15, 1 | seed);
    mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
    return Math.floor(((mixed ^ mixed >>> 14) >>> 0) / 0x100000000 * below);
  };
}
const kindOf = (block: ManuscriptParagraph) => block.block_kind ?? "paragraph";
const chapter = (texts: readonly string[]): ManuscriptParagraph[] => texts.map((text, index) =>
  ({ manuscript_block_id: `b${index + 1}`, block_kind: "paragraph", text }));

/** The Chapter after one input of the author. */
function input(blocks: readonly ManuscriptParagraph[], next: (below: number) => number, moves: boolean, newId: () => string)
  : ManuscriptParagraph[] {
  const result = [...blocks];
  const at = next(blocks.length);
  const block = blocks[at]!;
  const { first_line: firstLine, ...plain } = block;
  const cut = [0, block.text.length, Math.min(1, block.text.length)][next(3)]!;
  const [head, tail] = [block.text.slice(0, cut), block.text.slice(cut)];
  const fresh = (text: string): ManuscriptParagraph => ({ manuscript_block_id: newId(), block_kind: "paragraph", text });
  const kinds = {
    type: () => { result[at] = { ...block, text: head + TEXTS[1 + next(2)]! + tail }; },
    delete: () => { result[at] = { ...block, text: block.text.slice(1) }; },
    split: () => { result.splice(at, 1, { ...block, text: head }, { ...fresh(tail), ...next(3) === 0 ? { first_line: "flush" } : {} }); },
    join: () => {
      const left = blocks[at - 1];
      if (left !== undefined) result.splice(at - 1, 2, { ...left, text: left.text + block.text });
    },
    deleteOverBlocks: () => {
      const last = Math.min(blocks.length - 1, at + next(4));
      result.splice(at, last - at + 1, { ...block, text: head + (last > at ? blocks[last]!.text.slice(1) : "") });
    },
    paste: () => { result.splice(at + 1, 0, ...Array.from({ length: 1 + next(4) }, () => fresh(TEXTS[next(6)]!))); },
    firstLine: () => { if (kindOf(block) === "paragraph") result[at] = firstLine ? plain : { ...plain, first_line: "flush" }; },
    retype: () => { result[at] = { ...plain, block_kind: kindOf(block) === "heading" ? "paragraph" : "heading" }; },
    move: () => { result.splice(next(blocks.length), 0, ...result.splice(at, 1)); },
  };
  const names = Object.keys(kinds) as (keyof typeof kinds)[];
  kinds[names[next(names.length - (moves ? 0 : 1))]!]();
  return result;
}

const requestUnits = (edits: readonly CapturedManuscriptEdit[]) => edits.map(authorEditUnitOf);
const blocksNamed = (edits: readonly CapturedManuscriptEdit[]) =>
  new Set(requestUnits(edits).flatMap((unit) => unit.normalized_primitives.flatMap(primitiveBlocks)));
/** The text that the request of `edits` gives on `before`. */
function resultOf(before: readonly ManuscriptParagraph[], edits: readonly CapturedManuscriptEdit[] | undefined): ManuscriptParagraph[] {
  const blocks = before.map((block) => ({ ...block, block_kind: kindOf(block) }));
  for (const unit of requestUnits(edits ?? [])) for (const primitive of unit.normalized_primitives) applyAuthorEditPrimitive(blocks, primitive);
  return blocks;
}
/** True when the request of `edits` gives `after`, and the last edit has this text too: the limits of a save read it. */
const gives = (before: readonly ManuscriptParagraph[], edits: readonly CapturedManuscriptEdit[] | undefined, after: readonly ManuscriptParagraph[]) =>
  paragraphsEqual(resultOf(before, edits), after) && paragraphsEqual(edits?.at(-1)?.resultingBlocks ?? [], after);

/** Changes 5,000 Chapters by 1 to 8 inputs, and gives each one with the edits that the editor captures of its inputs. */
function* cases(seed: number, moves: boolean) {
  const next = numbers(seed);
  for (let run = 0; run < 5_000; run += 1) {
    let ids = 0;
    const before = chapter(Array.from({ length: SIZES[next(SIZES.length)]! }, () => TEXTS[next(6)]!)).map((block) =>
      next(9) === 0 ? { ...block, block_kind: "heading" as const } : block);
    let after = before;
    const inputs: CapturedManuscriptEdit[] = [];
    for (let left = 1 + next(8); left > 0; left -= 1) {
      const changed = input(after, next, moves, () => `n${ids += 1}`);
      const edit = captureManuscriptChange(after, changed);
      if (edit === undefined) continue;
      inputs.push(edit);
      after = changed;
    }
    if (!paragraphsEqual(before, after)) yield { before, after, inputs };
  }
}

test("one request has the change of many inputs: its result is the text, and it names no other paragraph and has no more edits than the inputs", () => {
  const different = new Set<string>();
  for (const { before, after, inputs } of cases(7, false)) {
    different.add(JSON.stringify([before, after]));
    const units = unitsBetween(before, after);
    const named = blocksNamed(inputs);
    if (gives(before, units, after) && units!.length <= inputs.length && [...blocksNamed(units!)].every((id) => named.has(id))) continue;
    expect({ before, after, units, inputs }).toBeUndefined();
  }
  expect(different.size).toBeGreaterThan(DIFFERENT);
});

test("a change with moves between other inputs has a request that gives the text", () => {
  const different = new Set<string>();
  for (const { before, after } of cases(11, true)) {
    different.add(JSON.stringify([before, after]));
    if (!gives(before, unitsBetween(before, after), after)) expect({ before, after }).toBeUndefined();
  }
  expect(different.size).toBeGreaterThan(DIFFERENT);
});

test("a merged text has a request that gives it: a new paragraph is first, or no paragraph stays", () => {
  const before = chapter(["a", "b", "c"]);
  const added = (id: string): ManuscriptParagraph => ({ manuscript_block_id: id, block_kind: "heading", text: id });
  for (const after of [[added("n1"), ...before], [added("n1"), added("n2"), before[1]!, before[0]!, added("n3")],
    [added("n1")], [added("n1"), added("n2")]]) {
    expect(resultOf(before, unitsBetween(before, after))).toEqual(after);
  }
});

test("the removal of an empty paragraph names only that paragraph and the one before it", () => {
  for (const size of [5, 300]) {
    const before = chapter(Array.from({ length: size }, (_, index) => index === 1 ? "" : `t${index}`));
    expect(requestUnits(unitsBetween(before, before.filter((_, index) => index !== 1))!).map((unit) => unit.normalized_primitives)).toEqual([
      [{ kind: "join_blocks", left_manuscript_block_id: "b1", right_manuscript_block_id: "b2" }]]);
  }
});

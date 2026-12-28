import { expect, it } from "vitest";
import { keptPlaces } from "../../src/kept-caret.ts";

const block = (id: string, text: string) => ({ manuscript_block_id: id, text });
const [a, b, c] = [block("a", "One."), block("b", "Two two."), block("c", "Three.")];

it("keeps each end of a selection in its Block, or puts it where a Block Join puts the caret", () => {
  const rows = [
    { name: "a Block that stays", before: [a, b, c], after: [a, c], at: "c", place: ["c", 1] },
    { name: "a candidate", before: [a, b, c], after: [a, c], at: "proposal:operation", place: ["proposal:operation", 1] },
    { name: "a removed middle Block", before: [a, b, c], after: [a, c], at: "b", place: ["a", 4] },
    { name: "a removed last Block", before: [a, b, c], after: [a, b], at: "c", place: ["b", 8] },
    { name: "a removed first Block", before: [a, b, c], after: [b, c], at: "a", place: ["b", 0] },
    { name: "a split Block before the removal", before: [a, b, c],
      after: [a, block("a2", "One and a half."), c], at: "b", place: ["a2", 15] },
    { name: "the second of two removed Blocks after a changed Block", before: [a, b, c], after: [block("a", "One more.")],
      at: "c", place: ["a", 9] },
    { name: "the only Block, which stays with empty text", before: [a], after: [block("a", "")], at: "a", place: ["a", 1] },
  ];
  expect(rows.map(({ name, before, after, at }) => {
    const place = { owner: at, offset: 1 };
    const { anchor } = keptPlaces({ anchor: place, head: place }, before.map((item) => item.manuscript_block_id), after)!;
    return [name, anchor.owner, anchor.offset];
  })).toEqual(rows.map(({ name, place }) => [name, ...place]));
});

import { expect, it } from "vitest";
import { acceptedRemovalCaret } from "../../src/accepted-removal-caret.ts";

const block = (id: string, text: string) => ({ manuscript_block_id: id, text });
const [a, b, c] = [block("a", "One."), block("b", "Two two."), block("c", "Three.")];

it("gives the caret of a Block Join after an Acceptance that removed Blocks", () => {
  const rows = [
    { name: "a removed middle Block", before: [a, b, c], after: [a, c], removed: ["b"], caret: ["a", 4] },
    { name: "a removed last Block", before: [a, b, c], after: [a, b], removed: ["c"], caret: ["b", 8] },
    { name: "a removed first Block", before: [a, b, c], after: [b, c], removed: ["a"], caret: ["b", 0] },
    { name: "a split Block before the removal", before: [a, b, c],
      after: [a, block("a2", "One and a half."), c], removed: ["b"], caret: ["a2", 15] },
    { name: "two removed Blocks after a changed Block", before: [a, b, c], after: [block("a", "One more.")],
      removed: ["b", "c"], caret: ["a", 9] },
    { name: "the only Block", before: [a], after: [block("a", "")], removed: ["a"], caret: ["a", 0] },
    { name: "no removal", before: [a, b], after: [a, block("b", "Two.")], removed: [], caret: undefined },
  ];
  expect(rows.map(({ name, before, after, removed }) => {
    const caret = acceptedRemovalCaret(before, after, removed);
    return [name, caret === undefined ? undefined : [caret.blockId, caret.offset]];
  })).toEqual(rows.map(({ name, caret }) => [name, caret]));
});

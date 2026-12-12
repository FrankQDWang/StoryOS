import { expect, it } from "vitest";
import { acceptedRemovalCaret } from "../../src/accepted-removal-caret.ts";

const block = (id: string, text: string) => ({ manuscript_block_id: id, text });
const [a, b, c] = [block("a", "One."), block("b", "Two two."), block("c", "Three.")];

it("gives the caret of a Block Join after an Acceptance that removed Blocks", () => {
  const rows = [
    { name: "a removed middle Block", before: [a, b, c], after: [a, c], caret: 5 },
    { name: "a removed last Block", before: [a, b, c], after: [a, b], caret: 15 },
    { name: "a removed first Block", before: [a, b, c], after: [b, c], caret: 1 },
    { name: "two removed Blocks after a changed Block", before: [a, b, c], after: [block("a", "One more.")], caret: 10 },
    { name: "no removed Block", before: [a, b], after: [a, block("b", "")], caret: undefined },
  ];
  expect(rows.map(({ name, before, after }) => [name, acceptedRemovalCaret(before, after)?.anchor]))
    .toEqual(rows.map(({ name, caret }) => [name, caret]));
});

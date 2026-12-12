import { expect, it } from "vitest";
import { acceptedRemovalCaret, reopenWithCaret } from "../../src/accepted-removal-caret.ts";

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

it("keeps the caret of an accepted removal for the next editor part only while the reopen does not fail", async () => {
  const caret = { chapterId: "a", accepted: { blockId: "a", offset: 4 } };
  const newer = { chapterId: "a", accepted: { blockId: "b", offset: 0 } };
  const rows = [
    { name: "a reopen", reopen: async () => "shown", after: caret },
    { name: "a failed reopen", reopen: () => Promise.reject(new Error("no reopen")), after: undefined },
    { name: "a failed reopen after a newer caret", after: newer,
      reopen: (store: { current: unknown }) => { store.current = newer; return Promise.reject(new Error("no reopen")); } },
  ];
  const observed = [];
  for (const { name, reopen } of rows) {
    const store: { current: unknown } = { current: undefined };
    const result = await reopenWithCaret(store, caret, () => reopen(store)).catch((error: Error) => error.message);
    observed.push([name, result, store.current]);
  }
  expect(observed).toEqual([["a reopen", "shown", caret], ["a failed reopen", "no reopen", undefined],
    ["a failed reopen after a newer caret", "no reopen", newer]]);
});

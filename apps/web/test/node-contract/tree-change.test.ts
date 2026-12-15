import { describe, expect, it } from "vitest";

import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import type { GetManuscriptTreeResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { changedTree, type TreeChange } from "../../src/tree-change.ts";

/** A tree of two Volumes: `A` with the Chapters `a1`, `a2`, `a3`, and `B` with no Chapter. */
const TREE: GetManuscriptTreeResponse = {
  ...treeFixture,
  snapshot: { ...treeFixture.snapshot, snapshot_kind: "canonical" },
  tree_revision: "7",
  volumes: [
    { volume_id: "A", title: "Volume A", order: "1", chapters: [
      { chapter_id: "a1", title: "One", order: "1" },
      { chapter_id: "a2", title: "Two", order: "2" },
      { chapter_id: "a3", title: "Three", order: "3" },
    ] },
    { volume_id: "B", title: "Volume B", order: "2", chapters: [] },
  ],
};

/** Each Volume as `identity:title@order`, with its Chapters in the same form. */
const outline = (tree: GetManuscriptTreeResponse) => tree.volumes.map((volume) => [
  `${volume.volume_id}:${volume.title}@${volume.order}`,
  volume.chapters.map((chapter) => `${chapter.chapter_id}:${chapter.title}@${chapter.order}`),
]);

const ROWS: { name: string; change: TreeChange; outline: ReturnType<typeof outline> }[] = [
  { name: "a rename of a Chapter", change: { kind: "rename", item: "chapter", id: "a2", title: "New" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:New@2", "a3:Three@3"]], ["B:Volume B@2", []]] },
  { name: "a rename of a Volume", change: { kind: "rename", item: "volume", id: "B", title: "New" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:Two@2", "a3:Three@3"]], ["B:New@2", []]] },
  { name: "a move up of the last Chapter", change: { kind: "move", item: "chapter", id: "a3", order: "2" },
    outline: [["A:Volume A@1", ["a1:One@1", "a3:Three@2", "a2:Two@3"]], ["B:Volume B@2", []]] },
  { name: "a move down of the first Chapter", change: { kind: "move", item: "chapter", id: "a1", order: "2" },
    outline: [["A:Volume A@1", ["a2:Two@1", "a1:One@2", "a3:Three@3"]], ["B:Volume B@2", []]] },
  { name: "a move up of a Volume", change: { kind: "move", item: "volume", id: "B", order: "1" },
    outline: [["B:Volume B@1", []], ["A:Volume A@2", ["a1:One@1", "a2:Two@2", "a3:Three@3"]]] },
  { name: "a delete of the middle Chapter", change: { kind: "delete", item: "chapter", id: "a2" },
    outline: [["A:Volume A@1", ["a1:One@1", "a3:Three@2"]], ["B:Volume B@2", []]] },
  { name: "a delete of an empty Volume", change: { kind: "delete", item: "volume", id: "B" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:Two@2", "a3:Three@3"]]] },
  { name: "a delete of a Volume with Chapters, which the Server refuses",
    change: { kind: "delete", item: "volume", id: "A" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:Two@2", "a3:Three@3"]], ["B:Volume B@2", []]] },
  { name: "a create of a Chapter at the end of a Volume",
    change: { kind: "create-chapter", volumeId: "A", title: "New", id: "n" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:Two@2", "a3:Three@3", "n:New@4"]], ["B:Volume B@2", []]] },
  { name: "a create of a Chapter before the first Chapter",
    change: { kind: "create-chapter", volumeId: "A", placement: { kind: "before", chapter_id: "a1" }, title: "New",
      id: "n" },
    outline: [["A:Volume A@1", ["n:New@1", "a1:One@2", "a2:Two@3", "a3:Three@4"]], ["B:Volume B@2", []]] },
  { name: "a create of a Chapter after the middle Chapter",
    change: { kind: "create-chapter", volumeId: "A", placement: { kind: "after", chapter_id: "a2" }, title: "New",
      id: "n" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:Two@2", "n:New@3", "a3:Three@4"]], ["B:Volume B@2", []]] },
  { name: "a create of the first Chapter of an empty Volume",
    change: { kind: "create-chapter", volumeId: "B", title: "New", id: "n" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:Two@2", "a3:Three@3"]], ["B:Volume B@2", ["n:New@1"]]] },
  { name: "a create of a Chapter with no identity", change: { kind: "create-chapter", volumeId: "A", title: "New" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:Two@2", "a3:Three@3"]], ["B:Volume B@2", []]] },
  { name: "a create of a Volume", change: { kind: "create-volume", title: "New", id: "C" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:Two@2", "a3:Three@3"]], ["B:Volume B@2", []], ["C:New@3", []]] },
  { name: "a create of a Volume with no identity", change: { kind: "create-volume", title: "New" },
    outline: [["A:Volume A@1", ["a1:One@1", "a2:Two@2", "a3:Three@3"]], ["B:Volume B@2", []]] },
];

describe("the tree after a change that the Server did not confirm (ADR 0123)", () => {
  it.each(ROWS)("gives the tree after $name, with the tree revision of the read", ({ change, outline: expected }) => {
    const changed = changedTree(TREE, change);
    expect({ outline: outline(changed), revision: changed.tree_revision }).toEqual({ outline: expected, revision: "7" });
  });

  it.each(ROWS)("gives the same tree after $name when the tree already has the change", ({ change }) => {
    const once = changedTree(TREE, change);
    expect(outline(changedTree(once, change))).toEqual(outline(once));
  });

  it("changes no item of the input tree", () => {
    const before = JSON.stringify(TREE);
    for (const { change } of ROWS) changedTree(TREE, change);
    expect(JSON.stringify(TREE)).toBe(before);
  });
});

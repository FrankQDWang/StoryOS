import { describe, expect, it } from "vitest";

import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { type AuthorAct, kindOf, nextAfterDelete, type Tree } from "../../src/tree-acts.ts";

// The kinds of the queue (ADR 0164): what the page shows, and what it sends.

/** A tree of two Volumes: `A` with the Chapters `a1`, `a2`, `a3`, and `B` with no Chapter. */
const TREE: Tree = {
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
/** Each Volume as `identity:title@order` with its Chapters in the same form, in one line. */
const outline = (tree: Tree) => tree.volumes.map((volume) => `${volume.volume_id}:${volume.title}@${volume.order} [${
  volume.chapters.map((chapter) => `${chapter.chapter_id}:${chapter.title}@${chapter.order}`).join(" ")}]`).join(" ");
const A = "A:Volume A@1 [a1:One@1 a2:Two@2 a3:Three@3]";
const B = "B:Volume B@2 []";
/** The request without the Project and the tree revision. */
const requestOf = (act: AuthorAct) => {
  const { projectId, expectedTreeRevision, ...request } = kindOf(act).request(TREE, act, "");
  expect([projectId, expectedTreeRevision]).toEqual([TREE.project_scope.project_id, "7"]);
  return request;
};
const ROWS: { name: string; act: AuthorAct; shown: string; request: object }[] = [
  { name: "a rename of a Chapter", act: { kind: "rename", item: "chapter", target: "a2", before: "Two", after: "New" },
    shown: `A:Volume A@1 [a1:One@1 a2:New@2 a3:Three@3] ${B}`,
    request: { kind: "update-chapter", chapterId: "a2", title: "New", order: "2" } },
  { name: "a rename of a Volume", act: { kind: "rename", item: "volume", target: "B", before: "Volume B", after: "New" },
    shown: `${A} B:New@2 []`, request: { kind: "update-volume", volumeId: "B", title: "New", order: "2" } },
  { name: "a move up of the last Chapter", act: { kind: "move", item: "chapter", target: "a3", side: "before", of: "a2" },
    shown: `A:Volume A@1 [a1:One@1 a3:Three@2 a2:Two@3] ${B}`,
    request: { kind: "update-chapter", chapterId: "a3", title: "Three", order: "2" } },
  { name: "a move down of the first Chapter", act: { kind: "move", item: "chapter", target: "a1", side: "after", of: "a2" },
    shown: `A:Volume A@1 [a2:Two@1 a1:One@2 a3:Three@3] ${B}`,
    request: { kind: "update-chapter", chapterId: "a1", title: "One", order: "2" } },
  { name: "a move up of a Volume", act: { kind: "move", item: "volume", target: "B", side: "before", of: "A" },
    shown: "B:Volume B@1 [] A:Volume A@2 [a1:One@1 a2:Two@2 a3:Three@3]",
    request: { kind: "update-volume", volumeId: "B", title: "Volume B", order: "1" } },
  { name: "a move of a Chapter to another Volume", act: { kind: "move-to-volume", target: "a2", volumeId: "B" },
    shown: "A:Volume A@1 [a1:One@1 a3:Three@2] B:Volume B@2 [a2:Two@1]",
    request: { kind: "update-chapter", chapterId: "a2", volumeId: "B", title: "Two", order: "1" } },
  { name: "a delete of the middle Chapter", act: { kind: "delete", item: "chapter", target: "a2" },
    shown: `A:Volume A@1 [a1:One@1 a3:Three@2] ${B}`, request: { kind: "delete-chapter", chapterId: "a2" } },
  { name: "a delete of an empty Volume", act: { kind: "delete", item: "volume", target: "B" },
    shown: A, request: { kind: "delete-volume", volumeId: "B" } },
  { name: "a create of a Chapter at the end", act: { kind: "create-chapter", target: "k", firstBlockId: "f", volumeId: "A", title: "New" },
    shown: `A:Volume A@1 [a1:One@1 a2:Two@2 a3:Three@3 k:New@4] ${B}`,
    request: { kind: "create-chapter", chapterId: "k", firstBlockId: "f", volumeId: "A", placement: undefined, title: "New" } },
  { name: "a create before the first Chapter", act: { kind: "create-chapter", target: "k", firstBlockId: "f", volumeId: "A",
    placement: { kind: "before", chapter_id: "a1" }, title: "New" },
    shown: `A:Volume A@1 [k:New@1 a1:One@2 a2:Two@3 a3:Three@4] ${B}`,
    request: { kind: "create-chapter", chapterId: "k", firstBlockId: "f", volumeId: "A", placement: { kind: "before", chapter_id: "a1" }, title: "New" } },
  { name: "a create after the middle Chapter", act: { kind: "create-chapter", target: "k", firstBlockId: "f", volumeId: "A",
    placement: { kind: "after", chapter_id: "a2" }, title: "New" },
    shown: `A:Volume A@1 [a1:One@1 a2:Two@2 k:New@3 a3:Three@4] ${B}`,
    request: { kind: "create-chapter", chapterId: "k", firstBlockId: "f", volumeId: "A", placement: { kind: "after", chapter_id: "a2" }, title: "New" } },
  { name: "a create in an empty Volume", act: { kind: "create-chapter", target: "k", firstBlockId: "f", volumeId: "B", title: "New" },
    shown: `${A} B:Volume B@2 [k:New@1]`,
    request: { kind: "create-chapter", chapterId: "k", firstBlockId: "f", volumeId: "B", placement: undefined, title: "New" } },
  { name: "a create of a Volume", act: { kind: "create-volume", target: "k", title: "New" },
    shown: `${A} ${B} k:New@3 []`, request: { kind: "create-volume", volumeId: "k", title: "New" } },
];

describe("the kinds of the queue (ADR 0164)", () => {
  it.each(ROWS)("shows and sends $name", ({ act, shown, request }) => {
    const before = JSON.stringify(TREE);
    const kind = kindOf(act);
    const applied = kind.apply(TREE, act);
    expect({ fits: kind.fits(TREE, act), done: kind.done(TREE, act), shown: outline(applied), request: requestOf(act) })
      .toEqual({ fits: true, done: false, shown, request });
    // The state can have the act already, for example from a tree read.
    expect(outline(kind.apply(applied, act))).toBe(shown);
    expect(kind.done(applied, act)).toBe(true);
    expect(JSON.stringify(TREE)).toBe(before);
  });

  it.each<{ name: string; act: AuthorAct }>([
    { name: "a rename of an item with another title", act: { kind: "rename", item: "chapter", target: "a1", before: "X", after: "Y" } },
    { name: "a rename of a deleted item", act: { kind: "rename", item: "volume", target: "x", before: "X", after: "Y" } },
    { name: "a move whose neighbour is deleted", act: { kind: "move", item: "chapter", target: "a1", side: "after", of: "x" } },
    { name: "a move whose item is deleted", act: { kind: "move", item: "chapter", target: "x", side: "after", of: "a1" } },
    { name: "a move to a deleted Volume", act: { kind: "move-to-volume", target: "a1", volumeId: "x" } },
    { name: "a move of a deleted Chapter to another Volume", act: { kind: "move-to-volume", target: "x", volumeId: "B" } },
    { name: "a create beside a deleted Chapter", act: { kind: "create-chapter", target: "k", firstBlockId: "f", volumeId: "A",
      placement: { kind: "after", chapter_id: "x" }, title: "New" } },
    { name: "a create in a deleted Volume", act: { kind: "create-chapter", target: "k", firstBlockId: "f", volumeId: "x", title: "New" } },
  ])("does not fit $name", ({ act }) => {
    expect([kindOf(act).fits(TREE, act), kindOf(act).done(TREE, act)]).toEqual([false, false]);
  });

  it("shows a Volume with Chapters during its delete, because the Server refuses the delete", () => {
    const act: AuthorAct = { kind: "delete", item: "volume", target: "A" };
    expect(outline(kindOf(act).apply(TREE, act))).toBe(`${A} ${B}`);
  });

  it("opens no Chapter after the delete of one that the tree does not have", () => {
    expect([nextAfterDelete(TREE, "a1", TREE), nextAfterDelete(TREE, "x", TREE)]).toEqual(["a2", undefined]);
  });
});

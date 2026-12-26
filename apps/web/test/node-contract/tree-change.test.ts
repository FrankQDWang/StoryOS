import { describe, expect, it } from "vitest";

import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { type AuthorAct, kindOf, type Tree } from "../../src/tree-acts.ts";
import type { TreeEffect } from "../../src/tree-command.ts";

// The kinds of the queue (ADR 0164): what the page shows, what it sends, and what it keeps at the answer.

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
  const { projectId, expectedTreeRevision, ...request } = kindOf(act).request(TREE, act);
  expect([projectId, expectedTreeRevision]).toEqual([TREE.project_scope.project_id, "7"]);
  return request;
};
const effectOf = (act: AuthorAct) => ({ kind: "authoritative_applied", tree_revision: "8",
  ...act.kind === "create-chapter" ? { chapter_id: "n" } : act.kind === "create-volume" ? { volume_id: "n" } : {} }) as TreeEffect;

const ROWS: { name: string; act: AuthorAct; shown: string; landed?: string; request: object }[] = [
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
  { name: "a delete of the middle Chapter", act: { kind: "delete", item: "chapter", target: "a2" },
    shown: `A:Volume A@1 [a1:One@1 a3:Three@2] ${B}`, request: { kind: "delete-chapter", chapterId: "a2" } },
  { name: "a delete of an empty Volume", act: { kind: "delete", item: "volume", target: "B" },
    shown: A, request: { kind: "delete-volume", volumeId: "B" } },
  { name: "a create of a Chapter at the end", act: { kind: "create-chapter", target: "k", volumeId: "A", title: "New" },
    shown: `${A} ${B}`, landed: `A:Volume A@1 [a1:One@1 a2:Two@2 a3:Three@3 n:New@4] ${B}`,
    request: { kind: "create-chapter", volumeId: "A", placement: undefined, title: "New" } },
  { name: "a create before the first Chapter", act: { kind: "create-chapter", target: "k", volumeId: "A",
    placement: { kind: "before", chapter_id: "a1" }, title: "New" },
    shown: `${A} ${B}`, landed: `A:Volume A@1 [n:New@1 a1:One@2 a2:Two@3 a3:Three@4] ${B}`,
    request: { kind: "create-chapter", volumeId: "A", placement: { kind: "before", chapter_id: "a1" }, title: "New" } },
  { name: "a create after the middle Chapter", act: { kind: "create-chapter", target: "k", volumeId: "A",
    placement: { kind: "after", chapter_id: "a2" }, title: "New" },
    shown: `${A} ${B}`, landed: `A:Volume A@1 [a1:One@1 a2:Two@2 n:New@3 a3:Three@4] ${B}`,
    request: { kind: "create-chapter", volumeId: "A", placement: { kind: "after", chapter_id: "a2" }, title: "New" } },
  { name: "a create in an empty Volume", act: { kind: "create-chapter", target: "k", volumeId: "B", title: "New" },
    shown: `${A} ${B}`, landed: `${A} B:Volume B@2 [n:New@1]`,
    request: { kind: "create-chapter", volumeId: "B", placement: undefined, title: "New" } },
  { name: "a create of a Volume", act: { kind: "create-volume", target: "k", title: "New" },
    shown: `${A} ${B}`, landed: `${A} ${B} n:New@3 []`, request: { kind: "create-volume", title: "New" } },
];

describe("the kinds of the queue (ADR 0164)", () => {
  it.each(ROWS)("shows, sends, and lands $name", ({ act, shown, landed = shown, request }) => {
    const before = JSON.stringify(TREE);
    const kind = kindOf(act);
    const [applied, result] = [kind.apply(TREE, act), kind.land(TREE, act, effectOf(act))];
    expect({ fits: kind.fits(TREE, act), done: kind.done(TREE, act), shown: outline(applied), request: requestOf(act) })
      .toEqual({ fits: true, done: false, shown, request });
    expect([applied.tree_revision, result.tree_revision, outline(result)]).toEqual(["7", "8", landed]);
    // The state of the answer can have the act already, for example from a tree read.
    expect([outline(kind.apply(applied, act)), outline(kind.land(result, act, effectOf(act)))]).toEqual([shown, landed]);
    // A create has no id before its answer, so no state tells that it is done.
    expect(kind.done(result, act)).toBe(landed === shown);
    expect(JSON.stringify(TREE)).toBe(before);
  });

  it.each<{ name: string; act: AuthorAct }>([
    { name: "a rename of an item with another title", act: { kind: "rename", item: "chapter", target: "a1", before: "X", after: "Y" } },
    { name: "a rename of a deleted item", act: { kind: "rename", item: "volume", target: "x", before: "X", after: "Y" } },
    { name: "a move whose neighbour is deleted", act: { kind: "move", item: "chapter", target: "a1", side: "after", of: "x" } },
    { name: "a move whose item is deleted", act: { kind: "move", item: "chapter", target: "x", side: "after", of: "a1" } },
    { name: "a create beside a deleted Chapter", act: { kind: "create-chapter", target: "k", volumeId: "A",
      placement: { kind: "after", chapter_id: "x" }, title: "New" } },
    { name: "a create in a deleted Volume", act: { kind: "create-chapter", target: "k", volumeId: "x", title: "New" } },
  ])("does not fit $name", ({ act }) => {
    expect([kindOf(act).fits(TREE, act), kindOf(act).done(TREE, act)]).toEqual([false, false]);
  });

  it("shows a Volume with Chapters during its delete, because the Server refuses the delete", () => {
    const act: AuthorAct = { kind: "delete", item: "volume", target: "A" };
    expect(outline(kindOf(act).apply(TREE, act))).toBe(`${A} ${B}`);
  });
});

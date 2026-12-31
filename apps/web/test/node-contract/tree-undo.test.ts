import { describe, expect, it } from "vitest";

import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { type AuthorAct, kindOf, type Tree } from "../../src/tree-acts.ts";

// What ⌘Z of each command of the tree shows (issue 2596).

/** A tree with the Volumes of `rows`: `V: a b` is the Volume `V` with the Chapters `a` and `b`. */
const tree = (...rows: string[]): Tree => ({ ...treeFixture, snapshot: { ...treeFixture.snapshot, snapshot_kind: "canonical" },
  volumes: rows.map((row, at) => {
    const [volume, chapters] = row.split(":") as [string, string];
    return { volume_id: volume, title: volume, order: String(at + 1), chapters: chapters.split(" ").filter((id) => id !== "")
      .map((id, order) => ({ chapter_id: id, title: id, order: String(order + 1) })) };
  }) });
const rows = ({ volumes }: Tree) => volumes.map((volume) => `${volume.title}:${volume.chapters.map((chapter) => chapter.title).join(" ")}`);
const FULL = ["U:", "V:a b c", "W:"];
const chapter = { item: "chapter" } as const;
const volume = { item: "volume" } as const;
const ACTS: Record<string, AuthorAct> = {
  "a rename": { ...chapter, kind: "rename", target: "b", before: "b", after: "B" },
  "a rename of a Volume": { ...volume, kind: "rename", target: "V", before: "V", after: "X" },
  "a move down": { ...chapter, kind: "move", target: "a", side: "after", of: "b" },
  "a move to the end": { ...chapter, kind: "move", target: "a", side: "after", of: "c" },
  "a move up": { ...chapter, kind: "move", target: "c", side: "before", of: "b" },
  "a move to the start": { ...chapter, kind: "move", target: "c", side: "before", of: "a" },
  "a move of a Volume": { ...volume, kind: "move", target: "W", side: "before", of: "V" },
  "a move of the first Chapter to another Volume": { kind: "move-to-volume", target: "a", volumeId: "W" },
  "a move of a middle Chapter to another Volume": { kind: "move-to-volume", target: "b", volumeId: "U" },
  "a move of the last Chapter to another Volume": { kind: "move-to-volume", target: "c", volumeId: "W" },
  "the delete of the first Chapter": { ...chapter, kind: "delete", target: "a" },
  "the delete of a middle Chapter": { ...chapter, kind: "delete", target: "b" },
  "the delete of the last Chapter": { ...chapter, kind: "delete", target: "c" },
  "the delete of the first Volume": { ...volume, kind: "delete", target: "U" },
  "the delete of the last Volume": { ...volume, kind: "delete", target: "W" },
  "a new Chapter": { kind: "create-chapter", target: "n", firstBlockId: "f", volumeId: "V", placement: { kind: "before", chapter_id: "b" }, title: "n" },
  "a new Volume": { kind: "create-volume", target: "N", title: "N" },
};

describe("the undo of a command of the tree", () => {
  it.each(Object.keys(ACTS))("gives the tree of before %s, and changes no tree that does not have it", (name) => {
    const act = ACTS[name]!;
    const from = tree(...FULL);
    const made = kindOf(act).apply(from, act);
    const back = kindOf(act).undone(from, act)!;
    expect(rows(made)).not.toEqual(FULL);
    expect(back(made).volumes).toEqual(from.volumes);
    expect(back(from).volumes).toEqual(from.volumes);
  });

  it("gives the only Chapter of a Volume back", () => {
    const [from, act] = [tree("V:a"), ACTS["the delete of the first Chapter"]!];
    expect(rows(kindOf(act).undone(from, act)!(tree("V:")))).toEqual(["V:a"]);
  });

  it("gives the only Chapter of a Volume back to it from another Volume", () => {
    const act: AuthorAct = { kind: "move-to-volume", target: "a", volumeId: "W" };
    expect(rows(kindOf(act).undone(tree("V:a", "W:w"), act)!(tree("V:", "W:w a")))).toEqual(["V:a", "W:w"]);
  });

  it("gives a Chapter back also when the Chapter that it went before is gone", () => {
    const act: AuthorAct = { kind: "move-to-volume", target: "a", volumeId: "W", before: "w" };
    expect(rows(kindOf(act).undone(tree("V:a b", "W:w x"), act)!(tree("V:b", "W:a x")))).toEqual(["V:a b", "W:x"]);
    expect(rows(kindOf(act).undone(tree("V:a b", "W:w x"), act)!(tree("V:b", "W:w a x")))).toEqual(["V:a b", "W:w x"]);
  });

  it.each<[string, string, string[]]>([
    ["the prior Volume of a move", "a move of a middle Chapter to another Volume", ["U:b", "W:"]],
    ["the neighbour of a move to another Volume", "a move of a middle Chapter to another Volume", ["U:b", "V:a", "W:"]],
    ["the place of a move", "a move down", ["U:", "V:a c", "W:"]],
    ["the neighbour of a deleted Chapter", "the delete of a middle Chapter", ["U:", "V:a", "W:"]],
    ["the neighbour of a deleted last Chapter", "the delete of the last Chapter", ["U:", "V:a", "W:"]],
    ["the Volume of a deleted Chapter", "the delete of a middle Chapter", ["U:", "W:"]],
    ["the title of a rename", "a rename", ["U:", "V:a other c", "W:"]],
  ])("shows nothing when a later command took %s away", (_name, act, now) => {
    const known = ACTS[act]!;
    expect(rows(kindOf(known).undone(tree(...FULL), known)!(tree(...now)))).toEqual(now);
  });
});

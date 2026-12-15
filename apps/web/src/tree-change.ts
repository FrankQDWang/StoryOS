import { useRef, useState } from "react";

import type {
  CreateChapterPlacement,
  GetManuscriptTreeResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

type Tree = GetManuscriptTreeResponse;

/**
 * One change of the manuscript tree that the Server did not confirm (ADR 0123). A create has the identity of its item
 * only after the answer, and before that it changes no tree: only `ManuscriptTree` shows its row.
 */
export type TreeChange =
  | { kind: "rename"; item: "chapter" | "volume"; id: string; title: string }
  | { kind: "move"; item: "chapter" | "volume"; id: string; order: string }
  | { kind: "delete"; item: "chapter" | "volume"; id: string }
  | { kind: "create-chapter"; volumeId: string; placement?: CreateChapterPlacement | undefined; title: string;
    id?: string }
  | { kind: "create-volume"; title: string; id?: string };

/** The row of a create that has no identity yet. */
export type NewTreeItem = Extract<TreeChange, { kind: "create-chapter" | "create-volume" }>;

/** Gives the items the orders 1 to N of their positions. */
const numbered = <Item extends { order: string }>(items: readonly Item[]): Item[] =>
  items.map((item, index) => (item.order === String(index + 1) ? item : { ...item, order: String(index + 1) }));

/** Moves the item at `from` to the position of the order `order`. */
function moved<Item extends { order: string }>(items: readonly Item[], from: number, order: string): Item[] {
  const to = Math.min(Math.max(Number(order) - 1, 0), items.length - 1);
  if (from < 0 || !Number.isInteger(to) || from === to) return [...items];
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return numbered(next);
}

/**
 * The tree after `change`, as the Server gives it when it applies the change to `tree`. The tree revision stays, so a
 * command still sends the revision of the last tree read. A change that `tree` already has gives the same tree. A
 * delete of a Volume with Chapters gives the same tree, because the Server refuses it.
 */
export function changedTree(tree: Tree, change: TreeChange): Tree {
  const volumes = tree.volumes;
  const withVolumes = (next: Tree["volumes"]): Tree => ({ ...tree, volumes: next });
  switch (change.kind) {
    case "rename":
      return withVolumes(change.item === "volume"
        ? volumes.map((volume) => volume.volume_id === change.id ? { ...volume, title: change.title } : volume)
        : volumes.map((volume) => ({ ...volume, chapters: volume.chapters.map((chapter) =>
          chapter.chapter_id === change.id ? { ...chapter, title: change.title } : chapter) })));
    case "move":
      return withVolumes(change.item === "volume"
        ? moved(volumes, volumes.findIndex((volume) => volume.volume_id === change.id), change.order)
        : volumes.map((volume) => {
          const from = volume.chapters.findIndex((chapter) => chapter.chapter_id === change.id);
          return from < 0 ? volume : { ...volume, chapters: moved(volume.chapters, from, change.order) };
        }));
    case "delete":
      return withVolumes(change.item === "volume"
        ? numbered(volumes.filter((volume) => volume.volume_id !== change.id || volume.chapters.length > 0))
        : volumes.map((volume) => volume.chapters.some((chapter) => chapter.chapter_id === change.id)
          ? { ...volume, chapters: numbered(volume.chapters.filter((chapter) => chapter.chapter_id !== change.id)) }
          : volume));
    case "create-volume": {
      const id = change.id;
      if (id === undefined || volumes.some((volume) => volume.volume_id === id)) return tree;
      return withVolumes(numbered([...volumes, { volume_id: id, title: change.title, order: "", chapters: [] }]));
    }
    case "create-chapter": {
      const id = change.id;
      if (id === undefined
        || volumes.some((volume) => volume.chapters.some((chapter) => chapter.chapter_id === id))) return tree;
      const { placement } = change;
      return withVolumes(volumes.map((volume) => {
        if (volume.volume_id !== change.volumeId) return volume;
        const chapters = [...volume.chapters];
        const next = placement === undefined ? -1
          : chapters.findIndex((chapter) => chapter.chapter_id === placement.chapter_id);
        const at = next < 0 ? chapters.length : placement?.kind === "after" ? next + 1 : next;
        chapters.splice(at, 0, { chapter_id: id, title: change.title, order: "" });
        return { ...volume, chapters: numbered(chapters) };
      }));
    }
  }
}

/** The sentence of a tree command that the Server refused because the tree changed. */
export const TREE_CHANGED_SENTENCE = "目录已改变，请刷新后重试。";

/**
 * Whether an input that comes back after a failure takes the focus. It takes it only from no element, because the
 * author can be in a composition in the editor.
 */
export const focusIsFree = (): boolean => document.activeElement === null || document.activeElement === document.body;

/** The steps of the end of one change. A step after the end changes nothing. */
export type TreeChangeEnd = {
  /**
   * The Server applied the change, or it had no effect. A create gives the identity of its item. The first tree read
   * that starts after this call ends the record.
   */
  applied: (id?: string) => void;
  /**
   * Ends the record with no tree read. Before an applied answer, the tree shows the last tree read again. After it,
   * the tree shows the change until the next tree read.
   */
  end: () => void;
};

type TreeChangeRecord = {
  /** The identity of the record of one click. */
  token: object;
  change: TreeChange;
  /** The tree read that the change applies to: the last one that started before the click. */
  base: Tree;
  /** The number of tree reads that started before the click, and before the applied answer. */
  clickedAt: number;
  answeredAt?: number;
  /** No tree command waits for this record. */
  free: boolean;
};

/** The unconfirmed change of the tree of one Project, and the tree that the readers show (ADR 0123). */
export type TreeChanges = {
  /** The tree with the change. Only `ManuscriptTree` gets the row of a create with no identity, as `newItem`. */
  shown: Tree | undefined;
  newItem: NewTreeItem | undefined;
  /** True while a change waits: each other tree command sends nothing. */
  waits: () => boolean;
  /** Starts the record of one change at the click. Gives nothing while another change waits. */
  begin: (change: TreeChange) => TreeChangeEnd | undefined;
  /** A tree read that started as the read number `sequence` gave `tree`. */
  arrived: (sequence: number, tree: Tree) => void;
  /** The tree read number `sequence` failed. */
  readFailed: (sequence: number) => void;
};

/**
 * The one place of the change of the tree that the Server did not confirm. `reads` counts the tree reads that started,
 * and `tree` is the last tree read. A read that starts after the click and answers before the command changes no
 * shown row (it can already have a created item). The tree read after the answer replaces the shown tree.
 */
export function useTreeChanges(tree: Tree | undefined, reads: { readonly current: number }): TreeChanges {
  const [record, setRecord] = useState<TreeChangeRecord>();
  const current = useRef<TreeChangeRecord | undefined>(undefined);
  const put = (next: TreeChangeRecord | undefined) => { current.current = next; setRecord(next); };
  const shown = record === undefined ? tree : changedTree(record.base, record.change);
  const change = record?.change;
  const newItem = (change?.kind === "create-chapter" || change?.kind === "create-volume") && change.id === undefined
    ? change : undefined;
  return {
    shown,
    newItem,
    waits: () => current.current !== undefined && !current.current.free,
    begin: (next) => {
      const now = current.current;
      if (now !== undefined && !now.free) return undefined;
      const base = now === undefined ? tree : changedTree(now.base, now.change);
      if (base === undefined) return undefined;
      const token = {};
      put({ token, change: next, base, clickedAt: reads.current, free: false });
      let phase: "waiting" | "applied" | "ended" = "waiting";
      const mine = () => current.current?.token === token ? current.current : undefined;
      return {
        applied: (id) => {
          const at = mine();
          if (phase !== "waiting") return;
          phase = "applied";
          if (at === undefined) return;
          const answered = id !== undefined && (next.kind === "create-chapter" || next.kind === "create-volume")
            ? { ...next, id } : next;
          put({ ...at, change: answered, answeredAt: reads.current });
        },
        end: () => {
          const at = mine();
          const was = phase;
          phase = "ended";
          if (was === "ended" || at === undefined) return;
          put(was === "applied" ? { ...at, free: true } : undefined);
        },
      };
    },
    arrived: (sequence, read) => {
      const now = current.current;
      if (now === undefined) return;
      if (now.free || (now.answeredAt !== undefined && sequence > now.answeredAt)) put(undefined);
      else if (sequence <= now.clickedAt) put({ ...now, base: read });
    },
    readFailed: (sequence) => {
      const now = current.current;
      if (now !== undefined && now.answeredAt !== undefined && sequence > now.answeredAt) put({ ...now, free: true });
    },
  };
}

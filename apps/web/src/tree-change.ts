import { useLayoutEffect, useMemo, useRef, useState } from "react";

import type {
  CreateChapterPlacement,
  GetManuscriptTreeResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

type Tree = GetManuscriptTreeResponse;

/** A change of the manuscript tree that the Server did not confirm (ADR 0123). A create has no identity before the answer. */
export type TreeChange =
  | { kind: "rename"; item: "chapter" | "volume"; id: string; title: string }
  | { kind: "move"; item: "chapter" | "volume"; id: string; order: string }
  | { kind: "delete"; item: "chapter" | "volume"; id: string }
  | { kind: "create-chapter"; volumeId: string; placement?: CreateChapterPlacement | undefined; title: string;
    id?: string }
  | { kind: "create-volume"; title: string; id?: string };

/** The row of a create that has no identity yet. */
export type NewTreeItem = Extract<TreeChange, { kind: "create-chapter" | "create-volume" }>;

const numbered = <Item extends { order: string }>(items: readonly Item[]): Item[] =>
  items.map((item, index) => (item.order === String(index + 1) ? item : { ...item, order: String(index + 1) }));

function moved<Item extends { order: string }>(items: readonly Item[], from: number, order: string): Item[] {
  const to = Math.min(Math.max(Number(order) - 1, 0), items.length - 1);
  if (from < 0 || !Number.isInteger(to) || from === to) return [...items];
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return numbered(next);
}

/** The tree after `change`, with the revision of `tree`. The Server refuses a delete of a Volume with Chapters. */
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

/**
 * The title of a create that the author submitted while another change of the tree waits (ADR 0123 rule 6). The form
 * shows its row, and sends it one time when the wait ends, before a later click. An unmount drops it with no request.
 * `send` gives false when no change can start.
 */
export function useSubmitThatWaits(changes: TreeChanges, send: (title: string) => boolean,
  onPendingChanged: (pending: boolean) => void) {
  const [waiting, setWaiting] = useState<string>();
  const held = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (held.current !== undefined && !changes.waits() && send(held.current)) {
      held.current = undefined;
      setWaiting(undefined);
    }
  });
  useLayoutEffect(() => () => { if (held.current !== undefined) onPendingChanged(false); }, []);
  return { waiting, wait: (title: string) => { held.current = title; onPendingChanged(true); setWaiting(title); } };
}

/**
 * The tree revision of a create. A send that has no answer keeps its revision, and the next send uses it, so it is the
 * same command with the same idempotency key, and the Server creates no second item. An answer drops it.
 */
export function useCreateRevision() {
  const kept = useRef<string | undefined>(undefined);
  return {
    take: (base: string) => { const revision = kept.current ?? base; kept.current = undefined; return revision; },
    keep: (revision: string) => { kept.current = revision; },
  };
}

/** The sentence of a tree command that the Server refused because the tree changed. */
export const TREE_CHANGED_SENTENCE = "目录已改变，请刷新后重试。";

/** An input that comes back takes the focus only from no element, because the author can be typing in the editor. */
export const focusIsFree = (): boolean => document.activeElement === null || document.activeElement === document.body;

/** A step after the end changes nothing. */
export type TreeChangeEnd = {
  /** The tree revision of the tree that the change starts on. */
  revision: string;
  /** The Server applied the change, or it had no effect. */
  applied: (id?: string) => void;
  end: () => void;
};

type TreeChangeRecord = {
  token: object;
  change: TreeChange;
  /** The last tree read that started before the click. */
  base: Tree;
  clickedAt: number;
  answeredAt?: number;
};

type TreeState = {
  tree: Tree | undefined;
  taken: number;
  record: TreeChangeRecord | undefined;
};

/** The tree of one Project and its change that the Server did not confirm (ADR 0123). */
export type TreeChanges<Read extends Tree | undefined = Tree | undefined> = {
  /** The last tree read, with an applied change that no later tree read gave. */
  tree: Read;
  shown: Read;
  /** Only `ManuscriptTree` shows the row of a create with no identity. */
  newItem: NewTreeItem | undefined;
  /** While a change waits, each other tree command sends nothing (ADR 0123). */
  waits: () => boolean;
  /**
   * Resolves at the end of the change that waits now: true when the Server applied it or it had no effect, false when
   * it failed or its outcome is unknown. True at once when no change waits.
   */
  settled: () => Promise<boolean>;
  begin: (change: TreeChange) => TreeChangeEnd | undefined;
  /** Gives false for a read older than the taken one. */
  take: (sequence: number, read: Tree) => boolean;
  readFailed: (sequence: number) => void;
};

// A read can already have the item of a create with no identity, so it gives no base to that create.
const newOf = (change: TreeChange): NewTreeItem | undefined =>
  (change.kind === "create-chapter" || change.kind === "create-volume") && change.id === undefined ? change : undefined;

/** A read that starts after the click and before the answer changes no shown row: it can already have a new item. */
export function useTreeChanges(started: () => number, initial: Tree): TreeChanges<Tree>;
export function useTreeChanges(started: () => number): TreeChanges;
export function useTreeChanges(started: () => number, initial?: Tree): TreeChanges {
  const [state, setState] = useState<TreeState>({ tree: initial, taken: 0, record: undefined });
  const current = useRef(state);
  // The waiters of `settled` for each change. The end of a record gives them its result.
  const ends = useRef(new Map<object, ((applied: boolean) => void)[]>());
  const put = (next: TreeState) => {
    const ended = current.current.record;
    current.current = next;
    setState(next);
    if (ended === undefined || next.record?.token === ended.token) return;
    for (const resolve of ends.current.get(ended.token) ?? []) resolve(ended.answeredAt !== undefined);
    ends.current.delete(ended.token);
  };
  const { tree, record } = state;
  const shown = useMemo(() => record === undefined || tree === undefined ? tree : changedTree(record.base, record.change),
    [tree, record]);
  // A read from before the answer cannot replace an applied change that no later read gave.
  const kept = (now: TreeState, answeredAt: number, change: TreeChange): TreeState => ({
    tree: now.tree === undefined ? undefined : changedTree(now.tree, change),
    taken: Math.max(now.taken, answeredAt), record: undefined });
  const newItem = record === undefined ? undefined : newOf(record.change);
  return {
    tree,
    shown,
    newItem,
    waits: () => current.current.record !== undefined,
    settled: () => {
      const token = current.current.record?.token;
      return token === undefined ? Promise.resolve(true)
        : new Promise((resolve) => { ends.current.set(token, [...ends.current.get(token) ?? [], resolve]); });
    },
    begin: (next) => {
      const now = current.current;
      if (now.record !== undefined || now.tree === undefined) return undefined;
      const token = {};
      put({ ...now, record: { token, change: next, base: now.tree, clickedAt: started() } });
      let phase: "waiting" | "applied" | "ended" = "waiting";
      const mine = () => current.current.record?.token === token ? current.current.record : undefined;
      return {
        revision: now.tree.tree_revision,
        applied: (id) => {
          const at = mine();
          if (phase !== "waiting") return;
          phase = "applied";
          if (at === undefined) return;
          const answered = id !== undefined && (next.kind === "create-chapter" || next.kind === "create-volume")
            ? { ...next, id } : next;
          put({ ...current.current, record: { ...at, change: answered, answeredAt: started() } });
        },
        end: () => {
          const at = mine();
          const was = phase;
          phase = "ended";
          if (was === "ended" || at === undefined) return;
          put(at.answeredAt === undefined ? { ...current.current, record: undefined }
            : kept(current.current, at.answeredAt, at.change));
        },
      };
    },
    take: (sequence, read) => {
      const now = current.current;
      if (sequence <= now.taken) return false;
      const at = now.record;
      put({ tree: read, taken: sequence,
        record: at === undefined || (at.answeredAt !== undefined && sequence > at.answeredAt) ? undefined
          : sequence <= at.clickedAt && !newOf(at.change) ? { ...at, base: read } : at });
      return true;
    },
    readFailed: (sequence) => {
      const now = current.current;
      const at = now.record;
      if (at?.answeredAt !== undefined && sequence > at.answeredAt) put(kept(now, at.answeredAt, at.change));
    },
  };
}

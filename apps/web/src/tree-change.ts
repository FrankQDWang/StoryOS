import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { type ActEnd, type AuthorAct, type AuthorQueue, shownWith } from "./author-queue.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";

import type {
  CreateChapterPlacement,
  GetManuscriptTreeResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

type Tree = GetManuscriptTreeResponse;

/**
 * A change of the manuscript tree that the Server did not confirm (ADR 0123). The rename of a Chapter is an act of the
 * queue of the page (ADR 0164). A create has no identity of the Server
 * before the answer. Its `key` is the identity of the page from the first show of its row (#2363).
 */
export type TreeChange =
  | { kind: "rename"; item: "volume"; id: string; title: string }
  | { kind: "move"; item: "chapter" | "volume"; id: string; order: string }
  | { kind: "delete"; item: "chapter" | "volume"; id: string }
  | { kind: "create-chapter"; key: string; volumeId: string; placement?: CreateChapterPlacement | undefined;
    title: string; id?: string }
  | { kind: "create-volume"; key: string; title: string; id?: string };

/** The row of a create that has no identity yet. */
export type NewTreeItem = Extract<TreeChange, { kind: "create-chapter" | "create-volume" }>;

let createKeys = 0;
/** A new identity of the page for the row of a create. */
export const newCreateKey = (): string => `create-${++createKeys}`;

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
      return withVolumes(volumes.map((volume) =>
        volume.volume_id === change.id ? { ...volume, title: change.title } : volume));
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
export function useSubmitThatWaits(item: (title: string) => NewTreeItem, changes: TreeChanges,
  send: (title: string) => boolean, onPendingChanged: (pending: boolean) => void) {
  const [waiting, setWaiting] = useState<string>();
  // The row shows, so it is work of the page (#2342) until the change of the tree takes it over.
  const held = useRef<{ title: string; row: WaitingRow } | undefined>(undefined);
  useLayoutEffect(() => {
    if (held.current !== undefined && !changes.waits() && send(held.current.title)) {
      held.current.row.sent();
      held.current = undefined;
      setWaiting(undefined);
    }
  });
  // A row that closes no longer shows.
  useLayoutEffect(() => () => {
    if (held.current === undefined) return;
    held.current.row.end("gone");
    onPendingChanged(false);
  }, []);
  return { waiting, wait: (title: string) => {
    held.current?.row.end("gone");
    held.current = { title, row: changes.shows(item(title)) };
    onPendingChanged(true);
    setWaiting(title);
  } };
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

/**
 * True for the blur of a field that the author left. The matches of the search hide the tree, and the blur of a field
 * that they hide does not submit it: the field keeps its text until the tree shows again.
 */
export const leftField = (field: HTMLElement): boolean => field.checkVisibility();

/** A step after the end changes nothing. */
export type TreeChangeEnd = {
  /** The tree revision of the tree that the change starts on. */
  revision: string;
  /** Sends the command. It goes after the answer of an Author Undo that the page already shows (ADR 0153). */
  send: <Answer>(command: () => Promise<Answer>) => Promise<Answer>;
  /** The Server applied the change, or it had no effect and gave no Author Action. */
  applied: (id?: string, action?: string | null) => void;
  /** With `told`, the page shows why the Server did not apply the change. */
  end: (told?: "told") => void;
};

type TreeChangeRecord = {
  token: object;
  change: TreeChange;
  /** The last tree read that started before the click. */
  base: Tree;
  clickedAt: number;
  answeredAt?: number;
};

/** The tree of one Project and its changes that the Server did not confirm (ADR 0123). */
export type TreeChanges<Read extends Tree | undefined = Tree | undefined> = {
  /** The last tree read, with an applied change that no later tree read gave. */
  tree: Read;
  shown: Read;
  /** Only `ManuscriptTree` shows the row of a create with no identity. */
  newItem: NewTreeItem | undefined;
  /** While a change waits, each other tree command sends nothing (ADR 0123). Only the rename of a Chapter goes behind it. */
  waits: () => boolean;
  /**
   * True while the view takes no change of the tree, also none that waits: the Undo of a Project with no Chapter can
   * end the view (ADR 0155). No create form opens then, and an open form keeps its text.
   */
  refuses: () => boolean;
  /** Reports a row that waits for its change as work of the page. */
  shows: (item: NewTreeItem) => WaitingRow;
  /** The new rows that the page shows and `shown` does not have yet: each waiting row, and a create with no identity. */
  newRows: readonly NewTreeItem[];
  /**
   * Calls `listener` with the key and the id of each create that the Server applies from now on, before the end of the
   * work that waits for it. Gives the stop of the calls. The function is the same at each render.
   */
  onCreated: (listener: (key: string, id: string) => void) => () => void;
  begin: (change: TreeChange) => TreeChangeEnd | undefined;
  /** Shows the new title at once. False when the tree shows this title already, and `ended` then does not run. */
  renameChapter: (rename: Omit<AuthorAct, "kind">, ended: (end: ActEnd) => void) => boolean;
  /** Gives false for a read older than the taken one. */
  take: (sequence: number, read: Tree) => boolean;
  readFailed: (sequence: number) => void;
};

// A read can already have the item of a create with no identity, so it gives no base to that create.
const newOf = (change: TreeChange): NewTreeItem | undefined =>
  (change.kind === "create-chapter" || change.kind === "create-volume") && change.id === undefined ? change : undefined;

/**
 * A row that waits for its change. `sent` gives its work to the change that its command started, and `end` ends the
 * work when the row closes.
 */
type WaitingRow = { sent: () => void; end: (end: WorkEnd) => void };
/**
 * `work` gets each change as work of the page (#2342). A change that the Server did not apply leaves the tree unknown,
 * so a tree read that starts after its end is work too: `read` starts it. `begins` runs at the submit of each change,
 * also of a row that waits, and again with `waited` when the change of that row starts. `failed` runs at the end of a
 * change that the Server did not apply. `ready` gives the wait before its command, or `undefined`.
 * `applied` runs at its answer with the Author Action and the change, which then has the id of a create. The rename of a
 * Chapter gives no change.
 */
type TreeWork = { shown: Pick<ShownWork, "start">; read: () => void; begins: (waited: boolean) => void; failed: (told?: "told") => void;
  ready: () => Promise<void> | undefined;
  applied: (action: string | null, change?: TreeChange) => void };
/** A read that starts after the click and before the answer changes no shown row: it can already have a new item. */
export function useTreeChanges(queue: AuthorQueue, initial: Tree): TreeChanges<Tree>;
export function useTreeChanges(queue: AuthorQueue, initial: undefined, work: TreeWork): TreeChanges;
export function useTreeChanges(queue: AuthorQueue, initial?: Tree, work?: TreeWork): TreeChanges {
  const { started } = queue;
  const { confirmed: tree = initial, entries } = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const [record, setRecord] = useState<TreeChangeRecord>();
  const current = useRef(record);
  // The queue sends nothing while a record exists.
  const recordEnds = useRef<(() => void) | undefined>(undefined);
  const put = (next: TreeChangeRecord | undefined) => {
    current.current = next;
    setRecord(next);
    if (next === undefined) recordEnds.current?.();
  };
  // The tree read after a change that the Server did not apply: a read that starts after `after` ends it.
  const unknown = useRef<{ after: number; end: (end: WorkEnd) => void } | undefined>(undefined);
  // The ends of the work that the change that waits now took over.
  const following = useRef<((end: WorkEnd) => void)[] | undefined>(undefined);
  const [waitingRows, setWaitingRows] = useState<readonly NewTreeItem[]>([]);
  const [onCreated] = useState(() => {
    const listeners = new Set<(key: string, id: string) => void>();
    const subscribe = (listener: (key: string, id: string) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    };
    return Object.assign(subscribe, { listeners });
  });
  const readAgain = () => {
    if (work !== undefined && unknown.current === undefined) {
      unknown.current = { after: started(), end: work.shown.start(work.read) };
    }
  };
  const shown = useMemo(() => tree === undefined ? tree
    : shownWith(record === undefined ? tree : changedTree(record.base, record.change), entries), [tree, record, entries]);
  // A read from before the answer cannot replace an applied change that no later read gave.
  const keep = (answeredAt: number, change: TreeChange) => {
    queue.landed(answeredAt, changedTree(queue.snapshot().confirmed!, change));
    put(undefined);
  };
  // The view that comes after this one shows the tree of the queue in its first frame, so an applied change goes there
  // before the paint (a layout effect).
  useLayoutEffect(() => () => {
    const at = current.current;
    if (at?.answeredAt === undefined) recordEnds.current?.();
    else keep(at.answeredAt, at.change);
  }, []);
  const newItem = record === undefined ? undefined : newOf(record.change);
  return {
    tree,
    shown,
    newItem,
    waits: () => current.current !== undefined || queue.snapshot().entries.length > 0,
    refuses: () => false,
    shows: (item) => {
      const row = { ...item };
      work?.begins(false);
      setWaitingRows((rows) => [...rows, row]);
      const end = work?.shown.start();
      const hide = () => { setWaitingRows((rows) => rows.filter((each) => each !== row)); };
      return {
        sent: () => {
          hide();
          const followed = following.current;
          if (end === undefined) return;
          if (followed === undefined) end("not_saved");
          else followed.push(end);
        },
        end: (result) => {
          hide();
          end?.(result);
        },
      };
    },
    newRows: newItem === undefined ? waitingRows : [...waitingRows, newItem],
    onCreated,
    begin: (next) => {
      const { confirmed: base = initial, entries: waiting } = queue.snapshot();
      if (current.current !== undefined || waiting.length > 0 || base === undefined) return undefined;
      const token = {};
      put({ token, change: next, base, clickedAt: started() });
      queue.waitFor(new Promise<void>((resolve) => { recordEnds.current = resolve; }));
      work?.begins("key" in next && waitingRows.some((row) => row.key === next.key));
      let phase: "waiting" | "applied" | "ended" = "waiting";
      const own = work?.shown.start();
      const ends = own === undefined ? [] : [own];
      following.current = ends;
      const done = (end: WorkEnd) => {
        if (following.current === ends) following.current = undefined;
        for (const each of ends) each(end);
      };
      const mine = () => current.current?.token === token ? current.current : undefined;
      return {
        revision: base.tree_revision,
        send: (command) => work?.ready()?.then(command) ?? command(),
        applied: (id, action = null) => {
          const at = mine();
          if (phase !== "waiting") return;
          phase = "applied";
          const answered = id !== undefined && (next.kind === "create-chapter" || next.kind === "create-volume")
            ? { ...next, id } : next;
          work?.applied(action, answered);
          // The work that waits for this change can need the id before the page shows the new row.
          if ((answered.kind === "create-chapter" || answered.kind === "create-volume") && answered.id !== undefined) {
            for (const listener of [...onCreated.listeners]) listener(answered.key, answered.id);
          }
          done("saved");
          if (at === undefined) return;
          put({ ...at, change: answered, answeredAt: started() });
        },
        end: (told) => {
          const at = mine();
          const was = phase;
          phase = "ended";
          if (was === "waiting") {
            done("not_saved");
            work?.failed(told);
            readAgain();
          }
          if (was === "ended" || at === undefined) return;
          if (at.answeredAt === undefined) put(undefined);
          else keep(at.answeredAt, at.change);
        },
      };
    },
    renameChapter: (rename, ended) => {
      let own: ((end: WorkEnd) => void) | undefined;
      const added = queue.add({ kind: "rename-chapter", ...rename }, (end) => {
        if (end.kind === "applied") work?.applied(end.action);
        own?.(end.kind === "applied" ? "saved" : "not_saved");
        if (end.kind !== "applied") {
          work?.failed();
          if (!end.treeRead) readAgain();
        }
        ended(end);
      });
      if (!added) return false;
      work?.begins(false);
      own = work?.shown.start();
      const undo = work?.ready();
      if (undo !== undefined) queue.waitFor(undo);
      return true;
    },
    take: (sequence, read) => {
      if (!queue.take(sequence, read)) return false;
      if (unknown.current !== undefined && sequence > unknown.current.after) {
        unknown.current.end("saved");
        unknown.current = undefined;
      }
      const at = current.current;
      if (at?.answeredAt !== undefined && sequence > at.answeredAt) put(undefined);
      else if (at !== undefined && sequence <= at.clickedAt && !newOf(at.change)) put({ ...at, base: read });
      return true;
    },
    readFailed: (sequence) => {
      if (unknown.current !== undefined && sequence > unknown.current.after) {
        unknown.current.end("not_saved");
        unknown.current = undefined;
        readAgain();
      }
      const at = current.current;
      if (at?.answeredAt !== undefined && sequence > at.answeredAt) keep(at.answeredAt, at.change);
    },
  };
}

import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { type ActEnd, type AuthorQueue, type SentRequest, shownWith, type ViewSteps } from "./author-queue.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";
import { type AuthorAct, isCreate, type NewTreeItem, type Tree } from "./tree-acts.ts";

/** The sentence of a tree command that the Server refused because the tree changed. */
export const TREE_CHANGED_SENTENCE = "目录已改变，请刷新后重试。";

/** An input that comes back takes the focus only from no element, because the author can be typing in the editor. */
export const focusIsFree = (): boolean => document.activeElement === null || document.activeElement === document.body;

/**
 * True for the blur of a field that the author left. The matches of the search hide the tree, and the blur of a field
 * that they hide does not submit it: the field keeps its text until the tree shows again.
 */
export const leftField = (field: HTMLElement): boolean => field.checkVisibility();

/** The tree of one Project and the acts of the author on it that the Server did not confirm (ADR 0123, ADR 0164). */
export type TreeChanges<Read extends Tree | undefined = Tree | undefined> = {
  /** What the Server said last. */
  tree: Read;
  shown: Read;
  /** The rows of the creates with no id yet. `shown` does not have them. */
  newRows: readonly NewTreeItem[];
  /** True until the last command and the steps of the view around it ended. */
  waits: () => boolean;
  /**
   * True while the view takes no change of the tree, also none that waits: the Undo of a Project with no Chapter can
   * end the view (ADR 0155). No create form opens then, and an open form keeps its text.
   */
  refuses: () => boolean;
  /**
   * Calls `listener` with the key and the id of each create that the Server applies from now on, before the end of the
   * work that waits for it. Gives the stop of the calls. The function is the same at each render.
   */
  onCreated: (listener: (key: string, id: string) => void) => () => void;
  /** Shows the act at once, and sends it after the acts before it (`AuthorQueue.add`). */
  add: AuthorQueue["add"];
  /** Gives false for a read that the queue did not take. */
  take: AuthorQueue["take"];
  readFailed: (sequence: number) => void;
};

/**
 * `shown` gets each act as work of the page (#2342). A failure whose tree read failed leaves the tree unknown, so a tree
 * read that starts after it is work too: `read` starts it. `begins` runs at the press of each act, and `failed` at its
 * failure, with "told" when the page tells the author already. `applied` runs at its answer with the Author Action.
 */
type TreeWork = { shown: Pick<ShownWork, "start">; read: () => void; begins: () => void; failed: (told?: "told") => void;
  applied: (act: AuthorAct, end: Extract<ActEnd, { kind: "applied" }>) => void };

export function useTreeChanges(queue: AuthorQueue, steps: ViewSteps, initial: Tree): TreeChanges<Tree>;
export function useTreeChanges(queue: AuthorQueue, steps: ViewSteps, initial: undefined, work: TreeWork): TreeChanges;
export function useTreeChanges(queue: AuthorQueue, steps: ViewSteps, initial?: Tree, work?: TreeWork): TreeChanges {
  const { started } = queue;
  const { confirmed: tree = initial, entries } = useSyncExternalStore(queue.subscribe, queue.snapshot);
  useLayoutEffect(() => queue.around(steps));
  // The tree read after a failure with no tree: a read that starts after `after` ends it.
  const unknown = useRef<{ after: number; end: (end: WorkEnd) => void } | undefined>(undefined);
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
  const readEnds = (sequence: number, end: WorkEnd) => {
    if (unknown.current === undefined || sequence <= unknown.current.after) return false;
    unknown.current.end(end);
    unknown.current = undefined;
    return true;
  };
  return {
    tree,
    shown: useMemo(() => tree === undefined ? tree : shownWith(tree, entries), [tree, entries]),
    newRows: useMemo(() => entries.map(({ act }) => act).filter(isCreate), [entries]),
    waits: () => queue.snapshot().runs,
    refuses: () => false,
    onCreated,
    add: (act: AuthorAct, ended: (end: ActEnd) => void, lost?: SentRequest) => {
      let own: ((end: WorkEnd) => void) | undefined;
      const added = queue.add(act, (end) => {
        if (end.kind === "applied") {
          work?.applied(act, end);
          // The work that waits for this act can need the id before the page shows the new row.
          if (end.id !== undefined) for (const listener of [...onCreated.listeners]) listener(act.target, end.id);
        }
        own?.(end.kind === "applied" ? "saved" : "not_saved");
        if (end.kind !== "applied") {
          work?.failed(act.kind === "delete" ? "told" : undefined);
          if (!end.treeRead) readAgain();
        }
        ended(end);
      }, lost);
      if (!added) return false;
      work?.begins();
      own = work?.shown.start();
      return true;
    },
    take: (sequence, read) => {
      const taken = queue.take(sequence, read);
      if (taken) readEnds(sequence, "saved");
      return taken;
    },
    readFailed: (sequence) => { if (readEnds(sequence, "not_saved")) readAgain(); },
  };
}

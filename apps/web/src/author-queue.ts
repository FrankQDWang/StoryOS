import type { GetManuscriptTreeResponse, UpdateChapterEffect, UpdateChapterResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import type { TreeRead } from "./manuscript-tree-read.ts";
import { refusedByServer } from "./refused-command.ts";
import type { ChapterUpdate } from "./update-chapter.ts";

type Tree = GetManuscriptTreeResponse;

/** An act of the author: what the author saw at its target, and what the act makes of it. */
export interface AuthorAct { kind: "rename-chapter"; target: string; before: string; after: string }

export interface QueueEntry extends AuthorAct {
  /** The idempotency key of its command. */
  key: string;
  /** The keys of the earlier entries of its target: its `before` is their `after`. */
  needs: readonly string[];
  /** The exact request, from its first send. */
  sent?: ChapterUpdate;
}

/** `unconfirmed`: no answer, and the Server does not have the act. */
export type ActFailure = "refused" | "conflicted" | "unconfirmed" | "historical";
/** `action` is the Author Action, or null when the page does not know it or when nothing changed. */
export type ActEnd = { kind: "applied"; action: string | null } | { kind: ActFailure };

interface Kind {
  /** The state with the act. A state that has the act already comes back itself. */
  apply: (state: Tree, act: AuthorAct) => Tree;
  /** True when the target still is as the author saw it. */
  fits: (state: Tree, act: AuthorAct) => boolean;
  request: (state: Tree, act: AuthorAct) => ChapterUpdate;
  land: (state: Tree, effect: Extract<UpdateChapterEffect, { kind: "authoritative_applied" }>) => Tree;
}

const chapterOf = (tree: Tree, id: string) =>
  tree.volumes.flatMap((volume) => volume.chapters).find((chapter) => chapter.chapter_id === id);
const withTitle = (tree: Tree, id: string, title: string): Tree => ({ ...tree, volumes: tree.volumes.map((volume) =>
  ({ ...volume, chapters: volume.chapters.map((chapter) => chapter.chapter_id === id ? { ...chapter, title } : chapter) })) });

const KINDS: Record<AuthorAct["kind"], Kind> = {
  "rename-chapter": {
    apply: (tree, { target, after }) => chapterOf(tree, target)?.title === after ? tree : withTitle(tree, target, after),
    fits: (tree, { target, before }) => chapterOf(tree, target)?.title === before,
    request: (tree, { target, after }) => ({ projectId: tree.project_scope.project_id, chapterId: target, title: after,
      order: chapterOf(tree, target)!.order, expectedTreeRevision: tree.tree_revision }),
    land: (tree, { chapter_id, title, tree_revision }) => ({ ...withTitle(tree, chapter_id, title), tree_revision }),
  },
};

/** What the page shows: `state` with the acts that the Server did not confirm. */
export const shownWith = (state: Tree, entries: readonly QueueEntry[]): Tree =>
  entries.reduce((shown, entry) => KINDS[entry.kind].apply(shown, entry), state);

export interface QueueState {
  /** What the Server said last. */
  confirmed: Tree | undefined;
  /** The acts that are not confirmed, in the order of the presses. */
  entries: readonly QueueEntry[];
}

/** The one queue for the acts of the author on the Project of the page (ADR 0164). One request is in flight at a time. */
export interface AuthorQueue {
  snapshot: () => QueueState;
  subscribe: (listener: () => void) => () => void;
  /** Adds an act at its press. `ended` runs one time at its end. False when the page shows the result of the act already. */
  add: (act: AuthorAct, ended: (end: ActEnd) => void) => boolean;
  /** The number of the last tree read that started. */
  started: () => number;
  /** Takes the tree read number `sequence`. False for a read from before the last landing or the last taken read. */
  take: (sequence: number, tree: Tree) => boolean;
  /** Takes the tree that an answer at the read number `at` gave to a tree command that is no kind yet. */
  landed: (at: number, tree: Tree) => void;
  /** Sends no entry before the end of `work`: a command that is no kind yet. */
  waitFor: (work: Promise<unknown>) => void;
}

export function createAuthorQueue({ started, read, send, newKey }: {
  started: () => number;
  read: (projectId: string) => TreeRead;
  /** Sends one request with its key, and again with the same key after no answer. */
  send: (request: ChapterUpdate, key: string) => Promise<UpdateChapterResponse>;
  newKey: () => string;
}): AuthorQueue {
  let state: QueueState = { confirmed: undefined, entries: [] };
  let taken = 0;
  let runs = false;
  const ends = new Map<string, (end: ActEnd) => void>();
  const works = new Set<Promise<unknown>>();
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of [...listeners]) listener(); };

  const take = (sequence: number, tree: Tree) => {
    if (sequence <= taken) return false;
    taken = sequence;
    state = { ...state, confirmed: tree };
    tell();
    return true;
  };
  /** Ends `head`, and after a failure also each entry that needs it. */
  const end = (head: QueueEntry, result: ActEnd, confirmed = state.confirmed) => {
    const leaves = state.entries.filter((entry) => entry === head
      || result.kind !== "applied" && entry.needs.includes(head.key));
    state = { confirmed, entries: state.entries.filter((entry) => !leaves.includes(entry)) };
    for (const { key } of leaves) {
      ends.get(key)!(result);
      ends.delete(key);
    }
    tell();
  };
  const readAgain = async (projectId: string) => {
    const { sequence, tree } = read(projectId);
    // After a failed read the page keeps its tree.
    await tree.then((now) => { take(sequence, now); }, () => {});
  };
  const has = (act: AuthorAct) => KINDS[act.kind].apply(state.confirmed!, act) === state.confirmed;

  const settle = async (entry: QueueEntry) => {
    const kind = KINDS[entry.kind];
    if (has(entry)) return end(entry, { kind: "applied", action: null });
    if (!kind.fits(state.confirmed!, entry)) return end(entry, { kind: "conflicted" });
    const sent = kind.request(state.confirmed!, entry);
    const head = { ...entry, sent };
    state = { ...state, entries: state.entries.map((each) => each === entry ? head : each) };
    let failure: ActFailure;
    let known = true;
    try {
      const { effect, receipt } = await send(sent, head.key);
      if (effect.kind === "no_effect") return end(head, { kind: "applied", action: null });
      if (effect.kind === "authoritative_applied") {
        taken = Math.max(taken, started());
        return end(head, { kind: "applied", action: receipt.author_action_sequence }, kind.land(state.confirmed!, effect));
      }
      failure = effect.kind;
    } catch (error) {
      const historical = historicalAcknowledgementUnavailable(error);
      failure = historical ? "historical" : "unconfirmed";
      known = refusedByServer(error) && !historical;
    }
    if (known) end(head, { kind: failure });
    await readAgain(sent.projectId);
    if (!known) end(head, has(head) ? { kind: "applied", action: null } : { kind: failure });
  };
  const run = async () => {
    if (runs) return;
    runs = true;
    for (;;) {
      do await Promise.all(works); while (works.size > 0);
      const [head] = state.entries;
      if (head === undefined) break;
      await settle(head);
    }
    runs = false;
  };
  return {
    snapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    add: (act, ended) => {
      if (state.confirmed === undefined) return false;
      const shown = shownWith(state.confirmed, state.entries);
      if (KINDS[act.kind].apply(shown, act) === shown) return false;
      const key = newKey();
      ends.set(key, ended);
      state = { ...state, entries: [...state.entries, { ...act, key,
        needs: state.entries.filter(({ target }) => target === act.target).map((entry) => entry.key) }] };
      tell();
      void run();
      return true;
    },
    started,
    take,
    landed: (at, tree) => {
      taken = Math.max(taken, at);
      state = { ...state, confirmed: tree };
      tell();
    },
    waitFor: (work) => {
      const done = () => { works.delete(ended); };
      const ended: Promise<void> = work.then(done, done);
      works.add(ended);
    },
  };
}

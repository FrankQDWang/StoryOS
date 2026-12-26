import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import type { TreeRead } from "./manuscript-tree-read.ts";
import { type AuthorAct, kindOf, type Tree } from "./tree-acts.ts";
import { refusedByServer, type TreeEffect, type TreeRequest, type TreeResponse } from "./tree-command.ts";

/** A request that the page sent, with its idempotency key. */
export interface SentRequest { key: string; request: TreeRequest }

export interface QueueEntry {
  act: AuthorAct;
  /** The idempotency key of its command. */
  key: string;
  /** The keys of the earlier entries that it was made on. */
  needs: readonly string[];
  /** The request of an earlier act with no known result, which this act repeats. */
  request?: TreeRequest | undefined;
}

/** `unconfirmed`: no answer or an HTTP refusal, and the tree read after it does not show the act. */
export type ActFailure = "refused" | "conflicted" | "unconfirmed" | "historical";
/**
 * `action` is the Author Action, or null when the page does not know it or when nothing changed. `id` is the id of a
 * created item. `treeRead` is false when the tree read after the failure failed, so the page does not know the tree.
 * `lost` is the request that got no answer.
 */
export type ActEnd = { kind: "applied"; action: string | null; id?: string | undefined }
  | { kind: ActFailure; treeRead: boolean; lost?: SentRequest | undefined };
const APPLIED: ActEnd = { kind: "applied", action: null };

/** What the page shows: `state` with the acts that the Server did not confirm. */
export const shownWith = (state: Tree, entries: readonly QueueEntry[]): Tree =>
  entries.reduce((shown, { act }) => kindOf(act).apply(shown, act), state);

export interface QueueState {
  /** What the Server said last. */
  confirmed: Tree | undefined;
  /** The acts that are not confirmed, in the order of the presses. */
  entries: readonly QueueEntry[];
  /** True from the press of an act until the last entry and the steps of the view around it ended. */
  runs: boolean;
}

/**
 * The steps of a view around a command. `go` sends the command and gives its end. The next command goes after these
 * steps. When they do not call `go`, the act is refused.
 */
export type ViewSteps = (act: AuthorAct, go: () => Promise<ActEnd>) => Promise<unknown>;

/** The one queue for the acts of the author on the Project of the page (ADR 0164). One request is in flight at a time. */
export interface AuthorQueue {
  snapshot: () => QueueState;
  subscribe: (listener: () => void) => () => void;
  /**
   * Adds an act at its press. `ended` runs one time at its end. `lost` is the request of the same act that got no
   * answer: it goes again with its key. False when the page shows the result of the act already.
   */
  add: (act: AuthorAct, ended: (end: ActEnd) => void, lost?: SentRequest) => boolean;
  /** The view that shows the page now gives its steps. Gives the end of it. */
  around: (steps: ViewSteps) => () => void;
  /** The number of the last tree read that started. */
  started: () => number;
  /**
   * Takes the tree read number `sequence`. False for a read from before the last landing or the last taken read, and for
   * a read that started during a request, because it can have the result of that request already.
   */
  take: (sequence: number, tree: Tree) => boolean;
}

export function createAuthorQueue({ started, read, send, newKey }: {
  started: () => number;
  read: (projectId: string) => TreeRead;
  /** Sends one request with its key, and again with the same key after no answer. With `last`, it sends one time. */
  send: (request: TreeRequest, key: string, last: boolean) => Promise<TreeResponse>;
  newKey: () => string;
}): AuthorQueue {
  let state: QueueState = { confirmed: undefined, entries: [], runs: false };
  let taken = 0;
  // The number of the last tree read before the request in flight.
  let sentAt: number | undefined;
  let steps: ViewSteps | undefined;
  const ends = new Map<string, (end: ActEnd) => void>();
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of [...listeners]) listener(); };

  /**
   * Ends `head` on the state `confirmed`, and with it each later entry that is done or cannot go on: the new state with the
   * entries before it has the act, an entry that it needs failed, or it does not fit. The `apply` of one that does not fit
   * would show what the author did not make, so it ends before the page shows the new state.
   */
  const end = (head: QueueEntry, result: ActEnd, confirmed: Tree) => {
    const results = new Map([[head.key, result]]);
    const failed = (key: string) => results.has(key) && results.get(key)!.kind !== "applied";
    let shown = confirmed;
    for (const entry of state.entries.filter((each) => each !== head)) {
      const lost = entry.needs.find(failed);
      const kind = kindOf(entry.act);
      if (kind.done(shown, entry.act)) results.set(entry.key, APPLIED);
      else if (lost !== undefined) results.set(entry.key, results.get(lost)!);
      else if (!kind.fits(shown, entry.act)) results.set(entry.key, { kind: "conflicted", treeRead: true });
      else shown = kind.apply(shown, entry.act);
    }
    state = { ...state, confirmed, entries: state.entries.filter(({ key }) => !results.has(key)) };
    for (const [key, each] of results) {
      const ended = ends.get(key)!;
      ends.delete(key);
      ended(each);
    }
    tell();
    return result;
  };
  /** The state of a tree read that starts now. After a failed read the page keeps its tree. */
  const readAgain = async (projectId: string): Promise<{ now: Tree; treeRead: boolean }> => {
    const { sequence, tree } = read(projectId);
    const now = await tree.catch(() => undefined);
    // A later read can come first.
    if (now === undefined || sequence <= taken) return { now: state.confirmed!, treeRead: sequence <= taken };
    taken = sequence;
    return { now, treeRead: true };
  };
  type Answer = { applied: { effect?: TreeEffect; action: string | null } } | { failure: ActFailure; lost: boolean };
  const ask = async ({ key, request }: SentRequest, last: boolean): Promise<Answer> => {
    sentAt = started();
    try {
      const { effect, receipt } = await send(request, key, last);
      if (effect.kind === "no_effect") return { applied: { action: null } };
      if (effect.kind !== "authoritative_applied") return { failure: effect.kind, lost: false };
      taken = Math.max(taken, started());
      return { applied: { effect, action: receipt.author_action_sequence } };
    } catch (error) {
      return historicalAcknowledgementUnavailable(error) ? { failure: "historical", lost: false }
        : { failure: "unconfirmed", lost: !refusedByServer(error) };
    } finally {
      sentAt = undefined;
    }
  };

  const settle = async (head: QueueEntry): Promise<ActEnd> => {
    const { act, key } = head;
    const kind = kindOf(act);
    const confirmed = state.confirmed!;
    if (kind.done(confirmed, act)) return end(head, APPLIED, confirmed);
    if (head.request === undefined && !kind.fits(confirmed, act)) {
      return end(head, { kind: "conflicted", treeRead: true }, confirmed);
    }
    const sent = { key, request: head.request ?? kind.request(confirmed, act) };
    let answer = await ask(sent, false);
    let known = { now: state.confirmed!, treeRead: true };
    if ("failure" in answer) {
      known = await readAgain(sent.request.projectId);
      // The read came, so the Server answers again: the same request tells whether it was applied, and its Author Action.
      if (answer.lost && known.treeRead) answer = await ask(sent, true);
    }
    const { now, treeRead } = known;
    if ("applied" in answer) {
      const { effect, action } = answer.applied;
      const id = act.kind === "create-chapter" && effect !== undefined && "chapter_id" in effect ? effect.chapter_id
        : act.kind === "create-volume" && effect !== undefined && "volume_id" in effect ? effect.volume_id : undefined;
      return end(head, { kind: "applied", action, id }, effect === undefined ? kind.apply(now, act) : kind.land(now, act, effect));
    }
    // An act that the read shows as done leaves with no sentence.
    return end(head, kind.done(now, act) ? APPLIED
      : { kind: answer.failure, treeRead, lost: answer.lost ? sent : undefined }, now);
  };
  const run = async () => {
    // The end of an act comes after its press returned.
    await Promise.resolve();
    for (let [head] = state.entries; head !== undefined; [head] = state.entries) {
      const entry = head;
      const go = () => settle(entry);
      await (steps === undefined ? go() : steps(entry.act, go));
      if (state.entries.includes(entry)) end(entry, { kind: "refused", treeRead: true }, state.confirmed!);
    }
    state = { ...state, runs: false };
    tell();
  };
  return {
    snapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    add: (act, ended, lost) => {
      if (state.confirmed === undefined) return false;
      const kind = kindOf(act);
      if (kind.done(shownWith(state.confirmed, state.entries), act)) return false;
      const key = lost?.key ?? newKey();
      ends.set(key, ended);
      const needs = state.entries.filter((entry) => kind.needs(act, entry.act)).map((entry) => entry.key);
      const { runs } = state;
      state = { ...state, runs: true, entries: [...state.entries, { act, key, needs, request: lost?.request }] };
      tell();
      if (!runs) void run();
      return true;
    },
    around: (next) => {
      steps = next;
      return () => { if (steps === next) steps = undefined; };
    },
    started,
    take: (sequence, tree) => {
      if (sequence <= taken || sentAt !== undefined && sequence > sentAt) return false;
      taken = sequence;
      state = { ...state, confirmed: tree };
      tell();
      return true;
    },
  };
}

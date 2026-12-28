import { tryCommand } from "./command-tries.ts";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import type { TreeRead } from "./manuscript-tree-read.ts";
import type { HistoryMove, HistoryStep } from "./chapter-edit-history.ts";
import { nextPlace } from "./press-order.ts";
import type { DecisionAct } from "./proposal-decision.ts";
import type { WorkEnd } from "./shown-work.ts";
import type { TextHold } from "./text-owner.ts";
import { type AuthorAct, isCreate, kindOf, titleOf, type Tree, usesItemOf } from "./tree-acts.ts";
import { type TreeRequest, type TreeResponse } from "./tree-command.ts";
import type { DecidedChange } from "./undone-decision.ts";

/** A request that the page sent, with its idempotency key. */
export interface SentRequest { key: string; request: TreeRequest }

export interface QueueEntry {
  act: AuthorAct;
  /** The idempotency key of its command. */
  key: string;
  /** Its place among the acts of the author. */
  place: number;
  /** The keys of the earlier entries that it was made on. */
  needs: readonly string[];
  /** The request of an earlier act with no known result, which this act repeats. It always goes: only the Server knows its result. */
  request?: TreeRequest | undefined;
}

/**
 * A decision on a candidate. `waits`: it has no answer. `released`: it is a Withdrawal whose request went, so the page can
 * open another Chapter. `applied`: its parts stay away. `back`: it did not apply, so its cards show again.
 */
export interface DecisionEntry {
  act: DecisionAct;
  key: string;
  place: number;
  /** The text of the page: the letters from after the press wait until the decision left the queue. */
  text: TextHold;
  phase: "waits" | "released" | "applied" | "back";
  /** The answer of an applied Acceptance: its parts, its Revision, and the Revision that the page showed then. */
  accepted?: { readonly operationIds: readonly string[]; readonly revisionId: string; readonly shownRevisionId: string } | undefined;
  /** Runs one time at its result, or when it goes with none. */
  ended: (applied: boolean) => void;
}
/** The display that shows the page now: it does a decision at its turn, and shows the ones that end before their turn. */
export interface DecisionView {
  run: (entry: DecisionEntry) => Promise<void>;
  dropped: (entries: readonly DecisionEntry[]) => void;
}
/** One press of ⌘Z that needs the Server, or the candidate that an earlier entry gives back. */
export interface UndoEntry {
  key: string;
  place: number;
  /** The Chapter of the press. A Project with no Chapter has none. */
  chapterId: string | undefined;
  /** The key of the entry that it takes back, when that one had no answer at the press. */
  of?: string | undefined;
  /** The Author Action that it takes back. With none and no `of`, it is the latest open one at its turn. */
  action?: bigint | undefined;
  /** What the page shows as taken back from the press. */
  change?: DecidedChange | undefined;
  /** It moves a step of the text at its turn, with no Author Undo. */
  step?: { readonly move: HistoryMove; readonly step: HistoryStep } | undefined;
  /** The page cannot show the text of its result, so the editor takes no input before its end. */
  closes: boolean;
  /** It only reads whether `action` is still open, after an Author Undo with no known result. */
  asks?: true | undefined;
  /** Its request went out, and the page does not have the result. */
  out?: boolean | undefined;
  /** The letters from after the press wait until it left the queue. */
  text?: TextHold | undefined;
  /** The element that had the focus at the press. */
  pressed: Element | null;
  ended: (end: WorkEnd) => void;
}
export type UndoPress = Omit<UndoEntry, "key" | "place" | "out">;
export type Entry = QueueEntry | DecisionEntry | UndoEntry;
export const isCommand = (entry: Entry): entry is QueueEntry => "needs" in entry;
export const isDecision = (entry: Entry): entry is DecisionEntry => "phase" in entry;
export const isUndo = (entry: Entry): entry is UndoEntry => "closes" in entry;
/** The presses of ⌘Z that wait or run. */
export const undosOf = (entries: readonly Entry[]): readonly UndoEntry[] => entries.filter(isUndo).filter(({ asks }) => asks !== true);

/** Resolves when `rests` holds for the entries of `queue`. An entry that comes in the place of another one counts too. */
export const queueRests = (queue: Pick<AuthorQueue, "snapshot" | "subscribe">, rests: (entries: readonly Entry[]) => boolean): Promise<void> =>
  new Promise((resolve) => {
    let ends = () => {};
    const look = async () => {
      await Promise.resolve();
      if (!rests(queue.snapshot().entries)) return;
      ends();
      resolve();
    };
    ends = queue.subscribe(() => { void look(); });
    void look();
  });

/** `unconfirmed`: no answer or an HTTP refusal, and the tree read after it does not show the act. */
export type ActFailure = "refused" | "conflicted" | "unconfirmed" | "historical";
/**
 * `action` is the Author Action, or null when the page does not know it or when nothing changed. `treeRead` is false
 * when the tree read after the failure failed, so the page does not know the tree. `lost` is the request that got no
 * answer. `dropped`: an act that made its item or its place failed, and only that act has a sentence. `deleted`: a create
 * failed, and the author deleted its item already.
 */
export type ActEnd = { kind: "applied"; action: string | null } | { kind: "dropped" | "deleted" }
  | { kind: ActFailure; treeRead: boolean; lost?: SentRequest | undefined };
const APPLIED: ActEnd = { kind: "applied", action: null };
/** True when `act` was made on the result of `earlier`, so that it ends when `earlier` fails. */
const needs = (act: AuthorAct, earlier: AuthorAct): boolean => isCreate(earlier) ? usesItemOf(act, earlier)
  : act.kind === "rename" && earlier.kind === "rename" && act.target === earlier.target;

/** What the page shows: `state` with the acts that the Server did not confirm. */
export const shownWith = (state: Tree, entries: readonly Entry[]): Tree =>
  entries.reduce((shown, entry) => isCommand(entry) ? kindOf(entry.act).apply(shown, entry.act) : shown, state);

export interface QueueState {
  /** What the Server said last. */
  confirmed: Tree | undefined;
  /** The acts that are not confirmed, in the order of the presses. */
  entries: readonly Entry[];
  /** True from a press until the last entry and the steps of the view around it ended. An Author Undo alone does not count. */
  runs: boolean;
}

/** What the view that shows the page gives to the queue. The queue asks for it at the time of use, and not at the press. */
export interface QueueView {
  /**
   * The steps around a command. `go` sends the command and gives its end. The next command goes after these steps. When
   * they fail or do not call `go`, the act is refused. A step waits only for work that is not in the queue.
   */
  steps: (act: AuthorAct, go: () => Promise<ActEnd>) => Promise<unknown>;
  /** Takes the end of each act for the page, before the function of its press gets it. */
  ended: (entry: QueueEntry, end: ActEnd) => void;
}

/** The one queue for the acts of the author on the Project of the page (ADR 0164). One request is in flight at a time. */
export interface AuthorQueue {
  snapshot: () => QueueState;
  subscribe: (listener: () => void) => () => void;
  /**
   * Adds an act at its press. `ended` runs one time at its end. `lost` is the request of the same act that got no
   * answer: it goes again with its key. False when the page shows the result of the act already.
   */
  add: (act: AuthorAct, ended: (end: ActEnd) => void, lost?: SentRequest) => boolean;
  /** `view` shows the page now. Gives the end of it. */
  around: (view: QueueView) => () => void;
  /** The number of the last tree read that started. */
  started: () => number;
  /**
   * Takes the tree read number `sequence`. False for a read from before the last landing or the last taken read, and
   * during a request, because the read can have the result of that request already.
   */
  take: (sequence: number, tree: Tree) => boolean;
  /** Adds a decision at its press. It leaves the queue at the end of `run` of the view. */
  decide: (act: DecisionAct, text: TextHold, ended: DecisionEntry["ended"]) => void;
  /** Gives the end of the view. */
  deciding: (view: DecisionView) => () => void;
  /** `action` is the Author Action of an applied decision. */
  change: (key: string, change: Pick<DecisionEntry, "phase" | "accepted">, action?: string | null) => void;
  /** Ends each decision whose turn did not come. */
  dropDecisions: () => void;
  /** Adds a press of ⌘Z. It leaves the queue at `dropUndo`, or at the end of the function of `undoing`. */
  undo: (press: UndoPress) => void;
  /** `run` does an Author Undo at its turn. Gives the end of it. */
  undoing: (run: (entry: UndoEntry) => Promise<void>) => () => void;
  changeUndo: (key: string, change: Pick<UndoEntry, "out" | "closes">) => void;
  /**
   * Takes an Author Undo out. After "saved" with `ofTree`, a rename that waits and was made on a title that this Undo changed
   * goes on from the title of now, so the last title of the author wins.
   */
  dropUndo: (key: string, end: WorkEnd, ofTree?: boolean) => void;
  /** Ends each Author Undo whose turn did not come. */
  dropUndos: () => void;
}
/** The part of the queue for decisions and Author Undos. */
export type DecisionQueue = Omit<AuthorQueue, "add" | "around" | "started" | "take">;

export function createAuthorQueue({ started, read, send, newKey }: {
  started: () => number;
  read: (projectId: string) => TreeRead;
  /** Sends one request with its key one time. */
  send: (request: TreeRequest, key: string, limitMs: number) => Promise<TreeResponse>;
  newKey: () => string;
}): AuthorQueue {
  let state: QueueState = { confirmed: undefined, entries: [], runs: false };
  let taken = 0;
  let inFlight = false;
  // The entries go one after the other now.
  let goes = false;
  let view: QueueView | undefined;
  let decider: DecisionView | undefined;
  let undoer: ((entry: UndoEntry) => Promise<void>) | undefined;
  let turn: string | undefined;
  // The tree at the turn of an Author Undo.
  let atUndo: Tree | undefined;
  const presses = new Map<string, (end: ActEnd) => void>();
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of [...listeners]) listener(); };

  const dropUndo: AuthorQueue["dropUndo"] = (key, end, ofTree = false) => {
    const entry = state.entries.filter(isUndo).find((each) => each.key === key);
    if (entry === undefined) return;
    const [before, now] = [atUndo, state.confirmed];
    const renamed = new Set<string>();
    state = { ...state, entries: state.entries.flatMap((each): Entry[] => {
      if (each === entry) return [];
      if (!ofTree || end !== "saved" || before === undefined || now === undefined || !isCommand(each) || each.act.kind !== "rename"
        || renamed.has(each.act.target)) return [each];
      renamed.add(each.act.target);
      const title = titleOf(now, each.act);
      return each.act.before !== titleOf(before, each.act) || title === undefined ? [each] : [{ ...each, act: { ...each.act, before: title } }];
    }) };
    entry.text?.end();
    entry.ended(end);
    tell();
  };
  /** The entry `key` ended. An Undo of it gets its Author Action, or it has nothing to take back. */
  const undosGo = (key: string, action: string | null | undefined) => {
    for (const each of state.entries.filter(isUndo).filter(({ of, action: known }) => of === key && known === undefined)) {
      if (action == null) dropUndo(each.key, "not_saved");
      else state = { ...state, entries: state.entries.map((entry) => entry === each ? { ...each, action: BigInt(action) } : entry) };
    }
  };

  /**
   * Ends `head` on the state `confirmed`, and with it each later entry that is done or cannot go on: the new state with the
   * entries before it has the act, an entry that it needs failed, or it does not fit. The `apply` of one that does not fit
   * would show what the author did not make, so it ends before the page shows the new state. A kept request goes on.
   */
  const end = (head: QueueEntry, result: ActEnd, confirmed: Tree) => {
    const results = new Map([[head, result]]);
    // The lost request of a failed entry is not the one of the entry that needs it.
    const failures = new Map<string, ActEnd>();
    const ends = (entry: QueueEntry, each: ActEnd) => {
      results.set(entry, each);
      if (each.kind === "applied") return;
      failures.set(entry.key, "treeRead" in each && !isCreate(entry.act) ? { kind: each.kind, treeRead: each.treeRead }
        : { kind: "dropped" });
    };
    ends(head, result);
    let shown = confirmed;
    for (const entry of state.entries) {
      if (entry === head || !isCommand(entry)) continue;
      const failure = entry.needs.map((key) => failures.get(key)).find((each) => each !== undefined);
      const kind = kindOf(entry.act);
      if (entry.request === undefined && kind.done(shown, entry.act)) ends(entry, APPLIED);
      else if (failure !== undefined) ends(entry, failure);
      else if (entry.request === undefined && !kind.fits(shown, entry.act)) ends(entry, { kind: "conflicted", treeRead: true });
      else shown = kind.apply(shown, entry.act);
    }
    const deletes = state.entries.flatMap((entry) => isCommand(entry) && entry.act.kind === "delete" ? [entry.act.target] : []);
    state = { ...state, confirmed, entries: state.entries.filter((entry) => !isCommand(entry) || !results.has(entry)) };
    for (const [entry, each] of results) {
      const ended = presses.get(entry.key)!;
      presses.delete(entry.key);
      view?.ended(entry, each);
      undosGo(entry.key, each.kind === "applied" ? each.action : undefined);
      ended(each.kind !== "applied" && isCreate(entry.act) && deletes.includes(entry.act.target) ? { kind: "deleted" } : each);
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
  const ask = async ({ key, request }: SentRequest, limitMs: number): Promise<TreeResponse> => {
    inFlight = true;
    try {
      const answer = await send(request, key, limitMs);
      if (answer.effect.kind === "authoritative_applied") taken = Math.max(taken, started());
      return answer;
    } finally {
      inFlight = false;
    }
  };

  const settle = async (head: QueueEntry): Promise<ActEnd> => {
    const { act, key } = head;
    const kind = kindOf(act);
    const confirmed = state.confirmed!;
    if (head.request === undefined) {
      if (kind.done(confirmed, act)) return end(head, APPLIED, confirmed);
      if (!kind.fits(confirmed, act)) return end(head, { kind: "conflicted", treeRead: true }, confirmed);
    }
    const sent = { key, request: head.request ?? kind.request(confirmed, act) };
    let known: Awaited<ReturnType<typeof readAgain>> | undefined;
    const tries = await tryCommand((limitMs) => ask(sent, limitMs), async () => {
      known = await readAgain(sent.request.projectId);
      return known.treeRead;
    });
    const answer = "answer" in tries ? tries.answer : undefined;
    const failure: ActFailure | undefined = answer?.effect.kind === "refused" || answer?.effect.kind === "conflicted" ? answer.effect.kind
      : !("error" in tries) ? undefined : historicalAcknowledgementUnavailable(tries.error) ? "historical" : "unconfirmed";
    if (failure !== undefined) known ??= await readAgain(sent.request.projectId);
    const { now, treeRead } = known ?? { now: state.confirmed!, treeRead: true };
    if (failure === undefined) {
      const effect = answer!.effect.kind === "authoritative_applied" ? answer!.effect : undefined;
      const action = effect === undefined ? null : answer!.receipt.author_action_sequence;
      // The tree can have the act already, from the read or from later acts when the answer is a stored one.
      return end(head, { kind: "applied", action }, effect === undefined ? kind.apply(now, act)
        : BigInt(effect.tree_revision) > BigInt(now.tree_revision)
          ? { ...kind.apply(now, act), tree_revision: effect.tree_revision } : now);
    }
    // An act that the read shows as done leaves with no sentence.
    return end(head, kind.done(now, act) ? APPLIED
      : { kind: failure, treeRead, lost: "error" in tries && tries.lost ? sent : undefined }, now);
  };
  /** The one end of each decision, also of one that no view did. */
  const endDecision = ({ key }: DecisionEntry, applied: boolean) => {
    const entry = state.entries.filter(isDecision).find((each) => each.key === key);
    if (entry?.phase === "waits" || entry?.phase === "released") entry.ended(applied);
    if (!applied) undosGo(key, undefined);
  };
  /** The steps around an entry ended. */
  const rests = () => {
    state = { ...state, runs: state.entries.some((entry) => !isUndo(entry)) };
    tell();
  };
  const run = async () => {
    // The end of an act comes after its press returned.
    await Promise.resolve();
    for (let [head] = state.entries; head !== undefined; [head] = state.entries) {
      const entry = head;
      turn = entry.key;
      if (isUndo(entry)) {
        atUndo = state.confirmed;
        await undoer?.(entry).catch(() => {});
        dropUndo(entry.key, "not_saved");
        continue;
      }
      if (isDecision(entry)) {
        await decider?.run(entry).catch(() => {});
        endDecision(entry, false);
        state = { ...state, entries: state.entries.filter(({ key }) => key !== entry.key) };
        entry.text.end();
        rests();
        continue;
      }
      const go = () => settle(entry);
      try {
        await (view === undefined ? go() : view.steps(entry.act, go));
      } catch {
        // The act ends here, and the next one goes on.
      }
      if (state.entries.includes(entry)) end(entry, { kind: "refused", treeRead: true }, state.confirmed!);
      rests();
    }
    goes = false;
  };
  const enter = (entry: Entry) => {
    state = { ...state, runs: state.runs || !isUndo(entry), entries: [...state.entries, entry] };
    tell();
    if (goes) return;
    goes = true;
    void run();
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
      if (lost === undefined && kind.done(shownWith(state.confirmed, state.entries), act)) return false;
      const key = lost?.key ?? newKey();
      presses.set(key, ended);
      const needed = lost !== undefined ? [] : state.entries.filter((entry) => isCommand(entry) && needs(act, entry.act))
        .map((entry) => entry.key);
      enter({ act, key, place: nextPlace(), needs: needed, request: lost?.request });
      return true;
    },
    around: (next) => {
      view = next;
      return () => { if (view === next) view = undefined; };
    },
    started,
    take: (sequence, tree) => {
      if (sequence <= taken || inFlight) return false;
      taken = sequence;
      state = { ...state, confirmed: tree };
      tell();
      return true;
    },
    decide: (act, text, ended) => { enter({ act, text, key: newKey(), place: nextPlace(), phase: "waits", ended }); },
    deciding: (next) => {
      decider = next;
      return () => { if (decider === next) decider = undefined; };
    },
    change: (key, change, action) => {
      const entry = state.entries.filter(isDecision).find((each) => each.key === key);
      if (entry === undefined) return;
      if (change.phase === "applied" || change.phase === "back") endDecision(entry, change.phase === "applied");
      if (change.phase === "applied") undosGo(key, action);
      state = { ...state, entries: state.entries.map((each) => each === entry ? { ...entry, ...change } : each) };
      tell();
    },
    undo: (press) => { enter({ ...press, key: newKey(), place: nextPlace() }); },
    undoing: (next) => {
      undoer = next;
      return () => { if (undoer === next) undoer = undefined; };
    },
    changeUndo: (key, change) => {
      state = { ...state, entries: state.entries.map((entry) => entry.key === key && isUndo(entry) ? { ...entry, ...change } : entry) };
      tell();
    },
    dropUndo,
    dropUndos: () => {
      for (const { key } of state.entries.filter(isUndo)) if (key !== turn) dropUndo(key, "not_saved");
    },
    dropDecisions: () => {
      const dropped = state.entries.filter(isDecision).filter(({ key }) => key !== turn);
      for (const entry of dropped) endDecision(entry, false);
      state = { ...state, entries: state.entries.filter((entry) => !isDecision(entry) || entry.key === turn) };
      for (const { text } of dropped) text.end();
      decider?.dropped(dropped);
      rests();
    },
  };
}

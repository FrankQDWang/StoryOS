import type { ProjectOpenState, ReplaceAllMatchesResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

import { chapterTitles } from "./chapter-number.ts";
import { tryCommand } from "./command-tries.ts";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import type { TreeRead } from "./manuscript-tree-read.ts";
import type { HistoryMove, HistoryStep } from "./chapter-edit-history.ts";
import { nextPlace } from "./press-order.ts";
import type { DecisionAct } from "./proposal-decision.ts";
import type { WorkEnd } from "./shown-work.ts";
import type { TextHold } from "./text-owner.ts";
import { type AuthorAct, changesTree, isCreate, kindOf, type Place, type ReplaceAct, titleOf, type Tree, type TreeChange, usesItemOf } from "./tree-acts.ts";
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
  /** The text of the page: the texts from before the press go before its request, and the later ones after its end. */
  text?: TextHold | undefined;
  /** What its ⌘Z shows in the tree. */
  back?: TreeChange | undefined;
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
  /** Runs one time at its result, or when it goes with none. `gone`: ⌘Z took it back before its command. */
  ended: (end: WorkEnd) => void;
}
/** The display that shows the page now: it does a decision at its turn, and shows the ones that end before their turn. */
export interface DecisionView {
  run: (entry: DecisionEntry) => Promise<void>;
  dropped: (entries: readonly DecisionEntry[]) => void;
  /** The Arriving Chapter. A decision on it waits for the display of its open. */
  arriving?: string | undefined;
}
/** One press of ⌘Z or ⇧⌘Z that needs the Server, or the candidate that an earlier entry gives back. */
export interface UndoEntry {
  key: string;
  place: number;
  move: HistoryMove;
  /** The place of the act that it takes back or does again. Zero: an earlier entry `closes`, and this one finds its act at its turn. */
  at: number;
  /** The Chapter of the press. A Project with no Chapter has none. */
  chapterId: string | undefined;
  /** The key of the entry that it takes back, when that one had no answer at the press. */
  of?: string | undefined;
  /** The Author Action that it takes back. */
  action?: bigint | undefined;
  /** What the page shows as taken back from the press. */
  change?: DecidedChange | undefined;
  /** The same for a command of the tree. */
  back?: TreeChange | undefined;
  /** The place of the latest act of the author at the press. The presses with no act between them have the same one. */
  since: number;
  /** It moves this step of the text at its turn, with no Author Undo. */
  step?: HistoryStep | undefined;
  /** The page cannot show the text of its result, so before its end the editor takes no input, and each later press waits. */
  closes: boolean;
  /** It takes 全部替换 back, so it changes the text of Chapters that the page does not show. */
  ofReplace?: boolean | undefined;
  /** Its request went out, and the page does not have the result. */
  out?: boolean | undefined;
  /** The letters from after the press wait until it left the queue. */
  text?: TextHold | undefined;
  /** The element that had the focus at the press. */
  pressed: Element | null;
  /** `entry` is the entry at its end. */
  ended: (end: WorkEnd, entry: UndoEntry) => void;
}
export type UndoPress = Omit<UndoEntry, "key" | "place" | "out">;
/** What a press takes back. A press whose act was not there goes on to the act before it, with the same place and texts. */
export type UndoTarget = Pick<UndoEntry, "at" | "of" | "action" | "change" | "back" | "step" | "closes" | "chapterId" | "ofReplace">;
/** It only reads whether the action `asks` is still open, after an Author Undo with no known result. */
export interface AskEntry { key: string; place: number; asks: bigint; ended: () => void }
export type Entry = QueueEntry | DecisionEntry | UndoEntry | AskEntry;
export const isCommand = (entry: Entry): entry is QueueEntry => "needs" in entry;
export const isReplace = (entry: Entry): entry is QueueEntry & { act: ReplaceAct } => isCommand(entry) && entry.act.kind === "replace";
export const isDecision = (entry: Entry): entry is DecisionEntry => "phase" in entry;
export const isUndo = (entry: Entry): entry is UndoEntry => "closes" in entry;
/** An act of the author that is no ⌘Z. */
export const isWork = (entry: Entry): boolean => isCommand(entry) || isDecision(entry);
/** The presses of ⌘Z and ⇧⌘Z that wait or run. */
export const undosOf = (entries: readonly Entry[]): readonly UndoEntry[] => entries.filter(isUndo);
/** The acts with no answer that ⌘Z can take back and that none of `undos` is for. A choice of one place is no such act. */
export const openWorks = (entries: readonly Entry[], undos = undosOf(entries)): readonly (QueueEntry | DecisionEntry)[] =>
  entries.filter((entry) => isCommand(entry) || isDecision(entry))
    .filter((entry) => isCommand(entry) ? entry.act.kind !== "choose-place" : entry.phase === "waits" || entry.phase === "released").filter(({ key }) => !undos.some(({ of }) => of === key));

/** Resolves when `rests` holds for the entries of `queue`. */
export const queueRests = (queue: Pick<AuthorQueue, "snapshot" | "subscribe">, rests: (entries: readonly Entry[]) => boolean): Promise<void> =>
  new Promise((resolve) => {
    let ends = () => {};
    const look = () => {
      if (!rests(queue.snapshot().entries)) return;
      ends();
      resolve();
    };
    ends = queue.subscribe(look);
    look();
  });

/** `unconfirmed`: no answer or an HTTP refusal, and the tree read after it does not show the act. */
export type ActFailure = "refused" | "conflicted" | "unconfirmed" | "historical";
/**
 * `action` is the Author Action, or null when the page does not know it or when nothing changed. `open` is the Current
 * Chapter after a delete, when its answer gave it, and `replaced` is the effect of 全部替换. `treeRead` is false
 * when the tree read after the failure failed, so the page does not know the tree. `lost` is the request that got no
 * answer. `tooLarge` is the Chapter that refused 全部替换, and `unsavedIn` is another Chapter
 * whose letters it cannot send. `dropped`: an act that made its item or its place failed, and only that act has a sentence, or a choice before a replacement failed. `deleted`: a create
 * failed, and the author deleted its item already.
 */
export type ActEnd = { kind: "applied"; action: string | null; open?: ProjectOpenState; replaced?: ReplaceAllMatchesResponse["effect"] } | { kind: "dropped" | "deleted" }
  | { kind: ActFailure; treeRead: boolean; lost?: SentRequest | undefined; tooLarge?: string | undefined; unsavedIn?: string | undefined };
const APPLIED: ActEnd = { kind: "applied", action: null };
/** True when `act` was made on the result of `earlier`, so that it ends when `earlier` fails. */
const needs = (act: AuthorAct, earlier: AuthorAct): boolean => isCreate(earlier) ? usesItemOf(act, earlier)
  // The Server replaces with the choices that it has, so without one of them it would change a place that stays.
  : earlier.kind === "choose-place" ? act.kind === "replace" && act.source.kind === "suggestion" && act.source.tool_call_id === earlier.target
  : act.kind === "rename" && earlier.kind === "rename" && act.target === earlier.target;

/** `shown` with the command of `entry`, or with the command that it takes back not made. */
const withEntry = (shown: Tree, entry: Entry): Tree => isCommand(entry) ? kindOf(entry.act).apply(shown, entry.act)
  : isUndo(entry) ? entry.back?.(shown) ?? shown : shown;
/** What the page shows: `state` with the acts that the Server did not confirm. */
export const shownWith = (state: Tree, entries: readonly Entry[]): Tree => entries.reduce(withEntry, state);
/**
 * `entries` with no `gone`. A later rename that was made on the title of its result goes on from the title that shows
 * without it. Each other entry stays the same object, also the one whose request is on its way: `end` finds it by that.
 */
const without = (state: Tree | undefined, entries: readonly Entry[], gone: UndoEntry): readonly Entry[] => {
  const from = entries.indexOf(gone);
  const rest = entries.filter((entry) => entry !== gone);
  if (state === undefined || gone.back === undefined) return rest;
  return rest.map((entry, at) => {
    if (at < from || !isCommand(entry)) return entry;
    const { act } = entry;
    if (act.kind !== "rename") return entry;
    const title = (before: readonly Entry[]) => titleOf(shownWith(state, before), act);
    const before = title(rest.slice(0, at));
    if (before === undefined || before === act.before || act.before !== title(entries.slice(0, at + 1))) return entry;
    const now = { ...act, before };
    return { ...entry, act: now, back: kindOf(now).undone(state, now) };
  });
};

export interface QueueState {
  /** What the Server said last. */
  confirmed: Tree | undefined;
  /** The acts that are not confirmed, in the order of the presses. */
  entries: readonly Entry[];
  /** True from a press until the last entry and the steps of the view around it ended. An Author Undo alone does not count. */
  runs: boolean;
  /** The last delete of the author with the title at its press, until their next command of the tree or their open of another Chapter. */
  lastDelete?: { readonly place: Place; readonly title: string } | undefined;
}
/** The shown title of a Chapter in the tree that the page shows, or undefined when that tree does not have it. */
export const shownTitle = ({ confirmed, entries }: Pick<QueueState, "confirmed" | "entries">, chapterId: string): string | undefined =>
  confirmed && chapterTitles(shownWith(confirmed, entries)).get(chapterId)?.shown;

/** What the view that shows the page gives to the queue. The queue asks for it at the time of use, and not at the press. */
export interface QueueView {
  /**
   * The steps around a command. `go` sends the command and gives its end. The next command goes after these steps. When
   * they fail or do not call `go`, the act is refused. A step waits only for work that is not in the queue.
   */
  steps: (act: AuthorAct, go: () => Promise<ActEnd>) => Promise<unknown>;
  /** Shows the new text of an answer of 全部替换, before the act leaves the queue and before each text of after its press goes. */
  replaced?: ((act: ReplaceAct, answer: ReplaceAllMatchesResponse) => Promise<void>) | undefined;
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
  /** The author opened another Chapter. */
  forgetsDelete: () => void;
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
  /** Takes out a decision that waits for the open of its Chapter. */
  dropDecision: (key: string, end: WorkEnd) => void;
  /** Ends each decision whose turn did not come. */
  dropDecisions: () => void;
  /** Adds a press of ⌘Z or ⇧⌘Z. It leaves the queue at `dropUndo`, or at the end of the function of `undoing`. */
  undo: (press: UndoPress) => void;
  /** Resolves when the function of `undoing` asked for the result of the Undo of `action`. */
  ask: (action: bigint) => Promise<void>;
  /** `run` does an Author Undo at its turn. Gives the end of it. */
  undoing: (run: (entry: UndoEntry | AskEntry) => Promise<void>) => () => void;
  changeUndo: (key: string, change: Partial<UndoTarget> & Partial<Pick<UndoEntry, "out" | "text" | "ended">>) => void;
  /** The Server took the command of the tree of this Author Undo back. A tree read from before that does not count. */
  undone: (key: string) => void;
  /** Takes an Author Undo out. */
  dropUndo: (key: string, end: WorkEnd) => void;
  /** Ends each Author Undo whose turn did not come. With `since`, a press from after a later act of the author stays: it takes that act back. */
  dropUndos: (since?: number) => void;
}
/** The part of the queue for decisions and Author Undos. */
export type DecisionQueue = Omit<AuthorQueue, "add" | "forgetsDelete" | "around" | "started" | "take">;

export function createAuthorQueue({ press = () => undefined, session = () => "", started, read, send, newKey }: {
  /** The text of the page at the press of a command of the tree. */
  press?: () => TextHold | undefined;
  /** The Editor Session of the page now. */
  session?: () => string;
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
  let asksAgain = () => {};
  let undoer: ((entry: UndoEntry | AskEntry) => Promise<void>) | undefined;
  let turn: string | undefined;
  const presses = new Map<string, (end: ActEnd) => void>();
  const listeners = new Set<() => void>();
  const tell = () => {
    asksAgain();
    for (const listener of [...listeners]) listener();
  };
  const showsWith = (next: DecisionView | undefined) => {
    decider = next;
    asksAgain();
  };
  /**
   * The decision `entry` waits only while it is in the queue and the display that shows now has its Chapter as the arriving one.
   * Each change of the queue and of the display asks again. At a draw, the next view is there before the answer.
   */
  const waitsForOpen = async (entry: DecisionEntry) => {
    while (state.entries.includes(entry) && decider?.arriving === entry.act.chapterId) await new Promise<void>((ask) => { asksAgain = ask; });
  };

  const dropUndo: AuthorQueue["dropUndo"] = (key, end) => {
    const entry = state.entries.filter(isUndo).find((each) => each.key === key);
    if (entry === undefined) return;
    state = { ...state, entries: without(state.confirmed, state.entries, entry) };
    entry.text?.end();
    entry.ended(end, entry);
    tell();
  };
  /** The entry `key` ended. An Undo of it gets its Author Action and what it shows now, or it has nothing to take back. */
  const undosGo = (key: string, action: string | null | undefined, back?: TreeChange) => {
    for (const each of state.entries.filter(isUndo).filter(({ of, action: known }) => of === key && known === undefined)) {
      if (action == null) dropUndo(each.key, "not_saved");
      else state = { ...state, entries: state.entries.map((entry) => entry !== each ? entry
        : { ...each, action: BigInt(action), back: each.back && (back ?? each.back) }) };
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
      failures.set(entry.key, "treeRead" in each && !isCreate(entry.act) && entry.act.kind !== "choose-place" ? { kind: each.kind, treeRead: each.treeRead }
        : { kind: "dropped" });
    };
    ends(head, result);
    let shown = confirmed;
    for (const entry of state.entries) {
      if (entry === head) continue;
      if (!isCommand(entry)) {
        shown = withEntry(shown, entry);
        continue;
      }
      const failure = entry.needs.map((key) => failures.get(key)).find((each) => each !== undefined);
      const kind = kindOf(entry.act);
      if (entry.request === undefined && kind.done(shown, entry.act)) ends(entry, APPLIED);
      else if (failure !== undefined) ends(entry, failure);
      else if (entry.request === undefined && !kind.fits(shown, entry.act)) ends(entry, { kind: "conflicted", treeRead: true });
      else shown = withEntry(shown, entry);
    }
    const { confirmed: before } = state;
    const deletes = state.entries.flatMap((entry) => isCommand(entry) && entry.act.kind === "delete" ? [entry.act.target] : []);
    state = { ...state, confirmed, entries: state.entries.filter((entry) => !isCommand(entry) || !results.has(entry)) };
    for (const [entry, each] of results) {
      const ended = presses.get(entry.key)!;
      presses.delete(entry.key);
      entry.text?.end();
      // An act before it can have another result than at the press, so its ⌘Z goes back to the tree of before its answer.
      const back = entry === head && before !== undefined ? kindOf(entry.act).undone(before, entry.act) ?? entry.back : entry.back;
      view?.ended({ ...entry, back }, each);
      undosGo(entry.key, each.kind === "applied" ? each.action : undefined, back);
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
    // Without the save, the command goes too: the network can be back for it, and the text then goes after it.
    const saved = await head.text?.flush();
    const confirmed = state.confirmed!;
    // 全部替换 changes text, and a text from before it cannot go after it.
    const unsavedIn = act.kind === "replace" && saved !== false ? await head.text?.elsewhere() : undefined;
    if (act.kind === "replace" && (saved === false || unsavedIn !== undefined)) return end(head, { kind: "unconfirmed", treeRead: true, unsavedIn }, confirmed);
    if (head.request === undefined) {
      if (kind.done(confirmed, act)) return end(head, APPLIED, confirmed);
      if (!kind.fits(confirmed, act)) return end(head, { kind: "conflicted", treeRead: true }, confirmed);
    }
    const sent = { key, request: head.request ?? kind.request(confirmed, act, session()) };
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
    if (failure === undefined && act.kind === "replace") {
      const replaced = answer as ReplaceAllMatchesResponse;
      await view?.replaced?.(act, replaced);
      return end(head, { kind: "applied", action: replaced.receipt.author_action_sequence, replaced: replaced.effect }, state.confirmed!);
    }
    if (failure === undefined) {
      const effect = answer!.effect.kind === "authoritative_applied" && "tree_revision" in answer!.effect ? answer!.effect : undefined;
      const action = effect === undefined && changesTree(act) ? null : answer!.receipt.author_action_sequence;
      // The tree can have the act already, from the read or from later acts when the answer is a stored one.
      return end(head, { kind: "applied", action, ...act.kind === "delete" ? { open: answer!.project.open } : {} }, effect === undefined ? kind.apply(now, act)
        : BigInt(effect.tree_revision) > BigInt(now.tree_revision)
          ? { ...kind.apply(now, act), tree_revision: effect.tree_revision } : now);
    }
    // An act that the read shows as done leaves with no sentence.
    return end(head, kind.done(now, act) ? APPLIED
      : { kind: failure, treeRead, lost: "error" in tries && tries.lost ? sent : undefined,
        tooLarge: answer?.effect.kind === "refused" && "chapter_id" in answer.effect ? answer.effect.chapter_id : undefined }, now);
  };
  /** The one end of each decision, also of one that no view did. */
  const endDecision = ({ key }: DecisionEntry, end: WorkEnd) => {
    const entry = state.entries.filter(isDecision).find((each) => each.key === key);
    if (entry?.phase === "waits" || entry?.phase === "released") entry.ended(end);
    if (end !== "saved") undosGo(key, undefined);
  };
  /** The steps around an entry ended. */
  const rests = () => {
    state = { ...state, runs: state.entries.some(isWork) };
    tell();
  };
  const run = async () => {
    // The end of an act comes after its press returned.
    await Promise.resolve();
    for (let [head] = state.entries; head !== undefined; [head] = state.entries) {
      const entry = head;
      turn = entry.key;
      if (isUndo(entry)) {
        await undoer?.(entry).catch(() => {});
        dropUndo(entry.key, "not_saved");
        continue;
      }
      if ("asks" in entry) {
        await undoer?.(entry).catch(() => {});
        state = { ...state, entries: state.entries.filter((each) => each !== entry) };
        entry.ended();
        tell();
        continue;
      }
      if (isDecision(entry)) {
        await waitsForOpen(entry);
        if (!state.entries.includes(entry)) continue;
        await decider?.run(entry).catch(() => {});
        endDecision(entry, "not_saved");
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
    state = { ...state, runs: state.runs || isWork(entry), entries: [...state.entries, entry] };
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
      const { entries } = state;
      const kind = kindOf(act);
      const shown = shownWith(state.confirmed, entries);
      if (lost === undefined && kind.done(shown, act)) return false;
      const key = lost?.key ?? newKey();
      presses.set(key, ended);
      // A command that ⌘Z took back is not under this act.
      const needed = lost !== undefined ? [] : entries.filter((entry) => isCommand(entry) && needs(act, entry.act)
        && !undosOf(entries).some(({ of }) => of === entry.key)).map((entry) => entry.key);
      if (changesTree(act)) {
        const title = act.kind !== "delete" ? undefined : act.item === "volume" ? titleOf(shown, act) : chapterTitles(shown).get(act.target)?.shown;
        state = { ...state, lastDelete: act.kind === "delete" && title !== undefined ? { place: { item: act.item, target: act.target }, title } : undefined };
      }
      enter({ act, key, place: nextPlace(), needs: needed, request: lost?.request, text: press(), back: kind.undone(shown, act) });
      return true;
    },
    forgetsDelete: () => {
      if (state.lastDelete === undefined) return;
      state = { ...state, lastDelete: undefined };
      tell();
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
      showsWith(next);
      return () => { if (decider === next) showsWith(undefined); };
    },
    change: (key, change, action) => {
      const entry = state.entries.filter(isDecision).find((each) => each.key === key);
      if (entry === undefined) return;
      if (change.phase === "applied" || change.phase === "back") endDecision(entry, change.phase === "applied" ? "saved" : "not_saved");
      if (change.phase === "applied") undosGo(key, action);
      state = { ...state, entries: state.entries.map((each) => each === entry ? { ...entry, ...change } : each) };
      tell();
    },
    undo: (press) => { enter({ ...press, key: newKey(), place: nextPlace() }); },
    ask: (asks) => new Promise((resolve) => { enter({ asks, key: newKey(), place: nextPlace(), ended: resolve }); }),
    undoing: (next) => {
      undoer = next;
      return () => { if (undoer === next) undoer = undefined; };
    },
    changeUndo: (key, change) => {
      state = { ...state, entries: state.entries.map((entry) => entry.key === key && isUndo(entry) ? { ...entry, ...change } : entry) };
      tell();
    },
    undone: (key) => {
      const back = state.entries.filter(isUndo).find((entry) => entry.key === key)?.back;
      if (back === undefined || state.confirmed === undefined) return;
      taken = Math.max(taken, started());
      state = { ...state, confirmed: back(state.confirmed) };
      tell();
    },
    dropUndo,
    dropUndos: (since) => {
      for (const entry of state.entries.filter(isUndo)) if (entry.key !== turn && (since === undefined || entry.since === since)) dropUndo(entry.key, "not_saved");
    },
    dropDecision: (key, end) => {
      const entry = state.entries.filter(isDecision).find((each) => each.key === key);
      if (entry === undefined) return;
      endDecision(entry, end);
      state = { ...state, entries: state.entries.filter((each) => each.key !== key) };
      entry.text.end();
      rests();
    },
    dropDecisions: () => {
      const dropped = state.entries.filter(isDecision).filter(({ key }) => key !== turn);
      for (const entry of dropped) endDecision(entry, "not_saved");
      state = { ...state, entries: state.entries.filter((entry) => !isDecision(entry) || entry.key === turn) };
      for (const { text } of dropped) text.end();
      decider?.dropped(dropped);
      rests();
    },
  };
}

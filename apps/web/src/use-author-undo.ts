import { type RefObject, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { type DecisionEntry, type DecisionQueue, isCommand, isDecision, isReplace, isUndo, openWorks, type QueueEntry, shownTitle, type UndoEntry, undosOf,
  type UndoTarget } from "./author-queue.ts";
import type { OpenCandidate } from "./candidate-input-rule.ts";
import { type ChapterHistory, type HistoryMove, type HistoryStep, type ServerAct, staysIn, type StepEnd } from "./chapter-edit-history.ts";
import { editorParagraphs } from "./chapter-copies.ts";
import type { EditorSessionWritingController } from "./editor-session-writing.ts";
import type { EditorReadyState } from "./editor-types.ts";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { editsProject } from "./project-edit-lock.ts";
import { decisionNames } from "./proposal-decision.ts";
import { readAgainAfterFailure } from "./read-again.ts";
import type { ShownWork } from "./shown-work.ts";
import type { UndoPresses } from "./undo-presses.ts";
import { AuthorUndoLaterChapterError, AuthorUndoUnchangedError, closedAfter, type FreePlaces, runUndo, type UndoEnd } from "./undo-run.ts";
import { changesNoText, leavesOf } from "./tree-acts.ts";
import { beforeChange, changeOf, type DecidedChange, NO_CHANGE, replacedAt, textWith } from "./undone-decision.ts";
import { undoneCard, unrejectedCard } from "./waiting-cards.ts";
import { getEditorSession } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/** A later press finds its act only after the end of this one. */
const waitsForAct = ({ closes, at }: UndoEntry): boolean => closes || at === 0;
const noChanges = () => () => {};
/** True while 正在撤销… shows: a press waits, and the page does not show its result. */
export function useUndoing(presses: UndoPresses | undefined, undos: readonly UndoEntry[]): boolean {
  const count = useSyncExternalStore(presses?.subscribe ?? noChanges, () => presses?.count ?? 0);
  return count > 0 || undos.some(({ change, back, closes }) => closes || (change === undefined ? back === undefined : change.hidden === true));
}

/** The ⌘Z that ⇧⌘Z takes away: of the ones with no act of the author after them, the one for the earliest act. `last` is the place of the latest act. */
export const latestUndo = (undos: readonly UndoEntry[], last: number): UndoEntry | undefined =>
  undos.filter(({ move, since }) => move === "undo" && since === last).reduce<UndoEntry | undefined>((earliest, undo) =>
    earliest === undefined || undo.at <= earliest.at ? undo : earliest, undefined);

/** What the open editor does for ⌘Z. */
export interface UndoEditor {
  /** Gives `step` to the editor as an input. `at` is its place among the texts, for a step that waited. */
  moves(move: HistoryMove, step: HistoryStep, pressed: Element | null, at?: number): StepEnd;
  hasCard(step: HistoryStep): boolean;
  isAway(move: HistoryMove, step: HistoryStep): boolean;
  /** Tells at the cards of `blockIds` that their paragraphs take no change. */
  refuses(blockIds: readonly string[]): void;
}
/** ⌘Z and ⇧⌘Z of an open Chapter. */
export interface AuthorUndo {
  /** Does one press. A held key (`repeat`) only moves steps of the text. */
  press(move: HistoryMove, pressed: Element | null, repeat?: boolean): void;
  can(move: HistoryMove): boolean;
  /** Takes back the act that the caller found, a delete. */
  takesBack(found: Pick<Found, "entry" | "act">, pressed: Element | null): void;
}

/** What a press is for. */
interface Found {
  readonly step?: HistoryStep;
  /** The step of a candidate with no card, whose letters only the Server takes back. */
  readonly toServer?: HistoryStep;
  /** The earlier press that the opposite key takes away. */
  readonly takesAway?: UndoEntry;
  /** An act with no answer yet. */
  readonly entry?: QueueEntry | DecisionEntry;
  readonly act?: ServerAct;
  /** The page finds the act at the turn of the press. */
  readonly later?: true;
  /** The title of the other Chapter that has the latest act of this page (ADR 0152). */
  readonly elsewhere?: string;
}

/** The page around the Author Undos of the Chapter that shows. */
export interface UndoView {
  queue: DecisionQueue;
  projectId: string;
  chapterId: string;
  /** The Chapter whose delete shows the Arriving Chapter. */
  left: string | undefined;
  history: ChapterHistory | undefined;
  writing: EditorSessionWritingController | undefined;
  workspace: EditorReadyState | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  shownWork: Pick<ShownWork, "start"> | undefined;
  editor: RefObject<UndoEditor | null>;
  openCandidates: readonly OpenCandidate[];
  free: () => FreePlaces;
  /** True when the page has each open candidate of the Chapter. */
  candidatesRest: () => boolean;
  /** A card that ⌘Z gave back has no Revision yet. */
  cardsWait: () => boolean;
  /** Resolves with true when the page shows each candidate, and with false when their reads failed. */
  candidatesShow: () => Promise<boolean>;
  /** Shows the result of `entry`, in one step with its end. */
  lands: (entry: UndoEntry, end: Extract<UndoEnd, { kind: "applied" }>) => void;
  /** The page does not know the result of an Author Undo, and it asks for it at the next good read (`asks`). */
  onUnknown: (action: string) => void;
  onPress: () => void;
  /** The press takes back the command that left the Chapter `chapterId`, also one with no answer, so the page shows that one now. */
  onShows: (chapterId: string) => void;
  onTree: () => Promise<void>;
  /** The Undo left the Project in the Chapter `chapterId`, or with none. Resolves when the page shows it. */
  onOpens: (chapterId: string | null, pressed: Element | null) => Promise<void>;
  /** The Server has a later state than the page. With `late`, the page said before that the Undo changed nothing. */
  onMoved: (late: boolean) => Promise<void>;
  onFailure: (error: unknown) => void;
}

/** ⌘Z decides at the press what it takes back: the latest act of the author on this page since its load (ADR 0151). */
export function useAuthorUndo(view: UndoView): AuthorUndo & { asks: (action: string) => Promise<void> } {
  const latest = useRef(view);
  latest.current = view;
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const undos = () => undosOf(latest.current.queue.snapshot().entries);
  const open = () => {
    const { history, writing, workspace, chapterId } = latest.current;
    return history === undefined || writing === undefined || workspace === undefined ? undefined : { history, writing, workspace, chapterId };
  };
  type Page = NonNullable<ReturnType<typeof open>>;

  /**
   * What a press of `move` is for: the act with the latest place that no other press took, and for ⇧⌘Z the one that went back
   * last. The menu asks it too. `besides` is the entry that goes on: it is for no act from after its press. `lost` gets the
   * steps before the found act that the page does not have now.
   */
  const finds = (move: HistoryMove, { history, chapterId }: Page, besides?: UndoEntry, lost: HistoryStep[] = []): Found | undefined => {
    const { queue, editor: { current: editor }, candidatesRest } = latest.current;
    const before = besides?.place ?? Infinity;
    const entries = queue.snapshot().entries.filter(({ place }) => place < before);
    // An act that a later press took is not for this one.
    const waits = undos().filter(({ key }) => key !== besides?.key);
    // An act from after a press ends its redo.
    const lastUndo = latestUndo(waits, history.acts.last);
    const rests = !entries.some((entry) => isUndo(entry) || isDecision(entry) && entry.phase !== "back" && entry.act.chapterId === chapterId);
    /** The page does not have the text of the step, and no entry can give it. */
    const isLost = (step: HistoryStep) => rests && (!step.candidate || candidatesRest()) && editor?.isAway(move, step) === true;
    const nextStep = (after: number): Found | undefined => {
      for (const step of [...history.edits.steps(move)].reverse().filter(({ place }) => place < before)) {
        if (step.place < after) return undefined;
        const own = waits.find((undo) => undo.step === step);
        if (own !== undefined) return { takesAway: own };
        if (!isLost(step)) return { step };
        if (move === "redo" && history.edits.waitsForDecision) return undefined;
        // Only the Server takes the letters of a candidate with no card back (ADR 0157).
        if (move === "undo" && step.candidate && editor?.hasCard(step) === false) return { toServer: step };
        lost.push(step);
      }
      return undefined;
    };
    if (move === "redo") {
      const step = nextStep(0);
      return lastUndo !== undefined && (step?.step === undefined || lastUndo.at <= step.step.place) ? { takesAway: lastUndo } : step;
    }
    // The page does not know the text of an earlier result, so this press finds its act after that.
    if (undosOf(entries).some(waitsForAct)) return { later: true };
    const works = openWorks(entries, waits);
    const isHere = (each: QueueEntry | DecisionEntry) => isCommand(each) || each.act.chapterId === chapterId;
    const entry = works.filter(isHere).at(-1);
    const act = history.acts.latest(chapterId, new Set(waits.map(({ action }) => action)), before);
    const place = Math.max(entry?.place ?? 0, act?.place ?? 0);
    const step = nextStep(place);
    if (step !== undefined) return step;
    const outside = [...history.elsewhere(), ...works.flatMap((each) => isDecision(each) && !isHere(each)
      ? [{ place: each.place, chapterId: each.act.chapterId }] : [])].filter((each) => each.place > place && each.place < before)
      .sort((left, right) => right.place - left.place);
    // The author can do nothing in a Chapter that the tree does not have.
    for (const each of outside) {
      const elsewhere = shownTitle(queue.snapshot(), each.chapterId);
      if (elsewhere !== undefined) return { elsewhere };
    }
    return entry !== undefined && entry.place === place ? { entry } : act && { act };
  };
  /** The change of the decision or of the replacement `act`, when the page can show the text from before it. */
  const known = ({ action, noText, replaced }: ServerAct, { history, writing, chapterId }: Page): DecidedChange | undefined => {
    if (noText === true) return NO_CHANGE;
    const { entries } = latest.current.queue.snapshot();
    const text = entries.reduce<ReturnType<typeof beforeChange>>((shown, undo) => {
      if (isReplace(undo)) return shown && [...textWith(shown, "", [undo], chapterId, undefined)];
      if (!isUndo(undo)) return shown;
      const earlier = changeOf(undo, history.decisions);
      // The Undo of a command of the tree and the step of a candidate change no text of the Chapter.
      return shown && earlier !== undefined ? beforeChange(shown, earlier) : undo.step?.candidate === false ? undefined : shown;
    }, editorParagraphs(writing.snapshot().projection.blocks));
    // The page did not show each Chapter at the press of 全部替换.
    const change = history.decisions.get(String(action)) ?? (text && replaced && replacedAt(text, replaced, chapterId));
    return text === undefined || change === undefined || beforeChange(text, change) === undefined ? undefined : change;
  };

  /**
   * A press that goes on is for the earliest act of the presses, so it goes after them. A press that waits for its act is for
   * a still earlier one: then it keeps its place, before the texts of that press.
   */
  const keepsTurn = (besides: UndoEntry | undefined): besides is UndoEntry => besides !== undefined && undos().some(waitsForAct);
  const goes = ({ workspace, chapterId, history }: Page, move: HistoryMove, pressed: Element | null, target: Omit<UndoTarget, "chapterId">, besides: UndoEntry | undefined) => {
    const { queue, openCandidates, shownWork } = latest.current;
    if (target.step !== undefined) history.edits.took(move, target.step);
    /** `ends` is the work of the press. */
    const inEditor = (ends: UndoEntry["ended"]) => {
      // An Author Undo can save one text for the Chapter and one for each candidate before it (`runUndo`).
      const places = 1 + openCandidates.length + undosOf(queue.snapshot().entries).flatMap(({ change }) => change?.cards ?? []).length;
      const ended: UndoEntry["ended"] = (end, entry) => {
        if (entry.step !== undefined && end === "not_saved") history.edits.took(move === "undo" ? "redo" : "undo", entry.step);
        ends(end, entry);
      };
      return { text: workspace.texts.press(places), ended };
    };
    if (keepsTurn(besides)) {
      queue.changeUndo(besides.key, { of: undefined, action: undefined, change: undefined, back: undefined, step: undefined, ofReplace: undefined, out: false, chapterId, ...target,
        // A press in a Project with no Chapter had no editor.
        ...besides.text === undefined ? inEditor(besides.ended) : {} });
      return;
    }
    const work = shownWork?.start();
    queue.undo({ ...target, move, since: history.acts.last, chapterId, pressed, ...inEditor((end) => { work?.(end); }) });
  };
  const takesStep = (page: Page, move: HistoryMove, step: HistoryStep, pressed: Element | null, repeat: boolean, besides: UndoEntry | undefined) => {
    const { editor: { current: editor }, openCandidates, queue, cardsWait, onFailure } = latest.current;
    if (editor === null) return onFailure(new AuthorUndoUnchangedError());
    const blockIds = step.candidate ? [] : [...step.before, ...step.after].map((block) => block.manuscript_block_id);
    if (openCandidates.some(({ blockId }) => blockIds.includes(blockId))) return editor.refuses(blockIds);
    const waits = queue.snapshot().entries.some((entry) => entry.key !== besides?.key
      && (isUndo(entry) || isDecision(entry) && entry.phase !== "back" && entry.act.chapterId === page.chapterId));
    if (!keepsTurn(besides) && (!step.candidate || !waits && !cardsWait() && !page.writing.chapterTextWaits())) {
      const end = editor.moves(move, step, pressed);
      if (end === "moved") page.history.edits.took(move, step);
      if (end === "moved" || end === "refused") return;
    }
    if (!repeat) goes(page, move, pressed, { step, at: step.place, closes: false }, besides);
  };
  /** Does one press, or the rest of the press `besides`. */
  const pressOnce = (move: HistoryMove, pressed: Element | null, repeat: boolean, besides?: UndoEntry, given?: Found) => {
    const page = open();
    if (page === undefined) return;
    const { history, chapterId } = page;
    const { queue, openCandidates, left } = latest.current;
    for (;;) {
      const lost: HistoryStep[] = [];
      const found = given ?? finds(move, page, besides, lost);
      for (const step of lost) history.edits.drop(step);
      if (found?.toServer !== undefined) {
        history.edits.toServer(found.toServer);
        continue;
      }
      if (found?.step !== undefined) return takesStep(page, move, found.step, pressed, repeat, besides);
      if (found === undefined || repeat) return;
      const { takesAway, entry, act, elsewhere } = found;
      if (elsewhere !== undefined) return latest.current.onFailure(new AuthorUndoLaterChapterError(elsewhere));
      if (takesAway !== undefined) {
        if (takesAway.out === true) return;
        if (takesAway.step !== undefined) history.edits.took(move, takesAway.step);
        return queue.dropUndo(takesAway.key, "gone");
      }
      if (entry !== undefined) {
        const decided = isDecision(entry) ? entry.act : undefined;
        if (decided !== undefined) history.edits.undoes(decisionNames(decided));
        const change = decided === undefined
          ? isReplace(entry) && entry.act.target === chapterId ? { cards: [], text: entry.act.text }
            : isCommand(entry) && changesNoText(entry.act) ? NO_CHANGE : undefined
          : { cards: decided.cards.map(decided.kind === "accept" ? undoneCard : unrejectedCard),
            ...decided.kind === "withdraw" ? { hidden: true as const } : {} };
        const deleted = isCommand(entry) && entry.act.kind === "delete" && [chapterId, left].includes(entry.act.target) ? entry.act.target : undefined;
        goes(page, move, pressed, { at: entry.place, of: entry.key, change, back: isCommand(entry) ? entry.back : undefined,
          closes: isCommand(entry) && change === undefined && !staysIn({ leaves: leavesOf(entry.act, deleted ?? chapterId) }, chapterId),
          ofReplace: isReplace(entry) }, besides);
        if (deleted !== undefined) latest.current.onShows(deleted);
        return;
      }
      if (act === undefined) return goes(page, move, pressed, { at: 0, closes: false }, besides);
      history.edits.undoes(act.decision ?? []);
      const change = known(act, page);
      // The Server gives no card back while another open candidate has its Block.
      const noCard = change?.cards.some((card) => openCandidates.some((other) => other.blockId === card.blockId
        && other.operationId !== card.operationId)) === true;
      // The Undo of such a Rejection shows nothing, so the same press goes on to the act before it (ADR 0157).
      const goesOn = noCard && change?.text === undefined;
      const keeps = keepsTurn(besides);
      const opens = act.leaves === chapterId || act.deleted !== undefined && act.deleted === left;
      goes(page, move, pressed, { at: act.place, action: act.action, back: act.back,
        change: goesOn && keeps ? undefined : noCard ? { ...change, cards: [] } : change,
        closes: change === undefined && (opens || !staysIn(act, chapterId)), ofReplace: act.ofReplace }, besides);
      if (act.opens !== undefined && opens) latest.current.onShows(act.opens);
      if (!goesOn || keeps) return;
    }
  };
  const press = (move: HistoryMove, pressed: Element | null, repeat = false, given?: Found) => {
    if (!editsProject(latest.current.projectId)) return;
    flushSync(() => {
      latest.current.onPress();
      pressOnce(move, pressed, repeat, undefined, given);
    });
  };

  const run = async (entry: UndoEntry): Promise<void> => {
    const { queue, onFailure } = latest.current;
    const page = open();
    const { key, move, step, change, pressed, at } = entry;
    const isGone = () => !live.current || !undos().some((each) => each.key === key);
    /** No act of the author came after the press, and only other presses did. */
    const isLast = () => page?.history.acts.last === entry.since;
    const fails = (error: unknown) => {
      if (isGone()) return;
      flushSync(() => {
        queue.dropUndo(key, "not_saved");
        // The Server takes back only its latest act, so a later press of ⌘Z for an act before it cannot apply.
        queue.dropUndos(entry.since);
        if (error !== undefined) onFailure(error);
      });
    };
    /** The press took nothing that shows, so it goes on to the act before, and nothing else goes between. */
    const goesOn = async (end: "saved" | "gone"): Promise<void> => {
      const last = isLast();
      const now = () => undos().find((each) => each.key === key);
      const before = now();
      flushSync(() => {
        if (last) pressOnce(move, pressed, false, entry);
        else if (finds(move, page!, entry) !== undefined) onFailure(new AuthorUndoUnchangedError());
        if (now() === before) queue.dropUndo(key, end);
      });
      const next = now();
      if (next !== undefined) await run(next);
    };
    if (page === undefined || (change ?? step) !== undefined && entry.chapterId !== page.chapterId) {
      fails(new AuthorUndoUnchangedError());
      return;
    }
    const { history, writing, workspace: { texts } } = page;
    if (at === 0) return goesOn("gone");
    if (step !== undefined) {
      const saved = await writing.flush(entry.text);
      const shows = saved && (!step.candidate || await latest.current.candidatesShow());
      await writing.whenComposed();
      if (isGone()) return;
      const { editor: { current: editor } } = latest.current;
      const end = shows ? editor?.moves(move, step, pressed, step.candidate || isLast() ? entry.text!.places[0] : undefined) : "hidden";
      if (end === "moved") queue.dropUndo(key, "gone");
      else if (end === "away" && move === "redo" && history.edits.waitsForDecision) {
        // The 接受 before the press did not apply, so the step waits for the next one.
        history.edits.took("undo", step);
        queue.dropUndo(key, "gone");
      } else if (end === "away") {
        if (move === "undo" && step.candidate && editor?.hasCard(step) === false) history.edits.toServer(step);
        else history.edits.drop(step);
        await goesOn("gone");
      } else fails(end === "refused" || writing.snapshot().projection.save_state === "needs_attention" ? undefined : new AuthorUndoUnchangedError());
      return;
    }
    const { baseUrl, fetchImpl, cryptoImpl } = latest.current;
    const end = await runUndo(entry, { ...page, baseUrl, fetchImpl, cryptoImpl, isGone, free: () => latest.current.free(),
      onSend: () => { queue.changeUndo(key, { out: true }); }, onTree: () => {
        queue.undone(key);
        return latest.current.onTree();
      } });
    if (isGone()) return;
    switch (end.kind) {
      case "applied": {
        if (end.opens !== undefined) {
          const opens = latest.current.onOpens(end.opens, pressed);
          queue.dropUndo(key, "saved");
          await end.tree;
          return opens;
        }
        await writing.whenComposed();
        if (isGone()) return;
        // The Server has no way past a Reversal Proposal.
        const stops = end.reversal === true && undos().length > 1;
        const goesNext = end.noCard && change?.cards.length !== 0;
        flushSync(() => {
          if (end.session !== undefined) texts.installs(end.session);
          latest.current.lands(entry, end);
          if (stops) {
            queue.dropUndos(entry.since);
            onFailure(new AuthorUndoUnchangedError());
          }
          // The next press is for what shows with no card.
          if (goesNext) queue.changeUndo(key, { out: false, change: { cards: [] } });
          else queue.dropUndo(key, "saved");
        });
        if (goesNext) await goesOn("saved");
        return;
      }
      case "moved":
        // The page waits for no answer now.
        queue.changeUndo(key, { out: false });
        if (end.later) queue.dropUndos(entry.since);
        else queue.undone(key);
        await latest.current.onMoved(false);
        queue.dropUndo(key, "saved");
        return;
      default:
        if (end.unknown !== undefined) latest.current.onUnknown(end.unknown);
        fails(end.error);
    }
  };
  /** Reads whether the Undo of `action` applied after all, and shows the state of the Server then. */
  const readsResult = async (action: bigint): Promise<void> => {
    const page = open();
    if (page === undefined) return;
    const { baseUrl, fetchImpl, projectId } = latest.current;
    const read = await readAgainAfterFailure(() => getEditorSession({ baseUrl, projectId,
      editorSessionId: page.workspace.partition.editor_session_id, fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) }))
      .catch(() => undefined);
    const now = read?.author_undo_frontier_sequence;
    if (read === undefined) latest.current.onUnknown(String(action));
    else if (BigInt(now ?? 0) < action) {
      closedAfter(page.history, now);
      if (live.current) await latest.current.onMoved(true);
    }
  };
  useLayoutEffect(() => latest.current.queue.undoing((entry) => isUndo(entry) ? run(entry) : readsResult(entry.asks)));

  return {
    press,
    takesBack: (found, pressed) => { press("undo", pressed, false, found); },
    can(move) {
      const page = open();
      const found = page && finds(move, page);
      return found !== undefined && found.takesAway?.out !== true;
    },
    // A later Undo of the same action has the same key, so its answer tells the result.
    asks: (action) => undos().some((undo) => undo.action === BigInt(action)) ? Promise.resolve()
      : latest.current.queue.ask(BigInt(action)),
  };
}

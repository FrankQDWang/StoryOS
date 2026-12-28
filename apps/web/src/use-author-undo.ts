import { type RefObject, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { type DecisionEntry, type DecisionQueue, isBlind, isCommand, isDecision, isUndo, type QueueEntry, type UndoEntry, undosOf,
  type UndoPress } from "./author-queue.ts";
import type { OpenCandidate } from "./candidate-input-rule.ts";
import { type ChapterHistory, type HistoryMove, type HistoryStep, type ServerAct, staysIn, type StepEnd } from "./chapter-edit-history.ts";
import { editorParagraphs } from "./chapter-copies.ts";
import type { EditorSessionWritingController } from "./editor-session-writing.ts";
import type { EditorReadyState } from "./editor-types.ts";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { editsProject } from "./project-edit-lock.ts";
import { readAgainAfterFailure } from "./read-again.ts";
import type { ShownWork } from "./shown-work.ts";
import type { UndoPresses } from "./undo-presses.ts";
import { AuthorUndoUnchangedError, closedAfter, type FreePlaces, hasOpenAct, latestOpen, runUndo, type UndoEnd } from "./undo-run.ts";
import { leavesOf } from "./tree-acts.ts";
import { beforeChange, changeOf, type DecidedChange } from "./undone-decision.ts";
import { undoneCard, unrejectedCard } from "./waiting-cards.ts";
import { getEditorSession } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

const noChanges = () => () => {};
/** True while 正在撤销… shows: a press waits, and the page does not show its result. */
export function useUndoing(presses: UndoPresses | undefined, undos: readonly UndoEntry[]): boolean {
  const count = useSyncExternalStore(presses?.subscribe ?? noChanges, () => presses?.count ?? 0);
  return count > 0 || undos.some(({ change }) => change === undefined || change.hidden === true);
}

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
}

/** What a press is for. */
interface Found {
  readonly step?: HistoryStep;
  /** The step of a candidate with no card, whose letters only the Server takes back. */
  readonly toServer?: HistoryStep;
  /** The steps before it that the page does not have now. */
  readonly lost?: readonly HistoryStep[];
  /** The earlier press that the opposite key takes away. */
  readonly takesAway?: UndoEntry;
  /** An act with no answer yet. */
  readonly entry?: QueueEntry | DecisionEntry;
  readonly act?: ServerAct;
  /** The page finds the act at the turn of the press. False when it knows that the Server takes that act not back. */
  readonly later?: boolean;
}

/** The page around the Author Undos of the Chapter that shows. */
export interface UndoView {
  queue: DecisionQueue;
  projectId: string;
  chapterId: string;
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
  onTree: () => Promise<void>;
  /** The Undo left the Project in the Chapter `chapterId`, or with none. Resolves when the page shows it. */
  onOpens: (chapterId: string | null, pressed: Element | null) => Promise<void>;
  /** The Server has a later state than the page. With `late`, the page said before that the Undo changed nothing. */
  onMoved: (late: boolean) => Promise<void>;
  onFailure: (error: unknown) => void;
}

/** ⌘Z decides at the press what it takes back: the latest act that the page shows (ADR 0153). */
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
   * last. The menu asks it too. `besides` is the entry that goes on.
   */
  const finds = (move: HistoryMove, { history, writing, chapterId }: Page, besides?: UndoEntry): Found | undefined => {
    const { queue, editor: { current: editor }, candidatesRest } = latest.current;
    const entries = queue.snapshot().entries.filter(({ key }) => key !== besides?.key);
    const waits = undosOf(entries);
    const lastUndo = waits.filter((undo) => undo.move === "undo").reduce<UndoEntry | undefined>((last, undo) =>
      last === undefined || undo.at <= last.at ? undo : last, undefined);
    const rests = waits.length === 0 && !entries.some((entry) => isDecision(entry) && entry.phase !== "back" && entry.act.chapterId === chapterId);
    /** The page does not have the text of the step, and no entry can give it. */
    const isLost = (step: HistoryStep) => rests && (!step.candidate || candidatesRest()) && editor?.isAway(move, step) === true;
    const lost: HistoryStep[] = [];
    const nextStep = (after: number): Found | undefined => {
      for (const step of [...history.edits.steps(move)].reverse()) {
        if (step.place < after) return undefined;
        const own = waits.find((undo) => undo.step === step);
        if (own !== undefined) return { takesAway: own };
        if (!isLost(step)) return { step, lost };
        // Only the Server takes the letters of a candidate with no card back, as after a reload (ADR 0157).
        if (move === "undo" && step.candidate && editor?.hasCard(step) === false) return { toServer: step, lost };
        lost.push(step);
      }
      return undefined;
    };
    if (move === "redo") {
      const step = nextStep(0);
      return lastUndo !== undefined && (step?.step === undefined || lastUndo.at <= step.step.place) ? { takesAway: lastUndo } : step;
    }
    // The page does not know the text of an earlier result, so this press finds its act after that.
    if (waits.some(isBlind)) return { later: true };
    const entry = entries.filter((each) => isCommand(each) || isDecision(each)).filter((each) =>
      (isCommand(each) || each.act.chapterId === chapterId && (each.phase === "waits" || each.phase === "released"))
      && !waits.some(({ of }) => of === each.key)).at(-1);
    const act = history.acts.latest(chapterId, new Set(waits.map(({ action }) => action)));
    const place = Math.max(entry?.place ?? 0, act?.place ?? 0);
    const step = nextStep(place);
    if (step !== undefined) return step;
    const { session, chapterSaved } = writing.snapshot();
    const latestAct = rests && entry === undefined && chapterSaved ? latestOpen(history, session) : "unknown";
    // Another tab can have a later act.
    if (latestAct !== "unknown" && BigInt(latestAct?.frontier ?? 0) > history.acts.known) return { later: hasOpenAct(history, session) };
    if (entry !== undefined && entry.place === place) return { entry };
    if (act !== undefined) return { act };
    // The author did nothing yet, for example in a new Project, so the press does nothing (#2603).
    return latestAct === undefined ? undefined : { later: latestAct === "unknown" || hasOpenAct(history, session) };
  };
  /** The change of the decision `act`, when the page can show the text from before it. */
  const known = ({ action, place }: ServerAct, { history, writing }: Page): DecidedChange | undefined => {
    const change = history.decisions.get(String(action));
    if (change === undefined || history.laterOutside(place) || history.noWayBack.has(String(action))) return undefined;
    const text = undos().reduce<ReturnType<typeof beforeChange>>((shown, undo) => {
      const earlier = changeOf(undo, history.decisions);
      // The Undo of a command of the tree and the step of a candidate change no text of the Chapter.
      return shown && earlier !== undefined ? beforeChange(shown, earlier) : undo.step?.candidate === false ? undefined : shown;
    }, editorParagraphs(writing.snapshot().projection.blocks));
    return text === undefined || beforeChange(text, change) === undefined ? undefined : change;
  };

  const goes = ({ workspace, chapterId, history }: Page, pressed: Element | null,
    press: Pick<UndoPress, "move" | "at" | "of" | "action" | "change" | "step" | "closes">) => {
    const { queue, openCandidates, shownWork } = latest.current;
    const work = shownWork?.start();
    const { step, move } = press;
    // A step has one text. An Author Undo can save one text for the Chapter and one for each candidate before it (`runUndo`).
    const places = step !== undefined ? 1 : 1 + openCandidates.length + undosOf(queue.snapshot().entries).flatMap(({ change }) => change?.cards ?? []).length;
    if (step !== undefined) history.edits.took(move, step);
    queue.undo({ ...press, chapterId, pressed, text: workspace.texts.press(places), ended: (end) => {
      if (step !== undefined && end === "not_saved") history.edits.took(move === "undo" ? "redo" : "undo", step);
      work?.(end);
    } });
  };
  const takesStep = (page: Page, move: HistoryMove, step: HistoryStep, pressed: Element | null, repeat: boolean, besides: UndoEntry | undefined) => {
    const { editor: { current: editor }, openCandidates, queue, cardsWait, onFailure } = latest.current;
    if (editor === null) return onFailure(new AuthorUndoUnchangedError());
    const blockIds = step.candidate ? [] : [...step.before, ...step.after].map((block) => block.manuscript_block_id);
    if (openCandidates.some(({ blockId }) => blockIds.includes(blockId))) return editor.refuses(blockIds);
    const waits = queue.snapshot().entries.some((entry) => entry.key !== besides?.key
      && (isUndo(entry) || isDecision(entry) && entry.phase !== "back" && entry.act.chapterId === page.chapterId));
    if (!step.candidate || !waits && !cardsWait() && !page.writing.chapterTextWaits()) {
      const end = editor.moves(move, step, pressed);
      if (end === "moved") page.history.edits.took(move, step);
      if (end === "moved" || end === "refused") return;
    }
    if (!repeat) goes(page, pressed, { move, step, at: step.place, closes: false });
  };
  const pressOnce = (move: HistoryMove, pressed: Element | null, repeat: boolean, besides?: UndoEntry) => {
    const page = open();
    if (page === undefined) return;
    const { history, chapterId } = page;
    const { queue, openCandidates } = latest.current;
    for (;;) {
      const found = finds(move, page, besides);
      for (const step of found?.lost ?? []) history.edits.drop(step);
      if (found?.toServer !== undefined) {
        history.edits.toServer(found.toServer);
        continue;
      }
      if (found?.step !== undefined) return takesStep(page, move, found.step, pressed, repeat, besides);
      if (found === undefined || repeat) return;
      const { takesAway, entry, act } = found;
      if (takesAway !== undefined) {
        if (takesAway.out === true) return;
        if (takesAway.step !== undefined) history.edits.took(move, takesAway.step);
        return queue.dropUndo(takesAway.key, "gone");
      }
      if (entry !== undefined) {
        const decided = isDecision(entry) ? entry.act : undefined;
        const change = decided && { cards: decided.cards.map(decided.kind === "accept" ? undoneCard : unrejectedCard),
          ...decided.kind === "withdraw" ? { hidden: true as const } : {} };
        return goes(page, pressed, { move, at: entry.place, of: entry.key, ...change === undefined ? {} : { change },
          closes: isCommand(entry) && !staysIn({ leaves: leavesOf(entry.act, chapterId) }, chapterId) });
      }
      if (act === undefined) return goes(page, pressed, { move, at: 0, closes: false });
      const change = known(act, page);
      // The Server gives no card back while another open candidate has its Block.
      const noCard = change?.cards.some((card) => openCandidates.some((other) => other.blockId === card.blockId
        && other.operationId !== card.operationId)) === true;
      goes(page, pressed, { move, at: act.place, action: act.action, change: noCard ? { ...change, cards: [] } : change,
        closes: change === undefined && !staysIn(act, chapterId) });
      // The Undo of such a Rejection shows nothing, so the same press goes on to the act before it (ADR 0157).
      if (!noCard || change?.text !== undefined) return;
    }
  };
  const press: AuthorUndo["press"] = (move, pressed, repeat = false) => {
    if (!editsProject(latest.current.projectId)) return;
    flushSync(() => {
      latest.current.onPress();
      pressOnce(move, pressed, repeat);
    });
  };

  const run = async (entry: UndoEntry): Promise<void> => {
    const { queue, onFailure } = latest.current;
    const page = open();
    const { key, move, step, change, pressed, at } = entry;
    const isGone = () => !live.current || !undos().some((each) => each.key === key);
    /** No act of the author came after the press, and only other presses did. */
    const isLast = () => queue.snapshot().entries.every((each) => each.place <= entry.place || isUndo(each))
      && (page?.history.edits.next("undo")?.place ?? 0) < entry.place;
    const fails = (error: unknown) => {
      if (isGone()) return;
      flushSync(() => {
        queue.dropUndo(key, "not_saved");
        // The Server takes back only its latest act, so a later press of ⌘Z cannot apply.
        queue.dropUndos();
        if (error !== undefined) onFailure(error);
      });
    };
    /** The press took nothing that shows, so it goes on to the act before. The entry leaves in the same step, so nothing else goes between. */
    const goesOn = (end: "saved" | "gone") => {
      const last = isLast();
      flushSync(() => {
        if (last) pressOnce(move, pressed, false, entry);
        else onFailure(new AuthorUndoUnchangedError());
        queue.dropUndo(key, end);
      });
    };
    if (page === undefined || (change ?? step) !== undefined && entry.chapterId !== page.chapterId) {
      fails(new AuthorUndoUnchangedError());
      return;
    }
    const { history, writing, workspace: { texts } } = page;
    if (at === 0) {
      const found = finds(move, page, entry);
      if (((found?.step ?? found?.toServer ?? found?.entry ?? found?.act)?.place ?? Infinity) < entry.place) return goesOn("gone");
    }
    if (step !== undefined) {
      const saved = await writing.flush(entry.text);
      const shows = saved && (!step.candidate || await latest.current.candidatesShow());
      await writing.whenComposed();
      if (isGone()) return;
      const { editor: { current: editor } } = latest.current;
      const end = shows ? editor?.moves(move, step, pressed, step.candidate ? entry.text!.places[0] : undefined) : "hidden";
      if (end === "moved") queue.dropUndo(key, "gone");
      else if (end === "away") {
        if (move === "undo" && step.candidate && editor?.hasCard(step) === false) history.edits.toServer(step);
        else history.edits.drop(step);
        goesOn("gone");
      } else fails(end === "refused" || writing.snapshot().projection.save_state === "needs_attention" ? undefined : new AuthorUndoUnchangedError());
      return;
    }
    const { baseUrl, fetchImpl, cryptoImpl } = latest.current;
    const command = history.acts.of(entry.action)?.command;
    const end = await runUndo(entry, { ...page, baseUrl, fetchImpl, cryptoImpl, isGone, free: () => latest.current.free(),
      onSend: () => { queue.changeUndo(key, { out: true }); }, onTree: () => latest.current.onTree() });
    if (isGone()) return;
    switch (end.kind) {
      case "applied": {
        if (end.opens !== undefined) {
          const opens = latest.current.onOpens(end.opens, pressed);
          queue.dropUndo(key, "saved", command);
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
            queue.dropUndos();
            onFailure(new AuthorUndoUnchangedError());
          }
          // The next press is for what shows with no card.
          if (goesNext) queue.changeUndo(key, { out: false, change: { cards: [] } });
          else queue.dropUndo(key, "saved", command);
        });
        if (goesNext) goesOn("saved");
        return;
      }
      case "moved":
        // The page waits for no answer now.
        queue.changeUndo(key, { out: false });
        if (end.later) queue.dropUndos();
        await latest.current.onMoved(false);
        queue.dropUndo(key, "saved", end.later ? undefined : command);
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
    can(move) {
      const page = open();
      const found = page && finds(move, page);
      return found !== undefined && found.later !== false && found.takesAway?.out !== true;
    },
    // A later Undo of the same action has the same key, so its answer tells the result.
    asks: (action) => undos().some((undo) => undo.action === BigInt(action)) ? Promise.resolve()
      : latest.current.queue.ask(BigInt(action)),
  };
}

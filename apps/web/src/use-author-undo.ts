import { type RefObject, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { type DecisionQueue, isCommand, isDecision, isUndo, type UndoEntry, undosOf, type UndoPress } from "./author-queue.ts";
import type { OpenCandidate } from "./candidate-input-rule.ts";
import type { ChapterHistory, HistoryMove, HistoryStep, StepEnd } from "./chapter-edit-history.ts";
import { editorParagraphs } from "./chapter-copies.ts";
import type { EditorSessionWritingController } from "./editor-session-writing.ts";
import type { EditorReadyState } from "./editor-types.ts";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { editsProject } from "./project-edit-lock.ts";
import { readAgainAfterFailure } from "./read-again.ts";
import type { ShownWork } from "./shown-work.ts";
import type { UndoPresses } from "./undo-presses.ts";
import { AuthorUndoUnchangedError, closedAfter, type FreePlaces, hasOpenAct, latestOpen, PAIR_PLACES, runUndo, type UndoEnd } from "./undo-run.ts";
import { beforeChange, type DecidedChange } from "./undone-decision.ts";
import { undoneCard, unrejectedCard } from "./waiting-cards.ts";
import { getEditorSession } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

const noChanges = () => () => {};
/** True while 正在撤销… shows: a press waits, and the page does not show its result. */
export function useUndoing(presses: UndoPresses | undefined, undos: readonly UndoEntry[]): boolean {
  const count = useSyncExternalStore(presses?.subscribe ?? noChanges, () => presses?.count ?? 0);
  return count > 0 || undos.some(({ change }) => change === undefined);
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

  /** The latest entry with no answer, or the latest step, or the latest act of the Server, that no press took yet. */
  const nextBack = (history: ChapterHistory) => {
    const { queue, chapterId } = latest.current;
    const waiting = undos();
    const step = history.edits.steps("undo").filter((each) => !waiting.some((undo) => undo.step?.step === each)).at(-1);
    const entry = queue.snapshot().entries.filter((each) => isCommand(each) || isDecision(each))
      .filter((each) => (isCommand(each) || each.act.chapterId === chapterId && (each.phase === "waits" || each.phase === "released"))
        && !waiting.some(({ of }) => of === each.key)).at(-1);
    if (entry !== undefined && (step === undefined || entry.place > step.place)) return { entry };
    const act = history.edits.actBefore(step, new Set(waiting.flatMap(({ action }) => action ?? [])));
    return act !== undefined ? { act } : { step };
  };
  /** The change of the decision `act`, when the page can show the text from before it. */
  const known = (act: bigint, { history, writing }: NonNullable<ReturnType<typeof open>>): DecidedChange | undefined => {
    const change = history.decisions.get(String(act));
    if (change === undefined || history.laterOutside(act) || history.noWayBack.has(String(act))) return undefined;
    const { session, projection, chapterSaved } = writing.snapshot();
    const { blocks: base } = session.base_snapshot.materialized_revision;
    const open = latestOpen(history, session);
    // Another tab can have a later act.
    if (undos().length === 0 && chapterSaved && open?.frontier !== String(act)
      && history.saves.at(base, open?.frontier).cancels(base, act) === undefined) return undefined;
    const text = undos().reduce<ReturnType<typeof beforeChange>>((shown, undo) =>
      shown && undo.change !== undefined ? beforeChange(shown, undo.change)
        // The Undo of a command of the tree and the step of a candidate change no text of the Chapter.
        : undo.closes || undo.step?.step.candidate === false ? undefined : shown, editorParagraphs(projection.blocks));
    return text === undefined || beforeChange(text, change) === undefined ? undefined : change;
  };

  const goes = ({ workspace, chapterId }: NonNullable<ReturnType<typeof open>>, pressed: Element | null,
    press: Pick<UndoPress, "of" | "action" | "change" | "step" | "closes">) => {
    const work = latest.current.shownWork?.start();
    latest.current.queue.undo({ ...press, chapterId, pressed, text: workspace.texts.press(PAIR_PLACES), ended: (end) => work?.(end) });
  };
  /** Moves `step`. False when the page does not have its text, and the press is for the step before it. */
  const moves = (page: NonNullable<ReturnType<typeof open>>, move: HistoryMove, step: HistoryStep, pressed: Element | null, repeat: boolean): boolean => {
    const { editor: { current: editor }, openCandidates, queue, candidatesRest, cardsWait, onFailure } = latest.current;
    if (editor === null) {
      onFailure(new AuthorUndoUnchangedError());
      return true;
    }
    const waits = undos().length > 0 || queue.snapshot().entries.filter(isDecision).some(({ phase, act }) =>
      phase !== "back" && act.chapterId === page.chapterId);
    const blockIds = step.candidate ? [] : [...step.before, ...step.after].map((block) => block.manuscript_block_id);
    if (openCandidates.some(({ blockId }) => blockIds.includes(blockId))) {
      editor.refuses(blockIds);
      return true;
    }
    if (!step.candidate || !waits && !cardsWait() && !page.writing.chapterTextWaits()) {
      const end = editor.moves(move, step, pressed);
      if (end === "moved") return true;
      if (end === "away" && !waits && (!step.candidate || candidatesRest())) {
        // Only the Server takes the letters of a candidate with no card back, as after a reload (ADR 0157).
        if (move === "undo" && !editor.hasCard(step)) page.history.edits.toServer(step);
        page.history.edits.drop(move, step);
        return false;
      }
    }
    if (!repeat) goes(page, pressed, { step: { move, step }, closes: false });
    return true;
  };
  /** The Undo that the next ⇧⌘Z takes away. */
  const lastUndo = ({ edits }: ChapterHistory) => {
    const last = latest.current.queue.snapshot().entries.at(-1);
    return last !== undefined && isUndo(last) && last.asks !== true && last.place > (edits.next("redo")?.place ?? 0)
      && last.place > (edits.next("undo")?.place ?? 0) ? last : undefined;
  };
  const pressOnce = (move: HistoryMove, pressed: Element | null, repeat: boolean) => {
    const page = open();
    if (page === undefined) return;
    const { history, writing } = page;
    const { queue, openCandidates } = latest.current;
    if (move === "redo") {
      const last = lastUndo(history);
      if (last !== undefined) {
        if (last.out !== true) queue.dropUndo(last.key, "gone");
        return;
      }
      for (let step = history.edits.next("redo"); step !== undefined; step = history.edits.next("redo")) {
        if (moves(page, "redo", step, pressed, repeat)) return;
      }
      return;
    }
    for (;;) {
      const { entry, act, step } = nextBack(history);
      if (step !== undefined) {
        if (moves(page, "undo", step, pressed, repeat)) return;
        continue;
      }
      if (repeat) return;
      if (entry !== undefined) {
        const { act: of } = entry;
        const card = of.kind === "accept" ? undoneCard : of.kind === "reject" ? unrejectedCard : undefined;
        goes(page, pressed, { of: entry.key, ...card === undefined ? {} : { change: { cards: ("cards" in of ? of.cards : []).map(card) } },
          closes: of.kind === "withdraw" || of.kind === "create-chapter" && of.target === page.chapterId });
        return;
      }
      if (act === undefined) {
        const { session, chapterSaved } = writing.snapshot();
        // The author did nothing yet, for example in a new Project, so the press does nothing (#2603).
        if (undos().length > 0 || !chapterSaved || latestOpen(history, session) !== undefined) goes(page, pressed, { closes: true });
        return;
      }
      const change = known(act, page);
      // The Server gives no card back while another open candidate has its Block.
      const noCard = change?.cards.some((card) => openCandidates.some((other) => other.blockId === card.blockId
        && other.operationId !== card.operationId)) === true;
      goes(page, pressed, { action: act, change: noCard ? { ...change, cards: [] } : change,
        closes: change === undefined && !history.acts.staysIn(act, page.chapterId) });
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
    const { key, step, change, pressed } = entry;
    const isGone = () => !live.current || !undos().some((each) => each.key === key);
    /** No act of the author came after the press, and only other presses of ⌘Z did. */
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
    /** The press took nothing back that shows, so it goes on to the act before. */
    const goesOn = (end: "saved" | "gone") => {
      if (!isLast()) return fails(new AuthorUndoUnchangedError());
      flushSync(() => {
        queue.dropUndo(key, end);
        pressOnce("undo", pressed, false);
      });
    };
    if (page === undefined || (change ?? step) !== undefined && entry.chapterId !== page.chapterId) {
      fails(new AuthorUndoUnchangedError());
      return;
    }
    // An earlier Undo opened this Chapter, so the press is for the latest act here.
    if (entry.chapterId !== page.chapterId && entry.action === undefined) return goesOn("gone");
    const { history, writing, workspace: { texts } } = page;
    if (step !== undefined) {
      await writing.flush(entry.text);
      const shows = !step.step.candidate || await latest.current.candidatesShow();
      await writing.whenComposed();
      if (isGone()) return;
      const { editor: { current: editor } } = latest.current;
      const end = !shows ? "hidden" : editor?.moves(step.move, step.step, pressed, step.step.candidate ? entry.text!.places : undefined);
      if (end === "moved") queue.dropUndo(key, "gone");
      else if (end === "away") {
        if (step.move === "undo" && editor?.hasCard(step.step) === false) history.edits.toServer(step.step);
        history.edits.drop(step.move, step.step);
        goesOn("gone");
      } else fails(new AuthorUndoUnchangedError());
      return;
    }
    const { baseUrl, fetchImpl, cryptoImpl } = latest.current;
    const end = await runUndo(entry, { ...page, baseUrl, fetchImpl, cryptoImpl, isGone, free: () => latest.current.free(),
      onSend: () => { queue.changeUndo(key, { out: true, closes: entry.closes }); }, onTree: () => latest.current.onTree() });
    if (isGone()) return;
    // The page waits for no answer now.
    const answered = () => { queue.changeUndo(key, { out: false, closes: entry.closes }); };
    switch (end.kind) {
      case "applied": {
        if (end.opens !== undefined) {
          const opens = latest.current.onOpens(end.opens, pressed);
          queue.dropUndo(key, "saved", true);
          return opens;
        }
        await writing.whenComposed();
        if (isGone()) return;
        const told = change !== undefined && change.cards.length === 0;
        const last = isLast();
        flushSync(() => {
          if (end.session !== undefined) texts.installs(end.session);
          latest.current.lands(entry, end);
          // The Server has no way past a Reversal Proposal.
          if (end.reversal === true && undos().length > 1) {
            queue.dropUndos();
            onFailure(new AuthorUndoUnchangedError());
          }
          queue.dropUndo(key, "saved", end.ofTree);
          if (!end.noCard || told) return;
          // In one step, so that nothing that waits for the Undos goes between the two.
          if (last) pressOnce("undo", pressed, false);
          else onFailure(new AuthorUndoUnchangedError());
        });
        // The Server takes a step back only before a later act (ADR 0150), so its save goes before the next entry.
        if ((history.edits.next("redo")?.place ?? 0) > entry.place && queue.snapshot().entries.some((each) => !isUndo(each))) await writing.flush();
        return;
      }
      case "next":
        goesOn("gone");
        return;
      case "moved":
        answered();
        if (end.later) queue.dropUndos();
        await latest.current.onMoved(false);
        queue.dropUndo(key, "saved", true);
        return;
      default:
        if (end.unknown !== undefined) latest.current.onUnknown(end.unknown);
        fails(end.error);
    }
  };
  /** Reads whether the Undo of `action` applied after all, and shows the state of the Server then. */
  const readsResult = async ({ key, action = 0n }: UndoEntry): Promise<void> => {
    const page = open();
    if (page === undefined) return;
    const { baseUrl, fetchImpl, projectId, queue } = latest.current;
    const read = await readAgainAfterFailure(() => getEditorSession({ baseUrl, projectId,
      editorSessionId: page.workspace.partition.editor_session_id, fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) }))
      .catch(() => undefined);
    const now = read?.author_undo_frontier_sequence;
    if (read === undefined) latest.current.onUnknown(String(action));
    else if (BigInt(now ?? 0) < action) {
      closedAfter(page.history, now);
      if (live.current) await latest.current.onMoved(true);
    }
    queue.dropUndo(key, "gone");
  };
  useLayoutEffect(() => latest.current.queue.undoing((entry) => entry.asks === true ? readsResult(entry) : run(entry)));

  return {
    press,
    can(move) {
      const page = open();
      if (page === undefined) return false;
      const { history, writing } = page;
      const hasStep = history.edits.steps(move).some((step) => latest.current.editor.current?.isAway(move, step) === false);
      if (move === "redo") {
        const last = lastUndo(history);
        return last === undefined ? hasStep : last.out !== true;
      }
      const { entry, act } = nextBack(history);
      if (hasStep || entry !== undefined || act !== undefined || undos().length > 0) return true;
      const { session, chapterSaved } = writing.snapshot();
      return chapterSaved && hasOpenAct(history, session);
    },
    // A later Undo of the same action has the same key, so its answer tells the result.
    asks: (action) => undos().some((undo) => undo.action === BigInt(action)) ? Promise.resolve() : new Promise((resolve) => {
      latest.current.queue.undo({ action: BigInt(action), asks: true, chapterId: latest.current.chapterId, closes: false, pressed: null,
        ended: () => { resolve(); } });
    }),
  };
}

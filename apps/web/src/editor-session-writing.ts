import type { AuthorQueue } from "./author-queue.ts";
import { givesNoCard, leavesChapter, sendAuthorUndo } from "./author-undo.ts";
import { editorParagraphs } from "./chapter-copies.ts";
import { candidateText, type ChapterHistory, type InputMark } from "./chapter-edit-history.ts";
import { HeldPresses, type HeldPress } from "./held-presses.ts";
import type { CandidateSelectionEdit, EditorReadyState, InputOrigin, PendingEditProjection } from "./editor-types.ts";
import { flattenChapterBody, originOfReplacement, paragraphsEqual, type CapturedManuscriptEdit, type ManuscriptParagraph }
  from "./manuscript-doc.ts";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import type { CandidateText } from "./server-texts.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";
import { readAgainAfterFailure } from "./read-again.ts";
import { ownerOf } from "./text-marks.ts";
import type { TextHold } from "./text-owner.ts";
import { sessionWithState } from "./text-save.ts";
import { getEditorSession, type GetEditorSessionResponse, type UndoLatestAuthorActionUnavailableReason }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { backsAtPresses, beforeChange, holdsBlock, type BackAtPress, type DecidedChange, type OpenCard } from "./undone-decision.ts";

/** One edit that the editor captures. */
export type CapturedEdit = CapturedManuscriptEdit | CandidateSelectionEdit;

interface EditorWritingSnapshot {
  readonly projection: PendingEditProjection;
  /** True while the projection shows a composition, or input that is not in the store yet. */
  readonly local: boolean;
  /** The Server has each text of the Chapter, so an act can go. The projection also waits for the text of another Chapter. */
  readonly chapterSaved: boolean;
  /** Candidate texts keyed `proposal:operation`. */
  readonly candidates: ReadonlyMap<string, CandidateText>;
  /** The Editor Session, on the text of the Server that the page has. */
  readonly session: GetEditorSessionResponse;
  /** Counts the saves with an end, so a view can read the Proposal facts again. */
  readonly settlements: number;
  /** True from the start of an Author Undo to its end or its abandon (ADR 0123). Not with `undone`. */
  readonly undoing: boolean;
  /**
   * True while the Server takes back a change that the page cannot show, until the text of the result is there. The
   * editor takes no input then. The Undo of a command of the tree changes no text, so it stops no input.
   */
  readonly textUndone: boolean;
  /** Counts the writes into 本地恢复内容, so a view can read the list again. */
  readonly listWrites: number;
  /**
   * The cards of the decisions that the page shows as taken back, in the order of the presses, until the Author Undo of
   * each one and the reads of its result end. `sent` has the ones of the Undo that runs. Until each press is `answered`,
   * the editor takes no input. `text` is true when the last press changed the text: a Rejection changes none.
   */
  readonly undone?: { readonly cards: DecidedChange["cards"]; readonly sent: DecidedChange["cards"];
    readonly text: boolean; readonly answered: boolean } | undefined;
  /** Counts the inputs and the presses that show. Each one is an act of the author, which ends an earlier sentence. */
  readonly acts: number;
  /** Counts the texts that did not come from an input of the editor. The editor shows each one, also while the state is saving. */
  readonly textsGiven: number;
  /** The count of the Author Undos whose result the page could not learn. */
  readonly undosUnknown: number;
}

/**
 * Why the quiet entry did not run a structural command. `earlier_base`: a save found a later Revision or a removed
 * Chapter, and the editor waits for the catch-up (ADR 0107). `journal_unavailable`: the editor stopped, so its input
 * needs the author, or the store does not take it.
 */
export type QuietRefusal = "incomplete_semantic_intent" | "unsettled_input" | "journal_unavailable" | "earlier_base";

/**
 * What one editor part of the page does with its input, ⌘Z, and the commands that need a quiet editor. The unsaved text is
 * in its one owner (`text-owner.ts`), which stays when the part goes.
 */
export interface EditorSessionWritingController {
  /**
   * Accepts one captured edit. `mark` has the `move` of an undo or a redo of the page.
   */
  capture(edit: CapturedEdit, origin: InputOrigin, mark?: InputMark): void;
  /**
   * Abandons an Author Undo in progress. The editor calls it at new input and when it closes. An Author Undo that the page
   * already shows goes on. When its command did not go out, its press is the next one in `waiting` again. A `command` of the
   * page abandons only such an Undo, because each command waits for one that went out. Its press does not go on after it.
   * Gives true when the press waits again.
   */
  abandonUndo(by?: "command"): boolean;
  /** Shows input that is not captured yet, for example an IME composition, as `saving`. */
  showSaving(blocks?: readonly ManuscriptParagraph[]): void;
  snapshot(): EditorWritingSnapshot;
  subscribe(listener: () => void): () => void;
  /**
   * Sends the input that was captured before the call, and waits for its save. True when the Server has it and the page
   * needs no act of the author. Input after the call does not make the wait longer and does not change the result. With
   * `text`, it is for the input from before the press of a decision.
   */
  flush(text?: TextHold): Promise<boolean>;
  /**
   * Waits for each Author Undo, and then for the present try of the saves of the input from
   * before (ADR 0153, ADR 0159).
   */
  whenIdle(): Promise<void>;
  /** Resolves when no Author Undo runs. */
  undosEnd(): Promise<void>;
  /**
   * Starts one Author Undo. Does nothing while an Undo is in progress (`waiting` keeps the press).
   * Resolves with the Proposal that the Undo changed, or `undefined` when it has no result to show.
   * A compensation also gives the Current Chapter after the Undo, because an Undo can change it (ADR 0026), or `null`
   * when the Project has no Chapter. `onTreeChanged` runs at the answer of the Server, when the Undo reversed a command
   * of the manuscript tree. Input that abandons the Undo does not stop it. `free` has the places that take input now.
   * `show` starts the reads of the result. The state of the Undo shows, and the page moves no other
   * step, until their end, or until new input. After the Undo of a command of the tree, only the read of `onTreeChanged`
   * counts. The Undo ends the work of its press in `waiting.runs`. Gives `passed` when the act of the Server that was next is no longer next, because the input before the
   * press is later, or the Server has no way back to it. The same press is then the next one in `waiting` again. Gives
   * `goes_on` when the press took an act back that shows nothing. The press is then the next one in `waiting` again.
   */
  undo(onTreeChanged?: () => Promise<void> | void, free?: FreePlaces,
    show?: (outcome: { proposalId: string | undefined }) => Promise<void> | void):
    Promise<{ proposalId: string | undefined; currentChapterId?: string | null | undefined }
      | "goes_on" | "passed" | undefined>;
  /** The presses of ⌘Z that wait. An Undo with no result ends each one. */
  readonly waiting: HeldPresses;
  /**
   * During an Author Undo that shows: shows the result of each press that waits, up to the first one whose result the
   * page does not know (ADR 0153). `open` reads the open candidates of the page, and `start` starts the Author Undo of a
   * press. The controller does these presses in their order, also with no editor.
   */
  showHeld(open: () => readonly OpenCard[], start: (press: HeldPress, free: FreePlaces) => void): void;
  /**
   * True when an Author Undo now has an action to take back. With `act`, the page has an act of the Server. Else the
   * Frontier says it, so the open saves must have their answers.
   */
  canUndo(act: boolean): boolean;
  /**
   * Runs a structural command after the editor is quiet: the Server has the input from before the call. With `holds`, no text
   * goes to the Server before the end of the command, because the command can move the base. A letter that waits for a
   * decision comes after the command.
   */
  runAfterQuiesce<Result>(command: (projection: PendingEditProjection) => Promise<Result>, options?: { holds?: boolean })
    : Promise<{ kind: "ran"; result: Result } | { kind: "refused"; reason: QuietRefusal }>;
  /**
   * After an Undo with no answer and no read: reads the latest open action at its turn, and opens the page again when the
   * Undo applied. `undefined` with no such Undo.
   */
  asksUndo(): Promise<void> | undefined;
  /** True during an IME composition. */
  hasIncompleteInput(): boolean;
  /**
   * True while a decision must not start, because it can open the page again and the page is the one place of its input:
   * a composition, or input that the store does not take.
   */
  stopsDecision(): boolean;
  /** True from the start of an Author Undo to its end, also when input came after its request. */
  undoInProgress(): boolean;
  /** False while an Author Undo can have changed the text at the Server, and the page does not have that text. */
  textRests(): boolean;
  /** Tells if a candidate takes input. `revisionId` is the Revision of its Proposal that the card shows. */
  canAcceptInput(candidate: { proposalId: string; revisionId: string }): boolean;
  /** True while the author's text of the Chapter is not settled. The text itself can be the saved one again (#2561). */
  chapterTextWaits(): boolean;
  /** The heads of open Proposals that the next Author Edit of the Chapter names, for the size of an input. */
  proposalHeads(): number;
  /** An IME composition starts or ends. The text of before it goes on to the Server, and the text of it only shows. */
  setComposing(composing: boolean): void;
  /**
   * Ends input and Author Undo before the tab opens again on a later Revision, or before it loses the edit. The owner of
   * the texts goes on.
   */
  endInput(): void;
  /** Resolves when no IME composition is open, after the confirmation of an open composition is captured. */
  whenComposed(): Promise<void>;
  fail(error: unknown): void;
  close(): void;
}

/** The places of a save with no change: a Block of the Chapter with no open candidate, and each candidate that takes input. */
export interface FreePlaces {
  readonly blockId: string | undefined;
  readonly candidates: readonly (Pick<CandidateSelectionEdit, "target" | "expectedProposalHeads"> & { readonly text: string })[];
}

/** The Server reports that Author Undo is unavailable and changed nothing. The editor stays writable. */
export class AuthorUndoUnavailableError extends Error {
  readonly reason: UndoLatestAuthorActionUnavailableReason;
  constructor(reason: UndoLatestAuthorActionUnavailableReason) {
    super(`Author Undo is unavailable: ${reason}`);
    this.reason = reason;
  }
}

/** The latest open action is in another Chapter, so Author Undo takes nothing back here (ADR 0152). */
export class AuthorUndoLaterChapterError extends Error {
  readonly chapterId: string;
  /** The page has a press of that Chapter, and not an answer of the Server. */
  readonly held: boolean;
  constructor(chapterId: string, held = false) {
    super("The latest action is in another Chapter");
    this.chapterId = chapterId;
    this.held = held;
  }
}

/** The Author Undo changed nothing at the Server. The editor stays writable. */
export class AuthorUndoUnchangedError extends Error {
  /** The base of the page can be an earlier one. */
  readonly earlierBase: boolean;
  constructor(earlierBase: boolean) {
    super("Author Undo changed nothing");
    this.earlierBase = earlierBase;
  }
}

const shownText = (blocks: readonly ManuscriptParagraph[]): Pick<PendingEditProjection, "body" | "blocks"> => ({
  body: flattenChapterBody(blocks), blocks: blocks.map((block) => ({ manuscript_block_id: block.manuscript_block_id,
    block_kind: block.block_kind === "heading" ? "heading" as const : "paragraph" as const, text: block.text,
    ...block.first_line === undefined ? {} : { first_line: block.first_line } })) });

/** The inputs that end a run of typing, so their text goes to the Server at once. */
const ENDS_RUN: readonly InputOrigin[] = ["composition_confirmation", "paste", "cut", "drop", "split_block", "join_blocks",
  "move_block", "retype_block", "set_first_line"];

export function createEditorSessionWritingController({
  workspace,
  baseUrl,
  fetchImpl = globalThis.fetch,
  cryptoImpl = globalThis.crypto,
  onFailure,
  onEarlierBase,
  onMoved,
  onUndoLeaves,
  authorQueue,
  shownWork,
  history,
}: {
  workspace: EditorReadyState;
  baseUrl: string;
  fetchImpl?: typeof fetch;
  cryptoImpl?: Crypto;
  onFailure: (error: unknown) => void;
  /**
   * The Server has another text, or did not take a save (ADR 0107, ADR 0158): the caller opens the Project again. Later
   * input stays visible, and the next part shows it on the text of the Server.
   */
  onEarlierBase?: () => void;
  /**
   * An Author Undo with no answer applied. Resolves when the page has the text and the tree of the Server. With `late`,
   * the page said before that the Undo changed nothing.
   */
  onMoved?: (late: boolean) => Promise<void>;
  /** An Author Undo leaves the Chapter. The caller takes no input until its reopen ended. */
  onUndoLeaves?: () => void;
  /** An Author Undo goes at its turn in the acts of the author (ADR 0164). */
  authorQueue: Pick<AuthorQueue, "undo">;
  /** Gets each Author Undo as work of the page (#2342). */
  shownWork?: Pick<ShownWork, "start"> | undefined;
  /** What the page knows of its saves of this Chapter, so that a save names the actions that it takes back (ADR 0150). */
  history?: ChapterHistory | undefined;
}): EditorSessionWritingController {
  const waiting = history?.edits.waiting ?? new HeldPresses();
  const { texts } = workspace;
  let stopped = false;
  let failed = false;
  // The page opens again for a save.
  let earlierBase = false;
  // No input and no Author Undo: the page opens again, or it loses the edit.
  let inputEnded = false;
  // The part starts to show the texts here, so a change of the texts before the end of this call is no change of the view.
  let attached = false;
  const detach = texts.adopt(workspace.session, { history, onChange: () => { if (attached && !stopped) textsChanged(); },
    onEarlierBase: () => {
      earlierBase = true;
      hideShown("wait");
      if (!stopped) onEarlierBase?.();
    } });
  attached = true;
  let shownTexts = texts.snapshot();
  // The text that shows with an open composition.
  let composed: { readonly blocks: readonly ManuscriptParagraph[] | undefined } | undefined;
  let captured = 0;
  let composedWaiters: (() => void)[] = [];
  let composing = false;
  let abandonUndo: (() => boolean) | undefined;
  let candidateCaptured = false;
  const { project_scope: { project_id: projectId }, editor_session_id: editorSessionId } = workspace.partition;
  const readSession = (limited: typeof fetch) => getEditorSession({ baseUrl, projectId, editorSessionId, fetchImpl: limited });
  // The Server applied an Undo with no answer. What the page shows stays until it opens again.
  let moved = false;
  let opens: Promise<void> | undefined;
  const opensOnServer = (late = false): void => {
    moved = earlierBase = true;
    opens = onMoved?.(late);
    publish(textState());
  };
  // The action of the last Undo whose result the page does not know, with no read that tells it.
  let unknown: string | undefined;
  const isUnknown = (action: string): void => {
    unknown = action;
    publish({ undosUnknown: state.undosUnknown + 1 });
  };
  const listeners = new Set<() => void>();
  /** The part of the view that comes from the texts. */
  const textState = () => {
    const { texts: own, blocks, candidates, ends, listWrites, onlyOnPage, saveState, session = workspace.session } = shownTexts;
    const proposals: Record<string, ReadonlySet<string>> = {};
    for (const { candidate } of own) {
      if (candidate !== undefined) {
        proposals[candidate.proposal_id] = new Set([...proposals[candidate.proposal_id] ?? [], candidate.revision_id,
          ...candidates.get(ownerOf(candidate))?.revisions ?? []]);
      }
    }
    const frontier = session.author_undo_frontier_sequence;
    const projection: PendingEditProjection = { ...shownText(composed?.blocks ?? blocks),
      save_state: earlierBase ? "saving" : failed || saveState === "needs_attention" ? "needs_attention"
        : composed !== undefined ? "saving" : saveState,
      unsettled_intent_count: own.length,
      ...Object.keys(proposals).length > 0 ? { unsettled_proposals: proposals } : {},
      authoritative_revision_id: session.base_snapshot.authoritative_head_revision_id,
      ...frontier ? { author_undo_frontier_sequence: frontier } : {} };
    return { projection, local: composed !== undefined || onlyOnPage,
      chapterSaved: shownTexts.chapterSaved && composed === undefined && projection.save_state !== "needs_attention" && !earlierBase, candidates, session, settlements: ends, listWrites };
  };
  // The text of the page with no press that only shows. Each part of the controller reads this one, and `view` is for the page.
  let state: Omit<EditorWritingSnapshot, "undone"> = { ...textState(), undoing: false, textUndone: false, acts: 0, textsGiven: 0, undosUnknown: 0 };
  // The Undo whose state shows. The late end of an abandoned Undo does not end the state of a later Undo.
  let undoingOwner: (() => void) | undefined;
  // The decision that the page shows as taken back, from the press to the end of the reads of its Author Undo (ADR 0153).
  // `text` is true when the page also did the step of a press after it.
  let undone: { readonly change: DecidedChange; readonly answered: boolean; readonly text?: true } | undefined;
  // The results of the presses after it that show. The Server gets them later, one after the other.
  let backs: readonly BackAtPress[] = [];
  // The act that `doShown` starts the Author Undo of. It shows already, so the Undo does not decide that again.
  // With `goes_on`, the controller starts the one of `goesOn`.
  let starts: Extract<BackAtPress, { kind: "act" }> | "goes_on" | undefined;
  let heldWays: { readonly open: () => readonly OpenCard[]; readonly start: (press: HeldPress, free: FreePlaces) => void } | undefined;
  // The press that showed and goes on with an act whose result the page does not know, until the end of that act.
  let goesOn: HeldPress | undefined;
  // The text with the last step that showed. A command also waits for the save of it.
  let steps: { readonly key?: string | undefined } | undefined;
  // The count of the presses that show.
  let shownCount = 0;
  // A command waits for its end: the Server then has each press that showed.
  let undoAnswer: { readonly wait: Promise<void>; readonly end: () => void } | undefined;
  let view: EditorWritingSnapshot = state;
  // The projection of `view`, and the one of `state` that it is made from.
  let seen: { readonly of: PendingEditProjection; readonly projection: PendingEditProjection } | undefined;
  /** The page draws the cards of each press that shows. Their decisions still have a record, so they are not open yet. */
  const openCards = (): OpenCard[] => {
    const decided = [...history?.decisions.values() ?? []].flatMap(({ cards }) => cards);
    return [...heldWays?.open().filter((item) => !decided.some((card) => card.operationId === item.operationId
      && card.blockId === item.blockId)) ?? [], ...undone?.change.cards ?? []];
  };
  const freeBlock = (): string | undefined => {
    const open = openCards();
    return state.projection.blocks.find(({ manuscript_block_id: id }) => !open.some((card) => holdsBlock(card, id)))?.manuscript_block_id;
  };
  const shownBacks = (count: number): readonly BackAtPress[] => {
    if (count === 0 || history === undefined) return [];
    const { blocks } = state.projection;
    const text = editorParagraphs(blocks);
    return backsAtPresses(history, count, undone?.answered === false ? beforeChange(text, undone.change) ?? text : text,
      openCards(), state.session.base_snapshot.proposal_head_revision_ids.length);
  };
  /** Makes the view again: `state` with the decision that the Server takes back now, and then with each press that shows. */
  const look = (): void => {
    // Only the open editor part that shows presses owns their count. The page has one list for its editor parts.
    if (heldWays !== undefined && !stopped) {
      const { shown } = waiting;
      backs = shownBacks(shown);
      waiting.show(backs.length);
      // A press that showed waits behind no command. When its change is gone, it ends with the ones after it.
      const keeps = Math.max(backs.length, goesOn === undefined ? 0 : 1);
      if (shown > keeps) waiting.endHidden(undefined, keeps);
    }
    const count = (undone?.answered === false ? 1 : 0) + backs.length;
    if (count > shownCount) state = { ...state, acts: state.acts + 1 };
    shownCount = count;
    const shows = count > 0;
    if (steps?.key !== undefined && (failed || shownTexts.halted || earlierBase || inputEnded || !texts.isOpen(steps.key))) steps = undefined;
    // A closed controller holds no command.
    if (stopped || moved || !shows && goesOn === undefined && steps === undefined) endAnswer();
    else if (undoAnswer === undefined) {
      let end = () => {};
      undoAnswer = { wait: new Promise((resolve) => { end = resolve; }), end };
      // The press has its place among the acts now, also when its Undo starts after the reads of the one before it.
      void takeTurn();
    }
    if (!shows && undone === undefined && goesOn === undefined) heldWays = undefined;
    if (!shows && view.undone === undefined) {
      view = state;
      return;
    }
    const text = editorParagraphs(state.projection.blocks);
    const blocks = !shows ? text : backs.at(-1)?.blocks ?? beforeChange(text, undone!.change) ?? text;
    if ((shows || view.undone?.answered === false) && !paragraphsEqual(blocks, editorParagraphs(view.projection.blocks))) {
      state = { ...state, textsGiven: state.textsGiven + 1 };
    }
    if (!shows) seen = undefined;
    else if (seen?.of !== state.projection || !paragraphsEqual(blocks, editorParagraphs(seen.projection.blocks))) {
      const { save_state: save } = state.projection;
      seen = { of: state.projection, projection: { ...state.projection, ...shownText(blocks),
        save_state: save === "needs_attention" ? save : "saving" } };
    }
    const last = backs.at(-1);
    const sent = undone?.change.cards ?? [];
    view = { ...state, local: shows || state.local, projection: seen?.projection ?? state.projection,
      ...undone === undefined && !shows ? {} : { undone: { sent, answered: !shows,
        cards: [...sent, ...backs.flatMap((back) => back.kind === "act" ? back.change.cards : [])],
        text: last === undefined ? undone?.text === true || undone?.change.text !== undefined
          : last.kind === "step" || last.change.text !== undefined } } };
  };
  // Each Author Undo from its start to its end.
  // An abandoned Undo can still end while the next one runs, so each one ends only its own run. With `out`, the command
  // went out, and the page does not have its result.
  interface UndoRun { readonly out: boolean; readonly wait: Promise<void>; readonly end: () => void }
  const undoRuns = new Set<UndoRun>();
  const startUndoRun = (out: boolean): UndoRun => {
    let ends = () => {};
    const run: UndoRun = { out, wait: new Promise((resolve) => { ends = resolve; }), end: () => {
      undoRuns.delete(run);
      ends();
    } };
    undoRuns.add(run);
    return run;
  };
  const undoOut = () => [...undoRuns].some(({ out }) => out);
  // The press of an Undo that went out before a command of the author. That command is later, so the press does not go on.
  let overtaken: HeldPress | undefined;
  const endAnswer = (): void => {
    undoAnswer?.end();
    undoAnswer = undefined;
  };
  /** The press of the Undo that runs is the next one again, and it shows the change before when the page knows it. */
  const putBack = (): void => {
    const { runs } = waiting;
    if (runs === undefined) return;
    // A new object, so the end of the Undo that ran does not end the press that goes on (`goingOnEnds`).
    const press = { ...runs };
    // At an end of the input the next editor part does it.
    const here = heldWays !== undefined && !isOver();
    if (waiting.putBack(press, here ? waiting.shown + 1 : 0) && here) goesOn = press;
  };
  const isOver = () => stopped || failed || shownTexts.halted || inputEnded;
  const goingOnEnds = (press: HeldPress | undefined): void => {
    if (goesOn === undefined || goesOn !== press) return;
    goesOn = undefined;
    publish({});
  };
  // The read of the Editor Session after an Author Undo. It goes to the texts in one step with the end of what shows.
  let undoneSession: GetEditorSessionResponse | undefined;
  /** Shows the text of the Server now, and what the page has on it. */
  const refresh = (): void => {
    const read = undoneSession;
    undoneSession = undefined;
    composed = undefined;
    if (read !== undefined) texts.installs(read);
    textsChanged();
  };
  /**
   * The Author Undo that the page shows has its answer. The page shows the text of the Server: when it is the text that
   * shows, nothing in the editor changes. When the Undo did not apply, the decision stays, and so does each change of a
   * press after it: such a press ends. With "goes_on", the press took back an act that shows nothing.
   */
  const land = (end: "applied" | "stays" | "reversal" | "goes_on"): void => {
    if (stopped) return;
    undone = end === "applied" ? { ...undone!, answered: true } : undefined;
    if (history !== undefined) history.acts.shownBack = undefined;
    if (end === "goes_on") putBack();
    else if (end === "stays") waiting.end("told");
    // Nothing else tells that a later press did nothing.
    else if (end === "reversal" && waiting.shown > 0) waiting.end();
    refresh();
    if (backs.length > 0) goesOn = undefined;
    doShown();
  };
  /** Does the presses that show, in their order: a step as a save, and an act when the Undo before it and its reads ended. */
  const doShown = (): void => {
    if (goesOn !== undefined) doGoingOn(goesOn);
    for (let [back] = backs; back !== undefined && undone?.answered !== false; [back] = backs) {
      if (isOver()) return;
      if (state.projection.save_state === "needs_attention") {
        hideShown("tell");
        return;
      }
      const press = waiting.next!;
      if (back.kind === "act") {
        if (undone !== undefined || waiting.runs !== undefined || abandonUndo !== undefined) return;
        waiting.take();
        starts = back;
        // No candidate has an open save after the act (`backsAtPresses`).
        heldWays!.start(press, { blockId: freeBlock(), candidates: [] });
        starts = undefined;
        return;
      }
      waiting.take();
      steps = {};
      const { edit, step } = back;
      const mark: InputMark = { move: "undo" };
      history!.edits.moved("undo", { ...step, mark });
      if (undone !== undefined) undone = { ...undone, text: true };
      const key = takeInput(edit, edit.kind === "contiguous_replacement" ? "cut" : edit.kind !== "replace_block_selection" ? edit.kind
        : originOfReplacement(edit), mark);
      steps = key === undefined ? undefined : { key };
      press.work?.("gone");
      // A save with no answer holds no command: the command then has the answer of each unsaved letter.
      void flush().then((saved) => {
        if (!saved) steps = undefined;
        publish({});
      });
    }
  };
  /** Does the press that goes on, also while a command that waits for it stops the editor. Only the editor does a step. */
  const doGoingOn = (press: HeldPress): void => {
    if (waiting.runs !== undefined || abandonUndo !== undefined) return;
    const step = history?.edits.next("undo");
    const act = history?.edits.actBefore(step);
    if (waiting.next !== press || act === undefined && step !== undefined) {
      goingOnEnds(press);
      return;
    }
    // Only the editor takes a letter and its deletion in a candidate back.
    if (history?.laterOutside(act ?? 0n) === true) {
      hideShown("tell");
      return;
    }
    waiting.take();
    starts = "goes_on";
    heldWays!.start(press, { blockId: freeBlock(), candidates: [] });
    starts = undefined;
  };
  /** The presses that show and are not done go back on the page: they end, or they wait for the next editor part. */
  const hideShown = (then: "end" | "tell" | "wait"): void => {
    if (stopped || undoAnswer === undefined) return;
    if (backs.length > 0 || goesOn !== undefined) {
      goesOn = undefined;
      if (then === "wait") waiting.show(0);
      else waiting.end(then === "end" ? "told" : undefined);
    }
    publish({});
  };
  // The end of the work of the Undo in progress.
  let undoWork: ((end: WorkEnd) => void) | undefined;
  const endUndoing = (owner: () => void) => {
    if (undoingOwner !== owner) return;
    undoingOwner = undefined;
    publish({ undoing: false, textUndone: false });
  };

  const publish = (next: Partial<typeof state>): void => {
    state = { ...state, ...next };
    look();
    for (const listener of [...listeners]) listener();
  };

  let haltTold = false;
  // The editor has the text of an input already.
  let joining = false;
  const textsChanged = (): void => {
    const before = shownTexts;
    shownTexts = texts.snapshot();
    // The Server applied a save on the text of the page.
    if (shownTexts.ends !== before.ends && !undoOut()) textRests = true;
    const given = !joining && !paragraphsEqual(before.blocks, shownTexts.blocks);
    publish({ ...textState(), ...given ? { textsGiven: state.textsGiven + 1 } : {} });
    if (shownTexts.lost && !failed) {
      // The other page has the texts, and the last letters go to the list.
      void texts.close();
      fail(new Error("Another page edits the Project"));
    } else if (shownTexts.halted && !haltTold) {
      haltTold = true;
      hideShown("end");
      onFailure(new Error("Author Edit requires attention"));
    }
  };

  const fail = (error: unknown): void => {
    const first = !failed;
    failed = true;
    hideShown("end");
    publish(textState());
    // A closed controller has no owner left for the failure.
    if (first && !stopped) onFailure(error);
  };

  const allSaved = () => state.chapterSaved;
  const flush = async (text: Pick<TextHold, "flush"> = texts): Promise<boolean> => {
    // A letter of after the call waits for its own save, and it is no failure of this one.
    if (await text.flush()) return stopped || !earlierBase && state.projection.save_state !== "needs_attention";
    // Text that did not go is in the store before a decision looks at it.
    await texts.written();
    return false;
  };

  const undosEnd = async (): Promise<void> => {
    while (undoAnswer !== undefined || undoRuns.size > 0) {
      await undoAnswer?.wait;
      for (const run of undoRuns) await run.wait;
    }
  };
  // The entry of the queue for the Undo that runs and for each press that the page shows with it.
  let turn: Promise<void> | undefined;
  const takeTurn = (): Promise<void> => turn ??= new Promise((starts) => {
    authorQueue.undo(async () => {
      starts();
      while (undoAnswer !== undefined || undoRuns.size > 0) await undosEnd();
      turn = undefined;
      await opens;
    });
  });
  const whenIdle = async (): Promise<void> => {
    do {
      await undosEnd();
      await texts.flush();
    } while (undoAnswer !== undefined || undoRuns.size > 0);
  };

  /**
   * A letter and its deletion with no pause between them are two open actions, and the page has no step for them. Before an Author Undo, one save
   * with no change takes each such pair of the Chapter and of each candidate back, the latest first, so that the Undo
   * reaches the action before them. The Server refuses a save that names a Block with an open candidate (ADR 0125), so a
   * save of the Chapter names a free Block. Gives false when it has none. A pair from before `act` stays, because ⌘Z
   * takes `act` back first.
   */
  const cancelEqualSaves = async (free: FreePlaces | undefined, act: bigint | undefined): Promise<boolean> => {
    if (history === undefined) return true;
    const { blocks } = state.session.base_snapshot.materialized_revision;
    const empty = { from: 0, to: 0, text: "" };
    const pairs: { action: string | undefined; edit: CapturedEdit | undefined }[] = [{
      action: history.saves.at(blocks).cancels(blocks, act),
      edit: free?.blockId === undefined ? undefined : { kind: "replace_block_selection", manuscript_block_id: free.blockId,
        ...empty, resultingBlocks: blocks, resultingBody: flattenChapterBody(blocks) },
    }, ...(free?.candidates ?? []).map(({ text, ...candidate }) => {
      const shown = candidateText(ownerOf(candidate.target), text);
      return { action: history.savesIn(ownerOf(candidate.target)).at(shown).cancels(shown, act),
        edit: { kind: "candidate_selection" as const, ...candidate, ...empty, priorText: text, resultingBody: text } };
    })];
    const order = pairs.flatMap(({ action, edit }) => action === undefined ? [] : [{ action: BigInt(action), edit }])
      .sort((left, right) => left.action > right.action ? -1 : 1);
    for (const { edit } of order) {
      if (edit === undefined) return false;
      texts.join(edit, { mark: { move: "cancel", above: act } });
      if (!await flush()) return true;
    }
    return true;
  };

  // A write that goes on is no stop: the decision waits for the save of its text.
  const stopsDecision = () => state.projection.save_state === "needs_attention" ? shownTexts.onlyOnPage : composing;
  /**
   * The refusal for input that the Server does not have. A caller waits for the end of that input and comes back, so an
   * editor that stopped or closed gives another reason (#2591).
   */
  const incomplete = (): { kind: "refused"; reason: QuietRefusal } => ({ kind: "refused",
    reason: failed || stopped || shownTexts.halted ? "journal_unavailable" : "incomplete_semantic_intent" });
  // The Undo has its answer, and the page reads the result.
  let undoShows = false;
  let textRests = true;
  /** The latest open action that the page knows, and its Chapter. A command of the tree and a Barrier have none. */
  const latestOpen = (): { readonly frontier: string; readonly chapterId: string | undefined } | undefined => {
    const { author_undo_frontier_sequence: frontier, author_undo_frontier_chapter_id: chapterId } = state.session;
    const act = history?.acts.latestOpen;
    // An act after the last state of the Session: no answer of a Rejection, a Withdrawal, or a command of the tree has one.
    if (act !== undefined && (frontier == null || act.action > BigInt(frontier))) {
      return { frontier: String(act.action), chapterId: act.chapterId };
    }
    return frontier == null ? undefined : { frontier, chapterId: chapterId ?? undefined };
  };
  /**
   * The Server has `frontier` as its latest open action, so each later act of the page is closed. An act before it stays:
   * after a letter of the page, the number does not tell of the acts before that letter.
   */
  const closed = (frontier: string | null | undefined): void => {
    history?.acts.frontierIs(frontier);
    for (const act of history?.decisions.keys() ?? []) if (BigInt(act) > BigInt(frontier ?? 0)) history!.decisions.delete(act);
  };
  /**
   * What stops an Author Undo of `frontier`: the reason that the action has no way back, which holds in each Chapter, or
   * else the other Chapter that has the action (ADR 0152). A redo of the page has its way back in its own Chapter. The
   * Server does not examine the Chapter of a Rejection or a Withdrawal, so the page never sends the action of another one.
   */
  const undoStop = ({ frontier, chapterId }: NonNullable<ReturnType<typeof latestOpen>>):
    { reason?: UndoLatestAuthorActionUnavailableReason; later?: string } => {
    const later = chapterId === state.session.base_snapshot.chapter_id ? undefined : chapterId;
    const reason = later !== undefined && history?.redone.has(frontier) ? undefined : history?.noWayBack.get(frontier);
    return reason !== undefined ? { reason } : later !== undefined ? { later } : {};
  };

  /**
   * The text of the Chapter after the Author Undo of `act`, when the page can know it: it has the decision and its text,
   * and no reason that stops the Undo. The saves above the decision must be ones that the page takes back.
   */
  const textBack = (act: bigint | undefined): { change: DecidedChange; blocks: ManuscriptParagraph[] } | undefined => {
    const change = act === undefined ? undefined : history?.decisions.get(String(act));
    if (change === undefined || composing || state.projection.save_state === "needs_attention") return undefined;
    const open = latestOpen();
    if (open === undefined || history!.noWayBack.has(open.frontier) || undoStop(open).later !== undefined) return undefined;
    const { blocks: base } = state.session.base_snapshot.materialized_revision;
    if (allSaved() ? open.frontier !== String(act) && history!.saves.at(base, open.frontier).cancels(base, act) === undefined
      : candidateCaptured) return undefined;
    const blocks = beforeChange(editorParagraphs(state.projection.blocks), change);
    return blocks === undefined ? undefined : { change, blocks };
  };
  // The Undo of a decision gives its Proposal a new Revision, which a candidate has at the end of the reads.
  const textWaits = () => shownTexts.texts.some(({ candidate }) => candidate === undefined) || view.undone !== undefined;
  const abandonRun = (): boolean => {
    const { runs } = waiting;
    return abandonUndo?.() === true && runs !== undefined && waiting.putBack({ ...runs });
  };
  const abandonHidden = (by?: "command") => {
    if (view.undone !== undefined) return false;
    if (by !== "command" || !undoOut()) return abandonRun();
    // At an end of the input the next editor part does the press.
    if (!inputEnded) overtaken = waiting.runs;
    return false;
  };
  /** The undo of `action` keeps the text of the page, so the author can type during it. */
  const textStays = (action: bigint | undefined) => history?.acts.staysIn(action, history.edits.chapterId) === true;
  /** Gives the key of the text that has the input. */
  const takeInput = (edit: CapturedEdit, origin: InputOrigin, mark: InputMark | undefined): string | undefined => {
    captured += 1;
    composed = undefined;
    candidateCaptured = edit.kind === "candidate_selection";
    joining = true;
    const key = texts.join(edit, { mark, atOnce: ENDS_RUN.includes(origin) });
    joining = false;
    // The text of the editor is not the one of the page, and it is in the list. The next part shows the text of the Server.
    if (key === undefined && !isOver() && !earlierBase) {
      earlierBase = true;
      onEarlierBase?.();
    }
    return key;
  };
  // A ⇧⌘Z takes a press that shows away, and the end of a press lets the next one start.
  const stopHeld = waiting.subscribe(() => {
    if (heldWays !== undefined && waiting.shown !== backs.length) publish({});
    doShown();
  });
  return {
    capture(edit, origin, mark) {
      // New input changes the Author Undo Frontier, so an Undo in progress can only conflict. An Undo that already shows
      // goes on, and the input goes to the Server after it.
      abandonHidden();
      state = { ...state, acts: state.acts + 1 };
      takeInput(edit, origin, mark);
    },
    showHeld(open, start) {
      if (isOver() || view.undone === undefined) return;
      heldWays = { open, start };
      const known = shownBacks(waiting.undosIn(history?.edits.chapterId)).length;
      if (known === backs.length) return;
      if (known > waiting.shown) waiting.show(known);
      publish({});
      doShown();
    },
    abandonUndo: abandonHidden,
    waiting,
    showSaving(blocks) {
      state = { ...state, acts: state.acts + 1 };
      composed = { blocks };
      publish(textState());
    },
    snapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    flush,
    whenIdle,
    undosEnd,
    canUndo(act) {
      if (abandonUndo !== undefined || stopped || inputEnded) return false;
      if (act) return true;
      if (!allSaved()) return false;
      const open = latestOpen();
      const { blocks } = state.session.base_snapshot.materialized_revision;
      const saves = history?.saves.at(blocks, open?.frontier);
      const frontier = saves?.cancels(blocks, undefined) === undefined ? open?.frontier : saves.frontier(blocks);
      return frontier != null && undoStop({ frontier, chapterId: open?.chapterId }).reason === undefined;
    },
    undo(onTreeChanged, free, show) {
      if (abandonUndo !== undefined || stopped || inputEnded) return Promise.resolve(undefined);
      // The author did nothing yet, for example in a new Project, so the press does nothing (#2603).
      if (allSaved() && latestOpen() === undefined && history?.edits.act() === undefined) {
        goingOnEnds(waiting.runs);
        return Promise.resolve(undefined);
      }
      let abandoned = false;
      let sent = false;
      // The Server took the act back, or it made a Reversal Proposal.
      let changed = false;
      // The Server has a later state than the page.
      let opensAgain = false;
      const isCurrent = () => !abandoned && !stopped;
      // The Undo can move the base, so no text goes from its send to its end, or to new input.
      let goes: (() => void) | undefined;
      let run = startUndoRun(false);
      const press = waiting.runs;
      // The work of a press goes on while the press waits again.
      const work = press?.work ?? shownWork?.start();
      const ends = (end: WorkEnd) => { if (sent || press?.work === undefined) work?.(end); };
      undoWork = ends;
      // Input abandons the Undo, so its state no longer shows. The close of the editor part ends it first.
      const abandon = () => {
        ends("gone");
        if (goesOn === press) goesOn = undefined;
        abandoned = true;
        // The new input goes to the Server also while the Undo has no answer.
        goes?.();
        if (abandonUndo === abandon) abandonUndo = undefined;
        // An Undo that went out holds the next press until its answer.
        if (!sent) {
          waiting.runs = undefined;
          run.end();
        }
        endUndoing(abandon);
        return !sent;
      };
      abandonUndo = abandon;
      undoingOwner = abandon;
      const given = typeof starts === "object" ? starts : undefined;
      const alone = starts === "goes_on";
      const act = given?.act ?? history?.edits.act();
      const back = given ?? textBack(act);
      const shown = back !== undefined;
      if (shown) {
        history!.acts.shownBack = act;
        undone = { change: back.change, answered: false };
        publish({});
      } else waiting.show(0);
      // The press took nothing back that the page can show, and it goes on.
      let goesNext = false;
      const isLast = () => press === undefined || overtaken !== press;
      // The sentence of a failure comes with the end of 正在撤销…, after the text that the page shows then.
      let failure: { error: unknown } | undefined;
      const fails = (error: unknown) => { failure = { error }; };
      if (!shown) publish({ undoing: true, textUndone: !textStays(act) });
      /** The act is a letter with no card, and the Server takes another action back first, for example of another tab. */
      const letterStays = (frontier: string | null | undefined) =>
        history?.acts.isLetter(act!) === true && frontier !== String(act);
      /** True while `act` is the act that ⌘Z takes back next. */
      const isNext = (frontier: string | undefined) => shown ? frontier === String(act) : history?.edits.act() === act;
      let treeRead: Promise<void> | void;
      const ended = (noResult?: "told" | "untold"): void => {
        // The next editor part shows the result, and it does the presses that wait.
        if (moved) return;
        if (abandonUndo === abandon) {
          abandonUndo = undefined;
          undoShows = false;
          if (noResult !== undefined) waiting.end(noResult === "told" ? noResult : undefined);
        }
        goingOnEnds(press);
        endUndoing(abandon);
        if (!shown || undone === undefined) return;
        undone = undefined;
        publish({});
        doShown();
      };
      const own = takeTurn();
      return (async () => {
        await own;
        await flush();
        const reaches = !isCurrent() || await cancelEqualSaves(free, act);
        if (!isCurrent()) return undefined;
        // An undo or a redo of the page stays the latest action, and Author Undo does not take it back.
        const stops = (at: bigint | undefined, reason: UndoLatestAuthorActionUnavailableReason) => {
          if (act !== undefined && at !== undefined) {
            history!.acts.noWayPast(at);
            if (!shown && isLast()) return "passed";
          }
          fails(new AuthorUndoUnavailableError(reason));
          return undefined;
        };
        if (!reaches) return stops(act, "barrier");
        /** Input after the send ends the wait for this Undo and not the Undo, so the author learns that it changed nothing. */
        const failsLate = (error: Error) => {
          if (sent && stopped) waiting.tell?.();
          else if (sent) fails(error);
        };
        // An editor that needs attention keeps its state.
        if (state.projection.save_state === "needs_attention") return undefined;
        if (!allSaved()) {
          fails(new AuthorUndoUnchangedError(false));
          return undefined;
        }
        const open = latestOpen();
        const frontier = open?.frontier;
        // The page can know a later act than the one of the press.
        if (!shown && frontier !== undefined && undoingOwner === abandon) publish({ textUndone: !textStays(BigInt(frontier)) });
        if (letterStays(frontier)) {
          history!.acts.dropLetters();
          return "passed";
        }
        const { reason, later } = open === undefined ? {} : undoStop(open);
        if (shown && !isNext(frontier) && later === undefined && reason === undefined) {
          fails(new AuthorUndoUnchangedError(false));
          return undefined;
        }
        if (frontier === undefined) return undefined;
        if (!shown && !isNext(frontier)) return "passed";
        if (later !== undefined) {
          fails(new AuthorUndoLaterChapterError(later));
          return undefined;
        }
        if (reason !== undefined) return stops(BigInt(frontier), reason);
        // With no network, an Undo that waits for its answer takes the input of the author away.
        if (navigator.onLine === false) {
          fails(new AuthorUndoUnchangedError(false));
          return undefined;
        }
        try {
          const { session } = state;
          const { base_snapshot: base } = session;
          const end = await sendAuthorUndo({ projectId, frontier, baseUrl, fetchImpl, cryptoImpl, isGone: () => stopped,
            base: { editorSessionId, revisionId: base.authoritative_head_revision_id },
            readFrontier: async (limited) => (await readSession(limited)).author_undo_frontier_sequence,
            finish: async (answer, limited) => {
              const { effect, editor_session_state: now } = answer;
              // The Server gives the undo of a tree command a commit and no Revision (`undo_latest_author_action.rs`).
              if (effect.kind === "compensated" && effect.authoritative_commit_id !== undefined
                && effect.authoritative_revision === undefined) treeRead ??= onTreeChanged?.();
              // The reopen at another Chapter installs its own base, so the page keeps the base of its Chapter until then.
              const stays = effect.kind === "reversal_required"
                || effect.kind === "compensated" && !leavesChapter(answer, base.chapter_id);
              // The stored answer of a repeat has no state.
              const read = now != null ? sessionWithState(session, now) : stays && isCurrent() ? await readSession(limited) : undefined;
              // With no change on the page, the next press still knows the latest open action.
              return { answer, session: read === undefined || stays && isCurrent() ? read : { ...read, base_snapshot: base } };
            },
            onSend: () => {
              sent = true;
              if (isCurrent()) goes ??= texts.pause();
              const before = run;
              run = startUndoRun(true);
              before.end();
              textRests = false;
            },
          });
          if ("failure" in end) {
            textRests = true;
            if (end.failure === "moved") {
              closed(end.frontier);
              if (stopped) return undefined;
              // A later action can be of another tab, so no press goes on with it.
              if (BigInt(end.frontier ?? 0) > BigInt(frontier)) waiting.end();
              else waiting.show(0);
              opensAgain = true;
            } else if (end.failure === "refused") failsLate(new AuthorUndoUnchangedError(false));
            else if (!stopped) {
              fails(new AuthorUndoUnchangedError(false));
              isUnknown(frontier);
            }
            return undefined;
          }
          const { answer: settled, session: next } = end.result;
          const { effect } = settled;
          changed = effect.kind === "compensated" || effect.kind === "reversal_required";
          if (effect.kind === "compensated") history?.acts.frontierIs(effect.author_undo_frontier_sequence);
          // After new input, an Undo of the text did not read the base, so the save of that input tells when the text rests.
          if (isCurrent() || effect.kind !== "compensated" || effect.authoritative_revision === undefined) textRests = true;
          if (isCurrent() && leavesChapter(settled, base.chapter_id)) onUndoLeaves?.();
          // After the close of the editor part, the texts can have the Session of another Chapter.
          if (next !== undefined && !stopped) {
            history?.acts.frontierIs(next.author_undo_frontier_sequence);
            if (changed && isCurrent()) undoneSession = next;
            else texts.installs(next);
          }
          if (effect.kind === "conflicted") {
            failsLate(new AuthorUndoUnchangedError(isCurrent()));
            return undefined;
          }
          if (!isCurrent()) {
            if (effect.kind === "unavailable") failsLate(new AuthorUndoUnavailableError(effect.reason));
            else if (!changed && !stopped) fails(new Error("Author Undo did not compensate"));
            return undefined;
          }
          const proposalId = "proposal_id" in settled ? settled.proposal_id ?? undefined : undefined;
          switch (settled.effect.kind) {
            case "reversal_required":
              if (shown) land("reversal");
              else refresh();
              return { proposalId };
            case "compensated":
              history?.decisions.delete(shown ? String(act) : settled.effect.source_sequence);
              if (givesNoCard(settled)) {
                if (!shown) refresh();
                if (!isLast()) {
                  fails(new AuthorUndoUnchangedError(false));
                  return undefined;
                }
                goesNext = true;
                return isCurrent() ? "goes_on" : undefined;
              }
              // The reopen at another Chapter has the read of its own Session.
              if (shown) land("applied");
              else if (!leavesChapter(settled, state.session.base_snapshot.chapter_id)) refresh();
              // Input during the read abandons the Undo, so the editor keeps its Chapter.
              return { proposalId, currentChapterId: !isCurrent() || !("project" in settled)
                || !leavesChapter(settled, state.session.base_snapshot.chapter_id) ? undefined
                : settled.project.open.kind === "empty" ? null : settled.project.open.current_chapter_id };
            case "unavailable":
              history?.noWayBack.set(frontier, settled.effect.reason);
              return stops(BigInt(frontier), settled.effect.reason);
            default:
              fails(new Error("Author Undo did not compensate"));
              return undefined;
          }
        } catch (error) {
          // With new input, only an Undo that went out and gave no result still has something to tell.
          if (isCurrent() || sent && !changed && !stopped) fails(error);
          return undefined;
        }
      })().finally(() => {
        goes?.();
        if (opensAgain) return;
        if (shown && undone?.answered === false && !stopped) land(goesNext ? "goes_on" : "stays");
        else if (goesNext && isCurrent()) putBack();
      }).then((outcome) => {
        const over = () => {
          run.end();
          // With no owner, nothing else tells the views that the Undo ended.
          if (abandoned && sent && !stopped) publish({});
        };
        // Only the editor has the ways that such a press goes on with.
        const result = outcome === "passed" && alone ? undefined : outcome;
        if (result !== outcome) onFailure(new AuthorUndoUnchangedError(false));
        if (result === "passed") putBack();
        // The entry of the queue ends with the run, so a press that goes on is in it before that.
        if (opensAgain && !stopped) opensOnServer();
        // A command of the tree waits for the run, and it goes with the tree revision that the read of the Undo gives.
        if (treeRead === undefined) over();
        else void treeRead.then(over, over);
        if (undoingOwner === abandon) publish({ textUndone: false });
        const passed = result === "passed" || result === "goes_on";
        if (!passed) work?.(result === undefined && !opensAgain ? "not_saved" : "saved");
        else if (press?.work === undefined) work?.("gone");
        if (typeof result === "object") {
          undoShows = abandonUndo === abandon;
          const read = show?.(result);
          // The Undo of a command of the tree changes no text and no candidate.
          void Promise.resolve(treeRead ?? read).finally(() => { ended(); });
        } else ended(result === undefined ? "told" : undefined);
        if (failure !== undefined && !stopped) onFailure(failure.error);
        return result;
      }, (error: unknown) => {
        work?.("not_saved");
        run.end();
        ended("untold");
        throw error;
      });
    },
    async runAfterQuiesce(command, { holds = false } = {}) {
      if (composing) return incomplete();
      // A press that shows can still give a save, and that is no new input.
      while (undoAnswer !== undefined) await undoAnswer.wait;
      const capturedBefore = captured;
      await whenIdle();
      if (earlierBase) return { kind: "refused", reason: "earlier_base" };
      // Input during the wait is newer than the saved text, so the editor is not quiet.
      if (composing || captured !== capturedBefore) return incomplete();
      if (!allSaved() && !texts.waitsForDecision) {
        return { kind: "refused", reason: state.projection.save_state === "needs_attention" ? "journal_unavailable" : "unsettled_input" };
      }
      const goes = holds ? texts.pause() : undefined;
      try {
        return { kind: "ran", result: await command(state.projection) };
      } finally {
        goes?.();
      }
    },
    asksUndo() {
      const asked = unknown;
      unknown = undefined;
      return asked === undefined ? undefined : new Promise((resolve) => {
        authorQueue.undo(async () => {
          const read = await readAgainAfterFailure(() => readSession(limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {})))
            .catch(() => undefined);
          const now = read?.author_undo_frontier_sequence;
          // A later Undo of the same action has the same key, so its answer tells the result.
          if (read === undefined) isUnknown(asked);
          else if (undoRuns.size === 0 && BigInt(now ?? 0) < BigInt(asked)) {
            closed(now);
            if (!stopped) opensOnServer(true);
            await opens;
          }
          resolve();
        });
      });
    },
    hasIncompleteInput: () => composing,
    stopsDecision,
    undoInProgress: () => undoOut() || abandonUndo !== undefined && !undoShows,
    textRests: () => textRests,
    chapterTextWaits: textWaits,
    proposalHeads: () => state.session.base_snapshot.proposal_head_revision_ids.length,
    // While a save of the Proposal has no result, a card at a Revision that the page does not know shows none of the unsaved
    // letters. A candidate also waits for the text of the Chapter (#2561).
    canAcceptInput: ({ proposalId, revisionId }) => !(isOver() || textWaits()
      || state.projection.unsettled_proposals?.[proposalId]?.has(revisionId) === false),
    endInput() {
      inputEnded = true;
      // The page opens again, and the next editor part does these presses.
      hideShown("wait");
    },
    whenComposed: () => composing ? new Promise<void>((resolve) => { composedWaiters.push(resolve); })
      : Promise.resolve(),
    fail,
    setComposing(value) {
      composing = value;
      if (value) return;
      // The editor captures the confirmed text in this task. A composition with no text has no save that shows the state.
      queueMicrotask(() => {
        if (composed !== undefined && !composing && !stopped && !failed) refresh();
      });
      // A waiter runs after the end of the composition, so the editor first captures the confirmed text.
      const waiters = composedWaiters;
      composedWaiters = [];
      for (const resolve of waiters) void Promise.resolve().then(resolve);
    },
    close() {
      stopped = true;
      detach();
      undoWork?.("not_saved");
      // The next editor part does a press whose command did not go out.
      abandonRun();
      stopHeld();
      if (backs.length > 0) waiting.show(0);
      if (history !== undefined) history.acts.shownBack = undefined;
      endAnswer();
      listeners.clear();
    },
  };
}

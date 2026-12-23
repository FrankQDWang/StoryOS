import { editorParagraphs } from "./chapter-copies.ts";
import type { ChapterHistory, InputMark } from "./chapter-edit-history.ts";
import { submitOnePendingAuthorEdit } from "./author-edit-submission.ts";
import { createChallengeAdmissionWait, type TimerHandle } from "./challenge-admission-wait.ts";
import { candidateConflicts } from "./earlier-base-catch-up.ts";
import { collectEligibleJournalPayload } from "./journal-payload-collection.ts";
import { AUTHOR_EDIT_MAX_UNITS } from "./author-edit-limit.ts";
import {
  AUTHOR_EDIT_BATCH_IDLE_MS,
  appendAuthorEdit,
  candidateTextsFromJournal,
  readJournalSnapshot,
  rebuildPendingProjection,
  serverHasCandidateText,
} from "./local-edit-journal.ts";
import type { JournalAuthorEdit } from "./local-edit-journal.ts";
import type {
  EditorReadyState,
  EditorWorkspace,
  InputOrigin,
  JournalTurn,
  PendingEditProjection,
} from "./editor-types.ts";
import { flattenChapterBody, paragraphsEqual, type ManuscriptParagraph } from "./manuscript-doc.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";
import type { UndoLatestAuthorActionUnavailableReason }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { beforeChange, inputText, placeInput, undoneAtOpen, type AcceptedChange } from "./undone-acceptance.ts";
import { laterChapter, leavesChapter, undoOwnedLatestAuthorAction } from "./undo-latest-author-action.ts";
import { uuidV7 } from "./client-identity.ts";

/** One edit that the editor captures. The controller adds the input origin, the undo group, and the time. */
type CapturedEdit = JournalAuthorEdit;

/** The text of one Proposal operation that the controller shows, and the Revisions that this text continues. */
interface CandidateText {
  readonly revisions: readonly string[];
  readonly text: string;
}

interface EditorWritingSnapshot {
  readonly projection: PendingEditProjection;
  /** True while the projection shows input that is not in the Journal yet. */
  readonly local: boolean;
  /** Candidate texts keyed `proposal:operation`. */
  readonly candidates: ReadonlyMap<string, CandidateText>;
  /** Counts saved settlements, so a view can read the Proposal facts again. */
  readonly settlements: number;
  /** True from the start of an Author Undo to its end or its abandon (ADR 0123). Not with `undone`. */
  readonly undoing: boolean;
  /** The Acceptance that the page shows as taken back, until its Author Undo and the reads of its result end. */
  readonly undone?: AcceptedChange | undefined;
  /** Counts the texts that an Author Undo gave the editor. The editor shows each one, also while the state is saving. */
  readonly textsGiven: number;
}

/**
 * Why the quiet entry did not run a structural command. `earlier_base`: a save found a later Revision, and the editor
 * waits for the catch-up (ADR 0107). `decision_runs`: a decision on a candidate waits for its answer.
 * `decision_unconfirmed`: the Journal has a decision with no known result (#2562).
 */
export type QuietRefusal = "incomplete_semantic_intent" | "unsettled_input" | "journal_unavailable" | "earlier_base"
  | "decision_runs" | "decision_unconfirmed";

/** The only owner of the Pending Edit Projection of one current-writer Editor Session (ADR 0046). */
export interface EditorSessionWritingController {
  /**
   * Accepts one captured edit. `blocks` is the manuscript that the editor shows after the edit. `move` is set for an
   * undo or a redo of the page.
   */
  capture(edit: CapturedEdit, origin: InputOrigin, blocks?: readonly ManuscriptParagraph[], mark?: InputMark): void;
  /**
   * Abandons an Author Undo in progress. The editor calls it at new input and when it closes. An Author Undo that the page
   * already shows goes on.
   */
  abandonUndo(): void;
  /** Shows input that is not captured yet, for example an IME composition, as `saving`. */
  showSaving(blocks?: readonly ManuscriptParagraph[]): void;
  snapshot(): EditorWritingSnapshot;
  subscribe(listener: () => void): () => void;
  /** Reads the Journal and installs the result if no input was captured and nothing was installed during the read. */
  refresh(): Promise<PendingEditProjection>;
  /**
   * Sends the input that was captured before the call, and waits for its save. True when the shown save state is
   * saved at the end. Input after the call does not make the wait longer.
   */
  flush(): Promise<boolean>;
  whenIdle(): Promise<void>;
  /**
   * Starts one Author Undo. Does nothing while an Undo is in progress (`pressWaits` keeps the press).
   * Resolves with the Proposal that the Undo changed, or `undefined` when it has no result to show.
   * A compensation also gives the Current Chapter after the Undo, because an Undo can change it (ADR 0026), or `null`
   * when the Project has no Chapter. `onTreeChanged` runs at the answer of the Server, when the Undo reversed a command
   * of the manuscript tree. Input that abandons the Undo does not stop it. `freeBlockId` is a Block of the Chapter with
   * no open candidate. `show` starts the reads of the result. The state of the Undo shows, and the page moves no other
   * step, until their end, or until new input. After the Undo of a command of the tree, only the read of `onTreeChanged`
   * counts. Gives `passed` when the act of the Server that was next is no longer next, because the input before the
   * press is later, or the Server has no way back to it. The same press then goes on to the next step or act. `onShown`
   * runs when the result is on the page, for the presses that waited.
   */
  undo(onTreeChanged?: () => Promise<void> | void, freeBlockId?: string,
    show?: (outcome: { proposalId: string | undefined }) => Promise<void> | void, onShown?: () => void):
    Promise<{ proposalId: string | undefined; currentChapterId?: string | null | undefined } | "passed" | undefined>;
  /** True when ⌘Z came during an Acceptance that opened this editor part: the Author Undo starts now. */
  undoAtOpen(): boolean;
  /**
   * ⌘Z (1) or ⇧⌘Z (-1) during an Author Undo: the press of ⌘Z waits for the result, and ⇧⌘Z takes one waiting press
   * away. New input, and an Undo with no result, take each one away.
   */
  pressWaits(move: 1 | -1): void;
  /** True while a press of ⌘Z waits. Each later press then waits too, so that the presses keep their order. */
  pressesWait(): boolean;
  /** Takes one waiting press of ⌘Z. False with none. */
  takeWaitingPress(): boolean;
  /**
   * True when an Author Undo now has an action to take back. With `act`, the page has an act of the Server. Else the
   * Frontier says it, so the open saves must have their answers.
   */
  canUndo(act: boolean): boolean;
  /**
   * Runs a structural command after the editor is quiet. `journaled` needs every captured input in the Journal.
   * `settled` also submits and needs no unsettled input.
   */
  runAfterQuiesce<Result>(condition: "journaled" | "settled", command: (projection: PendingEditProjection) => Promise<Result>)
    : Promise<{ kind: "ran"; result: Result } | { kind: "refused"; reason: QuietRefusal }>;
  /** A decision on a candidate starts. `settled` refuses until the caller calls the returned function (#2541). */
  startDecision(): () => void;
  /** A decision ended, also one of an earlier editor part, so an open decision in the shown state can be settled (#2562). */
  decisionEnded(): void;
  /** A decision ended with no known result, and the page does not open again: the state becomes 需要处理 (#2562). */
  decisionUnconfirmed(): void;
  /** True during an IME composition, and while captured input waits outside the Journal, but not for an Author Undo. */
  hasIncompleteInput(): boolean;
  /** True while the Journal append of a captured input did not end. */
  hasUnjournaledInput(): boolean;
  /** True from the start of an Author Undo to its end. A closed editor abandons it. */
  undoInProgress(): boolean;
  /** False while an Author Undo can have changed the text at the Server, and the page does not have that text. */
  textRests(): boolean;
  canAcceptInput(hardBoundary: boolean, candidate?: { proposalId: string; operationId: string }): boolean;
  /** True while the author's text of the Chapter is not settled. The text itself can be the saved one again (#2561). */
  chapterTextWaits(): boolean;
  /** The heads of open Proposals that the next Author Edit of the Chapter names, for the size of an input. */
  proposalHeads(): number;
  /** An IME composition holds submission until it ends. */
  setComposing(composing: boolean): void;
  /**
   * Ends input, submission, and Author Undo before the tab opens again on a later Revision. Captured input still enters
   * the Journal, and a submission in flight still settles.
   */
  endInput(): void;
  /** Resolves when no IME composition is open, after the confirmation of an open composition is captured. */
  whenComposed(): Promise<void>;
  fail(error: unknown): void;
  close(): void;
}

/** An undo or a redo of the page, or the record with no change that takes a letter and its deletion back (ADR 0150). */
type Captured = { edit: CapturedEdit; origin: InputOrigin; createdAt: string; mark?: InputMark | undefined };

/** The input bound stopped input. A Challenge wait stopped with it, and the frozen group stays in the Journal. */
export class InputBoundStopError extends Error {
  constructor() { super("Manual input queue limit failed"); }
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
  constructor(chapterId: string) {
    super("The latest action is in another Chapter");
    this.chapterId = chapterId;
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

/** The first projection that an editor part shows: after ⌘Z during an Acceptance, the text from before it (ADR 0153). */
export function openedProjection({ openedProjection: opened }: EditorReadyState, history: ChapterHistory):
  PendingEditProjection {
  const undone = undoneAtOpen(editorParagraphs(opened.blocks), history);
  return undone === undefined ? opened : { ...opened, ...shownText(undone.blocks), save_state: "saving" };
}

const HARD_INPUT: readonly InputOrigin[] = ["composition_confirmation", "paste", "cut", "drop"];
const STRUCTURAL_INPUT: readonly InputOrigin[] = ["split_block", "join_blocks", "move_block", "retype_block",
  "set_first_line"];

/** True when the Journal has an Acceptance or a Rejection with no result: only it makes the two counts different. */
const hasOpenDecision = ({ author_edit_unsettled_intent_count: edits, unsettled_intent_count: all }: PendingEditProjection) =>
  (edits ?? all) !== all;

function candidateKey(edit: CapturedEdit): string | undefined {
  return "kind" in edit && edit.kind === "candidate_selection"
    ? `${edit.target.proposal_id}:${edit.target.operation_id}` : undefined;
}

/** The settlement of the latest Journal group for one Proposal operation. */
async function candidateOutcome(workspace: EditorWorkspace, key: string)
  : Promise<{ kind: "revised"; from: string; to: string } | { kind: "unknown" } | { kind: "unchanged" } | { kind: "other" }> {
  const groups = (await readJournalSnapshot(workspace)).groups.filter((group) => {
    const target = group.frozen_request_body.proposal_target;
    return target != null && `${target.proposal_id}:${target.operation_id}` === key;
  });
  const group = groups.sort((left, right) =>
    left.covered_sequence_range.first - right.covered_sequence_range.first).at(-1);
  if (group === undefined || group.settlement.kind === "unsettled") return { kind: "unknown" };
  return group.settlement.kind === "zero_authority_receipt_settled" && group.settlement.effect.kind === "proposal_revised"
    ? { kind: "revised", from: group.frozen_request_body.proposal_target!.revision_id,
      to: group.settlement.effect.proposal_revision_id }
    : { kind: serverHasCandidateText(group) ? "unchanged" : "other" };
}

/**
 * True when a group of the partition settled with `stale_authoritative_head`, so the base is earlier than the Server,
 * or when an open candidate stopped a Chapter edit group with open work of the Chapter of the Session (ADR 0135).
 */
async function hasEarlierBase(workspace: EditorWorkspace): Promise<boolean> {
  const snapshot = await readJournalSnapshot(workspace);
  return candidateConflicts(snapshot, workspace.session.base_snapshot.chapter_id).length > 0
    || snapshot.groups.some((group) => group.settlement.kind === "zero_authority_receipt_settled"
      && group.settlement.effect.kind === "conflicted" && group.settlement.effect.reason === "stale_authoritative_head");
}

export function createEditorSessionWritingController({
  workspace,
  baseUrl,
  fetchImpl = globalThis.fetch,
  cryptoImpl = globalThis.crypto,
  submitGroup = submitOnePendingAuthorEdit,
  onFailure,
  onEarlierBase,
  onUndoLeaves,
  onInputLost,
  shownWork,
  history,
  now = Date.now,
  setTimeoutImpl = (callback, timeout) => globalThis.setTimeout(callback, timeout),
  clearTimeoutImpl = (timer) => globalThis.clearTimeout(timer),
}: {
  workspace: EditorReadyState;
  baseUrl: string;
  fetchImpl?: typeof fetch;
  cryptoImpl?: Crypto;
  submitGroup?: typeof submitOnePendingAuthorEdit;
  onFailure: (error: unknown) => void;
  /**
   * Runs when a save finds a later Revision on the Server. Later captured input stays visible and held, and the caller
   * catches up with the text that the editor shows (ADR 0107). Without it, the save requires attention.
   */
  onEarlierBase?: () => void;
  /** Gets the text of the author when an input during an Author Undo has no place in the text after it. */
  onInputLost?: (blocks: readonly ManuscriptParagraph[]) => void;
  /** An Author Undo leaves the Chapter. The caller takes no input until its reopen ended. */
  onUndoLeaves?: () => void;
  /** Gets each Author Undo as work of the page (#2342). */
  shownWork?: Pick<ShownWork, "start"> | undefined;
  /** What the page knows of its saves of this Chapter, so that a save names the actions that it takes back (ADR 0150). */
  history?: ChapterHistory | undefined;
  now?: () => number;
  setTimeoutImpl?: (callback: () => void, timeout: number) => TimerHandle;
  clearTimeoutImpl?: (timer: TimerHandle) => void;
}): EditorSessionWritingController {
  // The latest projection that the Journal gave.
  let journal = workspace.openedProjection;
  let pendingIntentCount = journal.author_edit_unsettled_intent_count ?? journal.unsettled_intent_count;
  let pendingTarget = pendingIntentCount > 0 ? "recovered" : undefined;
  let submissionClosed = pendingIntentCount > 0;
  // For each unsettled record of the Journal, the undo or the redo that it is.
  let marks: (InputMark | undefined)[] = Array.from({ length: pendingIntentCount });
  // Captured input that is not in the Journal yet.
  let unjournaled = 0;
  // The records that this controller put into the Journal.
  let appendedTotal = 0;
  let captured = 0;
  let installs = 0;
  let decisionEnds = 0;
  let undoGroupId: string | undefined;
  let lastCompletedAt: number | undefined;
  let idleTimer: TimerHandle | undefined;
  const challengeAdmission = createChallengeAdmissionWait({ setTimeoutImpl, clearTimeoutImpl });
  let stopped = false;
  let failed = false;
  // After a failed edit, later captured input stays visible and held. The Journal refuses appends (ADR 0046).
  let attention = false;
  // A save found a later Revision (ADR 0107).
  let earlierBase = false;
  // The tab ended input for a catch-up: no input, no new submission, and no Author Undo.
  let inputEnded = false;
  let composedWaiters: (() => void)[] = [];
  let composing = false;
  let abandonUndo: (() => void) | undefined;
  // A request in flight and a Challenge wait do not hold the queue, so input of the wait enters the Journal at once.
  let waitEnded: Promise<void> | undefined;
  let endWait: (() => void) | undefined;
  // Ends when the request in flight and its settlement in the controller end.
  let inFlight: Promise<void> | undefined;
  // The input bound and the size trigger leave out these units of the submitted group until its result installs.
  let submittingUnits: number | undefined;
  // A boundary came during the request, so the records after the group go to the Server right after it.
  let submitAfterFlight = false;
  // The Journal has records that follow a group, so the bound counts the Journal records too.
  // Each Journal projection gives this state, also after a reload and after an unknown outcome.
  let followers = journal.has_follower_records === true;
  let inputStopped = false;
  let queuedOperations = 0;
  let queue: Promise<void> = Promise.resolve();
  let openCandidate: string | undefined;
  // The candidate of the latest captured input. It continues before its Journal append completes.
  let capturedCandidate: string | undefined;
  let chapterTextWaits = journal.chapter_text_unsettled === true;
  const held: Captured[] = [];
  const successors = new Map<string, string>();
  const listeners = new Set<() => void>();
  let state: EditorWritingSnapshot = { projection: journal, local: false, candidates: new Map(), settlements: 0,
    undoing: false, textsGiven: 0 };
  // The Undo whose state shows. The late end of an abandoned Undo does not end the state of a later Undo.
  let undoingOwner: (() => void) | undefined;
  const opened = undoneAtOpen(editorParagraphs(journal.blocks), history);
  // While true, the page shows the text from after an Author Undo that the Server did not apply yet. Input then waits in
  // `afterUndo`, because the Journal has no base for it.
  let holds = false;
  const afterUndo: Captured[] = [];
  let textAfterUndo: readonly ManuscriptParagraph[] = [];
  // Ends when the input of the wait is on its way to the Journal.
  let holdsEnded: Promise<void> | undefined;
  let endHolds: (() => void) | undefined;
  /** Shows the text from before the Acceptance `change`, whose action is `act`. */
  const showBack = (act: bigint, change: AcceptedChange, blocks: readonly ManuscriptParagraph[]): void => {
    holds = true;
    textAfterUndo = blocks;
    holdsEnded = new Promise((resolve) => { endHolds = resolve; });
    history!.acts.shownBack = act;
    state = { ...state, undone: change, textsGiven: state.textsGiven + 1 };
    showLocal(blocks, 0);
  };
  /** Ends the wait. Only the first `count` inputs of the wait have a place in the text after it. */
  const letGo = (count = afterUndo.length): void => {
    const lost = count < afterUndo.length ? inputText(afterUndo) : undefined;
    if (lost !== undefined) onInputLost?.(lost);
    unjournaled -= afterUndo.length - count;
    held.push(...afterUndo.splice(0).slice(0, count));
    holds = false;
    if (history !== undefined) history.acts.shownBack = undefined;
  };
  const endHold = (): void => {
    holdsEnded = undefined;
    endHolds?.();
  };
  /**
   * The Author Undo that the page shows ended. The page shows the text of the Journal with the input of the wait. When
   * that text is the one that shows, nothing in the editor changes. Without `applied`, the Acceptance stays. With an
   * `unknown` result, the input of the wait has no base.
   */
  const land = async (applied: boolean, unknown = false): Promise<void> => {
    let projection = await rebuildPendingProjection(workspace);
    let placed: Captured[] = afterUndo;
    if (!paragraphsEqual(editorParagraphs(projection.blocks), textAfterUndo)) {
      // The text of an open composition is input on the shown text.
      await whenComposed();
      projection = await rebuildPendingProjection(workspace);
      const blocks = inputText(held) ?? editorParagraphs(projection.blocks);
      placed = unknown ? [] : placeInput(afterUndo, textAfterUndo, blocks);
      state = { ...state, textsGiven: state.textsGiven + 1,
        projection: { ...state.projection, ...shownText(inputText(placed) ?? blocks) } };
    }
    if (stopped) return;
    if (!applied) state = { ...state, undone: undefined };
    const count = placed.length;
    if (placed !== afterUndo) afterUndo.splice(0, count, ...placed);
    letGo(count);
    install(projection);
    const released = enqueue(releaseHeld).finally(endHold);
    // An input that enters the Journal ends the sentence of an Author Undo, so the sentence comes after it.
    if (!applied) await released;
  };
  // The end of the work of the Undo in progress.
  let undoWork: ((end: WorkEnd) => void) | undefined;
  const endUndoing = (owner: () => void) => {
    if (undoingOwner !== owner) return;
    undoingOwner = undefined;
    publish({ undoing: false });
  };

  const publish = (next: Partial<EditorWritingSnapshot>): void => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  const install = (projection: PendingEditProjection, settled = false): void => {
    journal = projection;
    if (unjournaled === 0) chapterTextWaits = projection.chapter_text_unsettled === true;
    followers = projection.has_follower_records === true;
    installs += 1;
    const local = unjournaled > 0 || holds;
    // Newer captured input stays visible over an older Journal projection.
    publish({
      projection: local && projection.save_state !== "needs_attention"
        ? { ...projection, body: state.projection.body, blocks: state.projection.blocks, save_state: "saving" }
        : projection,
      local,
      ...(settled ? { settlements: state.settlements + 1 } : {}),
    });
  };

  /** Shows input that is not in the Journal yet. `blocks` is the manuscript that the editor shows. */
  const showLocal = (blocks: readonly ManuscriptParagraph[] | undefined, newIntents: number): void => {
    if (state.projection.save_state === "needs_attention") return;
    publish({ local: true, projection: { ...state.projection, save_state: "saving",
      unsettled_intent_count: state.projection.unsettled_intent_count + newIntents,
      ...(blocks === undefined ? {} : shownText(blocks)) } });
  };

  const setCandidate = (key: string, revisions: readonly string[], text: string): void => {
    const current = state.candidates.get(key);
    const merged = [...new Set([...(current?.revisions ?? []), ...revisions])];
    publish({ candidates: new Map(state.candidates).set(key, { revisions: merged, text }) });
  };

  const fail = (error: unknown): void => {
    // A closed controller has no owner left for the failure.
    if (!failed && !stopped) onFailure(error);
    failed = true;
    submissionClosed = true;
  };

  const cancelWait = (): void => {
    challengeAdmission.cancel();
    waitEnded = undefined;
    endWait?.();
  };

  const stopInput = (): void => {
    if (inputStopped || failed) return;
    inputStopped = true;
    // Otherwise the wait saves the frozen group after input stopped.
    clearIdle();
    cancelWait();
    onFailure(new InputBoundStopError());
    submissionClosed = true;
    // Queued input still enters the Journal, so only input after the bound is lost.
    void queue.then(() => { failed = true; });
  };

  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    queuedOperations += 1;
    if (queuedOperations + held.length > AUTHOR_EDIT_MAX_UNITS) {
      queuedOperations -= 1;
      stopInput();
      return queue;
    }
    queue = queue.then(async () => {
      if (stopped || failed) return;
      await operation();
    }).catch(fail).finally(() => { queuedOperations -= 1; });
    return queue;
  };

  /** Runs one Journal step of a submission in the order of the appends. */
  const serial = <Result>(step: () => Promise<Result>): Promise<Result> => {
    const result = queue.then(step);
    queue = result.then(() => {}, () => {});
    return result;
  };

  /** The unsettled records outside the group of the current submission. */
  const unsubmitted = (): number => pendingIntentCount - (submittingUnits ?? 0);

  const clearIdle = (): void => {
    if (idleTimer !== undefined) clearTimeoutImpl(idleTimer);
    idleTimer = undefined;
  };

  const enterAttention = (): void => {
    if (attention) return;
    attention = true;
    submissionClosed = true;
    // A fenced writer already reported its failure.
    if (!failed && !stopped) onFailure(new Error("Author Edit requires attention"));
  };

  /** Gives the controller the result of a submission before the next append runs. */
  const completeSubmission = async (projection: PendingEditProjection, submittedCandidate: string | undefined)
    : Promise<void> => {
    const count = projection.author_edit_unsettled_intent_count ?? projection.unsettled_intent_count;
    // The frozen group settled, also when records that follow it keep the save state `saving`.
    const groupSettled = count < pendingIntentCount;
    pendingIntentCount = count;
    marks = marks.slice(Math.max(marks.length - count, 0));
    if (pendingIntentCount === 0) pendingTarget = undefined;
    if (projection.save_state === "saved" && pendingIntentCount === 0) submissionClosed = false;
    // Records that follow the settled group keep their undo group, so later input can continue their run.
    if (pendingIntentCount === 0) undoGroupId = undefined;
    if (submittedCandidate !== undefined) {
      // Input during the request or an unknown outcome enters the Journal and follows the group.
      const outcome = await candidateOutcome(workspace, submittedCandidate);
      if (outcome.kind === "revised") {
        successors.set(`${submittedCandidate}:${outcome.from}`, outcome.to);
        const shown = state.candidates.get(submittedCandidate);
        if (shown !== undefined) setCandidate(submittedCandidate, [outcome.to], shown.text);
      }
      if (outcome.kind === "other") {
        install(projection);
        enterAttention();
        return;
      }
    }
    if (projection.save_state === "needs_attention" && onEarlierBase !== undefined && await hasEarlierBase(workspace)) {
      earlierBase = true;
      attention = true;
      submissionClosed = true;
      onEarlierBase();
      return;
    }
    if (projection.save_state === "saved") await collectEligibleJournalPayload(workspace);
    // A view reads the Proposal facts again after each settled group.
    install(projection, projection.save_state === "saved" || groupSettled && projection.save_state === "saving");
    if (projection.save_state === "needs_attention") {
      enterAttention();
      return;
    }
    // A still-unknown Outcome Query leaves the group saving. Query the same
    // identity again. Do not obtain a new challenge or send a new command.
    if (projection.save_state === "saving" && pendingIntentCount > 0 && !composing) {
      if (submitAfterFlight) await submitPending();
      else scheduleIdle();
    }
    await releaseHeld();
  };

  /** Starts one submission and returns after its freeze, so input during the request enters the Journal at once. */
  const submitPending = async (): Promise<void> => {
    clearIdle();
    if (inputStopped || stopped) return;
    if (waitEnded !== undefined || inFlight !== undefined) {
      // A boundary during the wait starts a later group, which the controller submits right after the request.
      undoGroupId = undefined;
      if (inFlight !== undefined) submitAfterFlight = true;
      return;
    }
    if (pendingIntentCount === 0 || composing || attention || inputEnded
      || journal.save_state === "needs_attention") return;
    submissionClosed = true;
    submitAfterFlight = false;
    // Until the freeze names the group, the count leaves out the most units that one group can have.
    submittingUnits = Math.min(pendingIntentCount, AUTHOR_EDIT_MAX_UNITS);
    let submittedCandidate: string | undefined;
    let ended!: () => void;
    const wait = new Promise<void>((resolve) => { ended = resolve; });
    waitEnded = wait;
    endWait = ended;
    let endFlight!: () => void;
    const flight = new Promise<void>((resolve) => { endFlight = resolve; });
    inFlight = flight;
    // A later submission can start in the settlement, so each end changes only its own state.
    const finish = (): void => {
      if (inFlight === flight) {
        inFlight = undefined;
        submittingUnits = undefined;
      }
      endFlight();
    };
    // From the first settlement step to the end of the submission, the submission holds the queue.
    let endSection: (() => void) | undefined;
    const endSubmission = (): void => {
      if (waitEnded === wait) waitEnded = undefined;
      finish();
      endSection?.();
      ended();
    };
    let freeze: Promise<unknown> | undefined;
    let markFrozen!: () => void;
    const frozen = new Promise<void>((resolve) => { markFrozen = resolve; });
    const journalTurn: JournalTurn = (step, kind) => {
      if (freeze === undefined) {
        // The freeze runs in the current queue operation, so no input enters the Journal before the freeze.
        const result = step();
        freeze = result;
        void result.then(markFrozen, markFrozen);
        return result;
      }
      if (endSection !== undefined) return step();
      if (kind === "send") {
        return serial(async () => {
          // A persistence failure stops each submission that is not sent (contract section 3.4).
          if (failed) throw new Error("Author Edit stopped after a Journal failure");
          return step();
        });
      }
      if (kind !== "settlement") return serial(step);
      const section = new Promise<void>((resolve) => { endSection = resolve; });
      const result = queue.then(step);
      queue = result.then(() => section, () => section);
      return result;
    };
    // The same frozen group retries after a Challenge rate limit. The retry is a queued operation.
    const attempt = challengeAdmission.attempt(() => submitGroup({
      workspace, baseUrl, fetchImpl, cryptoImpl, journalTurn,
      onFrozen: (group) => {
        if (inFlight === flight) submittingUnits = group.ordered_coverage.length;
        for (const mark of marks.slice(0, group.ordered_coverage.length)) {
          if (mark !== undefined && history !== undefined) mark.after ??= history.acts.known;
        }
        const target = group.frozen_request_body.proposal_target;
        submittedCandidate = target == null ? undefined : `${target.proposal_id}:${target.operation_id}`;
        // Input after the boundary of the submission starts a new undo group, unless a later run stays open.
        if (pendingIntentCount === group.ordered_coverage.length) undoGroupId = undefined;
      },
      takesBack: (count, blocks) => {
        const [taken, base] = [marks.slice(0, count), workspace.session.base_snapshot.materialized_revision.blocks];
        const saves = history?.saves.at(base, workspace.session.author_undo_frontier_sequence);
        const cancel = taken.find((mark) => mark?.move === "cancel");
        return cancel !== undefined ? saves?.cancels(blocks, cancel.above)
          : taken.some((mark) => mark?.move === "undo") ? saves?.after(blocks) : undefined;
      },
      onSettled: ({ ordered_coverage: coverage, settlement, frozen_request_body: request }) => {
        if (history === undefined || settlement.kind === "unsettled") return;
        const action = settlement.kind === "applied_receipt_settled" ? settlement.author_action_sequence
          : settlement.kind === "zero_authority_receipt_settled" && settlement.effect.kind === "proposal_revised"
            ? settlement.effect.author_action_sequence : undefined;
        const marked = marks.slice(0, coverage.length);
        if (action !== undefined) history.acts.see(BigInt(action));
        // A save that changed nothing has no action. Its place is after each action that the page knows.
        for (const mark of marked) if (mark !== undefined) mark.action = action === undefined ? history.acts.known : BigInt(action);
        if (action === undefined) return;
        if (request.compensated_source_sequence != null
          || marked.some((mark) => mark?.move !== undefined)) history.noWayBack.set(action, "barrier");
        if (marked.filter((mark) => mark?.move !== undefined).at(-1)?.move === "redo") history.redone.add(action);
        if (settlement.kind !== "applied_receipt_settled") return;
        // An ordinary edit is the latest open action. A Compensation is not in the frontier (ADR 0150).
        const frontier = workspace.session.author_undo_frontier_sequence;
        const compensates = frontier == null || BigInt(frontier) < BigInt(action);
        history.saves.settled(action, settlement.installed_base_snapshot.materialized_revision.blocks,
          compensates ? request.compensated_source_sequence ?? undefined : undefined);
      },
    }), () => {
      void enqueue(async () => {
        const retryEnded = endWait;
        waitEnded = undefined;
        try {
          await settle();
        } finally {
          retryEnded?.();
        }
      });
    });
    void attempt.then(markFrozen, markFrozen);
    const complete = (step: () => Promise<void>) => endSection !== undefined ? step() : serial(step);
    void attempt.then((result) => complete(async () => {
      if (result.kind === "cancelled" || stopped || failed || inputStopped) {
        endSubmission();
        return;
      }
      if (result.kind === "waiting") {
        // The wait keeps `waitEnded` until the retry, and the bound counts the frozen group again.
        finish();
        return;
      }
      if (waitEnded === wait) waitEnded = undefined;
      finish();
      try {
        await completeSubmission(result.result, submittedCandidate);
      } finally {
        endSubmission();
      }
    })).catch((error: unknown) => {
      fail(error);
      endSubmission();
    });
    await frozen;
    // A failed freeze fails the queue operation that started the submission.
    await freeze;
  };

  const rebind = (edit: CapturedEdit): CapturedEdit => {
    if (!("kind" in edit) || edit.kind !== "candidate_selection") return edit;
    const key = candidateKey(edit)!;
    let revision = edit.target.revision_id;
    let heads = edit.expectedProposalHeads;
    for (let next = successors.get(`${key}:${revision}`); next !== undefined;
      next = successors.get(`${key}:${revision}`)) {
      const earlier = revision;
      heads = heads.map((head) => head === earlier ? next! : head);
      revision = next;
    }
    return revision === edit.target.revision_id ? edit
      : { ...edit, target: { ...edit.target, revision_id: revision }, expectedProposalHeads: [...heads].sort() };
  };

  /** Journals one captured edit. Returns false when the edit must stay held. */
  const append = async ({ edit: capturedEdit, origin, createdAt, mark }: Captured): Promise<boolean> => {
    if (attention) return false;
    const hardBoundary = HARD_INPUT.includes(origin) || STRUCTURAL_INPUT.includes(origin);
    const completedAt = Date.parse(createdAt);
    // A new Revision of the same Proposal operation continues the run. The Journal binds it.
    const targetOf = (edit: CapturedEdit) => candidateKey(edit) ?? "authoritative";
    const idleBoundary = lastCompletedAt !== undefined && completedAt - lastCompletedAt > AUTHOR_EDIT_BATCH_IDLE_MS;
    if (hardBoundary || idleBoundary || pendingTarget !== undefined && pendingTarget !== targetOf(rebind(capturedEdit))) {
      await submitPending();
    }
    if (attention) return false;
    // A settlement above can give the candidate a new Proposal Revision.
    const edit = rebind(capturedEdit);
    const target = targetOf(edit);
    undoGroupId ??= uuidV7(cryptoImpl);
    let projection: PendingEditProjection;
    try {
      projection = await appendAuthorEdit(workspace, { ...edit, inputOrigin: origin, undoGroupId, createdAt }, cryptoImpl);
    } catch (error) {
      // An edit that cannot continue the pending records waits in memory for the earlier group (ADR 0046).
      if (error instanceof Error && error.message === "Local Edit Journal requires prior group settlement") return false;
      throw error;
    }
    unjournaled -= 1;
    appendedTotal += 1;
    marks.push(mark);
    // Input can stop during the append. The Journal keeps the record, and the editor stays stopped.
    if (failed || stopped || inputStopped) return true;
    pendingIntentCount = projection.author_edit_unsettled_intent_count ?? projection.unsettled_intent_count;
    pendingTarget = target;
    openCandidate = candidateKey(edit);
    lastCompletedAt = completedAt;
    install(projection);
    if (hardBoundary || unsubmitted() >= AUTHOR_EDIT_MAX_UNITS) await submitPending();
    else scheduleIdle();
    return true;
  };

  const releaseHeld = async (): Promise<void> => {
    while (held.length > 0 && !attention && !stopped && !failed) {
      if (!await append(held[0]!)) return;
      held.shift();
    }
  };

  const settle = async (): Promise<void> => {
    await submitPending();
    await releaseHeld();
  };

  const scheduleIdle = (): void => {
    clearIdle();
    idleTimer = setTimeoutImpl(() => {
      idleTimer = undefined;
      submissionClosed = true;
      enqueue(settle);
    }, AUTHOR_EDIT_BATCH_IDLE_MS);
  };

  if (pendingIntentCount > 0) scheduleIdle();
  void candidateTextsFromJournal(workspace).then((texts) => {
    if (stopped) return;
    const candidates = new Map<string, CandidateText>(texts);
    for (const [key, value] of state.candidates) candidates.set(key, value);
    publish({ candidates });
  }).catch(fail);

  const refresh = async (): Promise<PendingEditProjection> => {
    const endsBefore = decisionEnds;
    const capturedBefore = captured;
    const installsBefore = installs;
    let projection: PendingEditProjection;
    try {
      projection = await rebuildPendingProjection(workspace);
    } catch (error) {
      // A closed controller has no reader left for the result.
      if (stopped) return state.projection;
      throw error;
    }
    // A read that started before the end of a decision can still have the open decision.
    if (!stopped && decisionEnds !== endsBefore) return refresh();
    // A read that started before newer input or a newer install is stale (ADR 0046).
    if (!stopped && captured === capturedBefore && installs === installsBefore && unjournaled === 0) install(projection);
    return state.projection;
  };

  /** Resolves when each input captured before the call is settled, needs attention, or has a still-unknown outcome. */
  /** A later save, decision, or command comes after the read. */
  const readJournal = () => { void enqueue(async () => { await refresh().catch(() => {}); }); };
  const flush = async (): Promise<boolean> => {
    if (holdsEnded !== undefined) await holdsEnded;
    return flushNow();
  };
  const flushNow = async (): Promise<boolean> => {
    clearIdle();
    // Records enter the Journal in the order of capture, and groups settle in that order.
    const through = appendedTotal + unjournaled - afterUndo.length;
    const unsettledBefore = () => pendingIntentCount - Math.max(0, appendedTotal - through);
    for (;;) {
      if (pendingIntentCount > 0 || unjournaled > 0) submissionClosed = true;
      const settlementsBefore = state.settlements;
      // During a request, the settle of the flush is a boundary, so the records that follow the group go after it.
      await enqueue(settle);
      // The request, the Challenge wait, and its retry end first.
      while (waitEnded !== undefined && !stopped && !failed) await waitEnded;
      // A settled group can leave a later run. A still-unknown outcome settles no group, so the flush ends.
      if (stopped || failed || attention || inputStopped || appendedTotal >= through && unsettledBefore() <= 0
        || state.settlements === settlementsBefore) {
        // The close of the part ends its save state, so then only the Server answers count.
        const done = appendedTotal >= through && unsettledBefore() <= 0;
        return done && !failed && !inputStopped && (stopped || state.projection.save_state === "saved");
      }
    }
  };

  /** Resolves when the queue is empty and no request is in flight. */
  const whenIdle = async (): Promise<void> => {
    if (holdsEnded !== undefined) await holdsEnded;
    await Promise.resolve();
    let current: Promise<void>;
    do {
      current = queue;
      await current;
      if (inFlight !== undefined) await inFlight;
    } while (current !== queue || inFlight !== undefined);
  };

  /**
   * A letter and its deletion are two open actions, and the page has no step for them. Before an Author Undo, one save
   * with no change of the text takes each such pair back, so that the Undo reaches the action before them. The Server refuses a
   * save that names a Block with an open candidate (ADR 0125), so it names `blockId`. Gives false when it has no Block.
   * A pair from before `act` stays, because ⌘Z takes `act` back first.
   */
  const cancelEqualSaves = async (blockId: string | undefined, act: bigint | undefined): Promise<boolean> => {
    const { blocks } = workspace.session.base_snapshot.materialized_revision;
    if (history?.saves.at(blocks).cancels(blocks, act) === undefined) return true;
    if (blockId === undefined) return false;
    unjournaled += 1;
    captured += 1;
    const edit = { kind: "replace_block_selection" as const, manuscript_block_id: blockId, from: 0, to: 0,
      text: "", resultingBlocks: blocks, resultingBody: flattenChapterBody(blocks) };
    void enqueue(async () => {
      await append({ edit, origin: "deletion", createdAt: new Date(now()).toISOString(), mark: { move: "cancel", above: act } });
    });
    await flushNow();
    return true;
  };

  const hasIncompleteInput = () => composing || held.length > 0;
  const decisions = new Set<symbol>();
  // The Undo has its answer, and the page reads the result.
  let undoShows = false;
  // The presses of ⌘Z that came during the Author Undo. They end with it when it has no result to show.
  let waitingPresses = 0;
  let textRests = true;
  /**
   * What stops an Author Undo of `frontier`: the reason that the action has no way back, which holds in each Chapter, or
   * else the other Chapter that has the action (ADR 0152). A redo of the page has its way back in its own Chapter.
   */
  const undoStop = (frontier: string): { reason?: UndoLatestAuthorActionUnavailableReason; later?: string } => {
    const later = laterChapter(workspace.session);
    const reason = later !== undefined && history?.redone.has(frontier) ? undefined : history?.noWayBack.get(frontier);
    return reason !== undefined ? { reason } : later !== undefined ? { later } : {};
  };

  /**
   * The text of the Chapter after the Author Undo of `act`, when the page can know it: it has the Acceptance and its
   * text, and no reason that stops the Undo. The saves above the Acceptance must be ones that the page takes back.
   */
  const textBack = (act: bigint | undefined): { change: AcceptedChange; blocks: ManuscriptParagraph[] } | undefined => {
    const change = act === undefined ? undefined : history?.accepted.get(String(act));
    if (change === undefined || composing || journal.save_state === "needs_attention") return undefined;
    const latest = workspace.session.author_undo_frontier_sequence;
    if (latest == null || undoStop(latest).reason !== undefined || undoStop(latest).later !== undefined) return undefined;
    const { blocks: base } = workspace.session.base_snapshot.materialized_revision;
    const rests = journal.save_state === "saved" && unjournaled === 0 && pendingIntentCount === 0;
    if (rests ? latest !== String(act) && history!.saves.at(base, latest).cancels(base, act) === undefined
      : capturedCandidate !== undefined) return undefined;
    const blocks = beforeChange(editorParagraphs(state.projection.blocks), change);
    return blocks === undefined ? undefined : { change, blocks };
  };
  // The Undo of an Acceptance gives its Proposal a new Revision, which a candidate has at the end of the reads.
  const textWaits = () => chapterTextWaits || state.undone !== undefined;
  const whenComposed = () => composing ? new Promise<void>((resolve) => { composedWaiters.push(resolve); })
    : Promise.resolve();
  const abandonHidden = () => {
    if (state.undone === undefined) abandonUndo?.();
    else waitingPresses = 0;
  };
  if (opened !== undefined) showBack(opened.act, opened.change, opened.blocks);
  else if (history !== undefined) history.undoAtOpen = 0;

  return {
    capture(edit, origin, blocks, mark) {
      // New input changes the Author Undo Frontier, so an Undo in progress can only conflict. An Undo that already shows
      // goes on, and the input goes to the Server after it.
      abandonHidden();
      if (inputStopped) return;
      captured += 1;
      unjournaled += 1;
      // During a wait or while follower records exist, the bound counts the unsettled Journal records too.
      if ((waitEnded !== undefined || followers) && unsubmitted() + unjournaled > AUTHOR_EDIT_MAX_UNITS) {
        stopInput();
        return;
      }
      if (HARD_INPUT.includes(origin)) submissionClosed = true;
      const key = candidateKey(edit);
      capturedCandidate = key;
      if (key === undefined) chapterTextWaits = true;
      if (key !== undefined && "kind" in edit && edit.kind === "candidate_selection") {
        setCandidate(key, [edit.target.revision_id], edit.resultingBody);
      }
      showLocal(blocks, blocks === undefined ? 1 : 0);
      const item = { edit, origin, createdAt: new Date(now()).toISOString(), mark };
      if (holds) {
        afterUndo.push(item);
        return;
      }
      void enqueue(async () => {
        if (held.length === 0 && await append(item)) return;
        held.push(item);
        await releaseHeld();
      });
    },
    abandonUndo: abandonHidden,
    undoAtOpen: () => holds && abandonUndo === undefined,
    pressesWait: () => waitingPresses > 0,
    pressWaits(move) { waitingPresses = Math.max(0, waitingPresses + move); },
    takeWaitingPress() {
      if (waitingPresses === 0) return false;
      waitingPresses -= 1;
      return true;
    },
    showSaving(blocks) { showLocal(blocks, 0); },
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh,
    flush,
    whenIdle,
    canUndo(act) {
      if (abandonUndo !== undefined || stopped || inputEnded) return false;
      if (act) return true;
      if (journal.save_state !== "saved" || unjournaled > 0 || pendingIntentCount > 0) return false;
      const { author_undo_frontier_sequence: latest, base_snapshot: base } = workspace.session;
      const { blocks } = base.materialized_revision;
      const saves = history?.saves.at(blocks, latest);
      const frontier = saves?.cancels(blocks, undefined) === undefined ? latest : saves.frontier(blocks);
      return frontier != null && undoStop(frontier).reason === undefined;
    },
    undo(onTreeChanged, freeBlockId, show, onShown) {
      if (abandonUndo !== undefined || stopped || inputEnded) return Promise.resolve(undefined);
      let abandoned = false;
      const isCurrent = () => !abandoned && !stopped;
      const undoAdmission = createChallengeAdmissionWait({ setTimeoutImpl, clearTimeoutImpl });
      const work = shownWork?.start();
      undoWork = work;
      // Input abandons the Undo, so its state no longer shows. The close of the editor part ends it first.
      const abandon = () => {
        work?.("gone");
        abandoned = true;
        undoAdmission.cancel();
        if (abandonUndo === abandon) abandonUndo = undefined;
        waitingPresses = 0;
        endUndoing(abandon);
      };
      abandonUndo = abandon;
      undoingOwner = abandon;
      const act = history?.acts.shownBack ?? history?.edits.act();
      const back = state.undone === undefined ? textBack(act) : undefined;
      if (back !== undefined) showBack(act!, back.change, back.blocks);
      const shown = state.undone !== undefined;
      // The sentence of a failure comes after the text that the page shows then.
      let failure: { error: unknown } | undefined;
      const fails = (error: unknown) => {
        if (shown) failure = { error };
        else onFailure(error);
      };
      let unknown = false;
      if (history !== undefined && history.undoAtOpen > 0) {
        waitingPresses = history.undoAtOpen - 1;
        history.undoAtOpen = 0;
      }
      if (!shown) publish({ undoing: true });
      /** True while `act` is the act that ⌘Z takes back next. */
      const next = (frontier: string) => shown ? frontier === String(act) : history?.edits.act() === act;
      let treeRead: Promise<void> | void;
      const ended = (noResult = false) => {
        if (abandonUndo === abandon) {
          abandonUndo = undefined;
          undoShows = false;
          if (noResult) waitingPresses = 0;
        }
        endUndoing(abandon);
        if (shown && state.undone !== undefined) publish({ undone: undefined });
      };
      return (async () => {
        await flushNow();
        const reaches = !isCurrent() || await cancelEqualSaves(freeBlockId, act);
        if (!isCurrent()) return undefined;
        // An undo or a redo of the page stays the latest action, and Author Undo does not take it back.
        const stops = (at: bigint | undefined, reason: UndoLatestAuthorActionUnavailableReason) => {
          if (act !== undefined && at !== undefined) {
            history!.acts.noWayPast(at);
            if (!shown) return "passed";
          }
          fails(new AuthorUndoUnavailableError(reason));
          return undefined;
        };
        if (!reaches) return stops(act, "barrier");
        let waited = false;
        let read = false;
        const frontierIs = history?.acts.readFrontier();
        try {
          const settled = await undoOwnedLatestAuthorAction({ workspace, projection: journal, baseUrl, fetchImpl,
            cryptoImpl, isCurrent, challengeAdmission: undoAdmission,
            onFrontier: (frontier) => {
              read = true;
              frontierIs?.(frontier);
            },
            keeps: (frontier) => {
              const { reason, later } = undoStop(frontier);
              return reason !== undefined || later !== undefined || !next(frontier);
            },
            onSend: () => { textRests = false; },
            // The Server gives the undo of a tree command a commit and no Revision (`undo_latest_author_action.rs`).
            onAnswer: (answer) => {
              const { effect } = answer;
              if (effect.kind === "compensated") frontierIs?.(effect.author_undo_frontier_sequence);
              if (effect.kind === "conflicted") frontierIs?.(effect.current_author_undo_frontier_sequence);
              if (effect.kind !== "compensated" || effect.authoritative_revision === undefined) textRests = true;
              if (isCurrent() && leavesChapter(answer, workspace.session.base_snapshot.chapter_id)) onUndoLeaves?.();
              if (effect.kind === "compensated" && effect.authoritative_commit_id !== undefined
                && effect.authoritative_revision === undefined) treeRead = onTreeChanged?.();
            },
            onChallengeWait: () => {
              if (!waited) showLocal(undefined, 0);
              waited = true;
            } });
          textRests = true;
          if (!isCurrent()) return undefined;
          const frontier = workspace.session.author_undo_frontier_sequence;
          if (settled === undefined) {
            if (!read) return undefined;
            if (shown && (frontier == null || !next(frontier) && laterChapter(workspace.session) === undefined
              && !history!.noWayBack.has(frontier))) {
              fails(new AuthorUndoUnchangedError(false));
              return undefined;
            }
            if (frontier == null) return undefined;
            if (!shown && !next(frontier)) return "passed";
            const { reason, later } = undoStop(frontier);
            if (later !== undefined) {
              fails(new AuthorUndoLaterChapterError(later));
              return undefined;
            }
            return reason === undefined ? undefined : stops(BigInt(frontier), reason);
          }
          if ("unchanged" in settled) {
            // A Challenge wait showed the projection as saving.
            if (waited) await refresh();
            if (isCurrent()) fails(new AuthorUndoUnchangedError(settled.earlierBase));
            return undefined;
          }
          const proposalId = "proposal_id" in settled ? settled.proposal_id ?? undefined : undefined;
          switch (settled.effect.kind) {
            case "reversal_required":
              if (waited) await refresh();
              return { proposalId };
            case "compensated":
              // The reopen at another Chapter reads the Journal itself.
              if (shown) {
                history!.accepted.delete(String(act));
                await land(true);
              }
              else if (!leavesChapter(settled, workspace.session.base_snapshot.chapter_id)) await refresh();
              // Input during the read abandons the Undo, so the editor keeps its Chapter.
              return { proposalId, currentChapterId: !isCurrent() || !("project" in settled) ? undefined
                : settled.project.open.kind === "empty" ? null : settled.project.open.current_chapter_id };
            case "unavailable":
              // A Challenge wait showed the projection as saving. Nothing changed, so show it again.
              if (waited) await refresh();
              if (!isCurrent()) return undefined;
              if (frontier != null) history?.noWayBack.set(frontier, settled.effect.reason);
              return stops(frontier == null ? undefined : BigInt(frontier), settled.effect.reason);
            default:
              fails(new Error("Author Undo did not compensate"));
              return undefined;
          }
        } catch (error) {
          unknown = true;
          if (isCurrent()) fails(error);
          return undefined;
        }
      })().finally(async () => {
        if (shown && holds && !stopped) await land(false, unknown);
        if (failure !== undefined && !stopped) onFailure(failure.error);
      }).then((result) => {
        work?.(result === "passed" ? "gone" : result === undefined ? "not_saved" : "saved");
        if (typeof result === "object") {
          undoShows = abandonUndo === abandon;
          const read = show?.(result);
          // The Undo of a command of the tree changes no text and no candidate.
          void Promise.resolve(treeRead ?? read).finally(() => {
            ended();
            onShown?.();
          });
        } else ended(result === undefined);
        return result;
      }, (error: unknown) => {
        work?.("not_saved");
        ended(true);
        throw error;
      });
    },
    async runAfterQuiesce(condition, command) {
      if (holdsEnded !== undefined) await holdsEnded;
      if (hasIncompleteInput()) return { kind: "refused", reason: "incomplete_semantic_intent" };
      const capturedBefore = captured;
      if (condition === "settled") await flush();
      await whenIdle();
      if (earlierBase) return { kind: "refused", reason: "earlier_base" };
      // Before the read of the Journal, which would show the open decision as 需要处理.
      if (condition === "settled" && decisions.size > 0) return { kind: "refused", reason: "decision_runs" };
      if (hasIncompleteInput()) return { kind: "refused", reason: "incomplete_semantic_intent" };
      let projection: PendingEditProjection;
      try {
        projection = await refresh();
      } catch {
        return { kind: "refused", reason: "journal_unavailable" };
      }
      // Input during the wait or the read is newer than the projection, so the editor is not quiet.
      if (hasIncompleteInput() || captured !== capturedBefore || unjournaled > 0) {
        return { kind: "refused", reason: "incomplete_semantic_intent" };
      }
      if (condition === "settled" && decisions.size > 0) return { kind: "refused", reason: "decision_runs" };
      if (condition === "settled" && hasOpenDecision(projection)) return { kind: "refused", reason: "decision_unconfirmed" };
      if (condition === "settled" && projection.unsettled_intent_count > 0) {
        return { kind: "refused", reason: "unsettled_input" };
      }
      return { kind: "ran", result: await command(projection) };
    },
    startDecision() {
      const decision = Symbol();
      decisions.add(decision);
      return () => { decisions.delete(decision); };
    },
    decisionEnded() {
      decisionEnds += 1;
      if (hasOpenDecision(journal)) readJournal();
    },
    decisionUnconfirmed: readJournal,
    hasIncompleteInput,
    hasUnjournaledInput: () => unjournaled > 0,
    undoInProgress: () => abandonUndo !== undefined && !undoShows,
    textRests: () => textRests,
    chapterTextWaits: textWaits,
    proposalHeads: () => workspace.session.base_snapshot.proposal_head_revision_ids.length,
    canAcceptInput(hardBoundary, candidate) {
      if (stopped || failed || attention || hasOpenDecision(journal)) return false;
      const key = candidate === undefined ? undefined : `${candidate.proposalId}:${candidate.operationId}`;
      // A record of a candidate after unsaved Chapter text stops the catch-up of that text (#2561, ADR 0107).
      if (key !== undefined && textWaits()) return false;
      // Input in the candidate of the open or in-progress group continues it (ADR 0046).
      if (key !== undefined && (key === openCandidate || key === capturedCandidate)) return true;
      return !submissionClosed && (!hardBoundary || pendingIntentCount === 0 && unjournaled === 0);
    },
    endInput() {
      inputEnded = true;
      submissionClosed = true;
      clearIdle();
    },
    whenComposed,
    fail,
    setComposing(value) {
      composing = value;
      if (value) clearIdle();
      else if (pendingIntentCount > 0) scheduleIdle();
      if (value) return;
      // A waiter runs after the end of the composition, so the editor first captures the confirmed text.
      const waiters = composedWaiters;
      composedWaiters = [];
      for (const resolve of waiters) void Promise.resolve().then(resolve);
    },
    close() {
      stopped = true;
      undoWork?.("not_saved");
      abandonUndo?.();
      if (holds) letGo(0);
      endHold();
      clearIdle();
      cancelWait();
      listeners.clear();
    },
  };
}

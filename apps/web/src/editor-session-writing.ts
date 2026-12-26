import { editorParagraphs } from "./chapter-copies.ts";
import { candidateText, type ChapterHistory, type InputMark } from "./chapter-edit-history.ts";
import { HeldPresses, type HeldPress } from "./held-presses.ts";
import { submitOnePendingAuthorEdit } from "./author-edit-submission.ts";
import { createChallengeAdmissionWait, type TimerHandle } from "./challenge-admission-wait.ts";
import { hasStoppedSave } from "./earlier-base-catch-up.ts";
import { collectEligibleJournalPayload } from "./journal-payload-collection.ts";
import { FIRST_RETRY_PAUSE_MS, longerPause } from "./no-answer.ts";
import { AUTHOR_EDIT_MAX_UNITS } from "./author-edit-limit.ts";
import {
  AUTHOR_EDIT_BATCH_IDLE_MS,
  JournalFullError,
  appendAuthorEdit,
  candidateTextsFromJournal,
  readJournalSnapshot,
  rebuildPendingProjection,
} from "./local-edit-journal.ts";
import type { CandidateSelectionEdit, JournalAuthorEdit } from "./local-edit-journal.ts";
import type {
  EditorReadyState,
  EditorWorkspace,
  InputOrigin,
  JournalTurn,
  PendingEditProjection,
  ShownText,
} from "./editor-types.ts";
import { flattenChapterBody, originOfReplacement, paragraphsEqual, type ManuscriptParagraph } from "./manuscript-doc.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";
import { writeRowsOfUnwrittenInput } from "./unwritten-input-rows.ts";
import type { UndoLatestAuthorActionUnavailableReason }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { backsAtPresses, beforeChange, holdsBlock, type BackAtPress, type DecidedChange, type OpenCard } from "./undone-decision.ts";
import { createRetryPauses } from "./retry-pauses.ts";
import { givesNoCard, laterChapter, leavesChapter, undoOwnedLatestAuthorAction } from "./undo-latest-author-action.ts";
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
  /**
   * True while the Server takes back a change that the page cannot show, until the text of the result is there. The
   * editor takes no input then. The Undo of a command of the tree changes no text, so it stops no input.
   */
  readonly textUndone: boolean;
  /**
   * True while too much input waits in memory, so the editor takes no input. The saves go on, and the stop ends by
   * itself when the Journal has all input (ADR 0159).
   */
  readonly inputStopped: boolean;
  /** Counts the writes of input that is not in the Journal into the recovery list, so a view can read the list again. */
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
  /** Counts the texts that an Author Undo gave the editor. The editor shows each one, also while the state is saving. */
  readonly textsGiven: number;
}

/**
 * Why the quiet entry did not run a structural command. `earlier_base`: a save found a later Revision or a removed
 * Chapter, and the editor waits for the catch-up (ADR 0107). `journal_unavailable`: the editor stopped, so its input
 * needs the author or cannot reach the Journal. `decision_runs`: a decision on a candidate waits for its answer.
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
   * already shows goes on. When its command did not go out, its press is the next one in `waiting` again. A `command` of the
   * page abandons only such an Undo, because each step that closes or moves the editor part waits for one that went out.
   * Gives true when the press waits again.
   */
  abandonUndo(by?: "command"): boolean;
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
  /**
   * Waits for the saves that run and for an Author Undo. It does not wait for the `Retry-After` of an Undo that is not
   * sent, except of one that the page already shows (ADR 0153, ADR 0160). It waits for the save of a press that shows.
   */
  whenIdle(): Promise<void>;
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
   * `goes_on` when the press took an act back that shows nothing. The press is then the next one in `waiting` again, with
   * the Author Undo Frontier of the answer, and takes no other act back: a decision of another tab can come between the
   * two requests.
   */
  undo(onTreeChanged?: () => Promise<void> | void, free?: FreePlaces,
    show?: (outcome: { proposalId: string | undefined }) => Promise<void> | void, after?: string | null):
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
  /** True during an IME composition, and while captured input waits outside the Journal. */
  hasIncompleteInput(): boolean;
  /** True while a captured input is not in the Journal. */
  hasUnjournaledInput(): boolean;
  /** True while a captured input is only on the page: not in the Journal, and not in the recovery list. */
  hasInputOnlyOnPage(): boolean;
  /** True from the first try of a save that gets no answer to its answer. An action of the author tries again at once (ADR 0159). */
  waitsForAnswer(): boolean;
  /** The text of each candidate with input that waits in memory, by `proposal:operation`. */
  candidatesInMemory(): ShownText["candidates"];
  /**
   * True while a decision must not start, because it can open the page again and the page is the one place of its input:
   * a composition, or input that waits for the Journal.
   */
  stopsDecision(): boolean;
  /** Asks the same after the flush, before the command goes. A stopped editor first gives its input a place. */
  allowsDecision(): Promise<boolean>;
  /**
   * Gives each input a place before the page goes, also after the close: the Journal, else the recovery list. An append
   * in progress ends first. False when no place took it: the page then still has the only copy.
   */
  placeInput(): Promise<boolean>;
  /** Tries that write again after a stop that needs the author. */
  listAgain(): void;
  /** The wait for the last press that the page already shows: its result, or the save of its step. `undefined` with none. */
  undoAnswer(): Promise<void> | undefined;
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

/** The places of a save with no change: a Block of the Chapter with no open candidate, and each candidate that takes input. */
export interface FreePlaces {
  readonly blockId: string | undefined;
  readonly candidates: readonly (Pick<CandidateSelectionEdit, "target" | "expectedProposalHeads"> & { readonly text: string })[];
}

/** An undo or a redo of the page, or the record with no change that takes a letter and its deletion back (ADR 0150). */
type Captured = { edit: CapturedEdit; origin: InputOrigin; createdAt: string; mark?: InputMark | undefined };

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

const HARD_INPUT: readonly InputOrigin[] = ["composition_confirmation", "paste", "cut", "drop"];
const STRUCTURAL_INPUT: readonly InputOrigin[] = ["split_block", "join_blocks", "move_block", "retype_block",
  "set_first_line"];

/** True when the Journal has an Acceptance or a Rejection with no result: only it makes the two counts different. */
const hasOpenDecision = ({ author_edit_unsettled_intent_count: edits, unsettled_intent_count: all }: PendingEditProjection) =>
  (edits ?? all) !== all;

const targetKey = ({ proposal_id: proposal, operation_id: operation }: { proposal_id: string; operation_id: string }) =>
  `${proposal}:${operation}`;
const inCandidate = (edit: CapturedEdit | undefined): CandidateSelectionEdit | undefined =>
  edit !== undefined && "kind" in edit && edit.kind === "candidate_selection" ? edit : undefined;
function candidateKey(edit: CapturedEdit): string | undefined {
  const candidate = inCandidate(edit);
  return candidate === undefined ? undefined : targetKey(candidate.target);
}

/** The Revisions of the latest Journal group for one Proposal operation, when that group revised the Proposal. */
async function candidateRevision(workspace: EditorWorkspace, key: string): Promise<{ from: string; to: string } | undefined> {
  const groups = (await readJournalSnapshot(workspace)).groups.filter((group) => {
    const target = group.frozen_request_body.proposal_target;
    return target != null && targetKey(target) === key;
  });
  const group = groups.sort((left, right) =>
    left.covered_sequence_range.first - right.covered_sequence_range.first).at(-1);
  return group?.settlement.kind === "zero_authority_receipt_settled" && group.settlement.effect.kind === "proposal_revised"
    ? { from: group.frozen_request_body.proposal_target!.revision_id, to: group.settlement.effect.proposal_revision_id }
    : undefined;
}

/** Tells if the page opens again for the last save (`hasStoppedSave`). */
const opensAgain = async (workspace: EditorWorkspace): Promise<boolean> =>
  hasStoppedSave(await readJournalSnapshot(workspace), workspace.session.base_snapshot.chapter_id);

export function createEditorSessionWritingController({
  workspace,
  baseUrl,
  fetchImpl = globalThis.fetch,
  cryptoImpl = globalThis.crypto,
  submitGroup = submitOnePendingAuthorEdit,
  onFailure,
  onEarlierBase,
  onUndoLeaves,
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
   * Runs when the Server did not take a save: another tab wrote a later Revision or removed the Chapter (ADR 0107), or the
   * Server gave another conflict or a refusal (ADR 0158). Later captured input stays visible and enters the Journal, and the caller opens
   * the Project again with the text that the editor shows. Without it, the save requires attention.
   */
  onEarlierBase?: () => void;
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
  const waiting = history?.edits.waiting ?? new HeldPresses();
  // The latest projection that the Journal gave.
  let journal = workspace.openedProjection;
  let pendingIntentCount = journal.author_edit_unsettled_intent_count ?? journal.unsettled_intent_count;
  let pendingTarget = pendingIntentCount > 0 ? "recovered" : undefined;
  let submissionClosed = pendingIntentCount > 0;
  // For each unsettled record of the Journal, the input of this controller that made it.
  let recorded: (Pick<Captured, "edit" | "mark"> | undefined)[] = Array.from({ length: pendingIntentCount });
  // Captured input that is not in the Journal yet, in its order. The turn of the first `due` ones came, and they wait.
  const unwritten: Captured[] = [];
  let due = 0;
  // The append of the first one answered that it must wait, until all of them are in the Journal.
  let waits = false;
  // The text of the Chapter with its last input, which the page does not show when the input comes after a stop.
  let typedBlocks: readonly ManuscriptParagraph[] | undefined;
  // The records that this controller put into the Journal.
  let appendedTotal = 0;
  let captured = 0;
  let installs = 0;
  let decisionEnds = 0;
  // The run of the records that wait, which one save can have. `moves` is true when it has a step of ⌘Z.
  let run: { readonly id: string; moves: boolean } | undefined;
  let lastCompletedAt: number | undefined;
  let idleTimer: TimerHandle | undefined;
  const challengeAdmission = createChallengeAdmissionWait({ setTimeoutImpl, clearTimeoutImpl });
  let stopped = false;
  let failed = false;
  // A save stopped the editor. The captured input still enters the Journal (#2567).
  let attention = false;
  // The page opens again for a save (`onEarlierBase`). Later input enters the Journal, and no save sends it.
  let earlierBase = false;
  // The tab ended input for a catch-up: no input, no new submission, and no Author Undo.
  let inputEnded = false;
  let composedWaiters: (() => void)[] = [];
  let composing = false;
  let abandonUndo: (() => boolean) | undefined;
  // A request in flight and a Challenge wait do not hold the queue, so input of the wait enters the Journal at once.
  let waitEnded: Promise<void> | undefined;
  let endWait: (() => void) | undefined;
  // Ends when the request in flight and its settlement in the controller end.
  let inFlight: Promise<void> | undefined;
  // The size trigger leaves out these units of the submitted group until its result installs.
  let submittingUnits: number | undefined;
  // A boundary came during the request, so the records after the group go to the Server right after it.
  let submitAfterFlight = false;
  // The pause after the next try, while the save of the oldest group has no result (ADR 0159).
  let nextRetryPause: number | undefined;
  // The latest record is an input that ends a run of typing, for example a paste.
  let lastHard = false;
  // The Journal is full, so the input in memory waits for the end of a save.
  let full = false;
  let queue: Promise<void> = Promise.resolve();
  let candidateCaptured = false;
  let chapterTextWaits = journal.chapter_text_unsettled === true;
  // The count of captured inputs at the last write into the recovery list.
  let listed = 0;
  const editorPartId = uuidV7(cryptoImpl);
  // Each Revision of a Proposal that a save of this controller changed, with the Revision after it.
  const successors = new Map<string, string>();
  const listeners = new Set<() => void>();
  // The text of the page with no press that only shows. Each part of the controller reads this one, and `view` is for the page.
  let state: Omit<EditorWritingSnapshot, "undone"> = { projection: journal, local: false, candidates: new Map(), settlements: 0,
    undoing: false, textUndone: false, inputStopped: false, listWrites: 0, acts: 0, textsGiven: 0 };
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
  // The records up to the last step that showed. A command also waits for the save of them.
  let stepsThrough: number | undefined;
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
      openCards(), workspace.session.base_snapshot.proposal_head_revision_ids.length);
  };
  /** Makes the view again: `state` with the decision that the Server takes back now, and then with each press that shows. */
  const look = (): void => {
    // Only the open editor part that shows presses owns their count. The page has one list for its editor parts.
    if (heldWays !== undefined && !stopped) {
      const { shown } = waiting;
      backs = shownBacks(shown);
      waiting.show(backs.length);
      // A press that showed waits behind no command. When its change is not there any more, it ends with the ones after it.
      const keeps = Math.max(backs.length, goesOn === undefined ? 0 : 1);
      if (shown > keeps) waiting.endHidden(undefined, keeps);
    }
    const count = (undone?.answered === false ? 1 : 0) + backs.length;
    if (count > shownCount) state = { ...state, acts: state.acts + 1 };
    shownCount = count;
    const shows = count > 0;
    if (stepsThrough !== undefined && (failed || attention || earlierBase || inputEnded || settledThrough(stepsThrough))) stepsThrough = undefined;
    // A closed controller holds no command.
    if (stopped || !shows && goesOn === undefined && stepsThrough === undefined) endAnswer();
    else if (undoAnswer === undefined) {
      let end = () => {};
      undoAnswer = { wait: new Promise((resolve) => { end = resolve; }), end };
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
  // Each Author Undo from its start to its end. Its wait after a rate limit is no part of it: the Undo is not sent then.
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
  let closeUndoPauses = () => {};
  const endAnswer = (): void => {
    undoAnswer?.end();
    undoAnswer = undefined;
  };
  /** The press of the Undo that runs is the next one again, and it shows the change before when the page knows it. */
  const putBack = (after: string | null | undefined): void => {
    const { runs } = waiting;
    if (runs === undefined) return;
    const press = { ...runs, after };
    // At an end of the input the next editor part does it.
    const here = heldWays !== undefined && !isOver();
    if (waiting.putBack(press, here ? waiting.shown + 1 : 0) && here) goesOn = press;
  };
  const isOver = () => stopped || failed || attention || inputEnded;
  const goingOnEnds = (press: HeldPress | undefined): void => {
    if (goesOn === undefined || goesOn !== press) return;
    goesOn = undefined;
    publish({});
  };
  /**
   * The Author Undo that the page shows has its answer. The page shows the text of the Journal: when it is the text that
   * shows, nothing in the editor changes. When the Undo did not apply, the decision stays, and so does each change of a
   * press after it: such a press ends. With `after`, the press took back an act that shows nothing, and it goes on.
   */
  const land = async (end: "applied" | "stays" | "reversal" | { readonly after: string | null }): Promise<void> => {
    const projection = await rebuildPendingProjection(workspace).catch((error: unknown) => {
      if (end === "applied") throw error;
      return journal;
    });
    if (stopped) return;
    undone = end === "applied" ? { ...undone!, answered: true } : undefined;
    if (history !== undefined) history.acts.shownBack = undefined;
    if (typeof end === "object") putBack(end.after);
    else if (end === "stays") waiting.end("told");
    // Nothing else tells that a later press did nothing.
    else if (end === "reversal" && waiting.shown > 0) waiting.end();
    install(projection);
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
      stepsThrough = appendedTotal + unwritten.length + 1;
      const { edit, step, blocks } = back;
      const mark: InputMark = { move: "undo" };
      history!.edits.moved("undo", { ...step, mark });
      if (undone !== undefined) undone = { ...undone, text: true };
      takeInput(edit, edit.kind === "contiguous_replacement" ? "cut" : edit.kind !== "replace_block_selection" ? edit.kind
        : originOfReplacement(edit), blocks, mark);
      press.work?.("gone");
      // A save with no answer holds no command: the command then has the answer of each unsaved letter.
      void flush().then((saved) => {
        if (!saved) stepsThrough = undefined;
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

  const install = (projection: PendingEditProjection, settled = false): void => {
    journal = projection;
    if (unwritten.length === 0) chapterTextWaits = projection.chapter_text_unsettled === true;
    installs += 1;
    const local = unwritten.length > 0;
    const needsAttention = !earlierBase && (attention || failed || state.inputStopped || projection.save_state === "needs_attention");
    // Newer captured input stays visible over an older Journal projection. A record after the stop does not hide it.
    publish({
      projection: { ...projection, ...(local ? { body: state.projection.body, blocks: state.projection.blocks } : {}),
        ...(needsAttention ? { save_state: "needs_attention" }
          : local || earlierBase ? { save_state: "saving" } : {}) },
      local,
      ...(settled ? { settlements: state.settlements + 1 } : {}),
    });
  };

  /** Shows input that is not in the Journal yet. `blocks` is the manuscript that the editor shows. */
  const showLocal = (blocks: readonly ManuscriptParagraph[] | undefined, newIntents: number): void => {
    const stops = state.projection.save_state === "needs_attention";
    if (stops && !state.inputStopped) return;
    publish({ local: true, projection: { ...state.projection, save_state: stops ? "needs_attention" : "saving",
      unsettled_intent_count: state.projection.unsettled_intent_count + newIntents,
      ...(blocks === undefined ? {} : shownText(blocks)) } });
  };

  /** A save of the candidate `saved` made the Revision `to`. Each candidate of the Proposal keeps its text at it. */
  const revised = (saved: string, { from, to }: { from: string; to: string }): void => {
    successors.set(from, to);
    publish({ candidates: new Map([...state.candidates].map(([key, shown]) => [key,
      key === saved || shown.revisions.includes(from)
        ? { ...shown, revisions: [...new Set([...shown.revisions, to])] } : shown])) });
  };

  const setCandidate = (key: string, revisions: readonly string[], text: string): void => {
    const current = state.candidates.get(key);
    const merged = [...new Set([...(current?.revisions ?? []), ...revisions])];
    publish({ candidates: new Map(state.candidates).set(key, { revisions: merged, text }) });
  };

  const fail = (error: unknown): void => {
    // A closed controller has no owner left for the failure.
    endInputStop();
    const first = !failed;
    failed = true;
    submissionClosed = true;
    hideShown("end");
    if (first && !stopped) onFailure(error);
    listAfterQueue();
  };

  const cancelWait = (): void => {
    challengeAdmission.cancel();
    waitEnded = undefined;
    endWait?.();
  };

  const stopInput = (): void => {
    if (state.inputStopped || failed || stopped || attention) return;
    publish({ inputStopped: true, projection: { ...state.projection, save_state: "needs_attention" } });
  };

  /** No save goes again, so the input does not go on by itself. The end comes before the report of the failure, whose sentence stays. */
  const endInputStop = (): void => {
    if (state.inputStopped) publish({ inputStopped: false });
  };

  /** The text of each candidate that input changed, and that input is not in the Journal. */
  const candidatesInMemory = (): ShownText["candidates"] => {
    const texts = new Map<string, { before: string; text: string }>();
    for (const { edit } of unwritten) {
      const candidate = inCandidate(edit);
      if (candidate === undefined) continue;
      const key = targetKey(candidate.target);
      texts.set(key, { before: texts.get(key)?.before ?? candidate.priorText, text: candidate.resultingBody });
    }
    return new Map([...texts].flatMap(([key, { before, text }]) => text === before ? [] : [[key, text]]));
  };

  const hasInputOnlyOnPage = () => unwritten.length > 0 && listed !== captured;
  /** When no save goes again, the Journal can have no room for more input, so the input goes into the recovery list (ADR 0159). */
  const writeInputToList = async (): Promise<boolean> => {
    if (!hasInputOnlyOnPage()) return true;
    const through = captured;
    const inChapter = unwritten.some(({ edit }) => candidateKey(edit) === undefined);
    try {
      await writeRowsOfUnwrittenInput(workspace, editorPartId, { candidates: candidatesInMemory(),
        blocks: inChapter ? typedBlocks ?? state.projection.blocks : undefined });
    } catch {
      return false;
    }
    listed = through;
    publish({ listWrites: state.listWrites + 1 });
    return true;
  };
  /** The page opens again and gives the input its place, so this editor part writes no row before that (ADR 0158). */
  const opensAgainWithInput = () => earlierBase || inputEnded;
  const placeInput = async (): Promise<boolean> => {
    for (let end: typeof queue | undefined; end !== queue;) await (end = queue);
    return writeInputToList();
  };
  const listAfterQueue = (): void => {
    queue = queue.then(async () => { if (!opensAgainWithInput()) await writeInputToList(); });
  };

  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    queue = queue.then(async () => {
      if (stopped || failed) return;
      await operation();
    }).catch(fail);
    return queue;
  };

  /** Runs one Journal step of a submission in the order of the appends. */
  const serial = <Result>(step: () => Promise<Result>): Promise<Result> => {
    const result = queue.then(step);
    queue = result.then(() => {}, () => {});
    return result;
  };

  /** The unsettled records outside the group of the current submission. */
  const allSaved = () => journal.save_state === "saved" && unwritten.length === 0 && pendingIntentCount === 0;
  const unsubmitted = (): number => pendingIntentCount - (submittingUnits ?? 0);

  const clearIdle = (): void => {
    if (idleTimer !== undefined) clearTimeoutImpl(idleTimer);
    idleTimer = undefined;
  };

  /** A save stops the editor: no later submission. The queue still writes the captured input to the Journal. */
  const enterAttention = (error: unknown = new Error("Author Edit requires attention")): void => {
    if (attention) return;
    attention = true;
    submissionClosed = true;
    clearIdle();
    endInputStop();
    hideShown("end");
    // A fenced writer already reported its failure.
    if (!failed && !stopped) onFailure(error);
  };

  /** Gives the controller the result of a submission before the next append runs. */
  const completeSubmission = async (projection: PendingEditProjection, submittedCandidate: string | undefined):
    Promise<void> => {
    const count = projection.author_edit_unsettled_intent_count ?? projection.unsettled_intent_count;
    // The frozen group settled, also when records that follow it keep the save state `saving`.
    const groupSettled = count < pendingIntentCount;
    pendingIntentCount = count;
    recorded = recorded.slice(Math.max(recorded.length - count, 0));
    if (pendingIntentCount === 0) pendingTarget = undefined;
    if (projection.save_state === "saved" && pendingIntentCount === 0) submissionClosed = false;
    // Records that follow the settled group keep their undo group, so later input can continue their run.
    if (pendingIntentCount === 0) run = undefined;
    if (submittedCandidate !== undefined) {
      // Input during the request or an unknown outcome enters the Journal and follows the group.
      const revision = await candidateRevision(workspace, submittedCandidate);
      if (revision !== undefined) revised(submittedCandidate, revision);
    }
    const refused = projection.save_state === "needs_attention";
    if (refused && onEarlierBase !== undefined && await opensAgain(workspace)) {
      earlierBase = true;
      attention = true;
      submissionClosed = true;
      hideShown("wait");
      onEarlierBase();
      // The open can fail, so the Journal has the input that comes until its start.
      await releaseDue();
      return;
    }
    if (refused) {
      install(projection);
      enterAttention();
      await releaseDue();
      return;
    }
    if (projection.save_state === "saved") await collectEligibleJournalPayload(workspace);
    // The Server applied the save on the text of the page.
    if (groupSettled && !undoOut()) textRests = true;
    // A view reads the Proposal facts again after each settled group.
    install(projection, projection.save_state === "saved" || groupSettled && projection.save_state === "saving");
    // A group with no result stays saving. The next try has the same key, and each pause is longer than the one before.
    const unanswered = projection.save_state === "saving" && !groupSettled && pendingIntentCount > 0;
    if (unanswered) {
      const pause = nextRetryPause ?? FIRST_RETRY_PAUSE_MS;
      nextRetryPause = longerPause(pause);
      clearIdle();
      scheduleIdle(pause);
    } else {
      nextRetryPause = undefined;
      full = false;
      if (projection.save_state === "saving" && pendingIntentCount > 0 && !composing) {
        if (submitAfterFlight) await submitPending();
        else scheduleIdle();
      }
    }
    await releaseDue();
  };

  /** Starts one submission and returns after its freeze, so input during the request enters the Journal at once. */
  const submitPending = async (): Promise<void> => {
    clearIdle();
    if (stopped) return;
    if (waitEnded !== undefined || inFlight !== undefined) {
      // The records after the group go to the Server right after the request.
      if (inFlight !== undefined) submitAfterFlight = true;
      return;
    }
    if (pendingIntentCount === 0 || composing && nextRetryPause === undefined || attention || inputEnded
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
        for (const item of recorded.slice(0, group.ordered_coverage.length)) {
          if (item?.mark !== undefined && history !== undefined) item.mark.after ??= history.acts.known;
        }
        const target = group.frozen_request_body.proposal_target;
        submittedCandidate = target == null ? undefined : targetKey(target);
        // Input after the boundary of the submission starts a new undo group, unless a later run stays open.
        if (pendingIntentCount === group.ordered_coverage.length) run = undefined;
      },
      takesBack: (count, blocks) => {
        if (history === undefined) return undefined;
        const taken = recorded.slice(0, count);
        const [first, last] = [inCandidate(taken[0]?.edit), inCandidate(taken.at(-1)?.edit)];
        const key = first === undefined ? undefined : targetKey(first.target);
        const next = blocks ?? (key === undefined ? undefined : candidateText(key, last!.resultingBody));
        // A record from before this controller has no text here.
        if (next === undefined) return undefined;
        const saves = key !== undefined ? history.savesIn(key).at(candidateText(key, first!.priorText))
          : history.saves.at(workspace.session.base_snapshot.materialized_revision.blocks,
            workspace.session.author_undo_frontier_sequence);
        const cancel = taken.find((item) => item?.mark?.move === "cancel")?.mark;
        return cancel !== undefined ? saves.cancels(next, cancel.above)
          : taken.some((item) => item?.mark?.move === "undo") ? saves.after(next) : undefined;
      },
      onSettled: ({ ordered_coverage: coverage, settlement, frozen_request_body: request }) => {
        if (history === undefined || settlement.kind === "unsettled") return;
        const action = settlement.kind === "applied_receipt_settled" ? settlement.author_action_sequence
          : settlement.kind === "zero_authority_receipt_settled" && settlement.effect.kind === "proposal_revised"
            ? settlement.effect.author_action_sequence : undefined;
        const settled = recorded.slice(0, coverage.length);
        const marked = settled.map((item) => item?.mark);
        if (action !== undefined) history.acts.see(BigInt(action));
        // A save that changed nothing has no action. Its place is after each action that the page knows.
        for (const mark of marked) if (mark !== undefined) mark.action = action === undefined ? history.acts.known : BigInt(action);
        if (action === undefined) return;
        if (request.compensated_source_sequence != null
          || marked.some((mark) => mark?.move !== undefined)) history.noWayBack.set(action, "barrier");
        if (marked.filter((mark) => mark?.move !== undefined).at(-1)?.move === "redo") history.redone.add(action);
        const takenBack = request.compensated_source_sequence ?? undefined;
        if (settlement.kind !== "applied_receipt_settled" || settlement.installed_base_snapshot === undefined) {
          // The answer does not tell if the save took back what it names. When it did not, an action between stops the
          // Author Undo of each action before it, and a list of the saves does not help.
          const last = inCandidate(settled.at(-1)?.edit);
          if (last === undefined) return;
          const key = targetKey(last.target);
          history.savesIn(key).settled(action, candidateText(key, last.resultingBody), takenBack);
          return;
        }
        // An ordinary edit is the latest open action. A Compensation is not in the frontier (ADR 0150).
        const frontier = workspace.session.author_undo_frontier_sequence;
        const compensates = frontier == null || BigInt(frontier) < BigInt(action);
        history.saves.settled(action, settlement.installed_base_snapshot.materialized_revision.blocks,
          compensates ? takenBack : undefined);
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
      if (result.kind === "cancelled" || stopped || failed) {
        endSubmission();
        return;
      }
      if (result.kind === "waiting") {
        // The wait keeps `waitEnded` until the retry. A 429 is an answer, so the pause starts again.
        nextRetryPause = undefined;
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
      // The group is in the Journal, so the input after it can follow it.
      enterAttention(error);
      endSubmission();
      void enqueue(releaseDue);
    });
    await frozen;
    // A failed freeze fails the queue operation that started the submission.
    await freeze;
  };

  const rebind = (edit: CapturedEdit): CapturedEdit => {
    const candidate = inCandidate(edit);
    if (candidate === undefined) return edit;
    const latest = (head: string): string => {
      let revision = head;
      for (let next = successors.get(head); next !== undefined; next = successors.get(revision)) revision = next;
      return revision;
    };
    return { ...candidate, target: { ...candidate.target, revision_id: latest(candidate.target.revision_id) },
      expectedProposalHeads: candidate.expectedProposalHeads.map(latest).sort() };
  };

  /** Journals the first captured edit that waits. Returns false when it must wait longer. */
  const append = async (): Promise<boolean> => {
    const { edit: capturedEdit, origin, createdAt, mark } = unwritten[0]!;
    const hardBoundary = HARD_INPUT.includes(origin) || STRUCTURAL_INPUT.includes(origin);
    const completedAt = Date.parse(createdAt);
    // A new Revision of the same Proposal operation continues the run. The Journal binds it.
    const targetOf = (edit: CapturedEdit) => candidateKey(edit) ?? "authoritative";
    const idleBoundary = lastCompletedAt !== undefined && completedAt - lastCompletedAt > AUTHOR_EDIT_BATCH_IDLE_MS;
    const move = mark?.move !== undefined;
    const newTarget = pendingTarget !== undefined && pendingTarget !== targetOf(rebind(capturedEdit));
    if (hardBoundary || idleBoundary || newTarget) await submitAtBoundary();
    // The records that this did not send stay in one run. A step of ⌘Z and other input with a boundary between them have
    // two runs, so the save of the step can name what it takes back.
    if (newTarget || (hardBoundary || lastHard || idleBoundary) && (move || run?.moves)) run = undefined;
    // A settlement above can give the candidate a new Proposal Revision.
    const edit = rebind(capturedEdit);
    const target = targetOf(edit);
    const current = run ??= { id: uuidV7(cryptoImpl), moves: false };
    const input = { ...edit, inputOrigin: origin, undoGroupId: current.id, createdAt };
    const mustWait = () => attention || pendingIntentCount > 0;
    let projection: PendingEditProjection;
    try {
      projection = await appendAuthorEdit(workspace, input, cryptoImpl).catch(async (error: unknown) => {
        if (!(error instanceof JournalFullError) || mustWait()) throw error;
        // A load can settle the last save, and then nothing took its records away.
        await collectEligibleJournalPayload(workspace);
        return appendAuthorEdit(workspace, input, cryptoImpl);
      });
    } catch (error) {
      if (error instanceof JournalFullError && mustWait()) {
        full = true;
        if (journal.save_state === "needs_attention") enterAttention();
        return false;
      }
      // An edit that cannot continue the pending records waits in memory for the earlier group (ADR 0046).
      if (error instanceof Error && error.message === "Local Edit Journal requires prior group settlement") return false;
      throw error;
    }
    unwritten.shift();
    due -= 1;
    appendedTotal += 1;
    recorded.push({ edit, mark });
    if (failed || stopped) return true;
    current.moves ||= move;
    if (state.inputStopped && unwritten.length === 0) state = { ...state, inputStopped: false };
    pendingIntentCount = projection.author_edit_unsettled_intent_count ?? projection.unsettled_intent_count;
    pendingTarget = target;
    lastCompletedAt = completedAt;
    lastHard = hardBoundary;
    install(projection);
    // After a load at a save that needs a reconfirmation, the first input stops the editor again.
    if (projection.save_state === "needs_attention") enterAttention();
    if (attention) return true;
    if (hardBoundary || unsubmitted() >= AUTHOR_EDIT_MAX_UNITS) await submitAtBoundary();
    else scheduleIdle();
    return true;
  };

  const waitsForTry = () => nextRetryPause !== undefined && idleTimer !== undefined;

  /** Sends the records at a boundary of the input. While a save waits for its next try, they wait with it. */
  const submitAtBoundary = async (): Promise<void> => {
    if (!waitsForTry()) await submitPending();
  };

  const releaseDue = async (): Promise<void> => {
    while (due > 0 && !full && !stopped && !failed) {
      if (!await append()) {
        waits = true;
        break;
      }
    }
    if (due === 0) waits = false;
    // Later input in the queue waits for its turn.
    if (attention && !opensAgainWithInput() && due === unwritten.length) await writeInputToList();
  };

  /** Each captured input waits for its turn in the queue, and then for the inputs before it. */
  const take = (item: Captured, blocks?: readonly ManuscriptParagraph[]): void => {
    if (candidateKey(item.edit) === undefined) typedBlocks = blocks;
    captured += 1;
    unwritten.push(item);
    void enqueue(async () => {
      due += 1;
      await releaseDue();
    });
    if (failed) listAfterQueue();
  };

  const settle = async (): Promise<void> => {
    await submitPending();
    await releaseDue();
  };

  const scheduleIdle = (pause = AUTHOR_EDIT_BATCH_IDLE_MS): void => {
    // Input does not move the next try of a save.
    if (nextRetryPause !== undefined && (idleTimer !== undefined || inFlight !== undefined)) return;
    clearIdle();
    idleTimer = setTimeoutImpl(() => {
      idleTimer = undefined;
      submissionClosed = true;
      enqueue(settle);
    }, pause);
  };
  const tryAtOnce = (): void => {
    if (nextRetryPause === undefined || stopped) return;
    nextRetryPause = FIRST_RETRY_PAUSE_MS;
    clearIdle();
    void enqueue(settle);
  };
  globalThis.addEventListener("online", tryAtOnce);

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
    if (!stopped && captured === capturedBefore && installs === installsBefore && unwritten.length === 0) install(projection);
    return state.projection;
  };

  /** Resolves when each input captured before the call is settled, needs attention, or has a still-unknown outcome. */
  /** A later save, decision, or command comes after the read. */
  const readJournal = () => { void enqueue(async () => { await refresh().catch(() => {}); }); };
  /** True when each of the first `through` records of this controller settled. */
  const settledThrough = (through: number) => appendedTotal >= through
    && pendingIntentCount <= Math.max(0, appendedTotal - through);
  /** Settles the records from before the call. Gives true when each of them settled. */
  const settleRecords = async (): Promise<boolean> => {
    clearIdle();
    // Records enter the Journal in the order of capture, and groups settle in that order.
    const through = appendedTotal + unwritten.length;
    for (;;) {
      if (pendingIntentCount > 0 || unwritten.length > 0) submissionClosed = true;
      const settlementsBefore = state.settlements;
      // During a request, the settle of the flush is a boundary, so the records that follow the group go after it.
      await enqueue(settle);
      // The request, the Challenge wait, and its retry end first.
      while (waitEnded !== undefined && !stopped && !failed) await waitEnded;
      // A settled group can leave a later run. A still-unknown outcome settles no group, so the flush ends.
      if (stopped || failed || attention || settledThrough(through)
        || state.settlements === settlementsBefore) {
        // The close of the part ends its save state, so then only the Server answers count.
        return settledThrough(through) && !failed;
      }
    }
  };

  const flush = async (): Promise<boolean> =>
    await settleRecords() && (stopped || state.projection.save_state === "saved");

  /** Resolves when the queue is empty and no request is in flight. An Author Undo itself never waits for this. */
  const whenIdle = async (): Promise<void> => {
    while (undoAnswer !== undefined) await undoAnswer.wait;
    await Promise.resolve();
    let current: Promise<void>;
    do {
      for (const run of undoRuns) await run.wait;
      current = queue;
      await current;
      await inFlight;
    } while (current !== queue || inFlight !== undefined || undoRuns.size > 0);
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
    const { blocks } = workspace.session.base_snapshot.materialized_revision;
    const empty = { from: 0, to: 0, text: "" };
    const pairs: { action: string | undefined; edit: CapturedEdit | undefined }[] = [{
      action: history.saves.at(blocks).cancels(blocks, act),
      edit: free?.blockId === undefined ? undefined : { kind: "replace_block_selection", manuscript_block_id: free.blockId,
        ...empty, resultingBlocks: blocks, resultingBody: flattenChapterBody(blocks) },
    }, ...(free?.candidates ?? []).map(({ text, ...candidate }) => {
      const shown = candidateText(targetKey(candidate.target), text);
      return { action: history.savesIn(targetKey(candidate.target)).at(shown).cancels(shown, act),
        edit: { kind: "candidate_selection" as const, ...candidate, ...empty, priorText: text, resultingBody: text } };
    })];
    const order = pairs.flatMap(({ action, edit }) => action === undefined ? [] : [{ action: BigInt(action), edit }])
      .sort((left, right) => left.action > right.action ? -1 : 1);
    for (const { edit } of order) {
      if (edit === undefined) return false;
      take({ edit, origin: "deletion", createdAt: new Date(now()).toISOString(), mark: { move: "cancel", above: act } });
      if (!await flush()) return true;
    }
    return true;
  };

  const hasIncompleteInput = () => composing || waits;
  const stopsDecision = () => composing && state.projection.save_state !== "needs_attention"
    || hasInputOnlyOnPage() && waits;
  const allowsDecision = async () => !stopsDecision()
    && (!(failed || attention) || opensAgainWithInput() || await placeInput());
  /**
   * The refusal for input that is not in the Journal. A caller waits for the end of that input and comes back, so an
   * editor that stopped or closed gives another reason (#2591).
   */
  const incomplete = (): { kind: "refused"; reason: QuietRefusal } => ({ kind: "refused",
    reason: failed || stopped || attention && !earlierBase ? "journal_unavailable" : "incomplete_semantic_intent" });
  const decisions = new Set<symbol>();
  // The Undo has its answer, and the page reads the result.
  let undoShows = false;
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
   * The text of the Chapter after the Author Undo of `act`, when the page can know it: it has the decision and its text,
   * and no reason that stops the Undo. The saves above the decision must be ones that the page takes back. A Rejection
   * starts no read of the Session, so the frontier from before it, or none, tells nothing about it.
   */
  const textBack = (act: bigint | undefined): { change: DecidedChange; blocks: ManuscriptParagraph[] } | undefined => {
    const change = act === undefined ? undefined : history?.decisions.get(String(act));
    if (change === undefined || composing || journal.save_state === "needs_attention") return undefined;
    const read = workspace.session.author_undo_frontier_sequence;
    const latest = read != null && BigInt(read) > act! ? read : String(act);
    if (history!.noWayBack.has(latest) || latest === read && undoStop(latest).later !== undefined) return undefined;
    const { blocks: base } = workspace.session.base_snapshot.materialized_revision;
    const rests = journal.save_state === "saved" && unwritten.length === 0 && pendingIntentCount === 0;
    if (rests ? latest !== String(act) && history!.saves.at(base, latest).cancels(base, act) === undefined
      : candidateCaptured) return undefined;
    const blocks = beforeChange(editorParagraphs(state.projection.blocks), change);
    return blocks === undefined ? undefined : { change, blocks };
  };
  // The Undo of a decision gives its Proposal a new Revision, which a candidate has at the end of the reads.
  const textWaits = () => chapterTextWaits || view.undone !== undefined;
  const abandonRun = (): boolean => {
    const { runs } = waiting;
    // The next editor part has the Frontier from its open.
    return abandonUndo?.() === true && runs !== undefined && waiting.putBack({ ...runs, after: undefined });
  };
  const abandonHidden = (by?: "command") => view.undone === undefined && !(by === "command" && undoOut()) && abandonRun();
  /** The undo of `action` keeps the text of the page, so the author can type during it. */
  const textStays = (action: bigint | undefined) => history?.acts.staysIn(action, history.edits.chapterId) === true;
  const takeInput: EditorSessionWritingController["capture"] = (edit, origin, blocks, mark) => {
    take({ edit, origin, createdAt: new Date(now()).toISOString(), mark }, blocks);
    if (HARD_INPUT.includes(origin)) submissionClosed = true;
    const key = candidateKey(edit);
    candidateCaptured = key !== undefined;
    if (key === undefined) chapterTextWaits = true;
    if (key !== undefined && "kind" in edit && edit.kind === "candidate_selection") {
      setCandidate(key, [edit.target.revision_id], edit.resultingBody);
    }
    showLocal(blocks, blocks === undefined ? 1 : 0);
    if (unwritten.length > AUTHOR_EDIT_MAX_UNITS) stopInput();
  };
  // A ⇧⌘Z takes a press that shows away, and the end of a press lets the next one start.
  const stopHeld = waiting.subscribe(() => {
    if (heldWays !== undefined && waiting.shown !== backs.length) publish({});
    doShown();
  });
  return {
    capture(edit, origin, blocks, mark) {
      // New input changes the Author Undo Frontier, so an Undo in progress can only conflict. An Undo that already shows
      // goes on, and the input goes to the Server after it.
      abandonHidden();
      state = { ...state, acts: state.acts + 1 };
      takeInput(edit, origin, blocks, mark);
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
      showLocal(blocks, 0);
    },
    snapshot: () => view,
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
      if (!allSaved()) return false;
      const { author_undo_frontier_sequence: latest, base_snapshot: base } = workspace.session;
      const { blocks } = base.materialized_revision;
      const saves = history?.saves.at(blocks, latest);
      const frontier = saves?.cancels(blocks, undefined) === undefined ? latest : saves.frontier(blocks);
      return frontier != null && undoStop(frontier).reason === undefined;
    },
    undo(onTreeChanged, free, show, after) {
      if (abandonUndo !== undefined || stopped || inputEnded) return Promise.resolve(undefined);
      // The author did nothing yet, for example in a new Project, so the press does nothing (#2603).
      if (allSaved() && workspace.session.author_undo_frontier_sequence == null && history?.edits.act() === undefined) {
        goingOnEnds(waiting.runs);
        return Promise.resolve(undefined);
      }
      let abandoned = false;
      let sent = false;
      let applied = false;
      const isCurrent = () => !abandoned && !stopped;
      const pauses = createRetryPauses({ setTimeoutImpl, clearTimeoutImpl });
      closeUndoPauses = pauses.close;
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
        // An Undo with a lost request goes on.
        if (!sent || applied) pauses.end();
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
      // The press took nothing back that the page can show, and it goes on with this Author Undo Frontier.
      let next: { readonly after: string | null } | undefined;
      // The sentence of a failure comes after the text that the page shows then.
      let failure: { error: unknown } | undefined;
      const fails = (error: unknown) => {
        if (shown) failure = { error };
        else onFailure(error);
      };
      if (!shown) publish({ undoing: true, textUndone: !textStays(act) });
      /** The act is a letter with no card, and the Server takes another action back first, for example of another tab. */
      const letterStays = (frontier: string | null | undefined) =>
        history?.acts.isLetter(act!) === true && frontier !== String(act);
      /** True while `act` is the act that ⌘Z takes back next. */
      const isNext = (frontier: string) => shown ? frontier === String(act) : history?.edits.act() === act;
      let treeRead: Promise<void> | void;
      const ended = (noResult?: "told" | "untold"): void => {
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
      return (async () => {
        await flush();
        const capturedBefore = captured;
        const reaches = !isCurrent() || await cancelEqualSaves(free, act);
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
        /** Input after the send ends the wait for this Undo and not the Undo, so the author learns that it changed nothing. */
        const failsLate = (error: Error) => {
          if (sent && stopped) waiting.tell?.();
          else if (sent) fails(error);
        };
        const frontierIs = history?.acts.readFrontier();
        try {
          const settled = await undoOwnedLatestAuthorAction({ workspace, projection: journal, baseUrl, fetchImpl,
            cryptoImpl, isCurrent, pauses, isGone: () => stopped,
            // A save of this press moved the frontier.
            after: captured === capturedBefore ? after : undefined,
            onFrontier: (frontier) => {
              read = true;
              frontierIs?.(frontier);
              // Another tab can have a later act than the one that the page knows.
              if (!shown && frontier != null && undoingOwner === abandon) publish({ textUndone: !textStays(BigInt(frontier)) });
            },
            keeps: (frontier) => {
              const { reason, later } = undoStop(frontier);
              return reason !== undefined || later !== undefined || !isNext(frontier) || letterStays(frontier);
            },
            onSend: () => {
              sent = true;
              const before = run;
              run = startUndoRun(true);
              before.end();
              textRests = false;
            },
            // The Server gives the undo of a tree command a commit and no Revision (`undo_latest_author_action.rs`).
            onAnswer: (answer) => {
              const { effect } = answer;
              applied = effect.kind === "compensated" || effect.kind === "reversal_required";
              if (effect.kind === "compensated") frontierIs?.(effect.author_undo_frontier_sequence);
              if (effect.kind === "conflicted") frontierIs?.(effect.current_author_undo_frontier_sequence);
              if (effect.kind !== "compensated" || effect.authoritative_revision === undefined) textRests = true;
              if (isCurrent() && leavesChapter(answer, workspace.session.base_snapshot.chapter_id)) onUndoLeaves?.();
              if (effect.kind === "compensated" && effect.authoritative_commit_id !== undefined
                && effect.authoritative_revision === undefined) treeRead = onTreeChanged?.();
            },
            onRateLimit: () => {
              sent = false;
              run.end();
              textRests = true;
              if (!waited) showLocal(undefined, 0);
              waited = true;
            } }).finally(async () => {
            // The wait after a rate limit showed the page as saving, and an Undo with no effect has no save that shows the
            // state again. The text of an open composition is not captured, so its end shows the state.
            if (waited && !stopped && !composing) await refresh();
          });
          // After new input, an Undo of the text did not read the base, so the save of that input tells when the text rests.
          if (isCurrent() || !applied) textRests = true;
          if (!isCurrent()) {
            if (settled !== undefined && "unchanged" in settled) failsLate(new AuthorUndoUnchangedError(false));
            else if (settled?.effect.kind === "unavailable") failsLate(new AuthorUndoUnavailableError(settled.effect.reason));
            else if (sent && !applied && !stopped) fails(new Error("Author Undo did not compensate"));
            return undefined;
          }
          const frontier = workspace.session.author_undo_frontier_sequence;
          if (settled === undefined) {
            if (!read) return undefined;
            if (letterStays(frontier)) {
              history!.acts.dropLetters();
              return "passed";
            }
            if (shown && (frontier == null || !isNext(frontier) && laterChapter(workspace.session) === undefined
              && !history!.noWayBack.has(frontier))) {
              fails(new AuthorUndoUnchangedError(false));
              return undefined;
            }
            if (frontier == null) return undefined;
            if (!shown && !isNext(frontier)) return "passed";
            const { reason, later } = undoStop(frontier);
            if (later !== undefined) {
              fails(new AuthorUndoLaterChapterError(later));
              return undefined;
            }
            return reason === undefined ? undefined : stops(BigInt(frontier), reason);
          }
          if ("unchanged" in settled) {
            fails(new AuthorUndoUnchangedError(settled.earlierBase));
            return undefined;
          }
          const proposalId = "proposal_id" in settled ? settled.proposal_id ?? undefined : undefined;
          switch (settled.effect.kind) {
            case "reversal_required":
              if (shown) await land("reversal");
              return { proposalId };
            case "compensated":
              history?.decisions.delete(shown ? String(act) : settled.effect.source_sequence);
              if (givesNoCard(settled)) {
                next = { after: settled.effect.author_undo_frontier_sequence ?? null };
                if (!shown) await refresh();
                return isCurrent() ? "goes_on" : undefined;
              }
              // The reopen at another Chapter reads the Journal itself.
              if (shown) await land("applied");
              else if (!leavesChapter(settled, workspace.session.base_snapshot.chapter_id)) await refresh();
              // Input during the read abandons the Undo, so the editor keeps its Chapter.
              return { proposalId, currentChapterId: !isCurrent() || !("project" in settled)
                || !leavesChapter(settled, workspace.session.base_snapshot.chapter_id) ? undefined
                : settled.project.open.kind === "empty" ? null : settled.project.open.current_chapter_id };
            case "unavailable":
              if (frontier != null) history?.noWayBack.set(frontier, settled.effect.reason);
              return stops(frontier == null ? undefined : BigInt(frontier), settled.effect.reason);
            default:
              fails(new Error("Author Undo did not compensate"));
              return undefined;
          }
        } catch (error) {
          // With new input, only an Undo that went out and gave no result still has something to tell.
          if (isCurrent() || sent && !applied && !stopped) fails(error);
          return undefined;
        }
      })().finally(async () => {
        pauses.close();
        if (shown && undone?.answered === false && !stopped) await land(next ?? "stays");
        else if (next !== undefined && isCurrent()) putBack(next.after);
        if (failure !== undefined && !stopped) onFailure(failure.error);
        run.end();
        // With no owner, nothing else tells the views that the Undo ended.
        if (abandoned && sent && !stopped) publish({});
      }).then((outcome) => {
        // Only the editor has the ways that such a press goes on with.
        const result = outcome === "passed" && alone ? undefined : outcome;
        if (result !== outcome) onFailure(new AuthorUndoUnchangedError(false));
        if (result === "passed") putBack(undefined);
        if (undoingOwner === abandon) publish({ textUndone: false });
        const passed = result === "passed" || result === "goes_on";
        if (!passed) work?.(result === undefined ? "not_saved" : "saved");
        else if (press?.work === undefined) work?.("gone");
        if (typeof result === "object") {
          undoShows = abandonUndo === abandon;
          const read = show?.(result);
          // The Undo of a command of the tree changes no text and no candidate.
          void Promise.resolve(treeRead ?? read).finally(() => { ended(); });
        } else ended(result === undefined ? "told" : undefined);
        return result;
      }, (error: unknown) => {
        work?.("not_saved");
        ended("untold");
        throw error;
      });
    },
    async runAfterQuiesce(condition, command) {
      // The flush of a settled step also writes the input that waits in memory for an earlier group.
      if (composing || condition === "journaled" && waits) return incomplete();
      // A press that shows can still give a save, and that is no new input.
      while (undoAnswer !== undefined) await undoAnswer.wait;
      const capturedBefore = captured;
      if (condition === "settled") await flush();
      let projection: PendingEditProjection;
      do {
        await whenIdle();
        if (earlierBase) return { kind: "refused", reason: "earlier_base" };
        // Before the read of the Journal, which would show the open decision as 需要处理.
        if (condition === "settled" && decisions.size > 0) return { kind: "refused", reason: "decision_runs" };
        if (hasIncompleteInput()) return incomplete();
        try {
          projection = await refresh();
        } catch {
          return { kind: "refused", reason: "journal_unavailable" };
        }
        // An Author Undo can go out again during the read, at the end of its `Retry-After`.
      } while (undoRuns.size > 0);
      if (earlierBase) return { kind: "refused", reason: "earlier_base" };
      // Input during the wait or the read is newer than the projection, so the editor is not quiet.
      if (hasIncompleteInput() || captured !== capturedBefore || unwritten.length > 0) return incomplete();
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
    hasUnjournaledInput: () => unwritten.length > 0,
    hasInputOnlyOnPage,
    waitsForAnswer: () => nextRetryPause !== undefined,
    candidatesInMemory,
    stopsDecision,
    allowsDecision,
    placeInput,
    listAgain() { if (failed || attention) listAfterQueue(); },
    undoAnswer: () => undoAnswer?.wait,
    undoInProgress: () => undoOut() || abandonUndo !== undefined && !undoShows,
    textRests: () => textRests,
    chapterTextWaits: textWaits,
    proposalHeads: () => workspace.session.base_snapshot.proposal_head_revision_ids.length,
    // Input in a candidate continues its open group, or it follows the group of another candidate (#2597). A record of
    // a candidate after unsaved Chapter text stops the catch-up of that text (#2561, ADR 0107). While a save of the
    // Proposal has no result, a card at a Revision that the Journal does not know shows none of the unsaved letters.
    canAcceptInput: ({ proposalId, revisionId }) => !(stopped || failed || attention || inputEnded || state.inputStopped
      || journal.save_state === "needs_attention" || hasOpenDecision(journal) || textWaits()
      || journal.unsettled_proposals?.[proposalId]?.has(revisionId) === false),
    endInput() {
      inputEnded = true;
      submissionClosed = true;
      clearIdle();
      // The page opens again, and the next editor part does these presses.
      hideShown("wait");
    },
    whenComposed: () => composing ? new Promise<void>((resolve) => { composedWaiters.push(resolve); })
      : Promise.resolve(),
    fail,
    setComposing(value) {
      composing = value;
      // A composition does not stop the tries of a save: their group is frozen, so it has none of the composed text.
      if (value && nextRetryPause === undefined) clearIdle();
      else if (!value && pendingIntentCount > 0) scheduleIdle();
      if (value) return;
      // The editor captures the confirmed text in this task. A composition with no text has no save that shows the state.
      queueMicrotask(() => {
        if (state.local && unwritten.length === 0 && !composing && !stopped && !failed) void refresh().catch(() => {});
      });
      // A waiter runs after the end of the composition, so the editor first captures the confirmed text.
      const waiters = composedWaiters;
      composedWaiters = [];
      for (const resolve of waiters) void Promise.resolve().then(resolve);
    },
    close() {
      stopped = true;
      undoWork?.("not_saved");
      // The next editor part does a press whose command did not go out.
      abandonRun();
      stopHeld();
      if (backs.length > 0) waiting.show(0);
      closeUndoPauses();
      if (history !== undefined) history.acts.shownBack = undefined;
      endAnswer();
      clearIdle();
      cancelWait();
      globalThis.removeEventListener("online", tryAtOnce);
      listeners.clear();
    },
  };
}

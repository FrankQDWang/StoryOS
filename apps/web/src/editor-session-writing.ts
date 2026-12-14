import { submitOnePendingAuthorEdit } from "./author-edit-submission.ts";
import { createChallengeAdmissionWait, type TimerHandle } from "./challenge-admission-wait.ts";
import { collectEligibleJournalPayload } from "./journal-payload-collection.ts";
import {
  AUTHOR_EDIT_BATCH_IDLE_MS,
  AUTHOR_EDIT_MAX_UNITS,
  appendAuthorEdit,
  candidateTextsFromJournal,
  readJournalSnapshot,
  rebuildPendingProjection,
} from "./local-edit-journal.ts";
import type { JournalAuthorEdit } from "./local-edit-journal.ts";
import type {
  EditorReadyState,
  EditorWorkspace,
  InputOrigin,
  JournalTurn,
  PendingEditProjection,
} from "./editor-types.ts";
import { flattenChapterBody, type ManuscriptParagraph } from "./manuscript-doc.ts";
import type { UndoLatestAuthorActionUnavailableReason }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { undoOwnedLatestAuthorAction } from "./undo-latest-author-action.ts";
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
}

/** Why the quiet entry did not run a structural command. */
/** `earlier_base`: a save found a later Revision, and the editor waits for the catch-up (ADR 0107). */
export type QuietRefusal = "incomplete_semantic_intent" | "unsettled_input" | "journal_unavailable" | "earlier_base";

/** The only owner of the Pending Edit Projection of one current-writer Editor Session (ADR 0046). */
export interface EditorSessionWritingController {
  /** Accepts one captured edit. `blocks` is the manuscript that the editor shows after the edit. */
  capture(edit: CapturedEdit, origin: InputOrigin, blocks?: readonly ManuscriptParagraph[]): void;
  /** Abandons an Author Undo in progress. The editor calls it at new input and when it closes. */
  abandonUndo(): void;
  /** Shows input that is not captured yet, for example an IME composition, as `saving`. */
  showSaving(blocks?: readonly ManuscriptParagraph[]): void;
  snapshot(): EditorWritingSnapshot;
  subscribe(listener: () => void): () => void;
  /** Reads the Journal and installs the result if no input was captured and nothing was installed during the read. */
  refresh(): Promise<PendingEditProjection>;
  flush(): Promise<void>;
  whenIdle(): Promise<void>;
  /**
   * Starts one Author Undo. Does nothing while an Undo is in progress.
   * Resolves with the Proposal that the Undo changed, or `undefined` when it has no result to show.
   * A compensation also gives the Current Chapter after the Undo, because an Undo can change it (ADR 0026).
   */
  undo(): Promise<{ proposalId: string | undefined; currentChapterId?: string | undefined } | undefined>;
  /**
   * Runs a structural command after the editor is quiet. `journaled` needs every captured input in the Journal.
   * `settled` also submits and needs no unsettled input.
   */
  runAfterQuiesce<Result>(condition: "journaled" | "settled", command: (projection: PendingEditProjection) => Promise<Result>)
    : Promise<{ kind: "ran"; result: Result } | { kind: "refused"; reason: QuietRefusal }>;
  /** True during an IME composition, and while captured input waits outside the Journal. */
  hasIncompleteInput(): boolean;
  /** True while the Journal append of a captured input did not end. */
  hasUnjournaledInput(): boolean;
  /** True from the start of an Author Undo to its end. A closed editor abandons it. */
  undoInProgress(): boolean;
  canAcceptInput(hardBoundary: boolean, candidate?: { proposalId: string; operationId: string }): boolean;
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

/** `seq` counts the captured input of the controller, from 1. */
type Captured = { edit: CapturedEdit; origin: InputOrigin; createdAt: string; seq: number };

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

const HARD_INPUT: readonly InputOrigin[] = ["composition_confirmation", "paste", "cut", "drop"];
const STRUCTURAL_INPUT: readonly InputOrigin[] = ["split_block", "join_blocks", "move_block", "retype_block"];

function candidateKey(edit: CapturedEdit): string | undefined {
  return "kind" in edit && edit.kind === "candidate_selection"
    ? `${edit.target.proposal_id}:${edit.target.operation_id}` : undefined;
}

/** The settlement of the latest Journal group for one Proposal operation. */
async function candidateOutcome(workspace: EditorWorkspace, key: string)
  : Promise<{ kind: "revised"; from: string; to: string } | { kind: "unknown" } | { kind: "other" }> {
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
    : { kind: "other" };
}

/** True when a group of the partition settled with `stale_authoritative_head`: the base is earlier than the Server. */
async function hasEarlierBase(workspace: EditorWorkspace): Promise<boolean> {
  return (await readJournalSnapshot(workspace)).groups.some(({ settlement }) =>
    settlement.kind === "zero_authority_receipt_settled" && settlement.effect.kind === "conflicted"
    && settlement.effect.reason === "stale_authoritative_head");
}

export function createEditorSessionWritingController({
  workspace,
  baseUrl,
  fetchImpl = globalThis.fetch,
  cryptoImpl = globalThis.crypto,
  submitGroup = submitOnePendingAuthorEdit,
  onFailure,
  onEarlierBase,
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
  now?: () => number;
  setTimeoutImpl?: (callback: () => void, timeout: number) => TimerHandle;
  clearTimeoutImpl?: (timer: TimerHandle) => void;
}): EditorSessionWritingController {
  // The latest projection that the Journal gave.
  let journal = workspace.openedProjection;
  let pendingIntentCount = journal.author_edit_unsettled_intent_count ?? journal.unsettled_intent_count;
  let pendingTarget = pendingIntentCount > 0 ? "recovered" : undefined;
  let submissionClosed = pendingIntentCount > 0;
  // Captured input that is not in the Journal yet.
  let unjournaled = 0;
  let captured = 0;
  let installs = 0;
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
  // While a request is in flight, counts the unsettled records other than the frozen group. The bound uses it.
  let inFlightCount: (() => number) | undefined;
  let appends = 0;
  // The first captured input that entered the Journal during the current request.
  let flightFirstSeq: number | undefined;
  // A settled request left records that entered the Journal during the request, from this captured input on.
  let followersFrom: number | undefined;
  // A boundary came during the request, so the records after the group go to the Server after the request.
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
  const held: Captured[] = [];
  const successors = new Map<string, string>();
  const listeners = new Set<() => void>();
  let state: EditorWritingSnapshot = { projection: journal, local: false, candidates: new Map(), settlements: 0 };

  const publish = (next: Partial<EditorWritingSnapshot>): void => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  const install = (projection: PendingEditProjection, settled = false): void => {
    journal = projection;
    followers = projection.has_follower_records === true;
    installs += 1;
    const local = unjournaled > 0;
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
      ...(blocks === undefined ? {} : { body: flattenChapterBody(blocks),
        blocks: blocks.map((block) => ({ manuscript_block_id: block.manuscript_block_id,
          block_kind: block.block_kind === "heading" ? "heading" as const : "paragraph" as const, text: block.text })) }) } });
  };

  const setCandidate = (key: string, revisions: readonly string[], text: string): void => {
    const current = state.candidates.get(key);
    const merged = [...new Set([...(current?.revisions ?? []), ...revisions])];
    publish({ candidates: new Map(state.candidates).set(key, { revisions: merged, text }) });
  };

  const fail = (error: unknown): void => {
    if (!failed) onFailure(error);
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

  const clearIdle = (): void => {
    if (idleTimer !== undefined) clearTimeoutImpl(idleTimer);
    idleTimer = undefined;
  };

  const enterAttention = (): void => {
    if (attention) return;
    attention = true;
    submissionClosed = true;
    // A fenced writer already reported its failure.
    if (!failed) onFailure(new Error("Author Edit requires attention"));
  };

  /**
   * Gives the controller the result of a submission. Runs in the queue after the request. `groupSettled` is true when
   * the frozen group settled, also when records that follow it keep the save state `saving`.
   */
  const completeSubmission = async (projection: PendingEditProjection, submittedCandidate: string | undefined,
    groupSettled: boolean): Promise<void> => {
    pendingIntentCount = projection.author_edit_unsettled_intent_count ?? projection.unsettled_intent_count;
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

  /**
   * Starts one submission and returns after its freeze. The request does not hold the queue, so input during the
   * request enters the Journal as records that follow the frozen group. Each later Journal step of the submission
   * runs in the queue.
   */
  const submitPending = async (): Promise<void> => {
    clearIdle();
    if (inputStopped || stopped) return;
    if (waitEnded !== undefined || inFlight !== undefined) {
      // A boundary during the wait starts a new later group. After the request, the controller submits it at once.
      undoGroupId = undefined;
      if (inFlight !== undefined) submitAfterFlight = true;
      return;
    }
    if (pendingIntentCount === 0 || composing || attention || inputEnded
      || journal.save_state === "needs_attention") return;
    submissionClosed = true;
    const submittedCandidate = openCandidate;
    const appendsBefore = appends;
    let ended!: () => void;
    const wait = new Promise<void>((resolve) => { ended = resolve; });
    waitEnded = wait;
    endWait = ended;
    // Records that follow a new frozen group start a new undo group. Records that already follow a group keep theirs.
    if (!followers) undoGroupId = undefined;
    submitAfterFlight = false;
    flightFirstSeq = undefined;
    let endFlight!: () => void;
    const flight = new Promise<void>((resolve) => { endFlight = resolve; });
    inFlight = flight;
    // Ends the request. A later submission can start in the settlement, so each end changes only its own state.
    const finish = (): void => {
      if (inFlight === flight) {
        inFlight = undefined;
        inFlightCount = undefined;
      }
      endFlight();
    };
    const endSubmission = (): void => {
      if (waitEnded === wait) waitEnded = undefined;
      finish();
      ended();
    };
    // The unsettled count of the Journal while the frozen group is unsettled.
    let unsettledWithGroup: (() => number) | undefined;
    // The freeze runs in the current queue operation, so no input enters the Journal before the freeze.
    let freeze: Promise<unknown> | undefined;
    let markFrozen!: () => void;
    const frozen = new Promise<void>((resolve) => { markFrozen = resolve; });
    const journalTurn: JournalTurn = (step) => {
      if (freeze !== undefined) return serial(step);
      const result = step();
      freeze = result;
      void result.then(markFrozen, markFrozen);
      return result;
    };
    // The same frozen group retries after a Challenge rate limit. The retry is a queued operation.
    const attempt = challengeAdmission.attempt(() => submitGroup({
      workspace, baseUrl, fetchImpl, cryptoImpl, journalTurn,
      onFrozen: (group) => {
        // The settlement of the group can enter the Journal before the controller reads the result.
        const others = pendingIntentCount - group.ordered_coverage.length;
        inFlightCount = () => others + appends - appendsBefore;
        unsettledWithGroup = () => others + group.ordered_coverage.length + appends - appendsBefore;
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
    void attempt.then((result) => serial(async () => {
      if (result.kind === "cancelled" || stopped || failed || inputStopped) {
        endSubmission();
        return;
      }
      if (result.kind === "waiting") {
        // The wait keeps `waitEnded` until the retry.
        finish();
        return;
      }
      if (waitEnded === wait) waitEnded = undefined;
      finish();
      try {
        // Records that entered the Journal during the request change the projection.
        const projection = appends === appendsBefore || result.result.save_state === "needs_attention"
          ? result.result : await rebuildPendingProjection(workspace);
        await completeSubmission(projection, submittedCandidate, unsettledWithGroup !== undefined
          && (projection.author_edit_unsettled_intent_count ?? projection.unsettled_intent_count) < unsettledWithGroup());
        followersFrom = appends !== appendsBefore && pendingIntentCount > 0 && !attention
          && inFlight === undefined && waitEnded === undefined ? flightFirstSeq : undefined;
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
      : { ...edit, target: { ...edit.target, revision_id: revision }, expectedProposalHeads: heads };
  };

  /** Journals one captured edit. Returns false when the edit must stay held. */
  const append = async ({ edit: capturedEdit, origin, createdAt, seq }: Captured): Promise<boolean> => {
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
    appends += 1;
    if (inFlight !== undefined) flightFirstSeq ??= seq;
    // Input can stop during the append. The Journal keeps the record, and the editor stays stopped.
    if (failed || stopped || inputStopped) return true;
    pendingIntentCount = projection.author_edit_unsettled_intent_count ?? projection.unsettled_intent_count;
    pendingTarget = target;
    openCandidate = candidateKey(edit);
    lastCompletedAt = completedAt;
    install(projection);
    if (hardBoundary || pendingIntentCount >= AUTHOR_EDIT_MAX_UNITS) await submitPending();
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
    // A read that started before newer input or a newer install is stale (ADR 0046).
    if (!stopped && captured === capturedBefore && installs === installsBefore && unjournaled === 0) install(projection);
    return state.projection;
  };

  const flush = async (): Promise<void> => {
    clearIdle();
    if (pendingIntentCount > 0 || unjournaled > 0) submissionClosed = true;
    // The flush submits the input that the controller captured before the flush.
    const through = captured;
    await enqueue(settle);
    for (;;) {
      // A flush resolves after the request, the Challenge wait, and its retry end.
      while (waitEnded !== undefined && !stopped && !failed) await waitEnded;
      // Input of the flush that entered the Journal during the request follows the group. The flush submits it too.
      if (followersFrom === undefined || followersFrom > through || stopped || failed) return;
      followersFrom = undefined;
      await enqueue(settle);
    }
  };

  /** Resolves when the queue is empty and no request is in flight. */
  const whenIdle = async (): Promise<void> => {
    await Promise.resolve();
    let current: Promise<void>;
    do {
      current = queue;
      await current;
      if (inFlight !== undefined) await inFlight;
    } while (current !== queue || inFlight !== undefined);
  };

  const hasIncompleteInput = () => composing || held.length > 0;

  return {
    capture(edit, origin, blocks) {
      // New input changes the Author Undo Frontier, so an Undo in progress can only conflict.
      abandonUndo?.();
      if (inputStopped) return;
      captured += 1;
      unjournaled += 1;
      // During a wait or while follower records exist, the bound counts the unsettled Journal records too.
      // It does not count a group whose request is in flight.
      if ((waitEnded !== undefined || followers)
        && (inFlightCount?.() ?? pendingIntentCount) + unjournaled > AUTHOR_EDIT_MAX_UNITS) {
        stopInput();
        return;
      }
      if (HARD_INPUT.includes(origin)) submissionClosed = true;
      const key = candidateKey(edit);
      capturedCandidate = key;
      if (key !== undefined && "kind" in edit && edit.kind === "candidate_selection") {
        setCandidate(key, [edit.target.revision_id], edit.resultingBody);
      }
      showLocal(blocks, blocks === undefined ? 1 : 0);
      const item = { edit, origin, createdAt: new Date(now()).toISOString(), seq: captured };
      void enqueue(async () => {
        if (held.length === 0 && await append(item)) return;
        held.push(item);
        await releaseHeld();
      });
    },
    abandonUndo() { abandonUndo?.(); },
    showSaving(blocks) { showLocal(blocks, 0); },
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh,
    flush,
    whenIdle,
    undo() {
      if (abandonUndo !== undefined || stopped || inputEnded) return Promise.resolve(undefined);
      let abandoned = false;
      const isCurrent = () => !abandoned && !stopped;
      const undoAdmission = createChallengeAdmissionWait({ setTimeoutImpl, clearTimeoutImpl });
      const abandon = () => {
        abandoned = true;
        undoAdmission.cancel();
        if (abandonUndo === abandon) abandonUndo = undefined;
      };
      abandonUndo = abandon;
      return (async () => {
        await flush();
        if (!isCurrent()) return undefined;
        let waited = false;
        try {
          const settled = await undoOwnedLatestAuthorAction({ workspace, projection: journal, baseUrl, fetchImpl,
            cryptoImpl, isCurrent, challengeAdmission: undoAdmission,
            onChallengeWait: () => {
              if (!waited) showLocal(undefined, 0);
              waited = true;
            } });
          if (!isCurrent() || settled === undefined) return undefined;
          const proposalId = "proposal_id" in settled ? settled.proposal_id ?? undefined : undefined;
          switch (settled.effect.kind) {
            case "reversal_required":
              if (waited) await refresh();
              return { proposalId };
            case "compensated":
              await refresh();
              // Input during the read abandons the Undo, so the editor keeps its Chapter.
              return { proposalId, currentChapterId: isCurrent() && "project" in settled
                && settled.project.open.kind === "current_chapter" ? settled.project.open.current_chapter_id : undefined };
            case "unavailable":
              // A Challenge wait showed the projection as saving. Nothing changed, so show it again.
              if (waited) await refresh();
              if (isCurrent()) onFailure(new AuthorUndoUnavailableError(settled.effect.reason));
              return undefined;
            default:
              onFailure(new Error("Author Undo did not compensate"));
              return undefined;
          }
        } catch (error) {
          if (isCurrent()) onFailure(error);
          return undefined;
        }
      })().finally(() => { if (abandonUndo === abandon) abandonUndo = undefined; });
    },
    async runAfterQuiesce(condition, command) {
      if (hasIncompleteInput()) return { kind: "refused", reason: "incomplete_semantic_intent" };
      const capturedBefore = captured;
      if (condition === "settled") await flush();
      await whenIdle();
      if (earlierBase) return { kind: "refused", reason: "earlier_base" };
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
      if (condition === "settled" && projection.unsettled_intent_count > 0) {
        return { kind: "refused", reason: "unsettled_input" };
      }
      return { kind: "ran", result: await command(projection) };
    },
    hasIncompleteInput,
    hasUnjournaledInput: () => unjournaled > 0,
    undoInProgress: () => abandonUndo !== undefined,
    canAcceptInput(hardBoundary, candidate) {
      if (stopped || failed || attention
        || (journal.author_edit_unsettled_intent_count ?? journal.unsettled_intent_count)
          !== journal.unsettled_intent_count) return false;
      // Input in the candidate of the open or in-progress group continues it (ADR 0046).
      const key = candidate === undefined ? undefined : `${candidate.proposalId}:${candidate.operationId}`;
      if (key !== undefined && (key === openCandidate || key === capturedCandidate)) return true;
      return !submissionClosed && (!hardBoundary || pendingIntentCount === 0 && unjournaled === 0);
    },
    endInput() {
      inputEnded = true;
      submissionClosed = true;
      clearIdle();
    },
    whenComposed: () => composing ? new Promise<void>((resolve) => { composedWaiters.push(resolve); })
      : Promise.resolve(),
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
      abandonUndo?.();
      clearIdle();
      cancelWait();
      listeners.clear();
    },
  };
}

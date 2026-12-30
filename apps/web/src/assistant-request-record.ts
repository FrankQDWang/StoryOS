import {
  createAgentRun, getAgentRun, getProposal, RELEASE_1_OPERATIONS, watchAgentRun,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AgentRunResultInspect, CreateAgentRunRequest, GetAgentRunResponse, ProjectAssistanceModel,
  ProjectConversationRun, ProjectScope, ProseChangeLocationInspect, SelectionReference, SkillPackageReference,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import {
  CONVERSATION_TOO_LONG_SENTENCE, DESTINATION_REFUSED_SENTENCE, NO_RESULT_SENTENCE, PREVIOUS_REQUEST_UNRESOLVED_SENTENCE,
  RESEARCH_SYNTHESIS_SENTENCE, RESEARCH_TOOL_UNAVAILABLE_SENTENCE, proposalSentence, refusesAgain, runResults,
  settledRun, keptRun, nextAnswer, readTextGrew, type ShownAnswer, stoppedWithoutResult, failedCallLines, type ShownRun,
} from "./assistant-run-outcome.ts";
import { branchView } from "./assistant-path.ts";
import { canonicalValue } from "./canonical-value.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";
import { untilAnswered } from "./command-tries.ts";
import { limitedFetch, stoppedFetch } from "./decision-request-limit.ts";
import { NoAnswerError } from "./no-answer.ts";
import { chosenEffort } from "./reasoning-effort-choice.ts";
import {
  readConversationRows, readNewestRun, type BranchPoint, type ConversationRows, type OpenedConversation,
} from "./project-conversation-read.ts";
import { proposalLocatorOf, type ProposalLocator } from "./proposal-read-cache.ts";
import {
  REGENERATE_FAILED_SENTENCE, VERSION_READ_FAILED_SENTENCE, messageRefusal, shownVersions, versionExchange,
  versionRefusal, withRun, type Refusal,
} from "./assistant-versions.ts";
import { commandRefusalCode, nothingApplied } from "./refused-command.ts";
import { keepStoppedMessage, readStoppedMessage, settleStoppedMessage, type StoppedMessage } from "./stopped-message.ts";
import {
  ENDED_FOLLOW, RESULT_UNCONFIRMED_SENTENCE, failureOf, followRequest, hearing,
  type Follow, type FollowTimers, type PageEvents,
} from "./run-watch.ts";
import { SKILL_UNAVAILABLE_SENTENCE, skillSelectionUnavailable } from "./skill-selection.ts";
import { isProjectDeleted } from "./project-deleted.ts";
import { oldMemoryWrites } from "./memory-writes.ts";

const CONVERSATION_NOT_FOUND_SENTENCE = "找不到这段对话。";
const CONVERSATION_OPEN_FAILED_SENTENCE = "无法打开这段对话，请稍后再试。";
/** The sentence of a send that no request can start. */
const SEND_FAILED_SENTENCE = "无法提交请求，请稍后再试。";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TranscriptExchange = {
  requestId: string;
  chapterId?: string;
  runId?: string;
  conversationId: string;
  message: string;
  status: GetAgentRunResponse["status"];
  result?: string;
  run?: ShownRun;
  referenceLabels?: string[];
  skillNames?: string[];
  guidance?: GuidanceReferences[];
  /** The time of the message: the clock of the page at a send, or the time of its row in an opened Conversation. */
  sentAt?: string;
  /** The Runs of the versions of the turn, in the order of admission, when it has two or more (ADR 0137). */
  versions?: string[];
};

/**
 * A Conversation that the panel opens: its rows after the Conversation read (ADR 0115). The panel shows it in place
 * of the earlier Conversation, and only the newest selection changes it.
 */
export type OpeningConversation = { conversationId: string; read?: ConversationRows;
  /** A change of the version: the read of the path through this Run. The shown path stays until its rows come. */
  through?: string };

/** The labels and the references that one retained Steering Input added (ADR 0062). */
export type GuidanceReferences = { steeringInputId: string; labels: string[]; references: SelectionReference[] };

export type RequestReference = {
  scope: ProjectScope;
  message: string;
  chapterId: string;
  correlationId: string;
  /**
   * The key and the frozen request of a message of this browser session. The record has the request until its admission,
   * so a reload sends the same request again.
   */
  idempotencyKey?: string;
  request?: CreateAgentRunRequest;
  runId?: string;
  conversationId?: string;
  /**
   * "new": the next message starts a new Conversation. "branch": the branch view, whose Run is the branch point, and
   * whose next message starts a branch after it (ADR 0140).
   */
  conversationChoice?: "new" | "branch";
  /** The Run that the shown branch starts after: the page gives it until a Conversation read gives `branched_from`. */
  branchedFrom?: BranchPoint;
  /**
   * The Run of a branch view: the data of the page at the click, and each Run read of the module after it. A reload
   * shows it until its read.
   */
  shownRun?: RecordRun;
  history?: TranscriptExchange[];
  /** The references of the message, and their labels for the history. */
  references?: SelectionReference[];
  referenceLabels?: string[];
  /** The draft keys of the references, which go from the composer when the Host admitted the Run. */
  referenceKeys?: string[];
  /** The names of the Skills that the message selected, for their labels. */
  skillNames?: string[];
  guidance?: GuidanceReferences[];
  /** The time of the message (`TranscriptExchange.sentAt`). */
  sentAt?: string;
  /** The Conversation that the panel opened from the Host, for its notice lines. */
  opened?: OpenedConversation;
  /** The Runs of the versions of the turn (`TranscriptExchange.versions`). */
  versions?: string[];
  /** The shown Run of the turn of a 重新生成, whose admitted Run is its next version (ADR 0138). */
  versionOf?: string;
};

/** The references of a message, their labels for the history, and their draft keys. */
export type SentReferences = { references: SelectionReference[]; labels: string[]; keys: string[] };

/** The Skills that a message selects, and the step that removes them when the deployment refuses them. */
export type SentSkills = { references: SkillPackageReference[]; unavailable: () => void };

/** The exchange of a send that the panel shows from the click to the store of its request record (ADR 0123). */
export type ShownSend = Pick<RequestReference, "message" | "chapterId" | "conversationId" | "history" | "opened"
  | "referenceLabels" | "skillNames" | "sentAt" | "versions" | "versionOf" | "branchedFrom">;

/** The Run of the current turn of a record: what the panel shows of it, and its Conversation. */
export type RecordRun = ShownRun & Pick<GetAgentRunResponse, "conversation_id">;

/** What the panel shows of the request record. */
export type RequestSnapshot = {
  readonly reference: RequestReference | undefined;
  readonly shownSend: ShownSend | undefined;
  /** The Run of the current turn of the record (`recordRun`). */
  readonly run: RecordRun | undefined;
  /** True when a text of the last Run read is new (`readTextGrew`). */
  readonly textGrew: boolean;
  /** The place of the current answer among the answers of the Run (`nextAnswer`). It is a part of its pace key. */
  readonly answer: number;
  /** The failure sentence of the follow of the record, or else the last status sentence. */
  readonly status: string;
  readonly sending: boolean;
  /** True from the click of a send until its answer, also while it waits for the save: 停止 can end it. */
  readonly stoppable: boolean;
  readonly opening: OpeningConversation | undefined;
  /** A failed open left no Conversation, so the next message starts a new one. */
  readonly openFailed: boolean;
  /** True while the record has no settled Run or no Conversation. */
  readonly unresolved: boolean;
  /** True while the record refuses `新对话` and the selection of a Conversation. */
  readonly exitsLocked: boolean;
  /** True when the rules of the record let a 重新生成 of its shown Run start now. */
  readonly regenerable: boolean;
  /** True when the rules of the record let 从这里分出新对话 start now, at a turn with a final answer (ADR 0140). */
  readonly branchOpen: boolean;
  /** The last stopped 重新生成 before the next request: its replaced versions, and with the outcome of its key, `admitted`. */
  readonly stopped?: { readonly versions: readonly string[]; readonly admitted?: boolean } | undefined;
};

/** The snapshot of a panel with no Project. */
export const NO_REQUEST: RequestSnapshot = { reference: undefined, shownSend: undefined, run: undefined, textGrew: false,
  answer: 0, status: "",
  sending: false, stoppable: false, opening: undefined, openFailed: false, unresolved: false, exitsLocked: false, regenerable: false,
  branchOpen: false };

/**
 * One message that the author sends. The panel gives the values of its own reads: the availability, the model, and
 * the Reasoning Effort choice.
 */
export type SendInput = {
  message: string;
  chapterId: string | undefined;
  canSubmit: boolean;
  available: boolean;
  model: ProjectAssistanceModel | undefined;
  chosen: string | undefined;
  references: SentReferences;
  selected: SentSkills | undefined;
  onAdmitted: () => void;
  /** Runs in the same task as the storage write of the request record, after the command started. */
  onRecorded: (() => void) | undefined;
  /**
   * Runs one time when the send ends with no admission: a refusal, or an act of the author. The message, its references,
   * and its Skills then go back into the composer (ADR 0123).
   */
  onReturned: () => void;
  /** 重新生成 of the last Run of the shown path: the Server takes the message, references, and Skills (ADR 0138). */
  regenerate?: true;
};

/** The parts of a message that its exchange shows. */
type ExchangeInput = Pick<SendInput, "message" | "references" | "selected" | "regenerate"> & { chapterId: string };

/**
 * A message that waits for the automatic save, which the panel shows until its send or the end of the wait. When an
 * open or `新对话` removes its exchange, `onReturned` runs one time, and the message goes back into the composer.
 */
export type HeldSend = ExchangeInput & { onReturned: () => void };

/** The page of the panel: its browser storage, and the target of `pagehide` and `pageshow`. */
export type RequestPage = PageEvents & { readonly sessionStorage: Pick<Storage, "getItem" | "setItem" | "removeItem"> };

/**
 * A run control or a wait for the save in one Conversation selection. `shown`: the record of the press is still
 * shown. `selected`: also, that record shows the Run of the control with no choice, so an answer of the control can
 * write to it.
 */
export type RunControl = { refresh: () => Promise<void>; shown: () => boolean; selected: () => boolean };

/**
 * The one owner of the request record that the panel shows, and of each check that decides if an answer is still of
 * that record. One instance serves one open Project.
 */
export interface AssistantRequestRecord {
  snapshot(): RequestSnapshot;
  subscribe(listener: () => void): () => void;
  /** Starts the follow of the stored record and listens to the page events. */
  start(): void;
  /** True for the Run of an earlier turn that the stored record had at `start`. The page can have a later state of its changes. */
  isStored(runId: string | undefined): boolean;
  /** Opens the Conversation of the workspace address one time, after the first Run read of the stored record. */
  openAddressed(conversationId: string): void;
  /** Opens a Conversation that the author selected in `历史对话`. */
  select(conversationId: string): void;
  /** Sends a message. Gives true when the send started. */
  send(input: SendInput): boolean;
  /**
   * Shows a message that waits for the automatic save, and gives the step that ends the wait with no send. A send
   * shows its own exchange in place of it. Gives `undefined` when the message cannot wait, as `send` gives false.
   */
  hold(input: HeldSend): (() => void) | undefined;
  /**
   * 停止 of a send that has no answer: the message goes back into the composer, and the earlier turn shows. The Server
   * can have the message, so its key closes, and an admitted Run is cancelled.
   */
  stop(): void;
  /** `新对话`: the next message starts a new Conversation. */
  newConversation(): void;
  /**
   * 从这里分出新对话 at the shown turn of `runId`: the branch view, whose next message starts a branch after that Run
   * (ADR 0140). Nothing goes to the Server before that message.
   */
  branch(runId: string): void;
  /** Shows the path through the version `runId` of a shown turn, and follows its last Run (ADR 0137). */
  showVersion(runId: string): void;
  /**
   * Starts a run control or a wait for the save in the Conversation selection of now: the control of the Run
   * `runId` (of a run control of the composer), or of the shown record with no Run given.
   */
  runControl(runId?: string): RunControl;
  /** Tells the record whether a run control of the composer waits for its answer or holds a message. */
  holdControl(held: boolean): void;
  /** Keeps the labels and the references of a retained Steering Input in the record. */
  retainGuidance(steeringInputId: string, labels: string[], references: SelectionReference[]): void;
  setStatus(status: string): void;
  /**
   * Ends the follow and each answer that is in progress. The end is final. A sent or held message that has no command
   * yet gets none after the end.
   */
  close(): void;
}

export function proseRequestKey(scope: ProjectScope): string {
  return `prose_request:${scope.owner_user_id}:${scope.project_id}`;
}

/** Each status of a Run. A stored exchange with another status is not valid. */
const RUN_STATUSES: readonly unknown[] = [
  "queued", "claimed", "waiting", "paused", "completed", "refused", "cancelled",
] satisfies readonly GetAgentRunResponse["status"][];

const isTime = (value: unknown) => value === undefined
  || (typeof value === "string" && !Number.isNaN(Date.parse(value)));

/** `value` with no `sentAt` that is not a time: the message then shows no time, and the record stays. */
function withTime<T extends { sentAt?: string }>(value: T): T {
  const { sentAt, ...kept } = value;
  return isTime(sentAt) ? value : kept as T;
}

const validVersions = (versions: unknown) => versions === undefined
  || (Array.isArray(versions) && versions.every((runId) => typeof runId === "string" && UUID.test(runId)));

function readReference(raw: string | null, scope: ProjectScope): RequestReference | undefined {
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object") return undefined;
    const ref = value as RequestReference;
    if (ref.scope?.owner_user_id !== scope.owner_user_id
      || ref.scope.project_id !== scope.project_id
      || typeof ref.message !== "string"
      || !UUID.test(ref.chapterId)
      || !UUID.test(ref.correlationId)
      || (ref.idempotencyKey === undefined ? ref.runId === undefined : !UUID.test(ref.idempotencyKey))
      || (ref.runId !== undefined && !UUID.test(ref.runId))
      || (ref.opened !== undefined && (ref.opened === null || typeof ref.opened !== "object"
        || ![ref.opened.conversationId, ref.opened.firstRunId].every((value) => UUID.test(value))
        || typeof ref.opened.truncated !== "boolean"))
      || (ref.conversationId !== undefined && !UUID.test(ref.conversationId))
      || (ref.conversationChoice !== undefined && ref.conversationChoice !== "new"
        && ref.conversationChoice !== "branch")
      || (ref.branchedFrom !== undefined && (ref.branchedFrom === null || typeof ref.branchedFrom !== "object"
        || !UUID.test(ref.branchedFrom.conversationId) || !UUID.test(ref.branchedFrom.runId)))
      // A branch view has no key. Its Run, its Conversation, its branch point, and its shown Run are
      // there as IDs and agree, and its Run is no earlier turn. As for the Runs of the history turns, the form of the
      // shown Run is not checked. No other record has a shown Run.
      || (ref.conversationChoice === "branch" && (ref.branchedFrom?.runId !== ref.runId
        || ref.branchedFrom?.conversationId !== ref.conversationId
        || ref.shownRun?.run_id !== ref.runId || ref.shownRun?.conversation_id !== ref.conversationId
        || ref.idempotencyKey !== undefined
        || ref.history?.some((exchange) => exchange.runId === ref.runId) === true))
      || (ref.conversationChoice !== "branch" && ref.shownRun !== undefined)
      || !validVersions(ref.versions) || (ref.versionOf !== undefined && !UUID.test(ref.versionOf))
      || (ref.history !== undefined && (!Array.isArray(ref.history)
        || !ref.history.every((exchange) => exchange !== null && typeof exchange === "object"
          && UUID.test(exchange.requestId) && UUID.test(exchange.conversationId)
          && (exchange.runId === undefined || UUID.test(exchange.runId))
          && typeof exchange.message === "string" && RUN_STATUSES.includes(exchange.status)
          && (exchange.result === undefined || typeof exchange.result === "string")
          && validVersions(exchange.versions))))) return undefined;
    return { ...withTime(ref), ...(ref.history === undefined ? {} : { history: ref.history.map(withTime) }) };
  } catch {
    return undefined;
  }
}

export function resultText(run: ShownRun): string | undefined {
  if (stoppedWithoutResult(run)) return NO_RESULT_SENTENCE;
  switch (run.decision.kind) {
    case "advisory":
      return run.decision.text;
    case "prose_change":
      return proposalSentence(run.decision.locations ?? []);
    case "tool_request":
      return failedCallLines(run.decision.calls);
    case "research_synthesis":
      return RESEARCH_SYNTHESIS_SENTENCE;
    case "execution_refused":
      switch (run.decision.capability) {
        case "model_runtime_qualification_pending":
          return "真实模型还没有通过运行验证，暂时不能使用。你可以继续手动写作。";
        case "disclosure_outside_grant":
          return "这次请求超出了本项目允许发送给 AI 的范围，没有发送任何内容。你可以继续手动写作。";
        case "conversation_too_long":
          return CONVERSATION_TOO_LONG_SENTENCE;
        case "destination_refused":
          return DESTINATION_REFUSED_SENTENCE;
        case "expiry_rebuild_unknown_create":
          return PREVIOUS_REQUEST_UNRESOLVED_SENTENCE;
        case "research_tool_unavailable":
          return RESEARCH_TOOL_UNAVAILABLE_SENTENCE;
        default:
          return "本次请求未能执行。";
      }
    case "absent":
      return undefined;
  }
}

/** The names of the Skills that the author selected for a Run that the panel read from the Host (ADR 0089). */
function selectedSkillNames(run: ShownRun): { skillNames?: string[] } {
  const names = (run.skill_uses ?? []).flatMap((use) => use.provenance === "author_selected" ? [use.name] : []);
  return names.length === 0 ? {} : { skillNames: names };
}

/** The exchange of the current turn of `reference`, with its Run, as an earlier turn of the next record. */
function exchangeOf(reference: RequestReference, run: ShownRun, conversationId: string): TranscriptExchange {
  const result = resultText(run);
  return {
    requestId: reference.correlationId, chapterId: reference.chapterId, conversationId,
    runId: run.run_id, run, message: reference.message, status: run.status,
    ...(reference.referenceLabels === undefined ? {} : { referenceLabels: reference.referenceLabels }),
    ...(reference.skillNames === undefined ? {} : { skillNames: reference.skillNames }),
    ...(reference.guidance === undefined ? {} : { guidance: reference.guidance }),
    ...(reference.sentAt === undefined ? {} : { sentAt: reference.sentAt }),
    ...(result === undefined ? {} : { result }),
    ...(reference.versions === undefined ? {} : { versions: reference.versions }),
  };
}

/**
 * The earlier turns of a Conversation read. The rows of a branch have the Runs of its path in each Conversation, so each
 * of them keeps the Conversation of its row; each row of another read is a Run of the read Conversation.
 */
export function openedTurns(read: ConversationRows, conversationId: string)
  : (TranscriptExchange & { chapterId: string })[] {
  return read.rows.slice(0, -1).map((row) =>
    openedExchange(row, read.branchedFrom === undefined ? conversationId : row.conversation_id));
}

/**
 * One earlier exchange of a Conversation that the panel opened from the Host, from the shown data of its row of the
 * Conversation read (ADR 0115). It has no reference label.
 */
function openedExchange(row: ProjectConversationRun, conversationId: string)
  : TranscriptExchange & { chapterId: string } {
  const run: ShownRun = {
    run_id: row.run_id, status: row.status, decision: row.decision,
    results: row.results, unknown_create_successor: row.unknown_create_successor,
    ...(row.skill_uses === undefined ? {} : { skill_uses: row.skill_uses }),
    ...(row.plan === undefined ? {} : { plan: row.plan }),
    // The Receipt time of the Run is its start time.
    started_at: row.created_at,
    ...(row.ended_at === undefined ? {} : { ended_at: row.ended_at }),
    ...(row.timeline === undefined ? {} : { timeline: row.timeline }),
    ...(row.unknown_calls === undefined ? {} : { unknown_calls: row.unknown_calls }),
  };
  const result = resultText(run);
  return { requestId: row.run_id, chapterId: row.chapter_id, runId: row.run_id, conversationId,
    message: row.author_message, status: row.status, run, ...selectedSkillNames(run), sentAt: row.created_at,
    ...(result === undefined ? {} : { result }), ...shownVersions(row.versions) };
}

/**
 * The Proposals that a Run shows: each Proposal result of a settled Run. Else each Proposal result of the settled calls
 * of a Run that works, and the Proposal of its decision.
 */
function shownProposals(run: GetAgentRunResponse)
  : { decisionId: string; proposalId?: string; locations: ProseChangeLocationInspect[] }[] {
  const proposals = (results: readonly AgentRunResultInspect[]) => results.flatMap(result => result.kind === "proposal"
    ? [{ decisionId: result.decision_id, proposalId: result.proposal_id, locations: result.locations }] : []);
  const results = runResults(run);
  if (results !== undefined) return proposals(results);
  const settled = settledRun(run) ? [] : proposals(run.results ?? []);
  if (run.decision.kind !== "prose_change") return settled;
  return [...settled, { decisionId: run.decision.decision_id, locations: run.decision.locations ?? [],
    ...(run.decision.opened_proposal.kind === "present" ? { proposalId: run.decision.opened_proposal.proposal_id } : {}) }];
}

/** The source of a Proposal revision that a Run revised, or the failure of its read. */
type RevisedSource = { source: ProposalLocator | undefined } | { error: unknown };

/** The Conversation selection and the request record of the moment when a step started. */
type Mark = { readonly selection: number; readonly correlationId: string | undefined };

type State = {
  reference: RequestReference | undefined;
  /** The exchange of a send or of a held message before the record of the send exists. */
  shownSend: ShownSend | undefined;
  run: GetAgentRunResponse | undefined;
  /** True when a text of the last Run read of `run` is new (`RequestSnapshot.textGrew`). */
  textGrew: boolean;
  /** The current answer of the Run (`RequestSnapshot.answer`). */
  answer: ShownAnswer;
  status: string;
  /**
   * The failure sentence of the follow of a request record (P1, P2, or P3). It stays until the next outcome of the
   * follow. The sentence of a run control shows in its place (`yielded`) until then.
   */
  failure: { correlationId: string; sentence: string; yielded?: true } | undefined;
  sending: boolean;
  /** The send has no answer yet. */
  trying: boolean;
  opening: OpeningConversation | undefined;
  openFailed: boolean;
  /** True while a run control of the composer waits for its answer or holds a message to send again. */
  controlHeld: boolean;
  stopped?: RequestSnapshot["stopped"];
};

/**
 * The one reader path of the Run of the current turn: the Run read of the module after `keptRun` (ADR 0109), or else
 * the Run of a branch view from the page (ADR 0140).
 */
const recordRun = (state: State): RecordRun | undefined => state.run ?? state.reference?.shownRun;
const unresolved = (state: State) => {
  const { reference } = state;
  const run = recordRun(state);
  return reference !== undefined && (run === undefined || !settledRun(run) || reference.conversationId === undefined);
};
/**
 * True when the shown path ends at a settled Run of the shown Conversation, and no step works.
 * A turn whose next version gets the same refusal has no 重新生成.
 */
const regenerable = (state: State) => {
  const { reference } = state;
  const run = recordRun(state);
  return reference?.runId !== undefined && reference.conversationId !== undefined
    && reference.conversationChoice === undefined && run?.run_id === reference.runId
    && run.conversation_id === reference.conversationId && !refusesAgain(run) && !state.sending
    && state.opening === undefined && !unresolved(state);
};
/**
 * True when a branch can start now (ADR 0140): the record has its result, no send and no open works, and no run control
 * waits or holds a message, so no control goes into the view (#2408).
 */
const branchOpen = (state: State) => state.reference !== undefined && state.reference.conversationChoice !== "new"
  && !state.sending && state.opening === undefined && state.shownSend === undefined && !unresolved(state)
  && !state.controlHeld;
/** True until the answer of a send, also while it waits for the save: then an act of the author ends it. */
const stoppable = (state: State) => state.trying || (state.shownSend !== undefined && !state.sending);
/** True while the record refuses `新对话` and a selection: its Run works, or its Run read has no answer yet. */
const exitsLocked = (state: State) => unresolved(state) && !stoppable(state);
/** What the panel shows of `state`. A failure sentence of the follow replaces the status while it is of the record. */
const snapshotOf = (state: State): RequestSnapshot => {
  const { reference, shownSend, status, failure, sending, opening, openFailed } = state;
  return { reference, shownSend, run: recordRun(state), textGrew: state.run !== undefined && state.textGrew,
    answer: state.answer.place, sending, stoppable: stoppable(state), opening, openFailed,
    unresolved: unresolved(state),
    exitsLocked: exitsLocked(state), regenerable: regenerable(state) && shownSend === undefined,
    branchOpen: branchOpen(state), stopped: state.stopped,
    status: failure !== undefined && failure.yielded === undefined && failure.correlationId === reference?.correlationId
      ? failure.sentence : status };
};

export function createAssistantRequestRecord({
  scope, baseUrl, fetchImpl, cryptoImpl, timers, page, onAnswer, onOpenedProposal, onNewExchange,
  clearDraft, onRefused, reportError, onMessageBack,
}: {
  scope: ProjectScope;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  timers: FollowTimers;
  page: RequestPage;
  /** Gets each Run answer that the module applies, for the drawer of a Subrun (ADR 0112). */
  onAnswer: () => void;
  /** Gets each Proposal of a Run read, with the Proposal state of its change location. */
  onOpenedProposal: (locator: ProposalLocator, state: string) => void;
  /** Runs when the panel must show the newest message: at the start of an open, and at the click of a send. */
  onNewExchange: (cause: "open" | "send") => void;
  /** Removes the references with these draft keys from the composer: the Host admitted their Run. */
  clearDraft: (keys: readonly string[]) => void;
  /** Runs after the Server refused the command of a send, after the status sentence. */
  onRefused: (error: unknown, cause: "skills" | "command") => Promise<void>;
  /** Gets each error of a callback or of a subscriber. The error does not undo or stop the step that called it. */
  reportError: (error: unknown) => void;
  /** Puts the message of a send of an earlier page view back into the composer, which did not take it. */
  onMessageBack: (message: string, skills: readonly SkillPackageReference[]) => void;
}): AssistantRequestRecord {
  const storage = page.sessionStorage;
  const key = proseRequestKey(scope);
  const created = storage.getItem(key);
  let state: State = { reference: readReference(created, scope), shownSend: undefined, run: undefined, textGrew: false,
    answer: { place: 0 }, status: "",
    failure: undefined, sending: false, trying: false, opening: undefined, openFailed: false, controlHeld: false };
  // True after the first change of the memory. Before it, `start` takes a stored record that changed.
  let changed = false;
  let shown: RequestSnapshot = snapshotOf(state);
  const listeners = new Set<() => void>();
  // The number of the last Conversation selection. A later selection and the end of the module win.
  let selection = 0;
  // The status of the record before the first open of a chain of selections, which a later open of the chain keeps.
  let statusBeforeOpen = "";
  // The follow of the record: the one owner of its Run reads and of its Run Watch (ADR 0112). A change of the record
  // closes it, and so does the end of the module.
  let follow: { correlationId: string; follow: Follow; from: { selection: number; correlationId: string } } | undefined;
  // The read of the source of each Proposal revision that a Run revised, as `{project}:{proposal}@{revision}`. A
  // revision and its source do not change, so a later Run read of the same revision reads no Proposal (#2072). A
  // failed read goes, so the next Run read reads again.
  const revisedSources = new Map<string, Promise<RevisedSource>>();
  // The last outcome of the follow: an applied answer or a failure. The Proposal reads of an answer change the state
  // only while that answer is the last outcome.
  let lastOutcome: object | undefined;
  // The message that waits for the automatic save, while the panel shows its exchange (`hold`).
  let held: { exchange: ShownSend; onReturned: () => void } | undefined;
  /** The held message goes, and gives the step that tells the composer when the exchange went with no send. */
  const takeHeld = () => {
    const taken = held;
    held = undefined;
    return () => { if (taken !== undefined) notify(taken.onReturned); };
  };
  // When the page starts to go away, the browser fires `pagehide`, and a failure of an open after it changes nothing
  // (#2046).
  let pageHidden = false;
  const hide = () => { pageHidden = true; };
  const show = () => { pageHidden = false; };
  // The Conversation of the address opens only after the first Run read of the stored record, so that the module knows
  // its state.
  let storedReadDone = state.reference === undefined;
  let addressed: string | undefined;
  // The address opens one time: at `openAddressed` or after the first Run read, whichever comes first (#2155). A record
  // that the author chose before then (an open, a version, 新对话, a branch, a send, a message that waits for the save)
  // takes its place, and the address opens no more (#2408).
  let addressTaken = false;
  const openAddress = () => {
    if (addressed === undefined || addressTaken) return;
    addressTaken = true;
    void open(addressed, CONVERSATION_NOT_FOUND_SENTENCE);
  };
  let closed = false;
  /** The send that has no answer yet. A send that a reload goes on with has no `origin`. */
  type Attempt = {
    /** The record with the frozen request, from the first request on. */
    current?: RequestReference;
    /** The turn that shows again after a refusal, and the steps of the composer. */
    origin?: Pick<SendInput, "onAdmitted" | "onReturned"> & { reference: RequestReference | undefined;
      run: GetAgentRunResponse | undefined; unavailable?: (() => void) | undefined };
    /** The end of the tries, and the end of the request on its way. */
    loop: AbortController;
    request: AbortController;
  };
  let attempt: Attempt | undefined;
  // The close of the key of a stopped message, which the next message waits for. The end of the module ends its tries.
  let settling: Promise<void> | undefined;
  const ending = new AbortController();

  /**
   * Calls a callback or a subscriber after the step has its result. Its error goes to `reportError`, and it does not
   * undo or stop the step (rule 2 of #2150). After the end, it calls only a callback that records a fact that exists
   * (`"evenAfterClose"`): `clearDraft` of a Run, and `onRecorded` of a command that the client sent (rule 6).
   */
  const notify = (callback: () => unknown, when: "whileOpen" | "evenAfterClose" = "whileOpen") => {
    if (closed && when === "whileOpen") return;
    try {
      callback();
    } catch (error) {
      reportError(error);
    }
  };
  /** Gives the state to the subscribers. After the end, `notify` calls none (rules 3 and 6 of #2150). */
  const publish = () => {
    for (const listener of [...listeners]) notify(listener);
  };
  /** Changes the state and the snapshot (rule 5) with no publish. After the end, it changes nothing (rule 3). */
  const set = (next: Partial<State>) => {
    if (closed) return;
    changed = true;
    if ("reference" in next && next.reference?.correlationId !== follow?.correlationId) {
      follow?.follow.close();
      follow = undefined;
    }
    state = { ...state, ...next };
    shown = snapshotOf(state);
  };
  const change = (next: Partial<State>) => {
    if (closed) return;
    set(next);
    publish();
  };
  /** Writes the record into the browser storage. Throws when the storage refuses it. */
  const store = (next: RequestReference | undefined) => {
    if (next === undefined) storage.removeItem(key);
    else if (!isProjectDeleted(scope.project_id)) storage.setItem(key, JSON.stringify(next));
  };
  /**
   * Makes `next` the record, in memory and in the storage, with the other changes `more`, with no publish. A refused
   * storage write loses only the record for a reload (#1696).
   */
  const record = (next: RequestReference | undefined, more: Partial<State> = {}) => {
    if (closed) return;
    try {
      store(next);
    } catch {
      // The record in memory is the record.
    }
    set({ ...more, reference: next });
  };
  const keep = (next: RequestReference | undefined, more: Partial<State> = {}) => {
    if (closed) return;
    record(next, more);
    publish();
  };
  /**
   * A stored record from before ADR 0130 keeps Runs with Memory writes that have no entry and no type, and a stored
   * record from before the Run Timeline keeps Runs with no start time, no Run Timeline, and no place for their Steering
   * Inputs. The module reads each such Run of the history again one time, and the exchange then shows the
   * Run of the Server.
   */
  const readOldRuns = (reference: RequestReference) => {
    for (const exchange of reference.history ?? []) {
      const runId = exchange.runId;
      if (runId === undefined || exchange.run === undefined
        || (!oldMemoryWrites(exchange.run.results) && exchange.run.started_at !== undefined)) continue;
      void getAgentRun({ baseUrl, fetchImpl, projectId: scope.project_id, runId }).then((run) => {
        const now = state.reference;
        if (now?.correlationId !== reference.correlationId || now.history === undefined
          || run.project_scope.owner_user_id !== scope.owner_user_id
          || run.project_scope.project_id !== scope.project_id) return;
        const result = resultText(run);
        const { result: _old, ...rest } = exchange;
        keep({ ...now, history: now.history.map((item) => item.runId !== runId ? item
          : { ...rest, run, status: run.status, ...(result === undefined ? {} : { result }) }) });
      }, () => {});
    }
  };
  /** `onRefused` after the status sentence. Its error goes to `reportError`. */
  const refused = async (error: unknown, cause: "skills" | "command") => {
    if (closed) return;
    try {
      await onRefused(error, cause);
    } catch (failure) {
      reportError(failure);
    }
  };
  // The rule of each answer: it changes the state only when it is of the record and of the Conversation selection that
  // the module shows now.
  const mark = (): Mark => ({ selection, correlationId: state.reference?.correlationId });
  const shows = (from: Mark) => from.selection === selection && from.correlationId === state.reference?.correlationId;
  const recordOf = (from: Mark) => shows(from) ? state.reference : undefined;
  /** Makes a new last outcome, and gives the check that it is still the last outcome of the record of `from`. */
  const newOutcome = (from: Mark) => {
    const mine = {};
    lastOutcome = mine;
    return () => lastOutcome === mine && shows(from);
  };

  /**
   * Gives each Proposal of the Run to the editor. Gives false and no locator when `still` became false. The Proposal
   * reads go together, and the locators go in their order in one step, so the editor refreshes one time.
   */
  const showProposals = async (current: RequestReference, result: GetAgentRunResponse, still: () => boolean)
    : Promise<boolean> => {
    const proposals = shownProposals(result);
    const { owner_user_id: ownerId, project_id: projectId } = current.scope;
    const reads = proposals.map((proposal) => proposal.locations.map((location) => {
      if (location.outcome.kind !== "revised") return undefined;
      const { proposal_id: proposalId, revision_id: revisionId } = location.outcome;
      const source = `${projectId}:${proposalId}@${revisionId}`;
      const known = revisedSources.get(source);
      if (known !== undefined) return known;
      const read = getProposal({ baseUrl, fetchImpl, projectId, proposalId })
        .then((response): RevisedSource => {
          // A response of another Project or of another Proposal is not a fact of this revision, so the next Run read
          // reads it again.
          if (response.project_scope.owner_user_id !== ownerId || response.project_scope.project_id !== projectId
            || response.proposal.proposal_id !== proposalId) {
            revisedSources.delete(source);
            return { source: undefined };
          }
          return { source: proposalLocatorOf(response.proposal.proposal_id, response.proposal.source) };
        }, (error: unknown) => {
          revisedSources.delete(source);
          return { error };
        });
      revisedSources.set(source, read);
      return read;
    }));
    // Two Operations of one Proposal can have the same revision and a different current state.
    const stateOf = (location: ProseChangeLocationInspect) => location.outcome.kind === "refused" ? ""
      : `${location.outcome.operation_id}:${location.outcome.revision_id}:${canonicalValue(location.current)}`;
    const locators: { locator: ProposalLocator; state: string }[] = [];
    const give = () => {
      for (const { locator, state: shownState } of locators) notify(() => onOpenedProposal(locator, shownState));
    };
    // A failed source read does not stop the other Proposals of the Run read. The next Run read reads it again.
    let failure: { error: unknown } | undefined;
    for (const [index, proposal] of proposals.entries()) {
      for (const [position, location] of proposal.locations.entries()) {
        const read = reads[index]![position];
        if (read !== undefined) {
          const answer = await read;
          if (!still()) return false;
          if ("error" in answer) failure ??= answer;
          else if (answer.source !== undefined) locators.push({ locator: answer.source, state: stateOf(location) });
        }
        if (location.outcome.kind === "opened") locators.push({ locator: {
          proposalId: location.outcome.proposal_id, runId: result.run_id, decisionId: proposal.decisionId,
        }, state: stateOf(location) });
      }
      if (proposal.locations.length === 0 && proposal.proposalId !== undefined) locators.push({ locator: {
        proposalId: proposal.proposalId, runId: result.run_id, decisionId: proposal.decisionId,
      }, state: "" });
    }
    if (failure !== undefined) {
      give();
      throw failure.error;
    }
    if (!still()) return false;
    give();
    return true;
  };

  /**
   * The one path of each Run answer that passed the check of the follow: an event of the Run Watch, and the answer of
   * a Run read (ADR 0112). The answer shows, and the failure sentence goes. The Proposal reads of the answer start
   * after this. They change the state only while it is the last applied answer, and no step of the follow waits for
   * them.
   */
  const applyAnswer = (result: GetAgentRunResponse, from: Mark): void => {
    // Between two steps of a Run, a read has no decision of the next step yet. A send and the open of a Conversation
    // clear the shown Run, so the kept decision is always of this Run. A sentence of the
    // follow goes with the answer. A sentence of a run control stays until the composer writes the line again.
    const run = keptRun(state.run, result);
    // The read replaces the Run of a branch view, so no older copy stays.
    const current = { ...state.reference!, conversationId: result.conversation_id,
      ...(state.reference!.shownRun === undefined ? {} : { shownRun: run }) };
    const last = newOutcome(from);
    record(current, { failure: undefined, run, textGrew: readTextGrew(result, state.run),
      answer: nextAnswer(state.run, state.answer, result),
      status: state.status === RESULT_UNCONFIRMED_SENTENCE ? "" : state.status });
    // A passed Proposal read changes no status, and `showProposals` throws no failure when this answer is not the last
    // outcome.
    void showProposals(current, result, last).catch(() => change({ status: RESULT_UNCONFIRMED_SENTENCE }));
    publish();
    // The drawer of a Subrun gets each Run answer now, before the outcome of its read (ADR 0112).
    notify(onAnswer);
  };

  /**
   * Starts the follow of the record `current` (ADR 0112). Each answer must be of the Project, the Run, and the
   * Conversation of the record that the module shows at that moment, in the Conversation selection of the start. Else
   * it changes nothing.
   */
  const startFollow = (current: RequestReference & { runId: string }, start: "watch" | "idle" | "end"): Follow => {
    follow?.follow.close();
    const from = { selection, correlationId: current.correlationId };
    const started = followRequest({
      page, timers, start, hidden: pageHidden,
      read: (signal) => getAgentRun({ baseUrl, fetchImpl, signal, projectId: scope.project_id, runId: current.runId }),
      check: (result) => {
        const request = recordOf(from);
        return request !== undefined && result.run_id === request.runId
          && result.project_scope.owner_user_id === request.scope.owner_user_id
          && result.project_scope.project_id === request.scope.project_id
          && (request.conversationId === undefined || result.conversation_id === request.conversationId);
      },
      apply: (result) => applyAnswer(result, from),
      watch: async (signal, onEvent, onBytes) => {
        const request = recordOf(from);
        if (request?.runId === undefined) return;
        await watchAgentRun({ baseUrl, fetchImpl: hearing(fetchImpl, onBytes), projectId: request.scope.project_id,
          runId: request.runId, signal, onAnswer: onEvent });
      },
      fail: (error) => {
        newOutcome(from);
        change({ failure: { correlationId: current.correlationId, sentence: failureOf(error).sentence } });
      },
    });
    follow = { correlationId: current.correlationId, follow: started, from };
    return started;
  };
  /**
   * The follow of the record `current`. The start, the send, and the open of a Conversation start it, and no later
   * caller starts one. A record with no follow, or a closed follow, sends no request.
   */
  const followOf = (current: RequestReference | undefined) => current !== undefined
    && follow?.correlationId === current.correlationId ? follow.follow : ENDED_FOLLOW;

  /**
   * Opens a Conversation of the Project from the Host. From the selection, the module shows the exchanges
   * of no other Conversation. The Conversation read gives the author message and the shown data of each Run, so each
   * earlier exchange shows its results at once (ADR 0115). The newest Run is the current exchange. Only it gets a Run
   * read, which gives each part of its exchange after the author message and the status line. When that read
   * answered, the module records the Conversation as the current request.
   * A failure shows no Conversation, and the next message starts a new one (#1966). The answers of an earlier
   * selection change nothing. A failure after the page started to go away changes nothing: the state and the stored
   * record stay on the earlier Conversation, so no message goes into a Conversation off the screen (#2046).
   */
  const open = async (conversationId: string, failure: string,
    { after, through, chosen = false }: { after?: string; through?: string; chosen?: boolean } = {}) => {
    if (UUID.test(conversationId)) stop(true);
    if (closed) return;
    if (!UUID.test(conversationId) || exitsLocked(state)) {
      change({ status: failure });
      return;
    }
    if (chosen) addressTaken = true;
    selection += 1;
    const from = mark();
    if (state.opening === undefined) statusBeforeOpen = state.status;
    set({ status: "", openFailed: false, opening: { conversationId, ...(through === undefined ? {} : { through }) },
      shownSend: undefined });
    const options = { scope, baseUrl, fetchImpl, conversationId };
    const reading = readConversationRows({ ...options, ...(through === undefined ? {} : { throughRunId: through }) });
    publish();
    // A change of the version keeps the place of the view.
    if (through === undefined) notify(() => onNewExchange("open"));
    try {
      const read = await reading;
      if (!shows(from)) return;
      const { rows, opened } = read;
      // Only the newest Run gets a Run read: the module follows it, and its controls and Proposals need it (ADR 0115).
      // The read starts before the subscribers get the rows (rule 2 of #2150).
      const row = rows.at(-1)!;
      set({ opening: { conversationId, read, ...(through === undefined ? {} : { through }) } });
      const newest = readNewestRun({ ...options, row });
      publish();
      const run = await newest;
      if (!shows(from)) return;
      const next: RequestReference & { runId: string } = {
        scope, message: row.author_message, chapterId: row.chapter_id, correlationId: uuidV7(cryptoImpl),
        runId: row.run_id, conversationId, history: openedTurns(read, conversationId),
        opened, ...selectedSkillNames(run), sentAt: row.created_at, ...shownVersions(row.versions),
        ...(read.branchedFrom === undefined ? {} : { branchedFrom: read.branchedFrom }),
      };
      record(next, { opening: undefined, run, textGrew: readTextGrew(run, undefined),
        ...(after === undefined ? {} : { status: after }) });
      // The module applied the answer of the newest Run, so the follow of a Run that works starts with its Run Watch.
      startFollow(next, settledRun(run) ? "end" : "watch");
      void showProposals(next, run, newOutcome(mark())).catch(() => {});
      publish();
    } catch {
      if (!shows(from)) return;
      // A failed read of a version or of the newest path after a refusal keeps the shown record with `failure`.
      if (pageHidden || through !== undefined || (after !== undefined && state.reference !== undefined)) {
        // The record stays, so its follow applies again in its own state.
        const kept = follow;
        if (kept !== undefined && kept.correlationId === state.reference?.correlationId) kept.from.selection = selection;
        change({ opening: undefined, ...(!pageHidden ? { status: failure }
          : state.status === "" ? { status: statusBeforeOpen } : {}) });
        return;
      }
      // The record of the earlier Conversation goes, so that no message goes into a Conversation off the screen.
      keep(undefined, { opening: undefined, run: undefined, openFailed: true, status: failure });
    }
  };

  /** The record of the next send after the record of now, with no identity yet. */
  const nextExchange = ({ message, chapterId, references: sent, selected, regenerate }: ExchangeInput)
    : Omit<RequestReference, "scope" | "correlationId"> => {
    const previous = state.reference;
    const previousRun = recordRun(state);
    const conversationOf = previousRun?.conversation_id;
    if (regenerate === true && previous?.runId !== undefined) return versionExchange({ ...previous, runId: previous.runId }, new Date().toISOString());
    const choice = previous?.conversationChoice;
    return {
      message, chapterId, sentAt: new Date().toISOString(),
      ...(previous?.opened === undefined ? {} : { opened: previous.opened }),
      // The first message of a new Conversation and of a branch has no Conversation yet.
      ...(previous?.conversationId === undefined || choice !== undefined
        ? {} : { conversationId: previous.conversationId }),
      ...(previous?.branchedFrom === undefined ? {} : { branchedFrom: previous.branchedFrom }),
      // A new Conversation has no exchange of the earlier Conversation.
      history: previous === undefined || previousRun === undefined || conversationOf === undefined || choice === "new"
        ? [] : [...(previous.history ?? []), exchangeOf(previous, previousRun, conversationOf)],
      ...(sent.references.length === 0 ? {}
        : { references: sent.references, referenceLabels: sent.labels, referenceKeys: sent.keys }),
      ...(selected === undefined ? {} : { skillNames: selected.references.map((skill) => skill.name) }),
    };
  };

  /** The frozen request of the message of `current`, which goes after the last Run of the shown path (ADR 0138). */
  const requestOf = (current: RequestReference, afterRunId: string | undefined, { references: { references }, selected,
    model, chosen }: SendInput): CreateAgentRunRequest => ({
    command_schema: RELEASE_1_OPERATIONS.createAgentRun.requestSchema,
    create_agent_run_input: {
      conversation: current.versionOf !== undefined && current.conversationId !== undefined
        ? { kind: "version", conversation_id: current.conversationId, run_id: current.versionOf }
        // The first message of a branch names the Run that the branch starts after (ADR 0140).
        : current.conversationId === undefined ? current.branchedFrom === undefined ? { kind: "new" }
          : { kind: "branch", run_id: current.branchedFrom.runId }
        : { kind: "existing", conversation_id: current.conversationId,
          ...(afterRunId === undefined ? {} : { after_run_id: afterRunId }) },
      ...(current.versionOf !== undefined ? {} : {
        author_message: { text: current.message },
        working_target: references.length === 0 ? { kind: "current_chapter", chapter_id: current.chapterId }
          : { kind: "selection_references", source_chapter_id: current.chapterId, references },
      }),
      instruction: { kind: "absent" },
      cause: { kind: "author_request" },
      ...(selected === undefined || current.versionOf !== undefined ? {} : { skill_selections: selected.references }),
      ...(model === undefined ? {} : { reasoning_effort: chosenEffort(model, chosen) }),
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: current.correlationId,
    },
  });

  /**
   * Closes the key of a stopped message. When the Server admitted the message first, its cancelled Run shows, unless
   * the author went to another turn (`shows` of the caller).
   */
  const settle = (message: StoppedMessage, show: (run: GetAgentRunResponse) => void = () => {}) => {
    const { versions } = message;
    if (versions !== undefined) set({ stopped: { versions } });
    const mine = settleStoppedMessage(message, { scope, baseUrl, fetchImpl, cryptoImpl,
      tries: { signal: ending.signal, timers, network: page } }).then((run) => {
      if (settling === mine) settling = undefined;
      if (closed) return;
      if (run !== undefined) keepStoppedMessage(storage, scope, undefined);
      const admitted = run !== undefined && run !== "none";
      if (versions !== undefined) set({ stopped: { versions, admitted } });
      if (admitted) show(run);
      if (versions !== undefined) publish();
    }).catch(reportError);
    settling = mine;
  };

  /**
   * Ends a send with no admission: the earlier turn shows again with `status`, and the message goes back (ADR 0123).
   * `open`: a copy of the message can be at the Server. `leaves`: the author goes to another Conversation. `sending`: the
   * next send waits for the read after a refusal.
   */
  const endSend = (sent: Attempt, { status, open: isOpen, leaves = false, moved = false, noSkills = false,
    sending = false }: { status: string; open: boolean; leaves?: boolean; moved?: boolean; noSkills?: boolean;
    sending?: boolean }) => {
    attempt = undefined;
    sent.loop.abort();
    sent.request.abort();
    const { current, origin } = sent;
    const ended = { sending, trying: false, shownSend: undefined, status };
    if (current === undefined) set(ended);
    else record(origin?.reference, { ...ended, run: origin?.run });
    if (isOpen && current?.idempotencyKey !== undefined && current.request !== undefined) {
      const { idempotencyKey, request } = current;
      const at = selection;
      const stopped: StoppedMessage = { idempotencyKey, request,
        ...(current.versionOf === undefined ? {} : { versions: current.versions ?? [current.versionOf] }) };
      keepStoppedMessage(storage, scope, stopped);
      settle(stopped, (run) => {
        if (origin === undefined || at !== selection || state.reference !== origin.reference) return;
        const { request: _, ...known } = current;
        const shown = { ...withRun(known, run.run_id, run.conversation_id), runId: run.run_id };
        record(shown, { run });
        startFollow(shown, settledRun(run) ? "end" : "watch");
        publish();
      });
    }
    publish();
    // `unavailable` comes first, so refused Skills do not go back.
    if (noSkills) notify(() => origin?.unavailable?.());
    if (origin !== undefined) notify(origin.onReturned);
    else if (current !== undefined && current.versionOf === undefined) {
      notify(() => onMessageBack(current.message, noSkills ? []
        : current.request?.create_agent_run_input.skill_selections ?? []));
    }
    // The shown path is old, or this page has no earlier turn: the newest path shows.
    const conversationId = current?.conversationId ?? current?.branchedFrom?.conversationId;
    if (!closed && !leaves && (moved || origin === undefined) && conversationId !== undefined) {
      void open(conversationId, CONVERSATION_OPEN_FAILED_SENTENCE, { after: status });
    }
  };

  /** 停止 of a message that waits for the save, or of a send with no answer. `leaves` as in `endSend`. */
  const stop = (leaves = false) => {
    if (closed) return;
    if (attempt !== undefined) endSend(attempt, { status: "", open: true, leaves });
    else if (held !== undefined) {
      const returned = takeHeld();
      change({ shownSend: undefined });
      returned();
    }
  };

  /** Sends the request of `current` until the Server answers. The key gives one Run (ADR 0159). */
  const sendUntilAnswered = async (sent: Attempt, current: RequestReference & { idempotencyKey: string;
    request: CreateAgentRunRequest }, first: boolean) => {
    const end = await untilAnswered(async (limitMs) => {
      const admitted = await createAgentRun({ baseUrl, projectId: scope.project_id, request: current.request,
        idempotencyKey: current.idempotencyKey,
        fetchImpl: limitedFetch(stoppedFetch(fetchImpl, sent.request.signal), limitMs, () => {}) });
      if (admitted.project_scope.owner_user_id !== scope.owner_user_id
        || admitted.project_scope.project_id !== scope.project_id
        || (current.conversationId !== undefined && admitted.conversation_id !== current.conversationId)) {
        throw new NoAnswerError("Run admission Scope mismatch");
      }
      return admitted;
    }, { signal: sent.loop.signal, timers, network: page, first });
    // After the end of the module, the record in the storage sends the request again in the next one.
    if (end === undefined) return;
    if ("error" in end) {
      const { error } = end;
      const isVersion = current.versionOf !== undefined;
      const refusal: Refusal = !isVersion && skillSelectionUnavailable(error)
        ? { sentence: SKILL_UNAVAILABLE_SENTENCE, moved: false, reads: "skills" }
        // Another tab with this record stopped the message and closed its key.
        : nothingApplied(error) ? { sentence: "", moved: false, reads: "command" }
        : (isVersion ? versionRefusal(error) : messageRefusal(error))
          ?? { sentence: isVersion ? REGENERATE_FAILED_SENTENCE : SEND_FAILED_SENTENCE, moved: false, reads: "command" };
      const noSkills = refusal.reads === "skills" && !isVersion;
      // The refusal is of this copy only, so an earlier copy can have a Run.
      endSend(sent, { status: refusal.sentence, moved: refusal.moved, noSkills,
        open: !end.first || commandRefusalCode(error) === undefined,
        sending: !refusal.moved && sent.origin !== undefined });
      if (refusal.moved) return;
      await refused(error, refusal.reads);
      if (sent.origin !== undefined) change({ sending: false });
      return;
    }
    attempt = undefined;
    const { effect: { run_id: runId }, conversation_id: conversationId } = end.answer;
    const { request: _, ...known } = current;
    const admitted = { ...withRun(known, runId, conversationId), runId };
    record(admitted, { trying: false });
    const reading = startFollow(admitted, "idle").read("share");
    publish();
    // The Run exists, so its references go from the composer also after the end of the module.
    notify(() => clearDraft(current.referenceKeys ?? []), "evenAfterClose");
    notify(() => sent.origin?.onAdmitted());
    await reading;
    change({ sending: false });
  };

  const send = (input: SendInput): boolean => {
    const { message, chapterId, onAdmitted, onRecorded, onReturned, regenerate, selected } = input;
    if (closed || chapterId === undefined || !input.canSubmit || !input.available || state.sending
      || state.opening !== undefined || unresolved(state)
      || (regenerate === true ? !regenerable(state) : message.length === 0)) return false;
    addressTaken = true;
    const exchangeInput = { ...input, chapterId };
    const exchange = nextExchange(exchangeInput);
    // A send after the save takes over the exchange of its held message, which already followed the newest message.
    const takesOver = held !== undefined;
    held = undefined;
    const steps = { onAdmitted, onReturned, unavailable: selected?.unavailable };
    const sent: Attempt = { loop: new AbortController(), request: new AbortController(),
      origin: { reference: state.reference, run: state.run, ...steps } };
    attempt = sent;
    set({ sending: true, trying: true, status: "", failure: undefined, shownSend: exchange });
    const firstRequest = async () => {
      // The caller takes the message from the composer first, and the key of a stopped message closes.
      const stopped = settling === undefined ? readStoppedMessage(storage, scope) : undefined;
      if (stopped !== undefined) settle(stopped);
      await settling;
      if (closed || attempt !== sent) return;
      const { reference, run } = state;
      const idempotencyKey = uuidV7(cryptoImpl);
      // The close of the key can show the Run of the stopped message, which this message then follows.
      const next: RequestReference = { scope, correlationId: uuidV7(cryptoImpl), idempotencyKey,
        ...(regenerate === true ? exchange : { ...nextExchange(exchangeInput), sentAt: exchange.sentAt! }) };
      const request = requestOf(next, reference?.runId, input);
      const current = { ...next, idempotencyKey, request };
      // Only this write must pass: without the record, a reload cannot go on with the send.
      try {
        store(current);
      } catch {
        endSend(sent, { open: false, status: regenerate === true ? REGENERATE_FAILED_SENTENCE : SEND_FAILED_SENTENCE });
        return;
      }
      sent.current = current;
      sent.origin = { reference, run, ...steps };
      set({ reference: current, run: undefined, shownSend: undefined,
        ...(regenerate === true ? { stopped: undefined } : {}) });
      const answered = sendUntilAnswered(sent, current, true);
      publish();
      notify(() => onRecorded?.(), "evenAfterClose");
      await answered;
    };
    void firstRequest().catch(reportError);
    publish();
    if (!takesOver) notify(() => onNewExchange("send"));
    return true;
  };

  let storedRuns: readonly (string | undefined)[] = [];
  return {
    snapshot: () => shown,
    isStored: (runId) => runId !== undefined && storedRuns.includes(runId),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (closed) return;
      // A change of the memory wins over the storage.
      const stored = storage.getItem(key);
      const taken = !changed && stored !== created;
      if (taken) set({ reference: readReference(stored, scope) });
      storedRuns = state.reference?.history?.map((exchange) => exchange.runId) ?? [];
      page.addEventListener("pagehide", hide);
      page.addEventListener("pageshow", show);
      const stopped = readStoppedMessage(storage, scope);
      if (stopped !== undefined) settle(stopped);
      if (state.reference === undefined) {
        storedReadDone = true;
        openAddress();
        if (taken) publish();
        return;
      }
      // The open of the address finished before `start`, and its follow reads the Run of the opened Conversation.
      if (addressTaken && follow?.correlationId === state.reference.correlationId) {
        storedReadDone = true;
        if (taken) publish();
        return;
      }
      readOldRuns(state.reference);
      const { runId, idempotencyKey, request } = state.reference;
      if (runId === undefined) {
        // The send of an earlier page view has no answer. It takes the place of the address, and goes on.
        addressTaken = true;
        storedReadDone = true;
        const current = state.reference;
        attempt = { current, loop: new AbortController(), request: new AbortController() };
        if (idempotencyKey === undefined || request === undefined) {
          // A record of an earlier release has no request to send again.
          endSend(attempt, { status: "", open: false });
          return;
        }
        set({ sending: true, trying: true });
        void sendUntilAnswered(attempt, { ...current, idempotencyKey, request }, false).catch(reportError);
        publish();
        return;
      }
      const started = startFollow({ ...state.reference, runId }, "idle");
      // A read that `pagehide` ended is neither an answer nor a failure, so the open of the address waits for the read
      // of `pageshow` (#2166). A closed or replaced follow gives "none" and ends the wait.
      const first = (): void => void started.read("share").catch(() => "failure" as const).then((outcome) => {
        if (outcome === "none" && pageHidden && follow?.follow === started) return first();
        storedReadDone = true;
        openAddress();
      });
      first();
      // The Run read starts before the subscribers get the taken record (rule 2 of #2150).
      if (taken) publish();
    },
    openAddressed(conversationId) {
      if (addressed !== undefined) return;
      addressed = conversationId;
      if (storedReadDone) openAddress();
    },
    select: (conversationId) => void open(conversationId, CONVERSATION_OPEN_FAILED_SENTENCE, { chosen: true }),
    send,
    stop: () => { stop(); },
    hold(input) {
      if (closed || state.sending || state.opening !== undefined || unresolved(state)
        || (input.regenerate === true ? !regenerable(state) : input.message.length === 0)) {
        return undefined;
      }
      addressTaken = true;
      const exchange = nextExchange(input);
      held = { exchange, onReturned: input.onReturned };
      // As at the click of a send, the sentence of an earlier step goes.
      change({ shownSend: exchange, status: "" });
      notify(() => onNewExchange("send"));
      return () => {
        if (held?.exchange === exchange) held = undefined;
        if (state.shownSend === exchange) change({ shownSend: undefined });
      };
    },
    showVersion(runId) {
      const { reference } = state;
      const conversationId = reference?.conversationId;
      // A turn of another Conversation of a branch has no version.
      const turn = [...reference?.history ?? [], reference].find((exchange) => exchange?.runId === runId
        || exchange?.versions?.includes(runId) === true);
      if (closed || conversationId === undefined || reference?.conversationChoice !== undefined
        || (turn !== undefined && turn !== reference && turn.conversationId !== conversationId)) return;
      void open(conversationId, VERSION_READ_FAILED_SENTENCE, { through: runId, chosen: true });
    },
    newConversation() {
      if (closed || exitsLocked(state) || state.opening !== undefined) return;
      stop(true);
      const { reference } = state;
      if (closed || reference === undefined) return;
      addressTaken = true;
      // A branch view can have no Run read (ADR 0140), so it goes from the memory and the storage.
      if (reference.conversationChoice === "branch") {
        keep(undefined, { run: undefined, status: "", failure: undefined, openFailed: false, shownSend: undefined });
      } else {
        const { branchedFrom: _branch, ...kept } = reference;
        keep({ ...kept, conversationChoice: "new" }, { status: "", shownSend: undefined });
      }
    },
    branch(runId) {
      const { reference } = state;
      if (closed || reference === undefined || !branchOpen(state)) return;
      const view = branchView(reference, recordRun(state), runId, uuidV7(cryptoImpl));
      if (view === undefined) return;
      addressTaken = true;
      // The new identity is in each mark from now, so the answers and the controls of the earlier record change nothing.
      // The view shows its turn from the data of the page, with no request. A reload reads its Run.
      keep(view, { run: undefined, status: "", failure: undefined });
      startFollow({ ...view, runId }, "end");
    },
    runControl(runId) {
      const from = mark();
      // A control of a Run is of the record only while the record shows that Run with no choice: a branch view and the
      // empty view of 新对话 take none.
      const own = () => shows(from) && (runId === undefined
        || (state.reference?.runId === runId && state.reference.conversationChoice === undefined));
      return {
        shown: () => shows(from),
        selected: own,
        // A run control gets a Run read that started after its command. After a failed read, its sentence about the
        // message shows in place of the failure sentence until the next outcome of the follow.
        refresh: async () => {
          if (!own() || await followOf(state.reference).read("fresh") !== "failure") return;
          change({ failure: state.failure && { ...state.failure, yielded: true } });
          throw new Error("The Run read after the run control failed.");
        },
      };
    },
    holdControl(held) {
      if (!closed && state.controlHeld !== held) change({ controlHeld: held });
    },
    retainGuidance(steeringInputId, labels, references) {
      const latest = state.reference;
      if (closed || latest === undefined || (labels.length === 0 && references.length === 0)) return;
      keep({ ...latest, guidance: [...latest.guidance ?? [], { steeringInputId, labels, references }] });
    },
    setStatus: (status) => change({ status }),
    close() {
      closed = true;
      // A request on its way stays: it can still reach the Server. The next module sends it again.
      attempt?.loop.abort();
      ending.abort();
      selection += 1;
      follow?.follow.close();
      follow = undefined;
      page.removeEventListener("pagehide", hide);
      page.removeEventListener("pageshow", show);
      held = undefined;
    },
  };
}

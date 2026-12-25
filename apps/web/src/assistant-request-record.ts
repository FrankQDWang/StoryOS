import {
  activityStream, createAgentRun, createProjectCommandChallenge, digestCreateAgentRun, getAgentRun, getManuscriptTree,
  getProposal, RELEASE_1_OPERATIONS, watchAgentRun,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AgentRunResultInspect, CreateAgentRunRequest, CreateAgentRunResponse, GetAgentRunResponse, ProjectAssistanceModel,
  ProjectConversationRun, ProjectScope, ProseChangeLocationInspect, SelectionReference, SkillPackageReference,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import {
  CONVERSATION_TOO_LONG_SENTENCE, DESTINATION_REFUSED_SENTENCE, NO_RESULT_SENTENCE, PREVIOUS_REQUEST_UNRESOLVED_SENTENCE,
  RESEARCH_SYNTHESIS_SENTENCE, RESEARCH_TOOL_UNAVAILABLE_SENTENCE, endedRun, proposalSentence, runResults, settledRun,
  keptRun, nextAnswer, readTextGrew, type ShownAnswer, stoppedWithoutResult, failedCallLines, type ShownRun,
} from "./assistant-run-outcome.ts";
import { branchView } from "./assistant-path.ts";
import { canonicalValue } from "./canonical-value.ts";
import { createChallengeAdmissionWait, type ChallengeAdmissionTimers, type ChallengeAdmissionWait }
  from "./challenge-admission-wait.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { chosenEffort } from "./reasoning-effort-choice.ts";
import {
  readConversationRows, readNewestRun, type BranchPoint, type ConversationRows, type OpenedConversation,
} from "./project-conversation-read.ts";
import { proposalLocatorOf, type ProposalLocator } from "./proposal-read-cache.ts";
import {
  REGENERATE_FAILED_SENTENCE, VERSION_READ_FAILED_SENTENCE, messageRefusal, shownVersions, versionExchange,
  earlierVersion, versionRefusal, withRun,
} from "./assistant-versions.ts";
import {
  ENDED_FOLLOW, RESULT_UNCONFIRMED_SENTENCE, failureOf, followRequest, hearing,
  type Follow, type FollowTimers, type PageEvents,
} from "./run-watch.ts";
import { SKILL_UNAVAILABLE_SENTENCE, skillSelectionUnavailable } from "./skill-selection.ts";
import { isProjectDeleted } from "./project-deleted.ts";
import { oldMemoryWrites } from "./memory-writes.ts";

const CONVERSATION_NOT_FOUND_SENTENCE = "找不到这段对话。";
const CONVERSATION_OPEN_FAILED_SENTENCE = "无法打开这段对话，请稍后再试。";
/** The follow found no Run of the request, and sends no request until a reload of the page. */
const RESULT_PENDING_SENTENCE = "请求结果仍待确认。你可以重新加载页面，或开始新对话。";
/** The sentence of a send that stopped before its command went. */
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
  /** The key and the Snapshot of a request of this browser session. A Conversation that the panel opened from the
   * Host has neither, because its Runs have their identities. */
  idempotencyKey?: string;
  snapshotId?: string;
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
  /** The time of the message of the earlier version of a 重新生成, which shows again when the 重新生成 has no Run. */
  earlierSentAt?: string;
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
};

/** The snapshot of a panel with no Project. */
export const NO_REQUEST: RequestSnapshot = { reference: undefined, shownSend: undefined, run: undefined, textGrew: false,
  answer: 0, status: "",
  sending: false, opening: undefined, openFailed: false, unresolved: false, exitsLocked: false, regenerable: false,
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
   * Runs one time when the send ends with no admission: a failure, a refusal, or no answer. The message, its
   * references, and its Skills then go back into the composer (ADR 0123).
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
   * Ends the follow, the Command Challenge wait, and each answer that is in progress. The end is final. Gives true when
   * a sent or held message has no command yet: none goes after the end. The next call gives false.
   */
  close(): boolean;
}

/** The late answer of the send of a module that ended: the admission, a refusal, or a sentence with no change. */
type LateAnswer = { correlationId: string } & (
  | { kind: "admitted"; runId: string; conversationId: string }
  | { kind: "refused"; previous: RequestReference | undefined; run: GetAgentRunResponse | undefined; status: string;
    error: unknown; cause: "skills" | "command"; moved: boolean; message: string | undefined }
  | { kind: "sentence"; status: string });

// The open module of each stored record of a page, by its storage and its key, from `start` to `close`. An ended
// module gives the late answer of its send to it (#2155).
const openModules = new WeakMap<object, Map<string, (late: LateAnswer) => boolean>>();

export function proseRequestKey(scope: ProjectScope): string {
  return `prose_request:${scope.owner_user_id}:${scope.project_id}`;
}

/** Each status of a Run. A stored exchange with another status is not valid. */
const RUN_STATUSES: readonly unknown[] = [
  "queued", "claimed", "waiting", "paused", "completed", "refused", "cancelled",
] satisfies readonly GetAgentRunResponse["status"][];

const isTime = (value: unknown) => value === undefined
  || (typeof value === "string" && !Number.isNaN(Date.parse(value)));

/**
 * `value` with no `sentAt` and no `earlierSentAt` that is not a time: the message then shows no time, and the record
 * stays.
 */
function withTime<T extends { sentAt?: string; earlierSentAt?: string }>(value: T): T {
  const { sentAt, earlierSentAt, ...kept } = value;
  if (isTime(sentAt) && isTime(earlierSentAt)) return value;
  return { ...kept, ...(isTime(sentAt) ? { sentAt } : {}), ...(isTime(earlierSentAt) ? { earlierSentAt } : {}) } as T;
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
      || (ref.snapshotId === undefined ? ref.runId === undefined : !UUID.test(ref.snapshotId))
      || (ref.runId !== undefined && !UUID.test(ref.runId))
      || (ref.opened !== undefined && (ref.opened === null || typeof ref.opened !== "object"
        || ![ref.opened.conversationId, ref.opened.firstRunId].every((value) => UUID.test(value))
        || typeof ref.opened.truncated !== "boolean"))
      || (ref.conversationId !== undefined && !UUID.test(ref.conversationId))
      || (ref.conversationChoice !== undefined && ref.conversationChoice !== "new"
        && ref.conversationChoice !== "branch")
      || (ref.branchedFrom !== undefined && (ref.branchedFrom === null || typeof ref.branchedFrom !== "object"
        || !UUID.test(ref.branchedFrom.conversationId) || !UUID.test(ref.branchedFrom.runId)))
      // A branch view has no key and no Snapshot. Its Run, its Conversation, its branch point, and its shown Run are
      // there as IDs and agree, and its Run is no earlier turn. As for the Runs of the history turns, the form of the
      // shown Run is not checked. No other record has a shown Run.
      || (ref.conversationChoice === "branch" && (ref.branchedFrom?.runId !== ref.runId
        || ref.branchedFrom?.conversationId !== ref.conversationId
        || ref.shownRun?.run_id !== ref.runId || ref.shownRun?.conversation_id !== ref.conversationId
        || ref.idempotencyKey !== undefined || ref.snapshotId !== undefined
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

function runFromActivity(body: string, ref: RequestReference): string | undefined {
  for (const block of body.split("\n\n")) {
    const line = block.split("\n").find((part) => part.startsWith("data: "));
    if (line === undefined) continue;
    try {
      const event: unknown = JSON.parse(line.slice(6));
      if (event === null || typeof event !== "object") continue;
      const item = event as {
        event_kind?: string;
        correlation_id?: string;
        project_scope?: ProjectScope;
        payload?: { run_id?: string };
      };
      if (item.event_kind === "agent_run_created"
        && item.correlation_id === ref.correlationId
        && item.project_scope?.owner_user_id === ref.scope.owner_user_id
        && item.project_scope.project_id === ref.scope.project_id
        && UUID.test(item.payload?.run_id ?? "")) return item.payload?.run_id;
    } catch {
      continue;
    }
  }
  return undefined;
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
  opening: OpeningConversation | undefined;
  openFailed: boolean;
  /**
   * True after the last search of the Activity for the record finished with no Run, or stopped, while no send waits
   * (#2177), also for the earlier version of a 重新生成 with no Run. A search that starts, a found Run ID, and each other
   * record make it false (`set`).
   */
  notFound: boolean;
  /** True while a run control of the composer waits for its answer or holds a message to send again. */
  controlHeld: boolean;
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
 * True when the shown path ends at a Run of the shown Conversation that the Server counts as ended, and no step works.
 */
const regenerable = (state: State) => {
  const { reference } = state;
  const run = recordRun(state);
  return reference?.runId !== undefined && reference.conversationId !== undefined
    && reference.conversationChoice === undefined && run?.run_id === reference.runId
    && run.conversation_id === reference.conversationId && endedRun(run) && !state.sending
    && state.opening === undefined && !unresolved(state);
};
/**
 * True when a branch can start now (ADR 0140): the record has its result, no send and no open works, and no run control
 * waits or holds a message, so no control goes into the view (#2408).
 */
const branchOpen = (state: State) => state.reference !== undefined && state.reference.conversationChoice !== "new"
  && !state.sending && state.opening === undefined && state.shownSend === undefined && !unresolved(state)
  && !state.controlHeld;
/**
 * True while the record refuses `新对话` and a selection: it is not resolved, and it is not a record that the search did
 * not find (#2177). A record whose Run works keeps the refusals.
 */
const exitsLocked = (state: State) => unresolved(state) && !state.notFound;
/** What the panel shows of `state`. A failure sentence of the follow replaces the status while it is of the record. */
const snapshotOf = (state: State): RequestSnapshot => {
  const { reference, shownSend, status, failure, sending, opening, openFailed } = state;
  return { reference, shownSend, run: recordRun(state), textGrew: state.run !== undefined && state.textGrew,
    answer: state.answer.place, sending, opening, openFailed, unresolved: unresolved(state),
    exitsLocked: exitsLocked(state), regenerable: regenerable(state) && shownSend === undefined,
    branchOpen: branchOpen(state),
    status: failure !== undefined && failure.yielded === undefined && failure.correlationId === reference?.correlationId
      ? failure.sentence : status };
};

export function createAssistantRequestRecord({
  scope, baseUrl, fetchImpl, cryptoImpl, timers, challengeTimers, page, onAnswer, onOpenedProposal, onNewExchange,
  clearDraft, onRefused, reportError, onMessageBack,
}: {
  scope: ProjectScope;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** The timers of the follow, and of the Command Challenge wait when `challengeTimers` is absent. */
  timers: FollowTimers;
  challengeTimers?: ChallengeAdmissionTimers | undefined;
  page: RequestPage;
  /** Gets each Run answer that the module applies, for the drawer of a Subrun (ADR 0112). */
  onAnswer: () => void;
  /** Gets each Proposal of a Run read, with the Proposal state of its change location. */
  onOpenedProposal: (locator: ProposalLocator, state: string) => void;
  /** Runs when the panel must show the newest message: at the start of an open, and at the click of a send. */
  onNewExchange: (cause: "open" | "send") => void;
  /** Removes the references with these draft keys from the composer: the Host admitted their Run. */
  clearDraft: (keys: readonly string[]) => void;
  /**
   * Runs after the Server refused the command of a send, after the status sentence: in the module of the send, or in
   * the open module that shows the earlier record after a late refusal (#2155).
   */
  onRefused: (error: unknown, cause: "skills" | "command") => Promise<void>;
  /** Gets each error of a callback or of a subscriber. The error does not undo or stop the step that called it. */
  reportError: (error: unknown) => void;
  /** Puts the message of a late refused send back into the composer of this module (#2155). */
  onMessageBack: (message: string) => void;
}): AssistantRequestRecord {
  const storage = page.sessionStorage;
  const key = proseRequestKey(scope);
  const created = storage.getItem(key);
  let state: State = { reference: readReference(created, scope), shownSend: undefined, run: undefined, textGrew: false,
    answer: { place: 0 }, status: "",
    failure: undefined, sending: false, opening: undefined, openFailed: false, notFound: false, controlHeld: false };
  // True after the first change of the memory. Before it, `start` takes a stored record that a late answer changed.
  let changed = false;
  let shown: RequestSnapshot = snapshotOf(state);
  const listeners = new Set<() => void>();
  // The number of the last Conversation selection. A later selection and the end of the module win.
  let selection = 0;
  // The status of the record before the first open of a chain of selections, which a later open of the chain keeps.
  let statusBeforeOpen = "";
  // The follow of the record: the one owner of its Run reads and of its Run Watch (ADR 0112). A change of the record
  // closes it, and so does the end of the module.
  // `stopped`: the follow stopped after a failure (#2081), so it reads no more.
  let follow: { correlationId: string; follow: Follow; from: { selection: number; correlationId: string };
    stopped: boolean } | undefined;
  // The read of the source of each Proposal revision that a Run revised, as `{project}:{proposal}@{revision}`. A
  // revision and its source do not change, so a later Run read of the same revision reads no Proposal (#2072). A
  // failed read goes, so the next Run read reads again.
  const revisedSources = new Map<string, Promise<RevisedSource>>();
  // The last outcome of the follow: an applied answer or a failure. The Proposal reads of an answer change the state
  // only while that answer is the last outcome.
  let lastOutcome: object | undefined;
  // The correlation ID of the record of the last applied answer.
  let answeredRecord: string | undefined;
  // The message that waits for the automatic save, while the panel shows its exchange (`hold`).
  let held: { exchange: ShownSend; onReturned: () => void } | undefined;
  /** The held message goes, and gives the step that tells the composer when the exchange went with no send. */
  const takeHeld = () => {
    const taken = held;
    held = undefined;
    return () => { if (taken !== undefined) notify(taken.onReturned); };
  };
  // A send waits for the Retry-After of a Command Challenge rate limit. The end of the module ends the wait (#1679).
  let admission: ChallengeAdmissionWait | undefined;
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
  // The record that the last send started from, by its correlation ID.
  let sendBase: string | undefined;
  // True from the start of a send until its command goes or its message goes back.
  let commandWaits = false;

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
  /** The record is no more "not found": its flag and the sentence of an empty search go (#2177). */
  const leaveNotFound = (): Partial<State> => !state.notFound ? {}
    : { notFound: false, ...(state.status === RESULT_PENDING_SENTENCE ? { status: "" } : {}) };
  /** Changes the state and the snapshot (rule 5) with no publish. After the end, it changes nothing (rule 3). */
  const set = (changes: Partial<State>) => {
    if (closed) return;
    changed = true;
    // Another record has no outcome of a search yet, and a found Run ID ends "not found".
    const reference = "reference" in changes ? changes.reference : state.reference;
    const next: Partial<State> = reference?.correlationId !== state.reference?.correlationId
      || (reference?.runId !== undefined && state.reference?.runId === undefined) ? { ...leaveNotFound(), ...changes }
      : changes;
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
   * After the end of the module, the late answer of a send goes to the open module of the Project when that module
   * shows the record of the send (#2155). Else it changes the stored record only while it is the record of that send,
   * and each later change of that record stays.
   */
  const settleLate = (late: LateAnswer) => {
    if (openModules.get(storage)?.get(key)?.(late) === true || late.kind === "sentence") return;
    const stored = readReference(storage.getItem(key), scope);
    if (stored?.correlationId !== late.correlationId) return;
    try {
      store(late.kind === "admitted" ? withRun(stored, late.runId, late.conversationId) : late.previous);
    } catch {
      // The next module reads the Run of the stored record again.
    }
  };
  /**
   * A stored record from before ADR 0130 keeps Runs with Memory writes that have no entry and no type, and a stored
   * record from before the Run Timeline keeps Runs with no start time, no Run Timeline, and no place for their Steering
   * Inputs (ADR 0143). The module reads each such Run of the history again one time, and the exchange then shows the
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
    try {
      await onRefused(error, cause);
    } catch (failure) {
      reportError(failure);
    }
  };
  /**
   * Does for the late answer of a send of an ended module what that module does for it while it is open, when this
   * module shows the record of that send. Gives false when this module does not show that record.
   */
  const adopt = (late: LateAnswer): boolean => {
    const current = state.reference;
    // `close` takes the module from the list, so an ended module gets no late answer.
    if (current?.correlationId !== late.correlationId) return false;
    // The author left the record at the start of a selection, so the late answer changes nothing, also in the storage.
    if (state.opening !== undefined) return true;
    // The sentence is the last outcome of the send, so it replaces a failure sentence of the search.
    if (late.kind === "sentence") change({ failure: undefined, status: late.status });
    else if (late.kind === "refused") {
      keep(late.previous, { run: late.run, status: late.status });
      // As in the module of the send: a 409 reads the newest path and gives the message back.
      if (closed) return true;
      const conversationId = late.previous?.conversationId;
      // As in the module of the send, the refused message goes back before the draft of the composer. Its Skills do not.
      if (late.message !== undefined) notify(() => onMessageBack(late.message!));
      if (!late.moved) void refused(late.error, late.cause);
      else if (conversationId !== undefined) {
        void open(conversationId, CONVERSATION_OPEN_FAILED_SENTENCE, { after: late.status });
      }
    }
    else if (current.runId !== late.runId || current.conversationId !== late.conversationId) {
      const acknowledged = withRun(current, late.runId, late.conversationId);
      record(acknowledged);
      // A Run that the search found has its read or its retry in the follow already. A search in progress ends, so
      // its failure does not stop the follow of the admitted Run.
      if (current.runId === undefined) void followOf(acknowledged).read("fresh");
      publish();
    }
    return true;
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
   * A 重新生成 with no Run: the record is its earlier version at once, with its exits, and the path through it is read.
   * A failed read leaves the earlier version with the sentence. Gives false for another record or while a send waits.
   */
  const toEarlierVersion = (current: RequestReference): boolean => {
    const { versionOf, conversationId } = current;
    if (versionOf === undefined || conversationId === undefined || current.runId !== undefined || state.sending) {
      return false;
    }
    // The search found no Run of the version, so the exits of the earlier version stay open before its Run read.
    record(earlierVersion(current, uuidV7(cryptoImpl)), { failure: undefined, run: undefined, notFound: true });
    void open(conversationId, REGENERATE_FAILED_SENTENCE, { through: versionOf, after: REGENERATE_FAILED_SENTENCE });
    return true;
  };

  /**
   * The Run read of a step of the follow of the record of `from`. When the record has no Run ID, the read first
   * searches the Activity for it. A found Run ID goes into the record, and the same step reads the Run. Gives
   * `undefined` when no Run was found, also for a record with no Snapshot ID, which has nothing to search with.
   */
  const readRun = async (from: Mark, signal: AbortSignal) => {
    let current = recordOf(from);
    if (current === undefined) return;
    let runId = current.runId;
    if (runId === undefined) {
      // The outcome of the follow is no Run, so its sentence replaces a failure sentence. While a send waits, its
      // command can still arrive, so the record is not "not found" (#2177).
      const none = (): undefined => {
        if (current !== undefined && toEarlierVersion(current)) return undefined;
        change(state.sending ? { failure: undefined }
          : { failure: undefined, status: RESULT_PENDING_SENTENCE, notFound: true });
        return undefined;
      };
      if (current.snapshotId === undefined) return none();
      const search = activityStream({
        baseUrl, fetchImpl, signal, projectId: current.scope.project_id, snapshotId: current.snapshotId,
        protocolRelease: "storyos.public.release.1",
      });
      // The exits close in the step that starts the search, so a call after it is refused. The subscribers get that
      // after the follow keeps the read (rule 2 of #2150).
      const left = state.notFound;
      if (left) set(leaveNotFound());
      await Promise.resolve();
      if (left) publish();
      const body = await search;
      current = recordOf(from);
      if (signal.aborted || current === undefined) return;
      // The admission can give the Run ID during the search, so an empty search is final only for a record with none.
      runId = current.runId ?? runFromActivity(body, current);
      if (runId === undefined) return none();
      if (current.runId === undefined) {
        // The Run read starts before the subscribers get the Run ID.
        record(withRun(current, runId));
        const read = getAgentRun({ baseUrl, fetchImpl, signal, projectId: scope.project_id, runId });
        publish();
        return await read;
      }
    }
    return await getAgentRun({ baseUrl, fetchImpl, signal, projectId: scope.project_id, runId });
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
    answeredRecord = current.correlationId;
    record(current, { failure: undefined, run, textGrew: readTextGrew(result, state.run),
      answer: nextAnswer(state.run, state.answer, result),
      status: state.status === RESULT_PENDING_SENTENCE || state.status === RESULT_UNCONFIRMED_SENTENCE ? "" : state.status });
    // A passed Proposal read changes no status, and `showProposals` throws no failure when this answer is not the last
    // outcome.
    void showProposals(current, result, last).catch(() => change({ status: RESULT_UNCONFIRMED_SENTENCE }));
    publish();
    // The drawer of a Subrun gets each Run answer now, before the outcome of its read (ADR 0112).
    notify(onAnswer);
    // The Run exists, so its references go from the composer also after a lost acknowledgement.
    notify(() => clearDraft(current.referenceKeys ?? []), "evenAfterClose");
  };

  /**
   * Starts the follow of the record `current` (ADR 0112). Each answer must be of the Project, the Run, and the
   * Conversation of the record that the module shows at that moment, in the Conversation selection of the start. Else
   * it changes nothing.
   */
  const startFollow = (current: RequestReference, start: "watch" | "idle" | "end"): Follow => {
    follow?.follow.close();
    const from = { selection, correlationId: current.correlationId };
    const started = followRequest({
      page, timers, start, hidden: pageHidden,
      read: (signal) => readRun(from, signal),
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
        const { sentence, again } = failureOf(error);
        if (!again && follow?.from === from) follow.stopped = true;
        const request = recordOf(from);
        if (!again && request !== undefined && toEarlierVersion(request)) return;
        // A stopped search reads no more (#2081), so the exits of a record with no Run ID open (#2177). While a send
        // waits, the end of the send decides, and each sentence of the send shows in place of a failure of the record
        // that the send started from.
        const yielded = state.sending && current.correlationId === sendBase;
        change({ failure: { correlationId: current.correlationId, sentence, ...yielded ? { yielded: true } : {} },
          ...(!again && !state.sending && recordOf(from) !== undefined && recordOf(from)?.runId === undefined
            ? { notFound: true } : {}) });
      },
    });
    follow = { correlationId: current.correlationId, follow: started, from, stopped: false };
    return started;
  };
  /**
   * The follow of the record `current`. The start, the send, and the open of a Conversation start it, and no later
   * caller starts one. A record with no follow, or a closed follow, sends no request.
   */
  const followOf = (current: RequestReference | undefined) => current !== undefined
    && follow?.correlationId === current.correlationId ? follow.follow : ENDED_FOLLOW;

  /**
   * Opens a Conversation of the Project from the Host (ADR 0094). From the selection, the module shows the exchanges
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
    if (closed) return;
    if (!UUID.test(conversationId) || state.sending || exitsLocked(state)) {
      change({ status: failure });
      return;
    }
    if (chosen) addressTaken = true;
    selection += 1;
    const from = mark();
    if (state.opening === undefined) statusBeforeOpen = state.status;
    const returned = takeHeld();
    set({ status: "", openFailed: false, opening: { conversationId, ...(through === undefined ? {} : { through }) },
      shownSend: undefined });
    const options = { scope, baseUrl, fetchImpl, conversationId };
    const reading = readConversationRows({ ...options, ...(through === undefined ? {} : { throughRunId: through }) });
    publish();
    returned();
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
      const next: RequestReference = {
        scope, message: row.author_message, chapterId: row.chapter_id, correlationId: uuidV7(cryptoImpl),
        runId: row.run_id, conversationId, history: openedTurns(read, conversationId),
        opened, ...selectedSkillNames(run), sentAt: row.created_at, ...shownVersions(row.versions),
        ...(read.branchedFrom === undefined ? {} : { branchedFrom: read.branchedFrom }),
      };
      record(next, { opening: undefined, run, textGrew: readTextGrew(run, undefined),
        ...(after === undefined ? {} : { status: after }) });
      // The module applied the answer of the newest Run, so the follow of a Run that works starts with its Run Watch.
      startFollow(next, settledRun(run) ? "end" : "watch");
      answeredRecord = next.correlationId;
      void showProposals(next, run, newOutcome(mark())).catch(() => {});
      publish();
    } catch {
      if (!shows(from)) return;
      // A failed read of a version or of the newest path after a refusal keeps the shown record with `failure`.
      if (pageHidden || through !== undefined || after !== undefined) {
        // The record stays, so its follow applies again in its own state. A stopped follow stays stopped (#2081).
        const kept = follow;
        if (kept !== undefined && kept.correlationId === state.reference?.correlationId) kept.from.selection = selection;
        change({ opening: undefined, ...(!pageHidden ? { status: failure }
          : state.status === "" ? { status: statusBeforeOpen } : {}) });
        // The earlier version of a 重新生成 with no Run has no Run read yet: its follow reads it, so its exits open.
        const shown = state.reference;
        if (shown?.runId !== undefined && state.run === undefined && follow?.correlationId !== shown.correlationId) {
          void startFollow(shown, "idle").read("fresh");
        }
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

  const send = (input: SendInput): boolean => {
    const { message, chapterId, model, chosen, references: sent, selected, onAdmitted, onRecorded, onReturned,
      regenerate } = input;
    if (closed || chapterId === undefined || !input.canSubmit || !input.available || state.sending
      || state.opening !== undefined || unresolved(state)
      || (regenerate === true ? !regenerable(state) : message.length === 0)) return false;
    addressTaken = true;
    const admissionWait = createChallengeAdmissionWait(challengeTimers ?? timers);
    admission = admissionWait;
    const from = mark();
    // The record before the send. A read of its Run during the wait replaces it until the command goes (#2408).
    let { reference: previous, run: previousRun } = state;
    let commandSent = false;
    let sentRecord: string | undefined;
    // True after the admission or after the message went back into the composer.
    let ended = false;
    const giveBack = () => {
      if (ended) return;
      ended = true;
      commandWaits = false;
      notify(onReturned);
    };
    /** Shows the earlier record again with `status`, after the Server refused the command. */
    const restorePrevious = (status: string, error: unknown, cause: "skills" | "command", movedPath = false) => {
      if (closed) {
        settleLate({ kind: "refused", correlationId: sentRecord!, previous, run: previousRun, status, error, cause,
          moved: movedPath, message: current.versionOf === undefined ? current.message : undefined });
      } else keep(previous, { run: previousRun, status });
    };
    const exchange = nextExchange({ message, chapterId, references: sent, selected,
      ...(regenerate === true ? { regenerate } : {}) });
    // A send after the save takes over the exchange of its held message, which already followed the newest message.
    const takesOver = held !== undefined;
    held = undefined;
    const current: RequestReference & { idempotencyKey: string } = {
      scope, correlationId: uuidV7(cryptoImpl), idempotencyKey: uuidV7(cryptoImpl), ...exchange };
    // The sentence of a refusal because the shown path is old: the Conversation is read again after the send.
    let moved: string | undefined;
    // True when the command of a 重新生成 went and got no answer: its Run is searched after the end of the send.
    let lost = false;
    // The send starts its work before the subscribers get `sending` and its exchange (rule 2 of #2150). A failure
    // sentence of a read gives way to each sentence of the send, until the next outcome of the follow: a failure before
    // the send here, and a failure during the send where the follow writes it.
    sendBase = state.reference?.correlationId;
    commandWaits = true;
    set({ sending: true, status: "", shownSend: exchange,
      failure: state.failure && { ...state.failure, yielded: true } });
    const work = (async () => {
      const { references } = sent;
      // A message goes after the last Run of the shown path (ADR 0138).
      const afterRunId = current.conversationId === undefined ? undefined : previous?.runId;
      const request: CreateAgentRunRequest = {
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
          ...(selected === undefined || current.versionOf !== undefined ? {}
            : { skill_selections: selected.references }),
          ...(model === undefined ? {} : { reasoning_effort: chosenEffort(model, chosen) }),
          client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
          security_policy_revision: SECURITY_POLICY_REVISION,
          correlation_id: current.correlationId,
        },
      };
      const commandDigest = await digestCreateAgentRun(request, cryptoImpl);
      // A subscriber of `sending` can end the module (rule 6 of #2150).
      if (!shows(from)) return;
      const treeRead = getManuscriptTree({ baseUrl, fetchImpl, projectId: scope.project_id }).then((tree) => {
        if (tree.project_scope.owner_user_id !== scope.owner_user_id
          || tree.project_scope.project_id !== scope.project_id
          || tree.snapshot.project_scope.owner_user_id !== scope.owner_user_id
          || tree.snapshot.project_scope.project_id !== scope.project_id) {
          throw new Error("Working Target Scope mismatch");
        }
        return tree;
      });
      // A failed tree read ends the send, so the Challenge request does not go again after a rate limit.
      treeRead.catch(() => admissionWait.cancel());
      const [tree, challenge] = await Promise.all([treeRead, admissionWait.retry(() => createProjectCommandChallenge({
        baseUrl, fetchImpl, projectId: scope.project_id,
        request: {
          method: RELEASE_1_OPERATIONS.createAgentRun.method,
          route_template: RELEASE_1_OPERATIONS.createAgentRun.routeTemplate,
          command_schema: request.command_schema,
          canonical_command_digest: commandDigest,
          idempotency_key: current.idempotencyKey,
        },
      }))]);
      // The module ended during the wait for the two answers, so no command goes.
      if (challenge === undefined || !shows(from)) return;
      current.snapshotId = tree.snapshot.snapshot_id;
      if (state.reference !== previous || state.run !== previousRun) {
        // A read of the shown Run answered during the wait: the turn of that Run and a restore take the newest Run.
        ({ reference: previous, run: previousRun } = state);
        const { history } = nextExchange({ message, chapterId, references: sent, selected });
        if (regenerate !== true && history !== undefined) current.history = history;
      }
      // The record and its command are one step, with no callback between them (rule 1 of #2150). Only this write must
      // pass: without the record, a reload cannot find the Run of the command.
      store(current);
      set({ reference: current, run: undefined, shownSend: undefined });
      const command = createAgentRun({
        baseUrl, fetchImpl, projectId: scope.project_id, idempotencyKey: current.idempotencyKey,
        antiForgery: challenge.nonce, request,
      });
      sentRecord = current.correlationId;
      commandSent = true;
      commandWaits = false;
      // The follow of the record lives from here to the end of the record, also after a lost acknowledgement. It
      // starts before the subscribers, so that an end of the module in a subscriber closes it.
      startFollow(current, "idle");
      publish();
      notify(() => onRecorded?.(), "evenAfterClose");
      let admitted: CreateAgentRunResponse;
      try {
        admitted = await command;
      } catch (error) {
        if (historicalAcknowledgementUnavailable(error)) {
          const sentence = { status: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE };
          if (closed) settleLate({ kind: "sentence", correlationId: current.correlationId, ...sentence });
          else change(sentence);
          giveBack();
          return;
        }
        // The message and its references go back into the composer, and the author selects again or sends it.
        if (current.versionOf === undefined && skillSelectionUnavailable(error)) {
          restorePrevious(SKILL_UNAVAILABLE_SENTENCE, error, "skills");
          // A subscriber of the restored record or `unavailable` can end the module (rule 6 of #2150).
          if (closed) return;
          notify(() => selected?.unavailable());
          if (closed) return;
          // `unavailable` came first, so the Skills do not go back.
          giveBack();
          if (closed) return;
          await refused(error, "skills");
          return;
        }
        // The earlier record shows again with the sentence. A 重新生成 has no message to give back.
        const refusal = current.versionOf === undefined ? messageRefusal(error) : versionRefusal(error);
        if (refusal === undefined) throw error;
        restorePrevious(refusal.sentence, error, refusal.reads, refusal.moved);
        if (closed) return;
        giveBack();
        if (closed) return;
        if (refusal.moved) moved = refusal.sentence;
        else await refused(error, refusal.reads);
        return;
      }
      if (admitted.project_scope.owner_user_id !== current.scope.owner_user_id
        || admitted.project_scope.project_id !== current.scope.project_id
        || (current.conversationId !== undefined && admitted.conversation_id !== current.conversationId)) {
        throw new Error("Run admission Scope mismatch");
      }
      ended = true;
      const ids = { runId: admitted.effect.run_id, conversationId: admitted.conversation_id };
      const acknowledged = withRun(current, ids.runId, ids.conversationId);
      if (closed) settleLate({ kind: "admitted", correlationId: current.correlationId, ...ids });
      else record(acknowledged);
      const reading = followOf(acknowledged).read("admission");
      publish();
      // The Run exists, so its references go from the composer also after the end of the module.
      notify(() => clearDraft(current.referenceKeys ?? []), "evenAfterClose");
      notify(onAdmitted);
      await reading;
    })();
    publish();
    if (!takesOver) notify(() => onNewExchange("send"));
    void work.catch(() => {
      if (!commandSent) {
        change({ status: current.versionOf === undefined ? SEND_FAILED_SENTENCE : REGENERATE_FAILED_SENTENCE,
          shownSend: undefined });
      } else if (answeredRecord !== sentRecord) {
        // The sentence of a send with no answer shows only while the module applied no answer of its Run.
        change({ status: RESULT_UNCONFIRMED_SENTENCE });
        lost = current.versionOf !== undefined;
      } else if (!ended) {
        // The module applied an answer of the Run, so the Run exists: for the composer, the send is admitted.
        ended = true;
        notify(onAdmitted);
      }
      giveBack();
    }).finally(() => {
      // A send with no answer whose follow stopped during the wait leaves a record that reads no more (#2177).
      const record = state.reference;
      change({ sending: false, ...(follow?.stopped === true && follow.correlationId === record?.correlationId
        && record.runId === undefined ? { notFound: true } : {}) });
      // The Server refused the message or the 重新生成 because the shown path is old: the newest path shows.
      if (moved !== undefined && record?.conversationId !== undefined) {
        void open(record.conversationId, CONVERSATION_OPEN_FAILED_SENTENCE, { after: moved });
      }
      // The search of the Run of a lost 重新生成 starts in this page (`readRun`).
      if (lost && record?.correlationId === current.correlationId && record.runId === undefined) {
        void followOf(record).read("fresh");
      }
    });
    return true;
  };

  return {
    snapshot: () => shown,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (closed) return;
      // Before the join, a late answer of an ended module changes only the storage (#2155). The read of the storage
      // and the join are one step, with no `await` and no callback between them. A change of the memory wins.
      const stored = storage.getItem(key);
      const taken = !changed && stored !== created;
      if (taken) set({ reference: readReference(stored, scope) });
      const pageModules = openModules.get(storage) ?? new Map<string, (late: LateAnswer) => boolean>();
      openModules.set(storage, pageModules.set(key, adopt));
      page.addEventListener("pagehide", hide);
      page.addEventListener("pageshow", show);
      if (state.reference === undefined) {
        // A late refusal of the first send left no record, so no Run read comes before the address.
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
      const started = startFollow(state.reference, "idle");
      readOldRuns(state.reference);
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
      const { reference } = state;
      if (closed || reference === undefined || exitsLocked(state) || state.sending || state.opening !== undefined) return;
      addressTaken = true;
      const returned = takeHeld();
      // Here an unresolved record is only a record with no Run ID that the search did not find (`exitsLocked`). It goes
      // from the memory and the storage, and the state is the state of a reload with no record (#2177). So does a
      // branch view, which can have no Run read (ADR 0140).
      if (unresolved(state) || reference.conversationChoice === "branch") {
        keep(undefined, { run: undefined, status: "", failure: undefined, openFailed: false, shownSend: undefined });
      } else {
        const { branchedFrom: _branch, ...kept } = reference;
        keep({ ...kept, conversationChoice: "new" }, { status: "", shownSend: undefined });
      }
      returned();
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
      startFollow(view, "end");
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
      selection += 1;
      follow?.follow.close();
      follow = undefined;
      admission?.cancel();
      const pageModules = openModules.get(storage);
      if (pageModules?.get(key) === adopt) pageModules.delete(key);
      if (pageModules?.size === 0) openModules.delete(storage);
      page.removeEventListener("pagehide", hide);
      page.removeEventListener("pageshow", show);
      const waits = commandWaits || held !== undefined;
      commandWaits = false;
      held = undefined;
      return waits;
    },
  };
}

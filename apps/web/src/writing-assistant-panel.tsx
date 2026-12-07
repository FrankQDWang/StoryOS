import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  activityStream, createAgentRun, createProjectCommandChallenge, digestCreateAgentRun,
  getAgentRun, getProposal, getManuscriptTree, getProjectAssistance, listSkills,
  StoryOSProtocolError, watchAgentRun,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AgentRunResultInspect, CreateAgentRunRequest, CreateAgentRunResponse, GetAgentRunResponse,
  GetManuscriptTreeResponse, GetProjectAssistanceResponse, ProjectAssistanceModel, ProjectConversationRun, ProjectScope,
  ProseChangeLocationInspect, SelectionReference, SkillCatalogEntry, SkillPackageReference,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { AnswerText } from "./answer-text.tsx";
import { AssistantComposer } from "./assistant-composer.tsx";
import { RunPreviewChanges, keptRun, shownPreview } from "./assistant-run-preview.tsx";
import { createChallengeAdmissionWait, type ChallengeAdmissionTimers, type ChallengeAdmissionWait }
  from "./challenge-admission-wait.ts";
import {
  CONVERSATION_TOO_LONG_SENTENCE, DESTINATION_REFUSED_SENTENCE, NO_RESULT_SENTENCE,
  PREVIOUS_REQUEST_UNRESOLVED_SENTENCE, RESEARCH_SYNTHESIS_SENTENCE, RESEARCH_TOOL_UNAVAILABLE_SENTENCE,
  USE_RESEARCH_MESSAGE, proposalSentence, runResults, settledRun, toolCallLines,
  stoppedWithoutResult, type ShownRun,
} from "./assistant-run-outcome.ts";
import { ProposalLocationLinks } from "./proposal-location-links.tsx";
import { ENDED_FOLLOW, RESULT_UNCONFIRMED_SENTENCE, type Follow, failureOf, followRequest, hearing }
  from "./run-watch.ts";
import { ProjectConversationList } from "./project-conversation-list.tsx";
import {
  readConversationRows, readNewestRun, type ConversationRows, type OpenedConversation,
} from "./project-conversation-read.ts";
import { ResearchTurn, researchDecision } from "./research-turn.tsx";
import { ManuscriptUseList } from "./manuscript-use-list.tsx";
import { RunPlanList } from "./run-plan-list.tsx";
import { RunResultList } from "./run-result-list.tsx";
import { runAnswers, SubrunList } from "./subrun-list.tsx";
import { SkillUseList } from "./skill-use-list.tsx";
import type { ProposalDestination } from "./proposal-navigation.ts";
import type { ProposalLocator } from "./block-proposal-display.tsx";
import { canonicalValue } from "./canonical-value.ts";
import { mergeReferences } from "./selection-reference.ts";
import {
  clearDraftReferences, draftEntries, draftLabels, sentDraftEntries, setRunReferences,
} from "./selection-reference-draft.ts";
import { refusedWith } from "./refused-command.ts";
import { SKILL_UNAVAILABLE_SENTENCE, skillSelectionUnavailable } from "./skill-selection.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";
import { chosenEffort, keepEffort, readKeptEffort } from "./reasoning-effort-choice.ts";
import type { ProjectReads } from "./project-reads.ts";

const CONVERSATION_NOT_FOUND_SENTENCE = "找不到这段对话。";
const CONVERSATION_OPEN_FAILED_SENTENCE = "无法打开这段对话，请稍后再试。";
const RESULT_LOADING_SENTENCE = "正在读取结果…";
/** The follow found no Run of the request, and waits for `刷新` with no request. */
const RESULT_PENDING_SENTENCE = "请求结果仍待确认。请稍后检查。";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type TranscriptExchange = {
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
};

/**
 * A Conversation that the panel opens: its rows after the Conversation read (ADR 0115). The panel shows it in place
 * of the earlier Conversation, and only the newest selection changes it.
 */
type OpeningConversation = {
  sequence: number;
  conversationId: string;
  read?: ConversationRows;
};

/** The exchange that the panel shows as the current one, with its Run when the panel read it. */
type CurrentExchange = Pick<RequestReference, "message" | "chapterId" | "runId" | "conversationId" | "referenceLabels"
  | "skillNames" | "guidance"> & { run?: GetAgentRunResponse };

/** The labels and the references that one retained steering input added (ADR 0062). */
type GuidanceReferences = { steeringInputId: string; labels: string[]; references: SelectionReference[] };

type RequestReference = {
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
  conversationChoice?: "new";
  history?: TranscriptExchange[];
  /** The references of the message, and their labels for the history. */
  references?: SelectionReference[];
  referenceLabels?: string[];
  /** The draft keys of the references, which go from the composer when the Host admitted the Run. */
  referenceKeys?: string[];
  /** The names of the Skills that the message selected, for their labels. */
  skillNames?: string[];
  guidance?: GuidanceReferences[];
  /** The Conversation that the panel opened from the Host, for its notice lines. */
  opened?: OpenedConversation;
};

/** The references of a message, their labels for the history, and their draft keys. */
export type SentReferences = { references: SelectionReference[]; labels: string[]; keys: string[] };

/** The Skills that a message selects, and the step that removes them when the deployment refuses them. */
export type SentSkills = { references: SkillPackageReference[]; unavailable: () => void };

export type AssistantContext = {
  scope: ProjectScope;
  chapterId?: string;
  tree?: GetManuscriptTreeResponse | undefined;
  canSubmit: boolean;
  /** True when only the automatic save in progress blocks a send. The composer then waits for it (ADR 0108). */
  waitsForSave?: boolean;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** The reads of the open. The first assistance read and the first Skills read of the panel use them (#1937). */
  reads?: ProjectReads | undefined;
};

function storageKey(scope: ProjectScope): string {
  return `prose_request:${scope.owner_user_id}:${scope.project_id}`;
}

function readReference(scope: ProjectScope): RequestReference | undefined {
  const raw = globalThis.sessionStorage?.getItem(storageKey(scope));
  if (raw === null || raw === undefined) return undefined;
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
      || (ref.conversationChoice !== undefined && ref.conversationChoice !== "new")
      || (ref.history !== undefined && (!Array.isArray(ref.history)
        || !ref.history.every((exchange) => exchange !== null && typeof exchange === "object"
          && UUID.test(exchange.requestId) && UUID.test(exchange.conversationId)
          && (exchange.runId === undefined || UUID.test(exchange.runId))
          && typeof exchange.message === "string" && RUN_STATUSES.includes(exchange.status)
          && (exchange.result === undefined || typeof exchange.result === "string"))))) return undefined;
    return ref;
  } catch {
    return undefined;
  }
}

function saveReference(ref: RequestReference): void {
  globalThis.sessionStorage?.setItem(storageKey(ref.scope), JSON.stringify(ref));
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

/** The text of the answer of the model, which the panel shows with Markdown (ADR 0108 section 1), or `undefined`. */
function answerText(run: ShownRun): string | undefined {
  return run.decision.kind === "advisory" ? run.decision.text : undefined;
}

function resultText(run: ShownRun): string | undefined {
  if (stoppedWithoutResult(run)) return NO_RESULT_SENTENCE;
  switch (run.decision.kind) {
    case "advisory":
      return run.decision.text;
    case "prose_change":
      return proposalSentence(run.decision.locations ?? []);
    case "tool_request":
      return toolCallLines(run.decision.calls);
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

/** The names of the Skills that the author selected for a Run that the panel read from the Host (ADR 0089 section 8). */
function selectedSkillNames(run: ShownRun): { skillNames?: string[] } {
  const names = (run.skill_uses ?? []).flatMap((use) => use.provenance === "author_selected" ? [use.name] : []);
  return names.length === 0 ? {} : { skillNames: names };
}

/**
 * One earlier exchange of a Conversation that the panel opened from the Host, from the shown data of its row of the
 * Conversation read (ADR 0115). It has no reference label (ADR 0062).
 */
function openedExchange(row: ProjectConversationRun, conversationId: string): TranscriptExchange & { chapterId: string } {
  const run: ShownRun = {
    run_id: row.run_id, status: row.status, steering_inputs: row.steering_inputs, decision: row.decision,
    results: row.results, unknown_create_successor: row.unknown_create_successor,
    ...(row.skill_uses === undefined ? {} : { skill_uses: row.skill_uses }),
    ...(row.manuscript_uses === undefined ? {} : { manuscript_uses: row.manuscript_uses }),
    ...(row.plan === undefined ? {} : { plan: row.plan }),
    ...(row.subruns === undefined ? {} : { subruns: row.subruns }),
  };
  const result = resultText(run);
  return { requestId: row.run_id, chapterId: row.chapter_id, runId: row.run_id, conversationId,
    message: row.author_message, status: row.status, run, ...selectedSkillNames(run),
    ...(result === undefined ? {} : { result }) };
}

/**
 * The Proposals that a Run shows: each Proposal result of a settled Run. Else each Proposal result of the settled calls
 * of a Run that works, and the Proposal of its decision.
 */
function shownProposals(run: GetAgentRunResponse): { decisionId: string; proposalId?: string; locations: ProseChangeLocationInspect[] }[] {
  const proposals = (results: readonly AgentRunResultInspect[]) => results.flatMap(result => result.kind === "proposal"
    ? [{ decisionId: result.decision_id, proposalId: result.proposal_id, locations: result.locations }] : []);
  const results = runResults(run);
  if (results !== undefined) return proposals(results);
  const settled = settledRun(run) ? [] : proposals(run.results ?? []);
  if (run.decision.kind !== "prose_change") return settled;
  return [...settled, { decisionId: run.decision.decision_id, locations: run.decision.locations ?? [],
    ...(run.decision.opened_proposal.kind === "present" ? { proposalId: run.decision.opened_proposal.proposal_id } : {}) }];
}

/** The labels of the references and of the Skills that went with one message. */
function ReferenceLabels({ labels, skills }: {
  labels: readonly string[] | undefined;
  skills?: readonly string[] | undefined;
}) {
  return (labels?.length ?? 0) + (skills?.length ?? 0) === 0 ? null : <ul className="assistant-reference-labels">
    {labels?.map((label, index) => <li key={index} data-sent-reference-label="">{label}</li>)}
    {skills?.map((name) => <li key={`$${name}`} data-sent-skill-label="">${name}</li>)}
  </ul>;
}

/** The author messages of an exchange: the request, then each steering input, with their labels. */
function AuthorMessages({ message, labels, skills, run, guidance }: {
  message: string;
  labels: readonly string[] | undefined;
  skills: readonly string[] | undefined;
  run: ShownRun | undefined;
  guidance: readonly GuidanceReferences[] | undefined;
}) {
  return <>
    <p className="assistant-author-message">{message}</p>
    <ReferenceLabels labels={labels} skills={skills} />
    {run?.steering_inputs?.map((input) => <div key={input.steering_input_id} data-steering-input={input.steering_input_id}>
      <p className="assistant-author-message">{input.author_message}</p>
      <ReferenceLabels labels={guidance?.find((item) => item.steeringInputId === input.steering_input_id)?.labels} />
    </div>)}
  </>;
}

/** The source of a Proposal revision that a Run revised, or the failure of its read. */
type RevisedSource = { source: ProposalLocator | undefined } | { error: unknown };

/** Each status of a Run. A stored exchange with another status is not valid. */
const RUN_STATUSES: readonly unknown[] = [
  "queued", "claimed", "waiting", "paused", "completed", "refused", "cancelled",
] satisfies readonly GetAgentRunResponse["status"][];
/** The one status word of a Run that is not settled (ADR 0108 section 1). */
const PROCESSING_WORDS = "正在处理…";

export function WritingAssistantPanel({
  collapsed, context, onOpenedProposal, onNavigateProposal, requestedConversationId, challengeTimers,
}: {
  /** The timers of the Retry-After wait of a Command Challenge rate limit. Tests inject their own clock. */
  challengeTimers?: ChallengeAdmissionTimers | undefined;
  /** The Conversation that the workspace address names. The panel opens it one time, when it first gets it. */
  requestedConversationId?: string | undefined;
  onNavigateProposal?: ((destination: ProposalDestination) => void) | undefined;
  collapsed: boolean;
  context?: AssistantContext | undefined;
  /** Each Run read reports each Proposal of the Run again, with the Proposal state of its change location. */
  onOpenedProposal?: ((locator: ProposalLocator, state: string) => void) | undefined;
}) {
  // Before the first answer of the assistance read, the panel shows no availability sentence.
  const [availability, setAvailability] = useState<"unknown" | "available" | "unavailable">(
    () => context === undefined ? "unavailable" : "unknown");
  const [reference, setShownReference] = useState<RequestReference | undefined>(
    () => context === undefined ? undefined : readReference(context.scope),
  );
  // The request record that the panel shows. A full browser storage can keep an earlier record, so the checks of an
  // answer use this record and not the stored one (#1696).
  const record = useRef(reference);
  // The follow of the request record that the panel shows: the one owner of its Run reads and of its Run Watch (ADR
  // 0112 section 6). A change of the record closes it, and so does the unmount.
  const follow = useRef<{ correlationId: string; follow: Follow }>(undefined);
  const setReference = (next: RequestReference | undefined) => {
    if (next?.correlationId !== follow.current?.correlationId) {
      follow.current?.follow.close();
      follow.current = undefined;
    }
    record.current = next;
    setShownReference(next);
  };
  const [run, setRun] = useState<GetAgentRunResponse>();
  const [status, setStatus] = useState("");
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState(false);
  // The read of the source of each Proposal revision that a Run revised, as `{project}:{proposal}@{revision}`. A
  // revision and its source do not change, so a later Run read of the same revision reads no Proposal (#2072). A
  // failed read goes, so the next Run read reads again.
  const revisedSources = useRef(new Map<string, Promise<RevisedSource>>());
  // The last outcome of the follow: an applied answer or a failure. The Proposal reads of an answer change the panel
  // only while that answer is the last outcome.
  const lastOutcome = useRef<object>(undefined);
  // The correlation ID of the record of the last applied answer.
  const answeredRecord = useRef<string>(undefined);
  /** Makes a new last outcome, and gives the check that it is still the last outcome of the record `correlationId`. */
  const newOutcome = (correlationId: string) => {
    const mine = {};
    lastOutcome.current = mine;
    return () => lastOutcome.current === mine && record.current?.correlationId === correlationId;
  };
  // The failure sentence of the follow of a request record (P1, P2, or P3). It stays until the next outcome of the
  // follow. The sentence of a run control shows in its place (`yielded`) until then.
  const [failure, setFailure] = useState<{ correlationId: string; sentence: string; yielded?: true }>();
  // The Run answers that the panel applied, for the drawer of the current exchange.
  const [answers] = useState(runAnswers);
  const [skills, setSkills] = useState<SkillCatalogEntry[]>();
  // The model of the assistance read and the last effort that the author selected in the Project (ADR 0110 section 4).
  const [model, setModel] = useState<ProjectAssistanceModel>();
  const [keptEffort, setKeptEffort] = useState(() => context === undefined ? undefined : readKeptEffort(context.scope));
  // A refused selection reads the Skills of the deployment again.
  const [skillReads, setSkillReads] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  const conversationView = useRef<HTMLDivElement>(null);
  // True while the panel shows the bottom of the Conversation. Each change of the content then shows the newest
  // message. A load, a send, and the selection of a Conversation set it. A scroll of the author sets it from the place.
  const followNewest = useRef(true);
  // The steering input that the panel shows when it comes in. It is above the shown result of its Run, so the panel
  // puts it at the top of the view, or at the bottom of the panel when the content after it is lower than the view.
  const revealSteering = useRef<string>(undefined);
  const reveal = (view: HTMLElement) => {
    const line = revealSteering.current === undefined ? null
      : view.querySelector(`[data-steering-input="${revealSteering.current}"]`);
    // A collapsed panel has no layout, so the input waits until the panel opens.
    if (line === null || view.getClientRects().length === 0) return false;
    revealSteering.current = undefined;
    // The browser stops at the bottom. The scroll event then sets `followNewest` from the place.
    view.scrollTop += line.getBoundingClientRect().top - view.getBoundingClientRect().top;
    return true;
  };
  useLayoutEffect(() => {
    const view = conversationView.current;
    if (view === null) return;
    const placed = () => { followNewest.current = view.scrollHeight - view.scrollTop - view.clientHeight < 2; };
    const follow = () => { if (!reveal(view) && followNewest.current) view.scrollTop = view.scrollHeight; };
    const changed = new MutationObserver(follow);
    view.addEventListener("scroll", placed);
    changed.observe(view, { childList: true, subtree: true, characterData: true });
    return () => {
      changed.disconnect();
      view.removeEventListener("scroll", placed);
    };
  }, []);
  // The list of `历史对话` is at the top of the panel, so the panel goes to the top when the list opens.
  useLayoutEffect(() => {
    const view = conversationView.current;
    if (!listOpen || view === null) return;
    followNewest.current = false;
    view.scrollTop = 0;
  }, [listOpen]);
  // The panel shows the newest message before its first paint. A collapsed panel does not scroll, so it also shows
  // the newest message, or a steering input that came in, when it opens again.
  useLayoutEffect(() => {
    const view = conversationView.current;
    if (!collapsed && view !== null && !reveal(view) && followNewest.current) view.scrollTop = view.scrollHeight;
  }, [collapsed]);
  // The address opens its Conversation only after the panel read the stored request, so that it knows its state.
  const [storedReadDone, setStoredReadDone] = useState(reference === undefined);
  const requestedOpened = useRef(false);
  const [opening, setOpening] = useState<OpeningConversation>();
  // A failed open leaves no Conversation on the panel, so the next message starts a new one.
  const [openFailed, setOpenFailed] = useState(false);
  // The number of the last Conversation selection. A later selection wins.
  const openSequence = useRef(0);
  // A send waits for the Retry-After of a Command Challenge rate limit. Leaving the Project ends the wait (#1679).
  const admission = useRef<ChallengeAdmissionWait | undefined>(undefined);
  useEffect(() => () => {
    admission.current?.cancel();
    admission.current = undefined;
  }, [context?.scope.owner_user_id, context?.scope.project_id]);

  const showAssistance = (scope: ProjectScope, response: GetProjectAssistanceResponse) => {
    const owned = response.project_scope.owner_user_id === scope.owner_user_id
      && response.project_scope.project_id === scope.project_id;
    // A Project without a binding uses the destination that the deployment offers (ADR 0048).
    setAvailability(owned ? response.assistance?.availability ?? "available" : "unavailable");
    setModel(owned ? response.model : undefined);
  };

  useEffect(() => {
    setModel(undefined);
    if (context === undefined) {
      setAvailability("unavailable");
      return;
    }
    setKeptEffort(readKeptEffort(context.scope));
    let active = true;
    void (context.reads?.take("assistance") ?? getProjectAssistance({
      baseUrl: context.baseUrl, fetchImpl: context.fetchImpl,
      projectId: context.scope.project_id,
    })).then((response) => {
      if (active) showAssistance(context.scope, response);
    }).catch(() => {
      if (active) setAvailability("unavailable");
    });
    return () => { active = false; };
  }, [context?.baseUrl, context?.fetchImpl, context?.scope.owner_user_id, context?.scope.project_id]);

  useEffect(() => {
    setSkills(undefined);
    if (context === undefined) return;
    let active = true;
    void (context.reads?.take("skills")
      ?? listSkills({ baseUrl: context.baseUrl, fetchImpl: context.fetchImpl, projectId: context.scope.project_id }))
      .then((response) => {
        if (active && response.project_scope.owner_user_id === context.scope.owner_user_id
          && response.project_scope.project_id === context.scope.project_id) setSkills(response.skills);
      }, () => {});
    return () => { active = false; };
  }, [context?.baseUrl, context?.fetchImpl, context?.scope.owner_user_id, context?.scope.project_id, skillReads]);

  /**
   * The Run read of a step of the follow of the request record `correlationId` in the Conversation selection
   * `selection`. When the record has no Run ID, the read first searches the Activity for it. A found Run ID goes into
   * the record, and the same step reads the Run. Gives `undefined` when no Run was found, also for a record with no
   * Snapshot ID, which has nothing to search with.
   */
  const readRun = async (correlationId: string, selection: number, signal: AbortSignal) => {
    let current = record.current;
    if (context === undefined || current?.correlationId !== correlationId || selection !== openSequence.current) return;
    let runId = current.runId;
    if (runId === undefined) {
      // The outcome of the follow is no Run, so its sentence replaces a failure sentence.
      const none = (): undefined => {
        setFailure(undefined);
        setStatus(RESULT_PENDING_SENTENCE);
      };
      if (current.snapshotId === undefined) return none();
      const body = await activityStream({
        baseUrl: context.baseUrl, fetchImpl: context.fetchImpl, signal,
        projectId: current.scope.project_id, snapshotId: current.snapshotId,
        protocolRelease: "storyos.public.release.1",
      });
      current = record.current;
      if (signal.aborted || current?.correlationId !== correlationId) return;
      // The admission can give the Run ID during the search, so an empty search is final only for a record with none.
      runId = current.runId ?? runFromActivity(body, current);
      if (runId === undefined) return none();
      if (current.runId === undefined) {
        current = { ...current, runId };
        setReference(current);
        try {
          saveReference(current);
        } catch {
          // A full browser storage loses only the record for a reload (#1696).
        }
      }
    }
    return await getAgentRun({ baseUrl: context.baseUrl, fetchImpl: context.fetchImpl, signal,
      projectId: current.scope.project_id, runId });
  };

  /**
   * The one path of each Run answer that passed the check of the follow: an event of the Run Watch, and the answer of
   * a Run read (ADR 0112 section 6). The panel shows the answer, and the failure sentence goes. The Proposal reads of
   * the answer start after this. They change the panel only while it is the last applied answer, and no step of the
   * follow waits for them. Gives the end of the Proposal reads.
   */
  const applyAnswer = (result: GetAgentRunResponse, selection: number): void => {
    const current = { ...record.current!, conversationId: result.conversation_id };
    const last = newOutcome(current.correlationId);
    answeredRecord.current = current.correlationId;
    // The drawer of a Subrun gets each Run answer now, before the outcome of its read (ADR 0112 section 6).
    answers.give();
    setFailure(undefined);
    try {
      saveReference(current);
    } catch {
      // A full browser storage loses only the record for a reload (#1696).
    }
    setReference(current);
    // Between two steps of a Run, a read has no decision and no text of the next step yet. A send and the open of a
    // Conversation clear the shown Run, so the kept decision and text are always of this Run.
    setRun((shown) => keptRun(shown, result));
    // The Run exists, so its references go from the composer also after a lost acknowledgement.
    clearDraftReferences(current.scope, current.referenceKeys ?? []);
    // A sentence of the follow goes with the answer. A sentence of a run control stays until the composer writes the
    // line again. A passed Proposal read changes no status, and `showProposals` throws no failure when this answer is
    // not the last outcome.
    setStatus((shown) => shown === RESULT_PENDING_SENTENCE || shown === RESULT_UNCONFIRMED_SENTENCE ? "" : shown);
    void showProposals(current, result, selection, last).catch(() => setStatus(RESULT_UNCONFIRMED_SENTENCE));
  };

  /**
   * Starts the follow of the request record `current` (ADR 0112 section 6). Each answer must be of the Project, the
   * Run, and the Conversation of the request record that the panel shows at that moment, in the Conversation selection
   * of the start. Else it changes nothing.
   */
  const startFollow = (current: RequestReference, start: "watch" | "idle" | "end"): Follow => {
    follow.current?.follow.close();
    const selection = openSequence.current;
    const { correlationId } = current;
    const shown = () => selection === openSequence.current && record.current?.correlationId === correlationId
      ? record.current : undefined;
    const started = followRequest({
      start,
      hidden: pageHidden.current,
      read: (signal) => readRun(correlationId, selection, signal),
      check: (result) => {
        const request = shown();
        return request !== undefined && result.run_id === request.runId
          && result.project_scope.owner_user_id === request.scope.owner_user_id
          && result.project_scope.project_id === request.scope.project_id
          && (request.conversationId === undefined || result.conversation_id === request.conversationId);
      },
      apply: (result) => applyAnswer(result, selection),
      watch: async (signal, onAnswer, onBytes) => {
        const request = shown();
        if (context === undefined || request?.runId === undefined) return;
        await watchAgentRun({ baseUrl: context.baseUrl, fetchImpl: hearing(context.fetchImpl, onBytes),
          projectId: request.scope.project_id, runId: request.runId, signal, onAnswer });
      },
      fail: (error) => {
        newOutcome(correlationId);
        setFailure({ correlationId, sentence: failureOf(error).sentence });
      },
    });
    follow.current = { correlationId, follow: started };
    return started;
  };
  /**
   * The follow of the request record `current`. The mount, the send, and the open of a Conversation start it, and no
   * later caller starts one. A record with no follow, or a closed follow, sends no request.
   */
  const followOf = (current: RequestReference) => follow.current?.correlationId === current.correlationId
    ? follow.current.follow : ENDED_FOLLOW;

  /**
   * Gives each Proposal of the Run to the editor. Gives false and no locator when `still` became false, or when the
   * author selected a Conversation after `selection`. The Proposal reads go together, and the locators go in their
   * order in one step, so the editor refreshes one time.
   */
  const showProposals = async (current: RequestReference, result: GetAgentRunResponse,
    selection: number, still: () => boolean): Promise<boolean> => {
    if (context === undefined) return false;
    const stillCurrent = () => selection === openSequence.current && still();
    const shown = shownProposals(result);
    const { owner_user_id: ownerId, project_id: projectId } = current.scope;
    const reads = shown.map((proposal) => proposal.locations.map((location) => {
      if (location.outcome.kind !== "revised") return undefined;
      const { proposal_id: proposalId, revision_id: revisionId } = location.outcome;
      const key = `${projectId}:${proposalId}@${revisionId}`;
      const known = revisedSources.current.get(key);
      if (known !== undefined) return known;
      const read = getProposal({ baseUrl: context.baseUrl, fetchImpl: context.fetchImpl, projectId, proposalId })
        .then((response): RevisedSource => {
          // A response of another Project or of another Proposal is not a fact of this revision, so the next Run read
          // reads it again.
          if (response.project_scope.owner_user_id !== ownerId || response.project_scope.project_id !== projectId
            || response.proposal.proposal_id !== proposalId) {
            revisedSources.current.delete(key);
            return { source: undefined };
          }
          const { source } = response.proposal;
          return { source: source.kind !== "agent_run_decision" ? undefined
            : { proposalId: response.proposal.proposal_id, runId: source.run_id, decisionId: source.decision_id } };
        }, (error: unknown) => {
          revisedSources.current.delete(key);
          return { error };
        });
      revisedSources.current.set(key, read);
      return read;
    }));
    // Two Operations of one Proposal can have the same revision and a different current state.
    const stateOf = (location: ProseChangeLocationInspect) => location.outcome.kind === "refused" ? ""
      : `${location.outcome.operation_id}:${location.outcome.revision_id}:${canonicalValue(location.current)}`;
    const locators: { locator: ProposalLocator; state: string }[] = [];
    const give = () => { for (const { locator, state } of locators) onOpenedProposal?.(locator, state); };
    // A failed source read does not stop the other Proposals of the Run read. The next Run read reads it again.
    let failure: { error: unknown } | undefined;
    for (const [index, proposal] of shown.entries()) {
      for (const [position, location] of proposal.locations.entries()) {
        const read = reads[index]![position];
        if (read !== undefined) {
          const answer = await read;
          if (!stillCurrent()) return false;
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
    if (!stillCurrent()) return false;
    give();
    return true;
  };

  useEffect(() => {
    if (reference === undefined || context === undefined) return;
    void startFollow(reference, "idle").read("share").finally(() => setStoredReadDone(true));
  }, [context?.scope.owner_user_id, context?.scope.project_id]);

  const terminal = run !== undefined && settledRun(run);
  const shownStatus = failure !== undefined && failure.yielded === undefined
    && failure.correlationId === reference?.correlationId ? failure.sentence : status;

  // The add control counts the references of the active AgentRun toward its limit.
  useEffect(() => {
    if (context === undefined) return;
    setRunReferences(context.scope, reference?.runId === undefined || terminal ? []
      : (reference.guidance ?? []).reduce((all, input) => mergeReferences(all, input.references),
        reference.references ?? []));
  }, [reference, terminal]);

  const unresolved = reference !== undefined && (!terminal || reference.conversationId === undefined);

  // When the page starts to go away, the browser fires `pagehide`, and a failure of an open after it changes nothing
  // (#2046). When the panel goes away, the answers of its open change nothing.
  const pageHidden = useRef(false);
  useEffect(() => {
    const hide = () => { pageHidden.current = true; };
    const show = () => { pageHidden.current = false; };
    globalThis.addEventListener("pagehide", hide);
    globalThis.addEventListener("pageshow", show);
    return () => {
      globalThis.removeEventListener("pagehide", hide);
      globalThis.removeEventListener("pageshow", show);
      openSequence.current += 1;
      follow.current?.follow.close();
    };
  }, []);

  /**
   * Opens a Conversation of the Project from the Host (ADR 0094 section 10). From the selection, the panel shows the
   * exchanges of no other Conversation. The Conversation read gives the author message and the shown data of each
   * Run, so each settled Run shows its results at once (ADR 0115). The newest Run is the current exchange. Only it
   * gets a Run read, for its follow, its controls, and its Proposals. When that read answered, the panel records the
   * Conversation as the current request.
   * A failure shows no Conversation, and the next message starts a new one (#1966). The answers of an earlier
   * selection change nothing. A failure after the page started to go away changes nothing: the panel and the stored
   * record stay on the earlier Conversation, so no message goes into a Conversation off the screen (#2046).
   */
  const openConversation = async (conversationId: string, failure: string) => {
    if (context === undefined) return;
    if (!UUID.test(conversationId) || sending || unresolved) {
      setStatus(failure);
      return;
    }
    const sequence = ++openSequence.current;
    const latest = () => sequence === openSequence.current;
    setListOpen(false);
    followNewest.current = true;
    setStatus("");
    setOpenFailed(false);
    setOpening({ sequence, conversationId });
    try {
      const options = { scope: context.scope, baseUrl: context.baseUrl, fetchImpl: context.fetchImpl, conversationId };
      const read = await readConversationRows(options);
      if (!latest()) return;
      setOpening({ sequence, conversationId, read });
      const { rows, opened } = read;
      // Only the newest Run gets a Run read: the panel follows it, and its controls and Proposals need it (ADR 0115).
      const newest = { row: rows.at(-1)!, run: await readNewestRun({ ...options, row: rows.at(-1)! }) };
      if (!latest()) return;
      const next: RequestReference = {
        scope: context.scope, message: newest.row.author_message, chapterId: newest.row.chapter_id,
        correlationId: uuidV7(context.cryptoImpl), runId: newest.row.run_id, conversationId,
        history: rows.slice(0, -1).map((row) => openedExchange(row, conversationId)), opened,
        ...selectedSkillNames(newest.run),
      };
      try {
        saveReference(next);
      } catch {
        // A full browser storage loses only the record for a reload, and the Conversation opens (#1696).
      }
      setOpening(undefined);
      setReference(next);
      setRun(newest.run);
      // The panel applied the answer of the newest Run, so the follow of a Run that works starts with its Run Watch.
      startFollow(next, settledRun(newest.run) ? "end" : "watch");
      answeredRecord.current = next.correlationId;
      void showProposals(next, newest.run, openSequence.current, newOutcome(next.correlationId)).catch(() => {});
    } catch {
      if (!latest()) return;
      if (pageHidden.current) {
        setOpening(undefined);
        return;
      }
      // The record of the earlier Conversation goes, so that no message goes into a Conversation off the screen.
      globalThis.sessionStorage?.removeItem(storageKey(context.scope));
      setOpening(undefined);
      setReference(undefined);
      setRun(undefined);
      setOpenFailed(true);
      setStatus(failure);
    }
  };

  useEffect(() => {
    const conversationId = requestedConversationId;
    if (conversationId === undefined || requestedOpened.current || context === undefined || !storedReadDone) return;
    requestedOpened.current = true;
    void openConversation(conversationId, CONVERSATION_NOT_FOUND_SENTENCE);
  }, [storedReadDone, context === undefined, requestedConversationId]);

  /**
   * Reads the assistance one time after `refusal`, so that a refused send ends a held state that is out of date. A
   * failed read keeps the held state, unless the refusal itself says that the assistance is unavailable.
   */
  const readAssistance = async ({ baseUrl, fetchImpl, scope }: AssistantContext, refusal: unknown) => {
    try {
      showAssistance(scope, await getProjectAssistance({ baseUrl, fetchImpl, projectId: scope.project_id }));
    } catch {
      if (refusedWith(refusal, "assistance_unavailable")) setAvailability("unavailable");
    }
  };

  /**
   * `onRecorded` runs in the same step that stores the request record, before the request goes. `held` is the
   * Reasoning Effort choice that a message kept while it waited for the automatic save. Without it, the Run gets the
   * current choice of the author, so each new Run sends the effort that the composer shows (ADR 0110 section 4).
   */
  const submit = (message: string, onAdmitted: () => void, frozen?: SentReferences, onRecorded?: () => void,
    selected?: SentSkills, held?: { chosen: string | undefined }) => {
    const chosen = held === undefined ? keptEffort : held.chosen;
    if (availability === "unavailable") {
      setRefused(true);
      return;
    }
    if (context === undefined || context.chapterId === undefined
      || !context.canSubmit || availability !== "available" || sending || opening !== undefined
      || unresolved) return;
    if (message.length === 0) return;
    const admissionWait = createChallengeAdmissionWait(challengeTimers);
    admission.current = admissionWait;
    const previous = reference;
    const previousRun = run;
    let storedNew = false;
    let commandSent = false;
    let sentRecord: string | undefined;
    const restorePrevious = () => {
      if (previous === undefined) {
        globalThis.sessionStorage?.removeItem(storageKey(context.scope));
      } else {
        saveReference(previous);
      }
      setReference(previous);
      setRun(previousRun);
    };
    setSending(true);
    setRefused(false);
    setStatus("");
    void (async () => {
      const entries = sentDraftEntries(draftEntries(context.scope));
      const sent = frozen ?? { references: entries.map((entry) => entry.reference), labels: draftLabels(entries),
        keys: entries.map((entry) => entry.key) };
      const current: RequestReference & { idempotencyKey: string } = {
        scope: context.scope, message, chapterId: context.chapterId!,
        correlationId: uuidV7(context.cryptoImpl),
        idempotencyKey: uuidV7(context.cryptoImpl),
        ...(previous?.opened === undefined ? {} : { opened: previous.opened }),
        ...(previous?.conversationId === undefined || previous.conversationChoice === "new"
          ? {} : { conversationId: previous.conversationId }),
        // A new Conversation has no exchange of the earlier Conversation.
        history: previous === undefined || previousRun === undefined || previous.conversationChoice === "new" ? [] : [
          ...(previous.history ?? []), {
            requestId: previous.correlationId, chapterId: previous.chapterId, conversationId: previousRun.conversation_id,
            runId: previousRun.run_id, run: previousRun,
            message: previous.message, status: previousRun.status,
            ...(previous.referenceLabels === undefined ? {} : { referenceLabels: previous.referenceLabels }),
            ...(previous.skillNames === undefined ? {} : { skillNames: previous.skillNames }),
            ...(previous.guidance === undefined ? {} : { guidance: previous.guidance }),
            ...(resultText(previousRun) === undefined ? {} : { result: resultText(previousRun)! }),
          },
        ],
      };
      const { references } = sent;
      if (references.length > 0) {
        current.references = references;
        current.referenceLabels = sent.labels;
        current.referenceKeys = sent.keys;
      }
      if (selected !== undefined) current.skillNames = selected.references.map((skill) => skill.name);
      const request: CreateAgentRunRequest = {
        command_schema: "storyos.command.create-agent-run.request.v2",
        create_agent_run_input: {
          conversation: current.conversationId === undefined ? { kind: "new" }
            : { kind: "existing", conversation_id: current.conversationId },
          author_message: { text: current.message },
          working_target: references.length === 0 ? { kind: "current_chapter", chapter_id: current.chapterId }
            : { kind: "selection_references", source_chapter_id: current.chapterId, references },
          instruction: { kind: "absent" },
          cause: { kind: "author_request" },
          ...(selected === undefined ? {} : { skill_selections: selected.references }),
          ...(model === undefined ? {} : { reasoning_effort: chosenEffort(model, chosen) }),
          client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
          security_policy_revision: SECURITY_POLICY_REVISION,
          correlation_id: current.correlationId,
        },
      };
      const commandDigest = await digestCreateAgentRun(request, context.cryptoImpl);
      const treeRead = getManuscriptTree({
        baseUrl: context.baseUrl, fetchImpl: context.fetchImpl,
        projectId: context.scope.project_id,
      }).then((tree) => {
        if (tree.project_scope.owner_user_id !== context.scope.owner_user_id
          || tree.project_scope.project_id !== context.scope.project_id
          || tree.snapshot.project_scope.owner_user_id !== context.scope.owner_user_id
          || tree.snapshot.project_scope.project_id !== context.scope.project_id) {
          throw new Error("Working Target Scope mismatch");
        }
        return tree;
      });
      // A failed tree read ends the send, so the Challenge request does not go again after a rate limit.
      treeRead.catch(() => admissionWait.cancel());
      const [tree, challenge] = await Promise.all([treeRead, admissionWait.retry(() => createProjectCommandChallenge({
        baseUrl: context.baseUrl, fetchImpl: context.fetchImpl,
        projectId: context.scope.project_id,
        request: {
          method: "POST",
          route_template: "/api/v1/projects/{project_id}/agent-runs",
          command_schema: request.command_schema,
          canonical_command_digest: commandDigest,
          idempotency_key: current.idempotencyKey,
        },
      }))]);
      // The author left the Project during the wait for the two answers, so no command goes.
      if (challenge === undefined || admission.current !== admissionWait) return;
      current.snapshotId = tree.snapshot.snapshot_id;
      saveReference(current);
      onRecorded?.();
      storedNew = true;
      // The author can scroll during the wait for the Challenge. The sent message shows at the bottom all the same.
      followNewest.current = true;
      setReference(current);
      setRun(undefined);
      // The follow of the record lives from here to the end of the record, also after a lost acknowledgement.
      startFollow(current, "idle");
      sentRecord = current.correlationId;
      commandSent = true;
      let admitted: CreateAgentRunResponse;
      try {
        admitted = await createAgentRun({
          baseUrl: context.baseUrl, fetchImpl: context.fetchImpl,
          projectId: context.scope.project_id,
          idempotencyKey: current.idempotencyKey,
          antiForgery: challenge.nonce, request,
        });
      } catch (error) {
        if (historicalAcknowledgementUnavailable(error)) {
          setStatus(HISTORICAL_ACKNOWLEDGEMENT_MESSAGE);
          return;
        }
        // The message and its references stay in the composer, and the author selects again or sends it.
        if (skillSelectionUnavailable(error)) {
          restorePrevious();
          selected?.unavailable();
          setSkillReads((count) => count + 1);
          setStatus(SKILL_UNAVAILABLE_SENTENCE);
          await readAssistance(context, error);
          return;
        }
        if (error instanceof StoryOSProtocolError
          && error.code === "command_http_error"
          && error.status !== undefined && error.status >= 400 && error.status < 500) {
          restorePrevious();
          setStatus(refusedWith(error, "assistance_unavailable") ? "写作助手当前不可用。你仍可以直接写作。"
            : "本次请求未被接收。请检查当前章节和写作助手状态。");
          await readAssistance(context, error);
          return;
        }
        throw error;
      }
      if (admitted.project_scope.owner_user_id !== current.scope.owner_user_id
        || admitted.project_scope.project_id !== current.scope.project_id
        || (current.conversationId !== undefined && admitted.conversation_id !== current.conversationId)) {
        throw new Error("Run admission Scope mismatch");
      }
      const acknowledged = { ...current, runId: admitted.effect.run_id,
        conversationId: admitted.conversation_id };
      saveReference(acknowledged);
      setReference(acknowledged);
      clearDraftReferences(context.scope, current.referenceKeys ?? []);
      onAdmitted();
      await followOf(acknowledged).read("admission");
    })().catch((error: unknown) => {
      if (!commandSent) {
        if (storedNew) restorePrevious();
        setStatus("无法提交请求，请稍后再试。");
      } else if (answeredRecord.current !== sentRecord) {
        // The sentence of a send with no answer shows only while the panel applied no answer of its Run.
        setStatus(RESULT_UNCONFIRMED_SENTENCE);
      }
    })
      .finally(() => setSending(false));
  };

  // The lines of an opened Conversation come only from its read (S7-F1a). The panel calculates no time.
  const opened = opening === undefined ? reference?.opened : opening.read?.opened;
  const earlierHidden = (runId: string | undefined) => opened?.truncated && runId === opened.firstRunId
    ? <p className="assistant-status" data-assistant-earlier-hidden="">更早的消息没有显示。</p> : null;
  // A Conversation that opens is in place of the current one. Its newest Run is the current exchange from the start,
  // so that the controls of that Run stay when the open ends.
  // After `新对话`, the panel shows an empty new Conversation until the next send (ADR 0108 section 1).
  const fresh = opening === undefined && reference?.conversationChoice === "new";
  const shownHistory = opening !== undefined
    ? (opening.read?.rows ?? []).slice(0, -1).map((row) => openedExchange(row, opening.conversationId))
    : reference === undefined || fresh ? []
      // A browser session of an earlier version can hold exchanges of an earlier Conversation. They do not show.
      : (reference.history ?? []).filter((exchange) => exchange.conversationId === reference.conversationId)
        .map((exchange) => ({ ...exchange, chapterId: exchange.chapterId ?? reference.chapterId }));
  const newestRow = opening?.read?.rows.at(-1);
  // While its Run read did not answer, the newest Run of an opening Conversation shows from its row. A settled Run
  // shows its results at once, with no control (ADR 0115).
  const newestShown = opening === undefined || newestRow === undefined ? undefined
    : openedExchange(newestRow, opening.conversationId);
  const newestSettled = newestShown?.run !== undefined && settledRun(newestShown.run) ? newestShown : undefined;
  const current: CurrentExchange | undefined = opening !== undefined
    ? newestRow === undefined ? undefined : { message: newestRow.author_message, chapterId: newestRow.chapter_id,
      runId: newestRow.run_id, conversationId: opening.conversationId,
      ...(newestShown?.skillNames === undefined ? {} : { skillNames: newestShown.skillNames }) }
    : reference === undefined || fresh ? undefined : { ...reference, ...(run === undefined ? {} : { run }) };
  const currentRun = current?.run;
  const shownRun = currentRun ?? newestShown?.run;
  const currentTerminal = currentRun !== undefined && settledRun(currentRun);
  // The text that the model writes while the Run works (ADR 0109 section 2).
  const preview = currentRun === undefined ? undefined : shownPreview(currentRun);
  const busy = sending || opening !== undefined;

  /**
   * The results of an earlier exchange, and of the settled newest Run of an opening Conversation before its Run read
   * answers. They have no control: the button "用到故事里" stays with the current Run after its Run read, because it
   * sends in the current Conversation.
   */
  const exchangeResults = (exchange: Pick<TranscriptExchange, "run" | "result"> & { chapterId: string }) => <>
    {exchange.run !== undefined && runResults(exchange.run) !== undefined
      ? <RunResultList run={exchange.run} results={runResults(exchange.run)!} context={context} history
        tree={context?.tree} sourceChapterId={exchange.chapterId} onNavigate={onNavigateProposal} />
      : <>
        {exchange.result === undefined ? null
          : exchange.run !== undefined && answerText(exchange.run) !== undefined
            ? <AnswerText text={exchange.result} className="assistant-result" />
            : <p className="assistant-result">{exchange.result}</p>}
        {exchange.run === undefined ? null
          : <><SkillUseList run={exchange.run} /><ManuscriptUseList run={exchange.run} /></>}
        {exchange.run === undefined || context === undefined || !researchDecision(exchange.run) ? null
          : <ResearchTurn context={context} run={exchange.run} history />}
        {exchange.run?.decision.kind !== "prose_change" ? null
          : <ProposalLocationLinks locations={exchange.run.decision.locations ?? []} tree={context?.tree}
            sourceChapterId={exchange.chapterId} onNavigate={onNavigateProposal} />}
      </>}
  </>;

  const useResearch = <button type="button" data-assistant-use-research="" disabled={busy || unresolved}
    onClick={() => submit(USE_RESEARCH_MESSAGE, () => {}, { references: [], labels: [], keys: [] })}>用到故事里</button>;

  return (
    <aside id="writing-assistant-panel" className="agent-panel" data-writing-assistant=""
      data-assistant-availability={availability}
      data-assistant-dispatch={busy ? "sending" : reference?.runId === undefined
        && reference !== undefined ? "uncertain" : refused ? "refused" : run?.status ?? "idle"}
      data-assistant-run-id={opening === undefined ? reference?.runId ?? "" : ""}
      data-assistant-request-id={reference?.correlationId ?? ""}
      aria-label={collapsed ? "写作助手已收起" : "写作助手对话"}>
      <div className="assistant-body" hidden={collapsed}>
        <header className="agent-header">
          <strong>写作助手</strong>
          <button type="button" data-assistant-new-conversation=""
            disabled={reference === undefined || unresolved || busy || reference.conversationChoice === "new"}
            onClick={() => {
              if (reference === undefined || unresolved || busy) return;
              const selected = { ...reference, conversationChoice: "new" as const };
              saveReference(selected);
              setReference(selected);
              setStatus("");
            }}>新对话</button>
          <button type="button" data-assistant-conversation-history="" aria-expanded={listOpen}
            disabled={context === undefined || unresolved || sending}
            onClick={() => setListOpen((open) => !open)}>历史对话</button>
        </header>
        <div className="assistant-conversation" aria-live="polite" ref={conversationView}>
          {listOpen && context !== undefined ? <ProjectConversationList scope={context.scope} baseUrl={context.baseUrl}
            fetchImpl={context.fetchImpl}
            currentConversationId={fresh ? undefined : opening?.conversationId ?? reference?.conversationId}
            disabled={unresolved || sending}
            onSelect={(conversationId) => void openConversation(conversationId, CONVERSATION_OPEN_FAILED_SENTENCE)} />
            : null}
          {availability === "unavailable" ? (
            <p className="assistant-status">写作助手当前不可用。你仍可以直接写作。</p>
          ) : null}
          {shownHistory.map((exchange) => (
            <section className="assistant-exchange" key={exchange.requestId} data-assistant-history-run={exchange.runId}>
              {earlierHidden(exchange.runId)}
              <AuthorMessages message={exchange.message} labels={exchange.referenceLabels}
                skills={exchange.skillNames} run={exchange.run} guidance={exchange.guidance} />
              {exchange.run === undefined ? null : <RunPlanList run={exchange.run} />}
              {exchange.run === undefined ? null : <SubrunList run={exchange.run} context={context} />}
              {exchangeResults(exchange)}
            </section>
          ))}
          {current === undefined ? null : (
            <section className="assistant-exchange" data-assistant-current-run="">
              {earlierHidden(current.runId)}
              <AuthorMessages message={current.message} labels={current.referenceLabels}
                skills={current.skillNames} run={shownRun} guidance={current.guidance} />
              {/* Before the Run read answers, the row of a Conversation tells if its newest Run is not settled. A
                waiting Run can be settled with no result, which the row does not tell. */}
              {currentTerminal || newestSettled !== undefined ? null : opening !== undefined && currentRun === undefined
                && !["queued", "claimed", "paused"].includes(newestRow?.status ?? "")
                ? <p className="assistant-status" data-assistant-result-loading="">{RESULT_LOADING_SENTENCE}</p>
                : <p data-assistant-run-status="">{PROCESSING_WORDS}</p>}
              {/* The plan and the Subruns are below the status line while the Run works, and above the first result
                after it ends (ADR 0103). They show from the row of an opening Conversation, and one list stays when
                the Run read of the newest Run answers. */}
              {shownRun === undefined ? null : <RunPlanList run={shownRun} />}
              {shownRun === undefined ? null
                : <SubrunList run={shownRun} context={context} answers={currentRun === undefined ? undefined : answers} />}
              {newestSettled === undefined ? null : exchangeResults(newestSettled)}
              {currentRun === undefined ? null : runResults(currentRun) !== undefined
                ? <RunResultList run={currentRun} results={runResults(currentRun)!} context={context} history={false}
                  tree={context?.tree} sourceChapterId={current.chapterId} onNavigate={onNavigateProposal}>
                  {useResearch}</RunResultList>
                : <>{answerText(currentRun) !== undefined ? <AnswerText text={answerText(currentRun)!} className="assistant-result" current />
                  : resultText(currentRun) === undefined ? null
                    : <p className="assistant-result" data-assistant-result="">{resultText(currentRun)}</p>}
                  {/* A result that the panel shows stays until the Run settles (ADR 0108 section 1). */}
                  {preview?.answer === undefined ? null
                    : <AnswerText text={preview.answer} className="assistant-result assistant-run-preview-answer" />}
                  <RunPreviewChanges texts={preview?.changes ?? []} />
                  <SkillUseList run={currentRun} />
                  <ManuscriptUseList run={currentRun} />
                  {context === undefined ? null
                    : <ResearchTurn context={context} run={currentRun}>{useResearch}</ResearchTurn>}
                  {currentRun.decision.kind !== "prose_change" ? null
                    : <ProposalLocationLinks locations={currentRun.decision.locations ?? []} tree={context?.tree}
                      sourceChapterId={current.chapterId} onNavigate={onNavigateProposal} />}</>}
              {currentTerminal || opening !== undefined ? null : <button type="button" data-assistant-inspect=""
                onClick={() => { if (record.current !== undefined) void followOf(record.current).read("share"); }}>刷新</button>}
            </section>
          )}
          {/* After a failed open, the panel has no Conversation, and the next message starts a new one. */}
          {reference === undefined && openFailed && opening === undefined
            ? <p className="assistant-status">下一条消息将开始新对话。</p> : null}
          {shownStatus.length > 0 ? <p role="status">{shownStatus}</p> : null}
        </div>
        <AssistantComposer key={context === undefined ? "none" : `${context.scope.owner_user_id}:${context.scope.project_id}`}
          context={context} available={availability === "available"} sending={busy} current={reference} run={run}
          skills={skills} model={availability === "available" ? model : undefined}
          chosen={keptEffort} onEffort={(value) => {
            if (context === undefined) return;
            setKeptEffort(value);
            keepEffort(context.scope, value);
          }}
          onSend={submit} onRunControl={() => {
            const selection = openSequence.current;
            const current = reference;
            return {
              selected: () => selection === openSequence.current,
              // A run control gets a Run read that started after its command. After a failed read, its sentence
              // about the message shows in place of the failure sentence until the next outcome of the follow.
              refresh: async () => {
                if (selection !== openSequence.current || record.current?.correlationId !== current?.correlationId
                  || await followOf(record.current!).read("fresh") !== "failure") return;
                setFailure((shown) => shown && { ...shown, yielded: true });
                throw new Error("The Run read after the run control failed.");
              },
            };
          }}
          onGuidanceRetained={(steeringInputId, labels, references) => {
            // The panel shows the steering input, as it shows a sent request. A Run read can show it before this
            // reply or after it. The status line of the reply comes after it, so the panel shows it at that change.
            revealSteering.current = steeringInputId;
            const latest = record.current;
            if (latest === undefined || (labels.length === 0 && references.length === 0)) return;
            const next = { ...latest, guidance: [...latest.guidance ?? [], { steeringInputId, labels, references }] };
            saveReference(next);
            setReference(next);
          }}
          onStatus={setStatus} />
      </div>
    </aside>
  );
}

import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { getProjectAssistance, listSkills } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AgentRunSteeringInspect, GetManuscriptTreeResponse, GetProjectAssistanceResponse, ProjectAssistanceModel, ProjectScope,
  SkillCatalogEntry,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { AnswerActions, type VersionSwitch } from "./answer-actions.tsx";
import { MemoryLine } from "./memory-line.tsx";
import { AnswerText, answerPace } from "./answer-text.tsx";
import { expectPacedText, pacedTextMoves, useTextReleases } from "./paced-text.ts";
import { followView } from "./view-follow.ts";
import { AssistantComposer } from "./assistant-composer.tsx";
import { branchable, pathTurns } from "./assistant-path.ts";
import { keepCardText, useComposerPort } from "./composer-port.ts";
import {
  NO_REQUEST, createAssistantRequestRecord, openedTurns, resultText,
  type AssistantRequestRecord,
  type GuidanceReferences, type HeldSend, type RequestReference, type RunControl, type SendInput, type SentReferences,
  type SentSkills,
} from "./assistant-request-record.ts";
import { ASSISTANCE_UNAVAILABLE_SENTENCE, shownVersions, turnVersions } from "./assistant-versions.ts";
import { shownPreview } from "./assistant-run-preview.ts";
import type { TimerHandle } from "./page-timers.ts";
import {
  answered, CANCELLED_SENTENCE, decisionProposal, listedResults, proposalSentence, runResults, settledRun,
  type ShownRun,
} from "./assistant-run-outcome.ts";
import { ProposalLocationLinks, type OpenSuggestions } from "./proposal-location-links.tsx";
import { ConversationHistoryMenu, LastConversationLine } from "./project-conversation-list.tsx";
import { ResearchTurn, UnknownCallList } from "./research-turn.tsx";
import { RunPlanList, shownPlan } from "./run-plan-list.tsx";
import { closedReplacements, Replacements } from "./replacement-card.tsx";
import { RunResultList } from "./run-result-list.tsx";
import { runAnswers } from "./subrun-drawer.tsx";
import { SkillUseList } from "./skill-use-list.tsx";
import { LONG_SAVE_MS, useLasts } from "./save-state-line.tsx";
import { ProcessingLine, RunWorkList, SendWaitsLine } from "./run-work-list.tsx";
import type { ProposalFocus } from "./proposal-focus.ts";
import type { ProposalLocator } from "./block-proposal-display.tsx";
import { mergeReferences } from "./selection-reference.ts";
import { clearDraftReferences, setRunReferences } from "./selection-reference-draft.ts";
import { refusedWith } from "./refused-command.ts";
import { keepEffort, readKeptEffort } from "./reasoning-effort-choice.ts";
import { shownSkillName, writtenText } from "./skill-selection.ts";
import { readFirstAssistance, type ProjectReads } from "./project-reads.ts";
import type { MemoryEntryTarget } from "./settings-card-host.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { ToEndButton } from "./to-end-button.tsx";
import { toEndWork } from "./to-end-work.ts";
import { ClockSymbol, PlusSymbol, ReferenceSymbol, SkillSymbol } from "./ui-symbols.tsx";

const RESULT_LOADING_SENTENCE = "正在读取结果…";

/** The exchange that the panel shows as the current one, with its Run when the panel read it. */
type CurrentExchange = Pick<RequestReference, "message" | "chapterId" | "runId" | "conversationId" | "referenceLabels"
  | "skillNames" | "guidance" | "sentAt" | "versions" | "versionOf"> & { run?: ShownRun };

export type { SentReferences, SentSkills };

/**
 * One message that the composer or the panel sends. `held` is the Reasoning Effort choice that a message kept while
 * it waited for the automatic save. Without it, the Run gets the current choice of the author, so each new Run sends
 * the effort that the composer shows (ADR 0110).
 */
export type PanelSend = Pick<SendInput, "message" | "references" | "selected" | "onAdmitted" | "onRecorded"
  | "onReturned" | "regenerate"> & { held?: { chosen: string | undefined } };

export type AssistantContext = {
  scope: ProjectScope;
  chapterId?: string;
  tree?: GetManuscriptTreeResponse | undefined;
  /** The changes that the author decided on this page, `proposalId:operationId`. */
  decided?: ReadonlySet<string>;
  suggestions?: OpenSuggestions;
  /** The pointer came onto (`inside`) or left the row of a change in the Chapter. */
  onChapterPointer?: ((chapterId: string, inside: boolean) => void) | undefined;
  canSubmit: boolean;
  /** True when only the automatic save in progress blocks a send. The composer then waits for it. */
  waitsForSave?: boolean;
  /** True when a text of the author waits for its save for 5 s with no applied save, the time of 保存中. */
  textSavesSlowly?: boolean;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** The reads of the open. The first assistance read and the first Skills read of the panel use them (#1937). */
  reads?: ProjectReads | undefined;
  /** Opens a Memory Entry in the settings card, from the memory line of an answer. */
  openMemoryEntry?: ((link: HTMLElement, target: MemoryEntryTarget) => void) | undefined;
};

/** The text of the answer of the model, which the panel shows with Markdown, or `undefined`. */
function answerText(run: ShownRun): string | undefined {
  return run.decision.kind === "advisory" ? run.decision.text : undefined;
}

/** The time between two reads of the clock of the panel, which gives each relative time. */
const CLOCK_STEP = 60_000;
/** The distance from the top of the view to a steering input that comes in. */
const STEERING_TOP = 10;

/**
 * The labels of the references and of the Skills that went with one message: a line symbol, else the spark, and the
 * shown name of the Skill.
 */
function ReferenceLabels({ labels, skills, catalog }: {
  labels: readonly string[] | undefined;
  skills?: readonly string[] | undefined;
  catalog?: readonly SkillCatalogEntry[] | undefined;
}) {
  return (labels?.length ?? 0) + (skills?.length ?? 0) === 0 ? null : <ul className="assistant-reference-labels">
    {labels?.map((label, index) => <li key={index} data-sent-reference-label="">
      <ReferenceSymbol /><span>{label}</span></li>)}
    {skills?.map((name) => <li key={`skill:${name}`} data-sent-skill-label="">
      <SkillSymbol name="技能" /><span>{shownSkillName(name, catalog)}</span></li>)}
  </ul>;
}

/**
 * One message of the author: its labels above the bubble (docs/design/ui-standards.md, "Writing assistant"). A message
 * whose text is only the names of its Skills has its labels and no bubble.
 */
function AuthorMessage({ text, labels, skills, catalog, work = false }: {
  text: string;
  /** A steering input in the work of its Run, with the spaces of a part of the work. */
  work?: boolean;
  labels: readonly string[] | undefined;
  skills?: readonly string[] | undefined;
  catalog?: readonly SkillCatalogEntry[] | undefined;
}) {
  const written = writtenText(text, skills, catalog);
  return <div className={work ? "assistant-author work-author" : "assistant-author"}>
    <ReferenceLabels labels={labels} skills={skills} catalog={catalog} />
    {written === "" ? null : <p className="assistant-author-message">{written}</p>}
  </div>;
}

/**
 * The bubble of a Steering Input at its place in the work of its Run, with the labels that the page kept for it
 * (docs/design/ui-standards.md, "Writing assistant").
 */
const steeringBubble = (guidance: readonly GuidanceReferences[] | undefined) => (input: AgentRunSteeringInspect) =>
  <div data-steering-input={input.steering_input_id}>
    <AuthorMessage text={input.author_message} work
      labels={guidance?.find((item) => item.steeringInputId === input.steering_input_id)?.labels} />
  </div>;

/** The timers of the page. A test fakes them at the time of the call, and can count them. */
export const PAGE_TIMERS = {
  setTimeoutImpl: (callback: () => void, timeout: number) => globalThis.setTimeout(callback, timeout),
  clearTimeoutImpl: (timer: TimerHandle) => globalThis.clearTimeout(timer),
};
const ignoreChanges = () => () => {};
/** The run control of a panel with no Project: it is in no Conversation selection. */
const NO_RUN_CONTROL: RunControl = { refresh: async () => {}, shown: () => false, selected: () => false };

/** An assistance read of the panel: open, ended with no answer, or ended with the step that shows its answer. */
type AssistanceRead = { answer: "open" | "none" | (() => void) };

/** The result of an open of a place in the workspace: opened, or refused with the sentence for the author. */
export type OpenResult = { opened: true } | { opened: false; sentence: string };

/** The cross review of PR 2340 gave the words. */
export const CONVERSATION_BUSY_SENTENCE = "现在不能打开这段对话，请等写作助手处理完当前消息。";

/**
 * Opens a Conversation of the Project in the panel, as a choice in 历史对话 does, with no page load. The panel refuses
 * it while a Run works, as 历史对话 is locked then.
 */
export type ConversationOpener = (conversationId: string) => OpenResult;

export function WritingAssistantPanel({
  collapsed, context, onOpenedProposal, onNavigateProposal, requestedConversationId, onOpener, onReveal,
  onRequestRecord,
}: {
  /** Gets the request record of the panel, and `undefined` when it goes. */
  onRequestRecord?: ((record: AssistantRequestRecord | undefined) => void) | undefined;
  /** Opens the collapsed panel. */
  onReveal?: (() => void) | undefined;
  /** Gets the function that opens a Conversation in this panel, and `undefined` when the panel goes. */
  onOpener?: ((open: ConversationOpener | undefined) => void) | undefined;
  /** The Conversation that the workspace address names. The panel opens it one time, when it first gets it. */
  requestedConversationId?: string | undefined;
  onNavigateProposal?: ((destination: ProposalFocus) => void) | undefined;
  collapsed: boolean;
  context?: AssistantContext | undefined;
  /** Each Run read reports each Proposal of the Run again, with the Proposal state of its change location. */
  onOpenedProposal?: ((locator: ProposalLocator, state: string) => void) | undefined;
}) {
  // Before the first answer of the assistance read, the panel shows no availability sentence.
  const [availability, setAvailability] = useState<"unknown" | "available" | "unavailable">(
    () => context === undefined ? "unavailable" : "unknown");
  const [refused, setRefused] = useState(false);
  // The Run answers that the panel applied, for the drawer of the current exchange.
  const [answers] = useState(runAnswers);
  const [skills, setSkills] = useState<SkillCatalogEntry[]>();
  const shownSkills = useRef(skills);
  shownSkills.current = skills;
  // The model of the assistance read and the last effort that the author selected in the Project (ADR 0110).
  const [model, setModel] = useState<ProjectAssistanceModel>();
  const [keptEffort, setKeptEffort] = useState(() => context === undefined ? undefined : readKeptEffort(context.scope));
  // A refused selection reads the Skills of the deployment again.
  const [skillReads, setSkillReads] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  const [started, setStarted] = useState(false);
  // A steering input has no answer of the Server for a long time.
  const [steeringWaits, setSteeringWaits] = useState(false);
  // The count of the requests for the focus of the message field: after 从这里分出新对话, and when the button 回到底部
  // goes while it has the focus.
  const [fieldFocus, setFieldFocus] = useState(0);
  const historyControl = useRef<HTMLButtonElement>(null);
  const conversationView = useRef<HTMLDivElement>(null);
  // The follow of the end of the conversation (`followView`). A load, a send, and the selection of a Conversation set
  // it; each change of the content then shows the newest message.
  const followNewest = useRef(true);
  const openedProposal = useRef(onOpenedProposal);
  openedProposal.current = onOpenedProposal;
  // The reads after a refused send, with the context of this render. `readAssistance` is below.
  const refusedSend = useRef<(error: unknown, cause: "skills" | "command") => Promise<void>>(async () => {});
  // The request record of the Project and each check of its answers (one instance for each open Project). The panel has
  // a key of its Project.
  const [requests] = useState(() => context === undefined ? undefined : createAssistantRequestRecord({
    scope: context.scope, baseUrl: context.baseUrl, fetchImpl: context.fetchImpl, cryptoImpl: context.cryptoImpl,
    timers: PAGE_TIMERS, page: globalThis, onAnswer: answers.give,
    onOpenedProposal: (locator, state) => openedProposal.current?.(locator, state),
    onMessageBack: ({ message, skillNames }, selected) => keepCardText(context.scope,
      writtenText(message, skillNames, shownSkills.current), { edit: false, skills: selected }),
    onNewExchange: (cause) => {
      if (cause === "open") setListOpen(false);
      if (follower.current === undefined) followNewest.current = true;
      else follower.current.start();
    },
    clearDraft: (keys) => clearDraftReferences(context.scope, keys),
    onRefused: (error, cause) => refusedSend.current(error, cause),
    reportError: (error) => reportError(error),
  }));
  const { reference, shownSend, run, textGrew, answer, answerWhole, status, sending, stoppable, stopping, opening, openFailed, unresolved, exitsLocked,
    regenerable, branchOpen }
    = useSyncExternalStore(requests?.subscribe ?? ignoreChanges, () => requests?.snapshot() ?? NO_REQUEST);
  useEffect(() => {
    onRequestRecord?.(requests);
    return () => onRequestRecord?.(undefined);
  }, [requests, onRequestRecord]);
  // The steering input that the panel shows when it comes in. It is above the shown result of its Run, so the panel
  // puts it `STEERING_TOP` below the top of the view, or at the bottom when the content after it is lower than the view.
  const revealSteering = useRef<string>(undefined);
  const follower = useRef<ReturnType<typeof followView>>(undefined);
  const [endBelow, setEndBelow] = useState(false);
  const toEndButton = useRef<HTMLButtonElement>(null);
  const reveal = (view: HTMLElement) => {
    const line = revealSteering.current === undefined ? null
      : view.querySelector(`[data-steering-input="${revealSteering.current}"]`);
    // A collapsed panel has no layout, so the input waits until the panel opens.
    if (line === null || view.getClientRects().length === 0) return false;
    revealSteering.current = undefined;
    // The browser stops at the bottom. The panel follows the end again only when the new place is the bottom.
    follower.current!.moveTo(view.scrollTop + line.getBoundingClientRect().top - view.getBoundingClientRect().top
      - STEERING_TOP);
    return true;
  };
  useLayoutEffect(() => {
    const view = conversationView.current;
    if (view === null) return;
    // The button shows while the follow is off and the end is below.
    const placeEnd = () => {
      // A collapsed panel has no layout, and its author does not see the end.
      if (view.getClientRects().length === 0) return;
      // With the follow on, the plan stays at the end of the view while the spring moves the text.
      view.toggleAttribute("data-follows-end", followNewest.current);
      const below = !followNewest.current && view.scrollHeight - view.scrollTop - view.clientHeight >= 2;
      if (!below && toEndButton.current !== null && document.activeElement === toEndButton.current) {
        setFieldFocus((requests) => requests + 1);
      }
      setEndBelow(below);
    };
    const follow = followView(view, followNewest, placeEnd);
    follower.current = follow;
    // One observer of the view and of each part of its content. A change of a height that adds or removes no node is a
    // size change for the follow.
    const resized = new ResizeObserver(() => {
      follow.resized();
      placeEnd();
    });
    const watch = () => {
      for (const part of view.children) resized.observe(part);
    };
    const changedContent = () => {
      watch();
      if (!reveal(view) && followNewest.current) follow.toEnd(pacedTextMoves());
      placeEnd();
    };
    // A change of `hidden` in the frame of a click on the control of a fold is a fold of the author (the steps of a
    // group, the sources of a step, the memory). With no click, it is a change of the content: the groups of a Run
    // join at its end, and the joined group shows open when the author opened one of them.
    let clicked = false;
    const click = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.target.closest("[aria-expanded]") === null) return;
      clicked = true;
      requestAnimationFrame(() => { clicked = false; });
    };
    // The time of the live line moves no view.
    const still = (node: Node) =>
      (node instanceof Element ? node : node.parentElement)?.closest("[data-work-time]") != null;
    const changed = new MutationObserver((records) => {
      const parts = records.filter((record) => !still(record.target));
      const folds = clicked ? parts.filter((record) => record.type === "attributes") : [];
      if (folds.length > 0) {
        follow.folded(folds.some((record) => record.oldValue !== null
          && !(record.target as Element).hasAttribute("hidden")));
        placeEnd();
      }
      if (parts.length > folds.length) changedContent();
    });
    view.addEventListener("click", click, true);
    view.addEventListener("scroll", placeEnd);
    changed.observe(view, { childList: true, subtree: true, characterData: true, attributeFilter: ["hidden"],
      attributeOldValue: true });
    resized.observe(view);
    watch();
    return () => {
      changed.disconnect();
      resized.disconnect();
      view.removeEventListener("click", click, true);
      view.removeEventListener("scroll", placeEnd);
      follow.dispose();
      follower.current = undefined;
    };
  }, []);
  // The clock of the relative times of the panel.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const clock = setInterval(() => setNow(new Date()), CLOCK_STEP);
    return () => clearInterval(clock);
  }, []);
  // The panel shows the newest message before its first paint. A collapsed panel does not scroll, so it also shows
  // the newest message, or a steering input that came in, when it opens again.
  useLayoutEffect(() => {
    const view = conversationView.current;
    if (!collapsed && view !== null && !reveal(view) && followNewest.current) follower.current?.toEnd(false);
  }, [collapsed]);
  // The drawer of a replacement comes out of the panel.
  const closesDrawer = useContext(Replacements)?.closes;
  useEffect(() => { if (collapsed) closesDrawer?.(); }, [collapsed, closesDrawer]);

  const showAssistance = (scope: ProjectScope, response: GetProjectAssistanceResponse) => {
    const owned = response.project_scope.owner_user_id === scope.owner_user_id
      && response.project_scope.project_id === scope.project_id;
    // A Project without a binding uses the destination that the deployment offers (ADR 0048).
    setAvailability(owned ? response.assistance?.availability ?? "available" : "unavailable");
    setModel(owned ? response.model : undefined);
  };

  // The assistance reads of the context, in the order of their start. The answer of a read shows only when no read
  // that started after it is open and no read that started after it gave an answer (#2155). So an earlier answer
  // waits while a later read is open, and it shows when each later read ended with no answer.
  const assistanceReads = useRef<AssistanceRead[]>([]);
  const startRead = () => {
    const read: AssistanceRead = { answer: "open" };
    assistanceReads.current.push(read);
    return read;
  };
  /** Ends `read` with its answer, or with no answer, and shows the answer that the rule gives now. */
  const endRead = (read: AssistanceRead, answer: (() => void) | undefined) => {
    const reads = assistanceReads.current;
    if (!reads.includes(read)) return;
    read.answer = answer ?? "none";
    for (let index = reads.length - 1; index >= 0; index -= 1) {
      const later = reads[index]!.answer;
      if (later === "open") return;
      if (later !== "none") {
        reads.splice(0, index + 1);
        later();
        return;
      }
    }
    reads.length = 0;
  };
  useEffect(() => {
    if (context === undefined) return;
    const read = startRead();
    void (context.reads?.take("assistance") ?? readFirstAssistance({
      baseUrl: context.baseUrl, fetchImpl: context.fetchImpl,
      projectId: context.scope.project_id,
    })).then((response) => {
      endRead(read, () => showAssistance(context.scope, response));
    }).catch(() => {
      endRead(read, () => setAvailability("unavailable"));
    });
    // Each read of the earlier context shows nothing.
    return () => { assistanceReads.current = []; };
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

  // The follow of the stored record starts after the assistance read and the Skills read.
  useEffect(() => { requests?.start(); }, [requests]);
  // The end is in the commit that removes the panel, so a message that has no command then gets none, and the composer
  // of the next view takes it.
  useLayoutEffect(() => () => { requests?.close(); }, [requests]);

  const terminal = run !== undefined && settledRun(run);

  // The add control counts the references of the AgentRun that takes the next message toward its limit.
  useEffect(() => {
    if (context === undefined) return;
    setRunReferences(context.scope, reference?.runId === undefined || reference.conversationChoice === "new" || terminal
      || stopping ? [] : (reference.guidance ?? []).reduce((all, input) => mergeReferences(all, input.references),
        reference.references ?? []));
  }, [reference, terminal, stopping]);

  useEffect(() => {
    if (requests === undefined || onOpener === undefined) return;
    onOpener((conversationId) => {
      if (requests.snapshot().exitsLocked) return { opened: false, sentence: CONVERSATION_BUSY_SENTENCE };
      requests.select(conversationId);
      return { opened: true };
    });
    return () => onOpener(undefined);
  }, [requests, onOpener]);

  // The panel opens the Conversation of the address one time, when it first gets it.
  useEffect(() => {
    if (requestedConversationId !== undefined) requests?.openAddressed(requestedConversationId);
  }, [requests, requestedConversationId]);

  /**
   * Reads the assistance one time after `refusal`, so that a refused send ends a held state that is out of date. A
   * failed read keeps the held state, unless the refusal itself says that the assistance is unavailable.
   */
  const readAssistance = async ({ baseUrl, fetchImpl, scope }: AssistantContext, refusal: unknown) => {
    const read = startRead();
    try {
      const response = await getProjectAssistance({ baseUrl, fetchImpl, projectId: scope.project_id });
      endRead(read, () => showAssistance(scope, response));
    } catch {
      // The refusal itself tells that the assistance is unavailable, so its failed read gives that answer.
      endRead(read, refusedWith(refusal, "assistance_unavailable") ? () => setAvailability("unavailable") : undefined);
    }
  };

  refusedSend.current = async (error, cause) => {
    if (context === undefined) return;
    if (cause === "skills") setSkillReads((count) => count + 1);
    await readAssistance(context, error);
  };

  /** Gives true when the send started. `onRecorded` runs after the request record is stored and its command started
   * (rule 1 of #2150). */
  const submit = ({ held, ...send }: PanelSend): boolean => {
    if (availability === "unavailable") {
      setRefused(true);
      return false;
    }
    if (context === undefined || requests === undefined) return false;
    const sent = requests.send({ ...send, chapterId: context.chapterId, canSubmit: context.canSubmit,
      available: availability === "available", model, chosen: held === undefined ? keptEffort : held.chosen,
      onReturned: () => {
        setStarted(false);
        send.onReturned();
      } });
    if (sent) {
      setRefused(false);
      setStarted(true);
    }
    return sent;
  };
  const hold = (held: Omit<HeldSend, "chapterId">) => context?.chapterId === undefined || requests === undefined
    ? undefined : requests.hold({ ...held, chapterId: context.chapterId });

  // A click on an arrow keeps the shown path until the rows of the read come, and shows the clicked version (ADR 0137).
  const switching = opening?.through !== undefined && opening.read === undefined ? opening.through : undefined;
  const shownOpening = switching === undefined ? opening : undefined;
  // The lines of an opened Conversation come only from its read (S7-F1a). The panel calculates no time.
  const opened = shownOpening === undefined ? reference?.opened : shownOpening.read?.opened;
  const earlierHidden = (runId: string | undefined) => opened?.truncated && runId === opened.firstRunId
    ? <p className="assistant-status" data-assistant-earlier-hidden="">更早的消息没有显示。</p> : null;
  // A Conversation that opens is in place of the current one. Its newest Run is the current exchange from the start,
  // so that the controls of that Run stay when the open ends.
  // After `新对话`, the panel shows an empty new Conversation until the next send.
  const fresh = shownOpening === undefined && shownSend === undefined && reference?.conversationChoice === "new";
  // After 从这里分出新对话, the panel shows the turns that the record gives, until the next send (ADR 0140).
  const branching = shownOpening === undefined && shownSend === undefined && reference?.conversationChoice === "branch";
  // From the click to the store of its record, a send shows its own exchange (ADR 0123).
  const drawn = shownSend ?? reference;
  const shownHistory = shownOpening !== undefined
    ? shownOpening.read === undefined ? [] : openedTurns(shownOpening.read, shownOpening.conversationId)
    : drawn === undefined || fresh ? []
      : pathTurns(drawn).map((exchange) => ({ ...exchange, chapterId: exchange.chapterId ?? drawn.chapterId }));
  // A list can be older than a suggestion of this page, so it tells only about the turns from before the load (#2657).
  const suggestionsOf = (runId: string | undefined) => requests?.isStored(runId) === true ? context?.suggestions : undefined;
  // The Run that the shown branch starts after, and the Conversation whose turns are its own turns.
  const branchPoint = shownOpening !== undefined ? shownOpening.read?.branchedFrom : drawn?.branchedFrom;
  const ownConversation = branching ? undefined : shownOpening?.conversationId ?? drawn?.conversationId;
  // The branch view has the line below its current turn, the branch point.
  const lineAt = branchPoint === undefined || branching ? undefined
    : shownHistory.findIndex((exchange) => exchange.runId === branchPoint.runId);
  const newestRow = shownOpening?.read?.rows.at(-1);
  // Until the Run read of the newest Run answers, its exchange shows only the author message and the status line. Each
  // other part comes with that Run read (ADR 0115).
  const current: CurrentExchange | undefined = shownOpening !== undefined
    ? newestRow === undefined ? undefined : { message: newestRow.author_message, chapterId: newestRow.chapter_id,
      runId: newestRow.run_id, conversationId: shownOpening.conversationId, sentAt: newestRow.created_at,
      ...shownVersions(newestRow.versions) }
    : shownSend !== undefined ? shownSend
      : reference === undefined || fresh ? undefined
        : { ...reference, ...(run === undefined ? {} : { run }) };
  const currentRun = current?.run;
  const currentTerminal = currentRun !== undefined && settledRun(currentRun);
  // The text that the model writes while the Run works (ADR 0109).
  const preview = run !== undefined && currentRun === run ? shownPreview(run) : undefined;
  // The texts of a Run that works while the panel shows it, or that a send of the panel started, are paced from their
  // first character, and not shown as texts of the page load.
  const expected = currentTerminal ? undefined
    : run !== undefined && currentRun === run ? run.run_id : started ? current?.runId : undefined;
  useLayoutEffect(() => expected === undefined ? undefined : expectPacedText(expected), [expected]);
  // A message or a 重新生成 that waits before its send.
  const held = shownSend !== undefined && !sending;
  // The panel waits for the Run of the current turn: the live line shows.
  const waiting = !currentTerminal && (shownOpening !== undefined || shownSend !== undefined || unresolved);
  // Before the Run read of an open answers, the row of the Conversation tells if its newest Run works.
  const works = waiting && (currentRun !== undefined || shownOpening === undefined
    || (newestRow !== undefined && !settledRun(newestRow)));
  // The send has no answer of the Server for the time after which the status line tells of a save.
  const noAnswer = useLasts(sending && stoppable, LONG_SAVE_MS);
  // The same for a message that waits for the end of a Run after 停止.
  const stopsLong = useLasts(stopping, LONG_SAVE_MS);
  const savesSlowly = held && context?.textSavesSlowly === true;
  const noConnection = noAnswer || (held && !savesSlowly && stopsLong);
  // While a message waits for that end, only the line of the message shows.
  const stopLine = stopping && shownSend === undefined && shownOpening === undefined;
  // A text of the Run grows while a text of its newest read is new or a text still releases: then `正在处理…` does not
  // show, also between two reads of a text that grows.
  const textGrows = useTextReleases(currentRun?.run_id) || (textGrew && currentRun === run);
  // The Run that works in the panel. After its end it stays here until the author is at the end or another Run shows, so
  // that 回到底部 tells of its result. A Run that the author stopped does not stay.
  const [unseenRun, setUnseenRun] = useState<string>();
  const stillUnseen = works ? current?.runId
    : endBelow && current?.runId === unseenRun && currentRun?.status !== "cancelled" ? unseenRun : undefined;
  if (stillUnseen !== unseenRun) setUnseenRun(stillUnseen);
  const busy = sending || opening !== undefined;
  // True from a send of the panel until the read of its AgentRun, whose texts are then paced from their first character.
  // A Run of a page load or of an opened Conversation does not count. An open and `新对话` end it.
  const read = run !== undefined && run.run_id === reference?.runId && run.conversation_id === reference.conversationId;
  if (started && (opening !== undefined || fresh || (!sending && read))) setStarted(false);
  // A Run that works locks 历史对话. The lock also closes its menu.
  const historyLocked = context === undefined || exitsLocked;
  if (listOpen && historyLocked) setListOpen(false);

  // The arrows are off while a send or a Run works (the record is unresolved); during a read the last click decides.
  const switchable = !sending && shownSend === undefined && shownOpening === undefined && !unresolved;
  // A turn of another Conversation of a branch has no version switch.
  const versionSwitch = (turn: Pick<CurrentExchange, "runId" | "versions" | "versionOf" | "conversationId">)
    : VersionSwitch | undefined => {
    if (turn.conversationId !== undefined && turn.conversationId !== ownConversation) return undefined;
    const versions = turnVersions(turn, switching);
    if (versions === undefined) return undefined;
    const step = (to: string | undefined) => to === undefined || !switchable ? undefined
      : () => requests?.showVersion(to);
    return { n: versions.shown + 1, m: versions.all.length, previous: step(versions.all[versions.shown - 1]),
      next: step(versions.all[versions.shown + 1]) };
  };
  // The turn of a click on an arrow: its answer and each turn after it give way to the loading sentence until the read.
  const switchedAt = switching === undefined ? undefined
    : [...shownHistory, ...current === undefined ? [] : [current]]
      .findIndex((turn) => turnVersions(turn, switching)?.all.includes(switching) === true);
  const cut = switchedAt === undefined || switchedAt < 0 ? undefined : switchedAt;
  const closedCards = closedReplacements([...shownHistory, ...current === undefined ? [] : [current]].map((turn) => {
    const versions = turnVersions(turn, undefined);
    return { results: turn.run && listedResults(turn.run), newest: versions === undefined || versions.shown === versions.all.length - 1 };
  }));
  const loadingTurn = (turn: Pick<CurrentExchange, "message" | "referenceLabels" | "skillNames" | "sentAt">,
    actions: VersionSwitch | undefined) => <>
    <AuthorMessage text={turn.message} labels={turn.referenceLabels} skills={turn.skillNames} catalog={skills} />
    <p className="assistant-status" data-assistant-result-loading="">{RESULT_LOADING_SENTENCE}</p>
    <AnswerActions at={turn.sentAt} now={now} newest copyable={false} versions={actions} />
  </>;

  // The panel shows no Conversation and no message. Its first reads come before the read of the line.
  const empty = context !== undefined && availability !== "unknown" && current === undefined && shownHistory.length === 0
    && shownOpening === undefined;

  const composer = useComposerPort(context?.scope);
  // 重新生成 of the last turn of the shown path shows only when its press can start (the one rule of the composer).
  const againRun = composer?.regenerable;
  const again = againRun === undefined || againRun !== current?.runId ? undefined
    : () => composer?.regenerate(againRun);
  // 从这里分出新对话 shows only when the record lets a branch start now, on a turn that `branchable` counts (ADR 0140). The
  // message field takes the focus at the click.
  const branchAt = (runId: string | undefined, turnRun: ShownRun | undefined) =>
    !branchOpen || runId === undefined || turnRun === undefined || !branchable(turnRun) ? undefined : () => {
      requests?.branch(runId);
      setFieldFocus((requests) => requests + 1);
    };
  // The line below the turns that a branch has from its original. 原对话 opens the original as 历史对话 does.
  const branchLine = branchPoint === undefined ? null : <p className="assistant-branch-line" data-assistant-branch-line="">
    <span>分自<button type="button" data-assistant-branch-origin="" disabled={historyLocked}
      onClick={() => requests?.select(branchPoint.conversationId)}>原对话</button></span></p>;

  const planShows = currentRun !== undefined && shownPlan(currentRun).length > 0;
  const rowShows = currentTerminal || (current !== undefined && versionSwitch(current) !== undefined);

  return (
    <aside id="writing-assistant-panel" className="agent-panel" data-writing-assistant=""
      data-assistant-availability={availability}
      data-assistant-dispatch={busy ? "sending" : refused ? "refused" : run?.status ?? "idle"}
      data-assistant-run-id={opening === undefined ? reference?.runId ?? "" : ""}
      data-assistant-request-id={reference?.correlationId ?? ""}
      aria-label={collapsed ? "写作助手已收起" : "写作助手对话"}>
      <div className="assistant-body" hidden={collapsed}>
        <header className="agent-header">
          <strong>写作助手</strong>
          <SymbolButton name="新对话" data-assistant-new-conversation=""
            disabled={exitsLocked || opening !== undefined
              || !stoppable && (reference === undefined || reference.conversationChoice === "new")}
            onClick={() => requests?.newConversation()}><PlusSymbol /></SymbolButton>
          <SymbolButton ref={historyControl} name="历史对话" data-assistant-conversation-history=""
            aria-haspopup="menu" aria-expanded={listOpen} disabled={historyLocked}
            onClick={() => setListOpen((open) => !open)}><ClockSymbol /></SymbolButton>
          {listOpen && context !== undefined ? <ConversationHistoryMenu scope={context.scope}
            baseUrl={context.baseUrl} fetchImpl={context.fetchImpl} control={historyControl}
            currentConversationId={fresh || branching ? undefined : opening?.conversationId ?? drawn?.conversationId}
            onSelect={(conversationId) => requests?.select(conversationId)} onClose={() => setListOpen(false)} />
            : null}
        </header>
        <div className="assistant-conversation" aria-live="polite" ref={conversationView}>
          {empty ? <LastConversationLine scope={context.scope} baseUrl={context.baseUrl} fetchImpl={context.fetchImpl}
            after={context.reads?.ended} now={now} disabled={historyLocked} onSelect={(conversationId) => {
              requests?.select(conversationId);
              // As after a choice in the menu.
              historyControl.current?.focus();
            }} /> : null}
          {availability === "unavailable" ? (
            <p className="assistant-status">{ASSISTANCE_UNAVAILABLE_SENTENCE}</p>
          ) : null}
          {lineAt === -1 ? branchLine : null}
          {shownHistory.map((exchange, index) => cut !== undefined && index > cut ? null : (
            <Fragment key={exchange.requestId}>
            <section className="assistant-exchange" data-assistant-history-run={exchange.runId}>
              {earlierHidden(exchange.runId)}
              {index === cut ? loadingTurn(exchange, versionSwitch(exchange)) : <>
              <AuthorMessage text={exchange.message} labels={exchange.referenceLabels}
                skills={exchange.skillNames} catalog={skills} />
              {exchange.run === undefined ? null
                : <RunWorkList run={exchange.run} context={context} catalog={skills} input={steeringBubble(exchange.guidance)} asEnded />}
              {exchange.run !== undefined && listedResults(exchange.run) !== undefined
                ? <RunResultList run={exchange.run} results={listedResults(exchange.run)!} context={context} catalog={skills} history closed={closedCards}
                  tree={context?.tree} suggestions={suggestionsOf(exchange.runId)} onNavigate={onNavigateProposal} />
                : <>
                  {exchange.result === undefined ? null
                    : exchange.run !== undefined && answerText(exchange.run) !== undefined
                      ? <AnswerText text={exchange.result} className="assistant-result" />
                      : <p className="assistant-result"
                        data-answer-part={exchange.run !== undefined && answered(exchange.run) ? "" : undefined}>
                        {/* A record of an earlier release has a count sentence that counts each location. */}
                        {exchange.run?.decision.kind === "prose_change" && (exchange.run.decision.locations?.length ?? 0) > 0
                          ? proposalSentence(exchange.run.decision.locations!) : exchange.result}</p>}
                  {exchange.run === undefined ? null : <SkillUseList run={exchange.run} catalog={skills} />}
                  {exchange.run === undefined ? null : <UnknownCallList run={exchange.run} />}
                  {exchange.run === undefined || context === undefined ? null
                    : <ResearchTurn context={context} run={exchange.run} />}
                  {exchange.run?.decision.kind !== "prose_change" ? null
                    : <ProposalLocationLinks locations={exchange.run.decision.locations ?? []} tree={context?.tree} decided={context?.decided}
                      suggestions={suggestionsOf(exchange.runId)} onPointer={context?.onChapterPointer} onNavigate={onNavigateProposal} />}
                  {exchange.run === undefined || !settledRun(exchange.run) ? null
                    : <MemoryLine results={exchange.run.results ?? []} onOpen={context?.openMemoryEntry} />}
                </>}
              {exchange.run?.status !== "cancelled" ? null : <p className="assistant-result">{CANCELLED_SENTENCE}</p>}
              {(exchange.run !== undefined && answered(exchange.run)) || versionSwitch(exchange) !== undefined
                ? <AnswerActions key={exchange.runId} at={exchange.run?.ended_at ?? exchange.sentAt} now={now} newest={false}
                  copyable={exchange.run !== undefined && answered(exchange.run)} versions={versionSwitch(exchange)}
                  branch={branchAt(exchange.runId, exchange.run)} />
                : null}</>}
            </section>
            {index === lineAt ? branchLine : null}
            </Fragment>
          ))}
          {current === undefined || (cut !== undefined && cut < shownHistory.length) ? null : (
            <section className="assistant-exchange" data-assistant-current-run="">
              {earlierHidden(current.runId)}
              {cut === shownHistory.length ? loadingTurn(current, versionSwitch(current)) : <>
              <AuthorMessage text={current.message} labels={current.referenceLabels}
                skills={current.skillNames} catalog={skills} />
              {/* The live line is at the end of the work. It does not show above a text that grows. */}
              {currentRun === undefined ? null : <RunWorkList run={currentRun} context={context} catalog={skills} answers={answers}
                processing={waiting && !textGrows && !stopLine} asEnded={stopLine} input={steeringBubble(current.guidance)} />}
              {currentRun !== undefined || !waiting || stopLine ? null
                : !works ? <p className="assistant-status" data-assistant-result-loading="">{RESULT_LOADING_SENTENCE}</p>
                  : savesSlowly ? <SendWaitsLine />
                  : noConnection ? <SendWaitsLine connection />
                  // The time of the row is the start of its Run. A send has no Run yet.
                  : <ProcessingLine startedAt={shownOpening === undefined ? undefined : newestRow?.created_at} />}
              {/* The result list has one place before and after the Run settles, so a Proposal that shows while the
                Run works keeps its rows (issue 2530). */}
              {currentRun === undefined ? null : <>
                {listedResults(currentRun) === undefined ? null
                  : <RunResultList run={currentRun} answer={answer} results={listedResults(currentRun)!} context={context}
                    catalog={skills}
                    history={false} closed={closedCards}
                    tree={context?.tree} onNavigate={onNavigateProposal} />}
                {runResults(currentRun) !== undefined ? null
                : <>{/* The answer of a stored Decision is complete. It goes on from the place of its Run Preview (issue
                    2524), and a text that was the Work Note until then shows at once, also in the Run Preview (ADR 0172). */}
                  {/* A stored answer of an earlier request of the Run does not show beside a new answer text. */}
                  {answerText(currentRun) !== undefined ? preview?.answer !== undefined ? null
                    : <AnswerText text={answerText(currentRun)!} className="assistant-result" current
                      pace={answerPace(currentRun.run_id, answer, true)} />
                  // The results give the sentence of each Proposal of a read that has them.
                  : resultText(currentRun) === undefined
                    || (currentRun.decision.kind === "prose_change" && currentRun.results !== undefined) ? null
                    : <p className="assistant-result" data-assistant-result=""
                      data-answer-part={answered(currentRun) ? "" : undefined}>{resultText(currentRun)}</p>}
                  {/* A result that the panel shows stays until the Run settles. */}
                  {preview?.answer === undefined ? null
                    : <AnswerText text={preview.answer} className="assistant-result assistant-run-preview-answer"
                      pace={answerPace(currentRun.run_id, answer, answerWhole)} />}
                  <SkillUseList run={currentRun} catalog={skills} />
                  {/* The result list has the call lines of a turn with a shown result (issue 2539). */}
                  {listedResults(currentRun) !== undefined ? null : <UnknownCallList run={currentRun} />}
                  {context === undefined ? null : <ResearchTurn context={context} run={currentRun} />}
                  {!decisionProposal(currentRun) ? null
                    : <ProposalLocationLinks locations={currentRun.decision.locations ?? []} tree={context?.tree} decided={context?.decided}
                      onPointer={context?.onChapterPointer} onNavigate={onNavigateProposal} />}
                  {/* The writes of a Run that ended with a failure sentence are facts (ADR 0130). */}
                  {settledRun(currentRun)
                    ? <MemoryLine results={currentRun.results ?? []} onOpen={context?.openMemoryEntry} /> : null}</>}
              </>}
              {currentRun?.status !== "cancelled" ? null
                : <p className="assistant-result" role="status">{CANCELLED_SENTENCE}</p>}
              {!stopLine ? null : <ProcessingLine startedAt={currentRun?.started_at} stopping />}
              {/* The end of the turn: the plan of a Run that works, then the row. The end of the Run puts the row in the
                place of the plan in one render, and a row that shows with the plan stays. */}
              {!planShows && !rowShows ? null : <div className="assistant-turn-end">
                {planShows ? <RunPlanList run={currentRun} /> : null}
                {/* The row of the last turn of the shown path always shows. */}
                {rowShows ? <AnswerActions key={current.runId ?? "pending"} at={currentRun?.ended_at ?? current.sentAt} now={now} newest
                  copyable={currentRun !== undefined && answered(currentRun)} again={again}
                  versions={versionSwitch(current)}
                  branch={branchAt(current.runId, currentRun)} /> : null}
              </div>}</>}
            </section>
          )}
          {branching ? branchLine : null}
          {/* After a failed open, the panel has no Conversation, and the next message starts a new one. */}
          {reference === undefined && openFailed && opening === undefined && shownSend === undefined
            ? <p className="assistant-status">下一条消息将开始新对话。</p> : null}
          {/* The sentence of an open shows from the click until the messages show (ADR 0123). The failure sentence of
              the earlier record stays in the status until the open records the Conversation, so it does not show
              during the open. */}
          {opening !== undefined ? opening.read === undefined && opening.through === undefined
            ? <p role="status">正在打开对话…</p> : null
            : steeringWaits ? <SendWaitsLine connection status />
              : status.length > 0 ? <p role="status">{status}</p> : null}
        </div>
        <AssistantComposer key={context === undefined ? "none" : `${context.scope.owner_user_id}:${context.scope.project_id}`}
          context={context} available={availability === "available"} sending={busy} stopping={stopping}
          onStopSend={stoppable ? requests?.stop : undefined} current={reference} run={run} regenerable={regenerable}
          focusRequest={fieldFocus}
          toEnd={endBelow ? <ToEndButton ref={toEndButton} run={currentRun} work={toEndWork({ works, run: currentRun, stopping, textGrows,
            offline: noConnection || steeringWaits, unseen: unseenRun !== undefined })} onClick={() => {
              follower.current?.start();
              follower.current?.toEnd(true);
            }} /> : null}
          skills={skills} model={availability === "available" ? model : undefined}
          chosen={keptEffort} onEffort={(value) => {
            if (context === undefined) return;
            setKeptEffort(value);
            keepEffort(context.scope, value);
          }}
          onSend={submit} onHold={hold} onRunControl={(runId?: string) => requests?.runControl(runId) ?? NO_RUN_CONTROL}
          onControlHeld={(held) => requests?.holdControl(held)} onStopRun={(run) => requests?.stopRun(run)}
          onStopsGoOn={() => requests?.goOnWithStops()}
          onNoConnection={setSteeringWaits}
          onReveal={onReveal}
          onGuidanceRetained={(steeringInputId, labels, references) => {
            // The panel shows the steering input, as it shows a sent request. A Run read can show it before this
            // reply or after it: the panel shows it now when its bubble is in the work, else when the bubble comes.
            revealSteering.current = steeringInputId;
            requests?.retainGuidance(steeringInputId, labels, references);
            if (conversationView.current !== null) reveal(conversationView.current);
          }}
          onStatus={(text) => requests?.setStatus(text)} />
      </div>
    </aside>
  );
}

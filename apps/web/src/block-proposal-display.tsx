import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { getProposal } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AcceptProposalResponse, BlockProposalInspect, ProjectScope, RejectProposalOperationsResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ArrivalSink } from "./arrival-input.ts";
import { ManuscriptEditor, type ManuscriptEditorProps } from "./manuscript-editor.tsx";
import type { EditorReadyState } from "./editor-types.ts";
import type { BlockProposalProjection, DecisionTarget } from "./block-proposal-decoration.ts";
import type { HeldBlock } from "./accepted-at-click.ts";
import type { OpenCandidate } from "./candidate-input-rule.ts";
import { paragraphsEqual } from "./manuscript-doc.ts";
import { editorParagraphs } from "./chapter-copies.ts";
import type { ChapterHistories } from "./chapter-edit-history.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";
import { canonicalValue as canonical } from "./canonical-value.ts";
import { acceptDraftCandidates, acceptedCandidateTexts, holdCandidateReferences, proposalOfRead,
  releaseAcceptedCandidates, releaseCandidateReferences } from "./selection-reference-draft.ts";
import { endTakenAway, proposalTakenAway, takenAwayAtClick, type TakenAway } from "./taken-away-at-click.ts";
import { admittedOutcome } from "./assistant-versions.ts";
import { authorEditHeads, hidesProposal, replacedAway, useReplacedVersions, type ReplacedVersionsSource }
  from "./replaced-answer-candidates.ts";
import { createChallengeAdmissionWait, type ChallengeAdmissionTimers }
  from "./challenge-admission-wait.ts";
import { acceptDisplayedBlockProposal, rejectDisplayedBlockProposal,
  retryPendingDisplayedAcceptance, retryPendingDisplayedRejection, DecisionWaitCancelled, type DecisionWait, type PageDecisionCall }
  from "./proposal-decision-flow.ts";
import { acceptanceJournalProposals, acceptanceSessionBlocked, hasPendingDisplayedAcceptance, rejectionJournalState,
  knownProblemDisplayedAcceptance, latestDisplayedDecisionIsAcceptance, reconcileDisplayedAcceptance,
  settledDisplayedAcceptance, type StoredAcceptance } from "./acceptance-journal.ts";
import { proposalConditionKind, type ProposalConditionKind } from "./proposal-recovery-surface.ts";
import { proposalCardControls, type ProposalCardFacts } from "./proposal-card-controls.ts";
import { proposalForDecision } from "./proposal-for-decision.ts";
import { DECISION_SEND_LIMIT_MS } from "./decision-request-limit.ts";
import { dispatchDisplayedWithdraw, dispatchDisplayedWithdrawRetry, pendingWithdrawIds, WITHDRAW_UNCHANGED_MESSAGES,
  WITHDRAWN_MESSAGE } from "./withdraw-block-proposal.ts";
import { ProposalDecisionStatus, refusalText, type AcceptanceRefusalStatus }
  from "./proposal-decision-status.tsx";
import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { currentRead, ProposalReadCache, readProposal, type ProposalLocator, type ProposalRead }
  from "./proposal-read-cache.ts";
import { readOpenProposalList, type OpenProposalList } from "./open-proposal-list.ts";
import { RemoveSymbol } from "./ui-symbols.tsx";
import { cardAtClick, endedInRead, ofDecision, otherCards, samePart, undoneCard, unrejectedCard, useReadAfterFailure, withKeptCards }
  from "./waiting-cards.ts";

/** The sentences of an Acceptance that the Server did not apply because the text or its check changed. */
const NOT_ACCEPTED_SENTENCES = {
  invalid: "候选文字的验证已失效，请检查当前结果。",
  conflicted: "正文已变化，候选文字尚未接受。",
} as const;

export type { ProposalLocator } from "./proposal-read-cache.ts";

/** The sentences of a click that sent no command (#2541, #2561). */
/** The sentences of an Acceptance whose error answer proves that it did not apply (`notApplied` of its wait). */
const NOT_APPLIED_SENTENCES = { challenge: "上次接受请求已被拒绝，候选文字仍保留。",
  later_revision: NOT_ACCEPTED_SENTENCES.conflicted } as const;
const NOT_REJECTED_SENTENCE = "此次拒绝未生效，请检查当前候选文字。";
const CHANGED_SENTENCE = "候选文字已变化。请检查当前版本。";
const NOT_SENT_SENTENCE = "本次请求未能执行。";
const CHAPTER_NOT_SAVED_SENTENCE = "稿件还没有保存好，这次没有执行。";
type AnsweredRead = ProposalRead & { proposal: BlockProposalInspect };
const ignoreChanges = () => () => {};
const NO_CALLS: readonly PageDecisionCall[] = [];
const hasAnswer = ({ phase }: PageDecisionCall) => phase === "answered" || phase === "ended";
/** The sentence of a decision that did not apply, with its Proposal, over the reopen after it (#2562). */
export type DecisionSentenceStore = { current: { proposalId: string; sentence: string } | undefined };
/** U9 of #2105: an applied Acceptance whose reopen failed. */
const RELOAD_MESSAGE = "接受结果已记录。请刷新查看当前正文。";

/** A part of a refresh of the open suggestions: the list read or the Proposal reads. */
export type SuggestionReadPart = "list" | "proposals";

export function BlockProposalDisplay({
  scope, chapterId, authoritativeRevisionId, locators, refreshKey, reportedAt, safeToProject,
  onAccepted: onReopen, onDecisionEnd, sentenceStore, shownWork, decisionCall, onDecisionPhase, decisionCalls = NO_CALLS, startSuggestionRead, onSuggestionList, onSuggestionReads, arriving, challengeTimers,
  requestRecord, histories, ...editorProps
}: ManuscriptEditorProps & {
  /** The request record of the assistant panel: the versions whose candidates a 重新生成 takes away. */
  requestRecord?: ReplacedVersionsSource | undefined;
  /** The undo and redo steps of each Chapter. A decision belongs to the Chapter of its Proposal. */
  histories?: Pick<ChapterHistories, "of" | "proposalChapters" | "decisionsEnd" | "openCards"> | undefined;
  scope: ProjectScope;
  chapterId: string;
  authoritativeRevisionId: string;
  locators: readonly ProposalLocator[];
  refreshKey: number;
  /**
   * The `refreshKey` of the last report of each Proposal. A new `refreshKey` reads again only the Proposals that its
   * reports name (#2105).
   */
  reportedAt?: ReadonlyMap<string, number> | undefined;
  /** True when the text of the whole Chapter on the page is the saved text. */
  safeToProject: boolean;
  /** Opens the Project again after a decision. `settled` is true when the decision has a settled response. */
  /**
   * `accepted` is the response of a settled Acceptance of this display, and `removed` gives the target Blocks of its
   * accepted removal Operations (ADR 0116). At the end of `limit`, the requests of the open end and the page stays.
   */
  onAccepted: (settled: boolean, accepted?: AcceptProposalResponse, removed?: readonly string[], limit?: AbortSignal)
    => Promise<void>;
  /** Each end of a decision of this display. A decision can change a Proposal of the Project (ADR 0105). */
  onDecisionEnd?: (() => void) | undefined;
  sentenceStore?: DecisionSentenceStore | undefined;
  /** Gets each decision as work of the page from its click to its result (#2342). */
  shownWork?: Pick<ShownWork, "start"> | undefined;
  /** Gets each decision call from its start to its end, also after the end of this display (#2425). */
  decisionCall?: ((proposalId: string) => () => void) | undefined;
  /** Gets a phase of the call that has this end function. */
  onDecisionPhase?: ((end: () => void, phase: "released" | "answered") => void) | undefined;
  /** The calls of the page, also of an earlier display. */
  decisionCalls?: readonly PageDecisionCall[] | undefined;
  /** The timers of the wait of a decision on a 429 of its Command Challenge (#2188). The default is the global timers. */
  challengeTimers?: ChallengeAdmissionTimers | undefined;
  /** Starts a read of the open suggestions. The returned function receives the Proposals of a complete list. */
  startSuggestionRead?: (() => (proposalIds: readonly string[] | undefined) => void) | undefined;
  /**
   * The text that the editor part shows during the switch to an Arriving Chapter (ADR 0105). Its input goes to `input`
   * while `editable` is true. The editor and the Proposal states of this Chapter end. The reads and the state of this
   * display stay for a switch that fails. The editor moves the Block of the search match `place` into view.
   */
  arriving?: { key: string; blocks: ManuscriptEditorProps["blocks"]; editable?: boolean; input?: ArrivalSink;
    initialSelection?: ManuscriptEditorProps["initialSelection"]; place?: ManuscriptEditorProps["focusPlace"];
    history?: ManuscriptEditorProps["history"]; commandRuns?: ManuscriptEditorProps["commandRuns"] } | undefined;
  /**
   * Each answer of the read of the open suggestions of this Chapter: the Proposal heads of a complete list, or
   * `undefined` for an incomplete list, a failed read, or a Local Edit Journal that stops input. It comes after the
   * input check of the Local Edit Journal, and it uses the input rule of the editor, so input that the answer starts
   * does not stop the editor. The hand-over of Arrival Input waits for it (ADR 0105). `refreshKey` is the key of the
   * read that gave the answer.
   */
  onSuggestionList?: ((heads: readonly string[] | undefined, refreshKey: number) => void) | undefined;
  /** The end of the list read or of the Proposal reads of the current refresh: `failed` when a read failed. */
  onSuggestionReads?: ((part: SuggestionReadPart, failed: boolean) => void) | undefined;
  persistWorkspace: EditorReadyState | undefined;
  onFailure: (error: unknown) => void;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
}) {
  const [reads, setReads] = useState<ProposalRead[]>([]);
  const writing = useSyncExternalStore(editorProps.writing?.subscribe ?? ignoreChanges,
    () => editorProps.writing?.snapshot());
  const settlements = writing?.settlements ?? 0;
  // The writing controller supplies the candidate text, also input that it holds.
  const candidateText = (proposal: BlockProposalInspect, operationId: string) => {
    const shown = writing?.candidates.get(`${proposal.proposal_id}:${operationId}`);
    return shown?.revisions.includes(proposal.revision_id) === true ? shown.text : undefined;
  };
  const [settlementRefresh, setSettlementRefresh] = useState(0);
  const replacing = useReplacedVersions(requestRecord);
  // At the outcome of a 重新生成 its versions stay hidden until the Proposal read of the outcome answers (ADR 0139). Then
  // only the closure of the Server decides. The change of the state in the render keeps a candidate out of each commit.
  // After an admission the Server counts no hidden Proposal as a head of an Author Edit, also before that read.
  const [outcome, setOutcome] = useState<{ count: number; hidden: readonly string[] | undefined; admitted: boolean }>(
    { count: 0, hidden: undefined, admitted: false });
  const [shownReplacing, setShownReplacing] = useState(replacing);
  if (shownReplacing !== replacing) {
    setShownReplacing(replacing);
    if (shownReplacing !== undefined && replacing === undefined) {
      const admitted = requestRecord !== undefined && admittedOutcome(requestRecord.snapshot(), shownReplacing);
      setOutcome(({ count }) => ({ count: count + 1, hidden: shownReplacing, admitted }));
      setSettlementRefresh((value) => value + 1);
    }
  }
  const replaced = replacing ?? outcome.hidden;
  useEffect(() => {
    if (outcome.admitted && outcome.hidden !== undefined) {
      const versions = outcome.hidden;
      // The Server closes no Reversal Proposal then (ADR 0139).
      histories?.decisionsEnd(({ sourceRunId, reversal }) => hidesProposal(versions, sourceRunId, reversal === true));
    }
  }, [outcome]);
  // The holds of the references to the candidates that a 重新生成 hides: the Chapter of the Proposal and the count of
  // the list starts at the hold, or `ended` while the Proposal of an ended hold is still a replaced one.
  const versionHolds = useRef(new Map<string, { chapterId: string; listAfter: number } | "ended">());
  const replacedProposals = reads.flatMap(({ proposal }) => proposal !== undefined && replacedAway(replaced, proposal)
    ? [proposal] : []);
  const replacedIds = replacedProposals.map((proposal) => proposal.proposal_id);
  useEffect(() => () => {
    for (const [proposalId, hold] of versionHolds.current) {
      if (hold !== "ended") releaseCandidateReferences(scope, proposalId, false);
    }
  }, []);
  const [decisionMessages, setDecisionMessages] = useState<Record<string, string>>({});
  // The message of a settled decision. While it is the message of its Proposal, it shows only for a Proposal that the
  // complete list has, as each status of a settled decision (#2105).
  const [settledMessages, setSettledMessages] = useState<Record<string, string>>({});
  // The sentence of the last click on a control of each Proposal that the page refused, or of a failed copy (#2190).
  // The next click on a control of that Proposal removes it. A click that returns because another decision runs is
  // not such a click: the sentence stays.
  const [refusedClicks, setRefusedClicks] = useState<Record<string, string | undefined>>(() => {
    const kept = sentenceStore?.current;
    return kept === undefined ? {} : { [kept.proposalId]: kept.sentence };
  });
  useEffect(() => { if (sentenceStore !== undefined) sentenceStore.current = undefined; }, []);
  // The number of the last such click of each Proposal. A sentence shows only while its click is the last click.
  const lastClicks = useRef(new Map<string, number>());
  const clickControl = (proposalId: string) => {
    const click = (lastClicks.current.get(proposalId) ?? 0) + 1;
    lastClicks.current.set(proposalId, click);
    if (sentenceStore !== undefined) sentenceStore.current = undefined;
    setRefusedClicks((current) => ({ ...current, [proposalId]: undefined }));
    return click;
  };
  const refuseClick = (proposalId: string, click: number, sentence: string) => {
    if (lastClicks.current.get(proposalId) === click) {
      setRefusedClicks((current) => ({ ...current, [proposalId]: sentence }));
    }
  };
  /** Keeps the sentence of a decision that did not apply for the next editor part, when the page opens again. */
  const keepSentence = (proposalId: string, sentence: string) => {
    if (sentenceStore !== undefined) sentenceStore.current = { proposalId, sentence };
  };
  /** The sentence of a decision that did not apply, here and in the next editor part. */
  const notApplied = (proposalId: string, click: number, sentence: string) => {
    refuseClick(proposalId, click, sentence);
    keepSentence(proposalId, sentence);
  };
  // null: a later decision replaced the refusal, so the journal read does not bring it back.
  const [acceptanceRefusals, setAcceptanceRefusals] = useState<Record<string, AcceptanceRefusalStatus | null>>({});
  const [knownProblems, setKnownProblems] = useState<Record<string, {
    status: number; code: string; message: string;
  }>>({});
  const [accepting, setAccepting] = useState<string>();
  const [pendingAcceptances, setPendingAcceptances] = useState<string[]>([]);
  const [decisionGeneration, setDecisionGeneration] = useState(0);
  const [acceptanceCheck, setAcceptanceCheck] = useState<{
    workspace: EditorReadyState | undefined; proposalIds: string; generation: number;
  }>();
  const [recoveredProposalIds, setRecoveredProposalIds] = useState<string[]>([]);
  const [openList, setOpenList] = useState<OpenProposalList>({ kind: "reading" });
  const [journalPendingIds, setJournalPendingIds] = useState<string[]>([]);
  // A new read of the Journal: the counter directly starts only the Journal check (#2192).
  const [journalRefresh, setJournalRefresh] = useState(0);
  // The command of each stored Acceptance that waits for its retry, by its Proposal.
  const [storedAcceptances, setStoredAcceptances] = useState<Record<string, StoredAcceptance>>({});
  const [pendingRejections, setPendingRejections] = useState<string[]>([]);
  const [pendingWithdrawals, setPendingWithdrawals] = useState<string[]>([]);
  const [sessionBlockedIds, setSessionBlockedIds] = useState<string[]>([]);
  const [settledRejections, setSettledRejections] = useState<Record<string,
    "resolved" | "conflicted" | "refused" | "pre_admission_problem">>({});
  const [recoveryUnavailable, setRecoveryUnavailable] = useState(false);
  const [recoveryCheck, setRecoveryCheck] = useState<{ workspace: EditorReadyState; generation: number }>();
  const refreshedAcceptance = useRef(new Set<string>());
  const acceptingRef = useRef(false);
  // A settled decision of this display takes Operations of a Proposal out of the shown suggestions. A Proposal read or a
  // list of the open suggestions that started before the settlement can still show them, so the display does not show
  // them until a later Proposal read and a later complete list answer (#1979). A failed or truncated list does not
  // tell which Proposals are open, so it does not end the rule. A Withdrawal closes the Proposal, so its rule covers
  // each Operation of each revision (`revisionId` undefined, `operationIds` "*"). `readStart` and `listStart` are the
  // last read starts at the settlement.
  const proposalReadStarts = useRef(0);
  const listReadStarts = useRef(0);
  const [shownReadStart, setShownReadStart] = useState(0);
  const [shownListStart, setShownListStart] = useState(0);
  // The Chapter of the last complete open list.
  const [listChapter, setListChapter] = useState<string>();
  type SettledOperations = { proposalId: string; revisionId: string | undefined; operationIds: readonly string[] | "*";
    readStart: number; listStart: number };
  const [settledOperations, setSettledOperations] = useState<SettledOperations[]>([]);
  const earlierReadsShown = (item: SettledOperations) => item.readStart >= shownReadStart
    || item.listStart >= shownListStart;
  const settleOperations = (proposalId: string, revisionId: string | undefined,
    operationIds: readonly string[] | "*") => {
    const settled = { proposalId, revisionId, operationIds, readStart: proposalReadStarts.current,
      listStart: listReadStarts.current };
    setSettledOperations((current) => [...current.filter(earlierReadsShown), settled]);
    const ended = ofDecision({ proposalId, operationIds });
    shownCards.current = otherCards(shownCards.current, ended);
    setKeptCards((current) => otherCards(current, ended));
  };
  // The candidates that a click on Accept, Reject, or Withdraw took away (ADR 0123). Their candidate references stay in
  // the message draft while the answer waits.
  const [takenAway, setTakenAway] = useState<readonly TakenAway[]>([]);
  const takenAwayIds = useRef(new Set<string>());
  // The Proposals whose click got a resolved answer. While no candidate of such a Proposal is on the page, a read from
  // before the answer, or of the closed Proposal, does not show its status again. A later decision on it ends this.
  const [resolvedAtClick, setResolvedAtClick] = useState<readonly string[]>([]);
  const takeAway = (entry: TakenAway) => {
    takenAwayIds.current.add(entry.proposalId);
    holdCandidateReferences(scope, entry.proposalId, entry.operationIds);
    setTakenAway((current) => [...current, entry]);
  };
  const endTakeAway = (proposalId: string, resolved: boolean) => {
    if (takenAwayIds.current.delete(proposalId) && resolved) {
      setResolvedAtClick((current) => current.includes(proposalId) ? current : [...current, proposalId]);
    }
    releaseCandidateReferences(scope, proposalId, resolved);
    setTakenAway((current) => endTakenAway(current, proposalId));
  };
  useEffect(() => () => {
    for (const proposalId of takenAwayIds.current) releaseCandidateReferences(scope, proposalId, false);
  }, []);
  // The Blocks of each Acceptance from the click until the install of the new state (ADR 0123). The entry of an
  // Acceptance that is not applied ends at its answer. The entry of an applied Acceptance ends only when the editor
  // shows a Revision other than the one at the answer, or the Revision of the answer, also after a failed reopen, so
  // the earlier text does not come back. While a Block is held, the editor takes no input and no
  // other decision starts: the document has the earlier text under the held form.
  type HeldAcceptance = { token: number; proposalId: string; cards: readonly BlockProposalProjection[];
    applied?: { shownRevisionId: string; revisionId: string }; blocks: readonly (HeldBlock & { operationId: string })[] };
  const [held, setHeld] = useState<readonly HeldAcceptance[]>([]);
  const heldTokens = useRef(0);
  const heldNow = useRef(held);
  heldNow.current = held;
  const shownRevision = useRef(authoritativeRevisionId);
  shownRevision.current = authoritativeRevisionId;
  const shownHeld = held.filter(({ applied }) => applied === undefined
    || (applied.shownRevisionId === authoritativeRevisionId && applied.revisionId !== authoritativeRevisionId));
  const isHeld = (proposalId: string) => shownHeld.some((item) => item.proposalId === proposalId);
  /** ⌘Z waits while a decision runs (ADR 0152). When the page has no result of it, nothing is left to take back. */
  const endPresses = () => { editorProps.history?.waiting.end(); };
  const pressWaits = editorProps.history?.waiting.undoWaits === true;
  // The cards at the click of a decision or at the press of an Author Undo that goes through the Server, and the ones
  // that ⌘Z gave back, until the page has them from the Server and can take a decision (ADR 0153): a read can fail.
  const [keptCards, setKeptCards] = useState<readonly BlockProposalProjection[]>(() => {
    const given = histories?.openCards;
    return given?.chapterId === chapterId ? given.cards : [];
  });
  useEffect(() => { if (histories !== undefined) histories.openCards = undefined; }, []);
  const shownCards = useRef<readonly BlockProposalProjection[]>([]);
  /** Opens the Project again after a decision. The next part shows the other cards from its start. */
  const onAccepted: typeof onReopen = (...options) => {
    if (histories !== undefined) histories.openCards = { chapterId, cards: shownCards.current };
    return onReopen(...options);
  };
  /** A decision or an Author Undo that runs, a press of ⌘Z that waits, or a held Block: then no other decision starts. */
  const busy = () => acceptingRef.current || shownHeld.length > 0 || editorProps.writing?.undoInProgress() === true
    || editorProps.history?.waiting.undoWaits === true;
  /**
   * Shows the accepted form of the Operations at the click of an Accept or of its retry (ADR 0123), and gives the
   * token of the entry.
   */
  const holdAtClick = (proposalId: string, revisionIds: readonly string[], operationIds: readonly string[]) => {
    heldTokens.current += 1;
    const token = heldTokens.current;
    takeAway({ proposalId, revisionIds, operationIds });
    const cards = projections.filter((item) => item.proposalId === proposalId && operationIds.includes(item.operationId));
    setHeld((current) => [...current, { token, proposalId, cards,
      blocks: cards.map((item) => item.removal === true
          ? { operationId: item.operationId, blockId: item.blockId, removal: true as const }
          : { operationId: item.operationId, blockId: item.blockId, text: item.text }) }]);
    return token;
  };
  const endHeld = (token: number | undefined, proposalId: string) => {
    if (token === undefined) return;
    setHeld((current) => current.filter((item) => item.token !== token));
    endTakeAway(proposalId, false);
  };
  /** After a reload the page can retry a decision of an unknown Chapter. No step is from before it then. */
  const historyOfProposal = (proposalId: string) => {
    if (histories === undefined) return editorProps.history;
    const own = histories.proposalChapters.get(proposalId);
    return own === undefined ? undefined : histories.of(own).edits;
  };
  /**
   * An applied answer: the entry keeps only the accepted Operations, and ends at the Revision of the answer. The
   * candidates of the click are not away now, and the references of the other Operations stay.
   */
  const appliedHeld = (token: number | undefined, response: AcceptProposalResponse) => {
    if (response.effect.kind !== "applied") return;
    historyOfProposal(response.receipt.proposal_id)?.decided(response.effect.author_action_sequence);
    const { revision_id: revisionId, blocks: after } = response.effect.authoritative_revision;
    const accepted = response.receipt.selected_operation_ids;
    const base = editorProps.persistWorkspace?.session.base_snapshot;
    const cards = heldNow.current.find((item) => item.token === token)?.cards
      .filter((item) => accepted.includes(item.operationId)) ?? [];
    if (cards.length === accepted.length
      && base?.authoritative_head_revision_id === response.receipt.prior_authoritative_revision_ids[0]) {
      const own = histories?.proposalChapters.get(response.receipt.proposal_id);
      if (own !== undefined) {
        histories!.of(own).decisions.set(response.effect.author_action_sequence, { cards: cards.map(undoneCard),
          text: { before: editorParagraphs(base!.materialized_revision.blocks), after: editorParagraphs(after) } });
      }
    }
    const applied = { shownRevisionId: shownRevision.current, revisionId };
    setHeld((current) => current.map((item) => item.token !== token ? item : { ...item, applied,
      blocks: item.blocks.filter((block) => accepted.includes(block.operationId)) }));
    const proposalId = response.receipt.proposal_id;
    settleOperations(proposalId, response.receipt.proposal_revision_id, accepted);
    takenAwayIds.current.delete(proposalId);
    releaseAcceptedCandidates(scope, proposalId, accepted);
    setTakenAway((current) => endTakenAway(current, proposalId));
  };
  const isTakenAway = (proposal: BlockProposalInspect, operationId: string) => takenAwayAtClick(takenAway, proposal,
    operationId, proposal.operations.flatMap((item) =>
      writing?.candidates.get(`${proposal.proposal_id}:${item.operation_id}`)?.revisions ?? []));
  const settledEarlier = (proposal: BlockProposalInspect, operationId: string) => settledOperations.some((item) =>
    earlierReadsShown(item) && item.proposalId === proposal.proposal_id
      && (item.revisionId === undefined || item.revisionId === proposal.revision_id)
      && (item.operationIds === "*" || item.operationIds.includes(operationId)));
  // The editor reads a Proposal of the complete list and a Proposal of a decision that is not settled. A locator
  // starts an earlier read only before the list of its report answers (#2105).
  const [listAnsweredKey, setListAnsweredKey] = useState<number>();
  const listComplete = openList.kind === "listed" && openList.complete;
  // The hold of a Proposal of a replaced answer ends only at an answer (#2417): (1) a read of the Proposal, when it is
  // not a replaced one, which gives its closure: after the outcome, or a closed Proposal also before it; or (2) a
  // complete open list of its Chapter, started after the hold, without it.
  // A failed read, a read with no Proposal, a failed or truncated list, and a list of another Chapter keep the hold.
  // The list tells each missing Proposal by itself, also while the reads of other Proposals wait. A layout effect
  // precedes the editor.
  useLayoutEffect(() => {
    const holds = versionHolds.current;
    for (const proposal of replacedProposals) {
      if (holds.has(proposal.proposal_id)) continue;
      holds.set(proposal.proposal_id, { chapterId: proposal.chapter_id, listAfter: listReadStarts.current });
      holdCandidateReferences(scope, proposal.proposal_id, "*");
    }
    const listed = listComplete && openList.kind === "listed" ? openList.locators.map((item) => item.proposalId)
      : undefined;
    for (const [proposalId, hold] of [...holds]) {
      const replacedNow = replacedIds.includes(proposalId);
      if (hold === "ended") {
        if (!replacedNow) holds.delete(proposalId);
        continue;
      }
      const read = replacedNow ? undefined : reads.find((item) => item.locator.proposalId === proposalId)?.proposal;
      const missing = listed !== undefined && !listed.includes(proposalId) && listChapter === hold.chapterId
        && shownListStart > hold.listAfter;
      if (read === undefined && !missing) continue;
      if (replacedNow) holds.set(proposalId, "ended");
      else holds.delete(proposalId);
      releaseCandidateReferences(scope, proposalId, missing || read?.closure !== "open");
    }
  }, [replacedIds.join("|"), reads, listComplete, openList, listChapter, shownListStart]);
  const earlyLocators = listComplete ? locators.filter((locator) =>
    (reportedAt?.get(locator.proposalId) ?? -1) > (listAnsweredKey ?? -1)) : locators;
  const neededIds = [...new Set([...earlyLocators.map((item) => item.proposalId),
    ...(openList.kind === "listed" ? openList.locators.map((item) => item.proposalId) : []), ...recoveredProposalIds])];
  const effectiveLocators = neededIds.map((proposalId) => locators.find((item) => item.proposalId === proposalId)
    ?? (openList.kind === "listed" ? openList.locators.find((item) => item.proposalId === proposalId) : undefined)
    ?? { proposalId, runId: "", decisionId: "" });
  const locatorKey = effectiveLocators.map((item) =>
    `${item.proposalId}:${item.runId}:${item.decisionId}`).join("|");
  const proposalIdsKey = (items: readonly { proposalId: string }[]) =>
    [...new Set(items.map((item) => item.proposalId))].sort().join("|");
  // A re-check keeps the last result. After a new workspace, a new Proposal, or a completed decision, a new check is necessary.
  const recoveryChecked = editorProps.persistWorkspace === undefined
    || (recoveryCheck?.workspace === editorProps.persistWorkspace
      && recoveryCheck.generation === decisionGeneration);
  const acceptanceChecked = acceptanceCheck !== undefined
    && acceptanceCheck.workspace === editorProps.persistWorkspace
    && acceptanceCheck.proposalIds === proposalIdsKey(effectiveLocators)
    && acceptanceCheck.generation === decisionGeneration;
  // Only a Proposal that the Local Edit Journal knows can hold a local Acceptance. A Proposal that a later read adds does not stop text input.
  const journalProposalsChecked = acceptanceCheck !== undefined
    && acceptanceCheck.workspace === editorProps.persistWorkspace
    && acceptanceCheck.generation === decisionGeneration
    && recoveredProposalIds.every((id) => acceptanceCheck.proposalIds.split("|").includes(id));
  // The Proposals of an applied Acceptance whose reopen failed. The message to reload stays also when the list does
  // not have the Proposal, until the page gets the new text (#2105).
  const [reloadIds, setReloadIds] = useState<readonly string[]>([]);
  const acceptedNotShown = (proposalId: string) => {
    // The page takes no decision before a reload, so no button waits.
    setKeptCards([]);
    if (histories !== undefined) histories.openCards = undefined;
    setReloadIds((current) => current.includes(proposalId) ? current : [...current, proposalId]);
  };
  // The work of the decision that runs. The end of the display ends it, when no result came.
  const decisionWork = useRef<((end: WorkEnd) => void) | undefined>(undefined);
  const shownWorkRef = useRef(shownWork);
  shownWorkRef.current = shownWork;
  useEffect(() => () => { decisionWork.current?.("not_saved"); }, []);
  // The call of the decision that runs. Only the end of the call ends it, so the unmount does not (#2425).
  const callEnd = useRef<(() => void) | undefined>(undefined);
  // While the decision runs, the writing controller refuses a switch of the Chapter (#2541, #2562).
  const release = useRef<(() => void) | undefined>(undefined);
  const decisionCallRef = useRef(decisionCall);
  decisionCallRef.current = decisionCall;
  const onDecisionPhaseRef = useRef(onDecisionPhase);
  onDecisionPhaseRef.current = onDecisionPhase;
  /** Takes away the reads of `proposalIds`, also the ones in flight: each can have the state before an answer. */
  const dropReads = (proposalIds: readonly string[]) => {
    for (const proposalId of proposalIds) proposalReads.current?.discardOpen(proposalId);
    setReads((current) => current.filter(({ locator }) => !proposalIds.includes(locator.proposalId)));
  };
  const callPhase = (proposalId: string, phase: "released" | "answered") => {
    release.current?.();
    // A read in flight can have the state before the answer.
    if (phase === "answered") proposalReads.current?.discardOpen(proposalId);
    if (callEnd.current !== undefined) onDecisionPhaseRef.current?.(callEnd.current, phase);
  };
  // The calls that this display started, by their end functions. It handles their results itself.
  const ownCalls = useRef(new Set<() => void>());
  /** True while a call of an earlier display waits for its answer: its record has no result yet, and no retry. */
  const decidedElsewhere = (proposalId: string) => decisionCalls.some((call) => call.proposalId === proposalId
    && !hasAnswer(call) && !ownCalls.current.has(call.end));
  const noResult = (pending: readonly string[], proposalId: string) => pending.includes(proposalId)
    && !decidedElsewhere(proposalId);
  // At the answer of such a call, each read of its Proposal can have the state before it. This display started its reads
  // after the answers that it knows from its start.
  const knownAnswers = useRef<ReadonlySet<() => void>>(undefined);
  knownAnswers.current ??= new Set(decisionCalls.filter(hasAnswer).map((call) => call.end));
  useLayoutEffect(() => {
    const answered = decisionCalls.filter(hasAnswer);
    const decided = answered.filter((call) => !knownAnswers.current!.has(call.end) && !ownCalls.current.has(call.end))
      .map((call) => call.proposalId);
    knownAnswers.current = new Set(answered.map((call) => call.end));
    if (decided.length === 0) return;
    dropReads(decided);
    setSettlementRefresh((value) => value + 1);
  }, [decisionCalls]);
  const endCall = () => {
    release.current?.();
    callEnd.current?.();
    callEnd.current = undefined;
  };
  const startDecision = (proposalId: string) => {
    decisionWork.current?.("not_saved");
    decisionWork.current = shownWorkRef.current?.start();
    endCall();
    callEnd.current = decisionCallRef.current?.(proposalId);
    if (callEnd.current !== undefined) ownCalls.current.add(callEnd.current);
    release.current = editorProps.writing?.startDecision();
    const own = reads.find(({ locator }) => locator.proposalId === proposalId)?.proposal?.chapter_id;
    if (own !== undefined) histories?.proposalChapters.set(proposalId, own);
    setResolvedAtClick((current) => current.filter((id) => id !== proposalId));
    acceptingRef.current = true;
    setKeptCards(projections);
    setAccepting(proposalId);
    setAcceptanceRefusals((current) => ({ ...current, [proposalId]: null }));
    return clickControl(proposalId);
  };
  // A refusal shows only for the Proposal Revision that it refused.
  const currentRefusal = (proposalId: string, proposal: BlockProposalInspect | undefined) => {
    const refusal = acceptanceRefusals[proposalId];
    return refusal != null && refusal.revisionId === proposal?.revision_id ? refusal : undefined;
  };
  const onDecisionEndRef = useRef(onDecisionEnd);
  onDecisionEndRef.current = onDecisionEnd;
  /** `done` is false when an Accept or a Reject did not apply, or has no known result. */
  const finishDecision = (done = true) => {
    decisionWork.current?.(done ? "saved" : "not_saved");
    decisionWork.current = undefined;
    endCall();
    onDecisionEndRef.current?.();
    acceptingRef.current = false;
    setAccepting(undefined);
    setDecisionGeneration((value) => value + 1);
  };
  /** Opens the Project again in the time of one send, so that no retry waits longer (#2562). False after that time. */
  const openAgain = async (settled: boolean) => {
    const limit = new AbortController();
    const timer = setTimeout(() => { limit.abort(new DOMException("The open got no answer in time", "TimeoutError")); },
      DECISION_SEND_LIMIT_MS);
    try { await onAccepted(settled, undefined, undefined, limit.signal); } finally { clearTimeout(timer); }
    return !limit.signal.aborted;
  };
  // The waits of the decision calls of this display on a 429 of the Command Challenge (#2188). Each call opens its own
  // wait at the click, before each `await`, and closes it at its end. The end of the display cancels each wait. A call
  // that ends by the cancel sends nothing more and writes nothing. A call whose Challenge request is open can still get
  // a good answer and send its command.
  const waits = useRef(new Set<DecisionWait>());
  const challengeTimersRef = useRef(challengeTimers);
  challengeTimersRef.current = challengeTimers;
  const [waitingId, setWaitingId] = useState<string>();
  // The end of the display also ends the read of a decision, which can have no answer (#2541).
  const endRead = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => {
    for (const wait of waits.current) wait.admission.cancel();
    waits.current.clear();
    endRead.current?.();
  }, []);
  /**
   * A new wait for one call of a decision of `proposalId`. `close` ends it when the call ends. The flow marks
   * `wait.cancelled` when the call ended by the cancel of the wait: then the call changes nothing of the page.
   */
  const openWait = (proposalId: string, phase: "released" | "answered" = "answered") => {
    const wait: DecisionWait = { admission: createChallengeAdmissionWait(challengeTimersRef.current), waiting: (on) => {
      setWaitingId((current) => on ? proposalId : current === proposalId ? undefined : current);
    }, released: () => { callPhase(proposalId, phase); } };
    waits.current.add(wait);
    return { wait, close: () => {
      waits.current.delete(wait);
      setWaitingId((current) => current === proposalId ? undefined : current);
    } };
  };

  useEffect(() => {
    let active = true;
    const workspace = editorProps.persistWorkspace;
    if (workspace === undefined) return () => { active = false; };
    const generation = decisionGeneration;
    void Promise.all([acceptanceJournalProposals(workspace), rejectionJournalState(workspace),
      pendingWithdrawIds(workspace)])
      .then(([acceptance, rejection, withdrawals]) => {
      if (!active) return;
      // Only a decision that is not settled needs the Operations of its Proposal (#2105).
      const unsettled = [...new Set([...acceptance.unresolvedIds, ...rejection.pendingIds])];
      setRecoveredProposalIds(unsettled);
      setJournalPendingIds(unsettled);
      setPendingRejections(rejection.pendingIds);
      setPendingWithdrawals(withdrawals);
      setSettledRejections(rejection.settledResults);
      setRecoveryUnavailable(false);
    }).catch(() => {
      if (active) setRecoveryUnavailable(true);
    }).finally(() => {
      if (active) setRecoveryCheck({ workspace, generation });
    });
    return () => { active = false; };
  }, [editorProps.persistWorkspace, settlementRefresh, settlements, decisionGeneration, journalRefresh]);

  const startSuggestionReadRef = useRef(startSuggestionRead);
  startSuggestionReadRef.current = startSuggestionRead;
  const onSuggestionListRef = useRef(onSuggestionList);
  onSuggestionListRef.current = onSuggestionList;
  const onSuggestionReadsRef = useRef(onSuggestionReads);
  onSuggestionReadsRef.current = onSuggestionReads;
  const [suggestionList, setSuggestionList] = useState<{ heads: readonly string[] | undefined; refreshKey: number;
    start: number }>();
  useEffect(() => {
    let active = true;
    const record = startSuggestionReadRef.current?.();
    listReadStarts.current += 1;
    const listStart = listReadStarts.current;
    const listKey = refreshKey;
    const listChapterId = chapterId;
    void readOpenProposalList(scope, chapterId, editorProps.baseUrl, editorProps.fetchImpl).then((next) => {
      if (!active) return;
      onSuggestionReadsRef.current?.("list", next.kind === "failed");
      setOpenList((current) => canonical(current) === canonical(next) ? current : next);
      if (next.kind === "listed") record?.(next.complete ? next.heads : undefined);
      setSuggestionList({ heads: next.kind === "listed" && next.complete ? next.heads : undefined, refreshKey,
        start: listStart });
      if (next.kind === "listed" && next.complete) {
        setShownListStart(listStart);
        setListChapter(listChapterId);
        setListAnsweredKey(listKey);
      }
    });
    return () => { active = false; };
  }, [scope.owner_user_id, scope.project_id, chapterId, refreshKey, settlementRefresh, settlements,
    decisionGeneration, locators.map((locator) => locator.proposalId).join("|"),
    editorProps.baseUrl, editorProps.fetchImpl]);
  const inputChecked = acceptanceChecked || journalProposalsChecked;
  // The Local Edit Journal lets the editor accept input: the part of the input rule of the editor below that does not
  // depend on the input itself.
  const journalAccepts = !recoveryUnavailable && journalPendingIds.length === 0 && accepting === undefined
    && pendingAcceptances.length === 0 && shownHeld.length === 0;
  useEffect(() => {
    if (suggestionList === undefined || !inputChecked) return;
    onSuggestionListRef.current?.(journalAccepts ? suggestionList.heads : undefined, suggestionList.refreshKey);
  }, [suggestionList, inputChecked]);

  // The Proposal reads of this display (#2105): `ProposalReadCache` gives the rules of a refresh and of a current read.
  const proposalReads = useRef<ProposalReadCache>(undefined);
  const [readAgainCount, setReadAgainCount] = useState(0);
  // The reads of decisions (#2541). A run of the reads that started before the last one changes nothing.
  const decisionReads = useRef(0);
  const listHeads = openList.kind === "listed" ? openList.heads.join("|") : "";
  useEffect(() => {
    let active = true;
    const identity = [scope.owner_user_id, scope.project_id, chapterId, editorProps.baseUrl, editorProps.fetchImpl];
    let cache = proposalReads.current;
    if (cache === undefined || !cache.matches(identity)) {
      cache = new ProposalReadCache(identity, (locator) => readProposal(scope, locator, editorProps.baseUrl,
        editorProps.fetchImpl), () => setReadAgainCount((value) => value + 1));
      proposalReads.current = cache;
    }
    proposalReadStarts.current += 1;
    const readStart = proposalReadStarts.current;
    // A failed list gives no heads. A truncated list gives the heads that it has.
    const outcomeCount = outcome.count;
    const decisionRead = decisionReads.current;
    // The read of an outcome takes no read in flight, which can have started before the outcome.
    void cache.readsFor({ full: [settlementRefresh, settlements], restart: outcomeCount, refreshKey,
      reportedAt: reportedAt ?? new Map<string, number>(), locators: effectiveLocators,
      heads: openList.kind === "reading" ? undefined : openList.kind === "listed" ? openList.heads : [],
    }).then((result) => {
      // Navigation can reorder the same locators. If the result does not change, no new Acceptance check is necessary.
      const unordered = (items: readonly ProposalRead[]) => canonical([...items].sort((left, right) =>
        left.locator.proposalId.localeCompare(right.locator.proposalId)));
      if (!active || decisionRead !== decisionReads.current) return;
      onSuggestionReadsRef.current?.("proposals", result.some((read) => read.proposal === undefined));
      // A read can come before the answer of a save that it has. The card keeps its Revision and the letters after that
      // save until the save settles, and then the page reads the Proposal again.
      const saves = editorProps.writing?.snapshot().projection.unsettled_proposals;
      setReads((current) => {
        const next = result.map((read) => {
          const known = saves?.[read.locator.proposalId];
          return known === undefined || read.proposal === undefined || known.has(read.proposal.revision_id) ? read
            : current.find(({ proposal }) => proposal?.proposal_id === read.locator.proposalId
              && known.has(proposal.revision_id)) ?? read;
        });
        return unordered(current) === unordered(next) ? current : next;
      });
      setShownReadStart(readStart);
      setOutcome((current) => current.hidden !== undefined && outcomeCount >= current.count
        ? { ...current, hidden: undefined } : current);
    });
    return () => { active = false; };
  }, [scope.owner_user_id, scope.project_id, chapterId, locatorKey, refreshKey,
    settlementRefresh, settlements, listHeads, readAgainCount, outcome.count,
    editorProps.baseUrl, editorProps.fetchImpl]);
  /** The last list read and the last Proposal reads ended, also when one failed. */
  const readsEnded = () => suggestionList?.start === listReadStarts.current && shownReadStart === proposalReadStarts.current;
  // An Author Undo waits here until the page has its candidates. Each entry has the last list read before that Undo.
  // With `checks`, it waits also until the page checked each candidate, so that the buttons of a card can work.
  const readWaits = useRef<{ list: number; checks: boolean; end: () => void }[]>([]);
  /** The page looked in the Journal for a decision of each Proposal that it read. */
  const checksEnded = () => recoveryUnavailable || acceptanceCheck?.generation === decisionGeneration
    && reads.every(({ locator }) => acceptanceCheck.proposalIds.split("|").includes(locator.proposalId));
  /** A read or a check of the candidates runs, or the list has a Proposal whose read starts now. */
  const candidatesRead = () => !readsEnded() || !checksEnded() || openList.kind === "listed"
    && openList.locators.some((item) => !reads.some(({ locator }) => locator.proposalId === item.proposalId));
  /** The page has each open candidate of the Chapter. */
  const candidatesRest = () => readsEnded() && openList.kind === "listed" && openList.locators.every((item) =>
    reads.some(({ proposal }) => proposal?.proposal_id === item.proposalId));
  useEffect(() => {
    if (!readsEnded()) return;
    const checked = checksEnded();
    readWaits.current = readWaits.current.filter(({ list, checks, end }) => {
      if (list === listReadStarts.current || checks && !checked) return true;
      end();
      return false;
    });
    if (readWaits.current.length > 0 || !checked || runs || pressWaits || !candidatesRest()) return;
    if (keptCards.length > 0) setKeptCards([]);
    if (histories !== undefined) histories.openCards = undefined;
  });
  useEffect(() => () => { for (const { end } of readWaits.current) end(); }, []);

  useEffect(() => {
    let active = true;
    const workspace = editorProps.persistWorkspace;
    const needed = proposalIdsKey(effectiveLocators);
    const readKey = proposalIdsKey(reads.map(({ locator }) => locator));
    // Only the first check waits for each read. A later one does not wait for the read of a new Proposal (#2541).
    const first = acceptanceCheck === undefined || acceptanceCheck.workspace !== workspace;
    if (!recoveryChecked || (first && readKey !== needed)) return () => { active = false; };
    const checked = { workspace, proposalIds: readKey, generation: decisionGeneration };
    if (workspace === undefined) {
      setPendingAcceptances([]);
      setSessionBlockedIds([]);
      setAcceptanceCheck(checked);
      return () => { active = false; };
    }
    const blockedIds: string[] = [];
    const stored: Record<string, StoredAcceptance> = {};
    // The Acceptances that the Journal check found not settled. A Proposal with a Rejection that waits is not one.
    const listedAcceptances = journalPendingIds.filter((id) => !pendingRejections.includes(id));
    const checks = reads.map(async ({ locator, proposal }) => {
      if (await acceptanceSessionBlocked(workspace, locator.proposalId)) {
        blockedIds.push(locator.proposalId);
      }
      const problem = await knownProblemDisplayedAcceptance(workspace, locator.proposalId);
      if (active) {
        setKnownProblems((current) => {
          const next = { ...current };
          if (problem === undefined) delete next[locator.proposalId];
          else next[locator.proposalId] = problem;
          return next;
        });
      }
      const settled = await settledDisplayedAcceptance(workspace, locator.proposalId);
      if (settled !== undefined && active) {
        const message = settled.kind === "refused"
          ? "上次接受请求已被拒绝，候选文字仍保留。"
          : {
            applied: "已接受，正文已更新。",
            invalid: "候选文字的验证已失效，请检查当前结果。",
            conflicted: "正文已变化，候选文字尚未接受。",
            refused: "上次接受已被拒绝，候选文字仍保留。",
          }[settled.response.effect.kind];
        setDecisionMessages((current) => ({ [locator.proposalId]: message, ...current }));
        setSettledMessages((current) => ({ [locator.proposalId]: message, ...current }));
        if (settled.kind === "settled" && settled.response.effect.kind === "refused"
          && await latestDisplayedDecisionIsAcceptance(workspace, locator.proposalId) && active) {
          const refusal = { revisionId: settled.response.receipt.proposal_revision_id,
            reason: settled.response.effect.reason, earlier: true };
          setAcceptanceRefusals((current) => ({ [locator.proposalId]: refusal, ...current }));
        }
      }
      if (proposal === undefined) return await hasPendingDisplayedAcceptance(workspace,
        locator.proposalId) ? locator.proposalId : undefined;
      // The open of this view read the Chapter. Only when that read came before the Server applied the Acceptance,
      // the view opens the Project again (#1876).
      const result = await reconcileDisplayedAcceptance(workspace, proposal, authoritativeRevisionId);
      // This check settled the Acceptance: the Server recorded a refusal.
      if (result === "refused") {
        editorProps.writing?.decisionEnded();
        onDecisionEndRef.current?.();
      }
      if (active && !acceptingRef.current && result === "applied_not_shown"
        && !refreshedAcceptance.current.has(proposal.proposal_id)) {
        refreshedAcceptance.current.add(proposal.proposal_id);
        // The applied Acceptance changed a Proposal of the Project, as the end of a decision does (ADR 0105).
        onDecisionEndRef.current?.();
        await openAgain(true);
      }
      if (typeof result === "object") stored[proposal.proposal_id] = result;
      return typeof result === "object" || result === "applied" || result === "applied_not_shown"
        ? proposal.proposal_id : undefined;
    });
    void Promise.all(checks).then((values) => {
      if (!active) return;
      setSessionBlockedIds([...new Set(blockedIds)]);
      setStoredAcceptances(stored);
      setPendingAcceptances([...new Set([...listedAcceptances,
        ...values.filter((value) => value !== undefined)])]);
    }).catch(() => {
      if (!active) return;
      setStoredAcceptances({});
      setPendingAcceptances(reads.map(({ locator }) => locator.proposalId));
    }).finally(() => {
      if (active) setAcceptanceCheck(checked);
    });
    // After all checks of the run ended, also after a failed check: a listed Acceptance with no Acceptance that waits
    // was settled after the Journal check, by this check or by another tab. The Journal check reads the Journal again,
    // so the page shows the result on this load (#2192). Also a replaced run: a later run can have read the flight
    // before the write of this run.
    void Promise.allSettled(checks).then((answers) => {
      if (reads.some(({ locator }, index) => {
        const answer = answers[index];
        return answer?.status === "fulfilled" && answer.value === undefined
          && listedAcceptances.includes(locator.proposalId);
      })) setJournalRefresh((value) => value + 1);
    });
    return () => { active = false; };
  }, [reads, editorProps.persistWorkspace, recoveryChecked, decisionGeneration, proposalIdsKey(effectiveLocators),
    journalPendingIds.join("|"), pendingRejections.join("|")]);

  const blockCounts = new Map<string, number>();
  for (const block of editorProps.blocks) {
    blockCounts.set(block.manuscript_block_id,
      (blockCounts.get(block.manuscript_block_id) ?? 0) + 1);
  }
  let projections: BlockProposalProjection[] = [];
  let unavailable: ProposalRead[] = [];
  // A Proposal whose target Block is not in the Chapter Head has no candidate projection. The author can only reject it.
  const absentTargets: { proposalId: string; operationId: string; blockId: string;
    rejectEligible: boolean; retryRejection: boolean }[] = [];
  // An Operation whose target left the Chapter keeps its surface and Reject, also when the first Operation is applied.
  const absentTarget = (proposalId: string) => absentTargets.some((item) => item.proposalId === proposalId);
  // The complete Server list decides which Proposals the editor shows. A locator only causes an earlier read.
  const listedIds = openList.kind === "listed" && openList.complete
    ? new Set(openList.locators.map((item) => item.proposalId)) : undefined;
  // The controls depend only on the listed Proposals: an early read of an unlisted Proposal does not stop them (#2105).
  const listed = recoveryChecked && listedIds !== undefined;
  const allRead = listed && [...listedIds].every((id) => reads.some(({ proposal }) => proposal?.proposal_id === id));
  // The Journal check of a Proposal, and of each Proposal of a decision that is not settled.
  const checkedIds = acceptanceCheck !== undefined && acceptanceCheck.workspace === editorProps.persistWorkspace
    && acceptanceCheck.generation === decisionGeneration ? acceptanceCheck.proposalIds.split("|") : [];
  const journalChecked = (proposalId: string) => checkedIds.includes(proposalId)
    && recoveredProposalIds.every((id) => checkedIds.includes(id));
  const expectedHeads = authorEditHeads(reads.map(({ proposal }) => proposal), chapterId, outcome);
  // The candidates that the Server counts as Proposal heads of an Author Edit, also while the page draws no card. The
  // Server counts a Proposal that is not a Block edit, for example a Reversal Proposal, as a head of each Author Edit of
  // its Chapter, so it names each Block of the Chapter, with the card of its Operation (ADR 0135).
  const openCandidates = reads.flatMap<OpenCandidate>(({ proposal }) => {
    if (proposal?.chapter_id !== chapterId || proposal.closure !== "open") return [];
    const pending = proposal.operations.filter((item) => item.resolution === "pending"
      && item.reservation_state === "unresolved" && !settledEarlier(proposal, item.operation_id)
      && !isTakenAway(proposal, item.operation_id));
    const candidate = (blockId: string, operationId: string) => ({ blockId, proposalId: proposal.proposal_id,
      operationId });
    if (proposal.kind === "block_edit" || pending.length === 0) {
      return pending.map((item) => candidate(item.manuscript_block_id, item.operation_id));
    }
    return editorProps.blocks.map(({ manuscript_block_id: blockId }) => candidate(blockId, (pending.find((item) =>
      item.manuscript_block_id === blockId) ?? pending[0]!).operation_id));
  });
  // A closed Proposal has no candidate, also before the open list arrives: a superseded Operation stays pending (ADR 0139).
  // A hidden Proposal has no candidate from the start of the request of the 重新生成, and `openCandidates` keeps it
  // until the read of the outcome.
  const pendingOperations = reads.flatMap<ProposalRead & { operation: BlockProposalInspect["operations"][number] | undefined }>(({ locator, proposal }) => proposal === undefined
    ? [{ locator, proposal, operation: undefined }]
    : proposal.closure !== "open" || replacedAway(replaced, proposal) ? []
    : proposal.operations.filter((item) => item.resolution === "pending"
      && !settledEarlier(proposal, item.operation_id) && !isTakenAway(proposal, item.operation_id))
      .map((operation) => ({ locator, proposal, operation })));
  const awayAtClick = (proposal: BlockProposalInspect | undefined) => proposal !== undefined
    && (proposalTakenAway(takenAway, proposal,
      (operationId) => settledEarlier(proposal, operationId) || isTakenAway(proposal, operationId))
      || (resolvedAtClick.includes(proposal.proposal_id)
        && ![...projections, ...unavailable.map(({ locator }) => ({ proposalId: locator.proposalId }))]
          .some((item) => item.proposalId === proposal.proposal_id)));
  // The facts of the display for one pending Operation of a read Proposal.
  const controlsOf = (proposal: BlockProposalInspect, operation: BlockProposalInspect["operations"][number],
    condition: ProposalConditionKind, local: Partial<ProposalCardFacts["local"]> = {}) => proposalCardControls({
    proposal: {
      generation: proposal.generation, validation: proposal.validation, closure: proposal.closure, condition,
      receiptResult: proposal.validation_receipt.kind === "present" ? proposal.validation_receipt.result : undefined,
      problemCode: knownProblems[proposal.proposal_id]?.code,
    },
    operation: { reservationState: operation.reservation_state, removal: operation.operation_kind === "removal",
      candidateEmpty: operation.candidate_text.length === 0,
      targetChanged: proposal.base_authoritative_revision_id !== authoritativeRevisionId
        && operation.base_text !== editorProps.blocks.find((block) =>
          block.manuscript_block_id === operation.manuscript_block_id)?.text },
    local: {
      allRead, journalChecked: journalChecked(proposal.proposal_id), recoveryUnavailable,
      journalPending: journalPendingIds.length > 0, sessionOpen: editorProps.persistWorkspace !== undefined,
      // While a Block is held, no decision starts (ADR 0123).
      sessionBlocked: sessionBlockedIds.includes(proposal.proposal_id),
      editable: editorProps.editable && shownHeld.length === 0,
      clickInFlight: accepting === proposal.proposal_id || decidedElsewhere(proposal.proposal_id),
      pendingAcceptance: pendingAcceptances.includes(proposal.proposal_id),
      pendingRejection: pendingRejections.includes(proposal.proposal_id),
      pendingWithdraw: pendingWithdrawals.includes(proposal.proposal_id),
      ...local,
    },
  });
  const savedBlocks = editorParagraphs(
    editorProps.persistWorkspace?.session.base_snapshot.materialized_revision.blocks ?? []);
  /** True when the target of each pending part of `proposal` is the saved one: a button can decide all parts (#2561). */
  const targetsSaved = (proposal: BlockProposalInspect) => pendingOperations.every((item) => {
    if (item.proposal !== proposal || item.operation === undefined) return true;
    const { manuscript_block_id: target } = item.operation;
    const [shown, saved] = [editorProps.blocks, savedBlocks].map((blocks) =>
      blocks.filter((block) => block.manuscript_block_id === target));
    return paragraphsEqual(shown!, saved!);
  });
  for (const { locator, proposal, operation } of pendingOperations) {
    if (proposal !== undefined && proposal.chapter_id !== chapterId) continue;
    if (listedIds !== undefined && !listedIds.has(locator.proposalId)) continue;
    const condition = proposal === undefined ? "absent" : proposalConditionKind(proposal);
    const anchored = proposal !== undefined
      && (proposal.kind === "block_edit" || proposal.kind === "reversal")
      && operation !== undefined
      && blockCounts.get(operation.manuscript_block_id) === 1
      && (safeToProject || targetsSaved(proposal)
        // An Undo that already shows changes the text of its Blocks before the save. Their cards stay.
        || writing?.undone?.cards.some(({ blockId }) => blockId === operation.manuscript_block_id) === true);
    if (!anchored || proposal === undefined || operation === undefined) {
      unavailable.push({ locator, proposal });
      if (proposal !== undefined && operation !== undefined && safeToProject
        && !blockCounts.has(operation.manuscript_block_id)) {
        const { rejectEligible, retryRejection } = controlsOf(proposal, operation, condition);
        absentTargets.push({ proposalId: proposal.proposal_id, operationId: operation.operation_id,
          blockId: operation.manuscript_block_id, rejectEligible, retryRejection });
      }
      continue;
    }
    const localText = candidateText(proposal, operation.operation_id);
    const controls = controlsOf(proposal, operation, condition);
    const stored = storedAcceptances[proposal.proposal_id];
    projections.push({
      proposalId: proposal.proposal_id,
      operationId: operation.operation_id,
      focused: editorProps.focusProposal?.proposalId === proposal.proposal_id
        && editorProps.focusProposal.operationId === operation.operation_id
        && editorProps.focusProposal.revisionId === proposal.revision_id,
      pendingOperationIds: proposal.operations.filter((item) => item.resolution === "pending").map((item) => item.operation_id).sort(),
      atomicBundle: proposal.bundle_policy === "atomic",
      ...(operation.operation_kind === "removal"
        ? { removal: true, explanation: operation.explanation } : {}),
      revisionId: proposal.revision_id,
      blockId: operation.manuscript_block_id,
      sourceRunId: proposal.source.kind === "agent_run_decision" ? proposal.source.run_id : "",
      sourceDecisionId: proposal.source.kind === "agent_run_decision" ? proposal.source.decision_id : "",
      text: localText ?? operation.candidate_text,
      ...controls,
      reversal: proposal.kind === "reversal",
      beforeRetry: controls.retryRejection ? cardAtClick(controlsOf(proposal, operation, condition, { allRead: true,
        journalChecked: true, journalPending: false, editable: true, pendingRejection: false })) : undefined,
      // The retry is of the stored command, so only the card of one of its Operations, in its Revision, has it.
      retryPending: controls.retryPending && (stored === undefined || (stored.revisionId === proposal.revision_id
        && stored.operationIds.includes(operation.operation_id))),
      conditionKind: condition,
      validity: proposal.validation,
      expectedHeads,
      localPending: localText !== undefined,
    });
  }

  // An Author Undo that goes through the Server, to the end of its reads. An Undo of a step in the page has none of the two.
  const undoAtServer = writing?.undoing === true || writing?.undone !== undefined
    // New input ends `undoing`, and the Undo that went out still runs.
    || editorProps.writing?.undoInProgress() === true;
  const undoRuns = undoAtServer || pressWaits;
  const runs = accepting !== undefined || shownHeld.length > 0 || undoAtServer;
  const ended = (card: BlockProposalProjection) => endedInRead(card,
    reads.find(({ proposal }) => proposal?.proposal_id === card.proposalId)?.proposal);
  const shown = withKeptCards({ cards: projections, kept: keptCards, undone: writing?.undone?.cards ?? [], openCandidates,
    runs, pressWaits,
    // In 需要处理 a read-only editor has no 接受, 拒绝, or 撤回.
    stopped: !runs && !pressWaits && !(editorProps.editable && journalAccepts) && writing?.projection.save_state === "needs_attention",
    isGone: (card) => hidesProposal(replaced, card.sourceRunId, card.reversal === true) || takenAway.some((entry) => ofDecision(entry)(card))
      // A read from before the Undo has the Rejection that it takes back.
      || ended(card) && writing?.undone?.cards.some(samePart(card)) !== true });
  projections = shown.cards;
  openCandidates.push(...shown.added.map(({ blockId, proposalId, operationId }) => ({ blockId, proposalId, operationId })));
  unavailable = unavailable.filter(({ locator }) => !shown.added.some((card) => card.proposalId === locator.proposalId));
  shownCards.current = projections;
  useLayoutEffect(() => {
    // The cards that ⌘Z gives back come from the Undo itself: when it changes nothing, they go.
    if (undoRuns) setKeptCards(shownCards.current.filter((card) => writing?.undone?.cards.some(samePart(card)) !== true));
  }, [undoRuns, undoAtServer]);
  // The Undo of an Acceptance puts the caret at the change. The one of a Rejection changes no text.
  const givenBack = writing?.undone?.text === false ? writing.undone.cards.at(-1)?.operationId : undefined;
  useEffect(() => {
    if (givenBack === undefined) return;
    document.querySelector(`.block-proposal[data-proposal-operation-id="${givenBack}"]`)?.scrollIntoView({ block: "nearest" });
  }, [givenBack]);
  // A later failed read does not bring an ended card back.
  useEffect(() => { if (keptCards.some(ended)) setKeptCards((current) => current.filter((card) => !ended(card))); });
  useReadAfterFailure(openList.kind === "failed" || reads.some(({ proposal }) => proposal === undefined),
    () => { if (readsEnded()) setSettlementRefresh((value) => value + 1); });

  /** True when a covered Operation or its candidate text is not the one that the author saw at the press (#2541). */
  const changedSincePress = ({ proposalId, texts = {}, otherParts }: DecisionTarget) => otherParts === true
    || projections.some((item) => item.proposalId === proposalId && item.operationId in texts
      && item.text !== texts[item.operationId]);

  /** The Revisions of the Proposal that a click takes away: the shown one, and the head that the list gives. */
  const revisionsAtClick = (proposalId: string, revisionId: string) => [revisionId,
    ...(openList.kind === "listed" ? openList.heads : []).flatMap((head) => head.startsWith(`${proposalId}@`)
      ? [head.slice(proposalId.length + 1)] : [])];
  /** The Proposal and the Chapter Head for the command of a click on `control`, or the sentence of a refused click. */
  const decisionProposal = async (target: DecisionTarget, click: number,
    shown: AnsweredRead, wait: DecisionWait,
    control: "eligible" | "rejectEligible" | "withdrawEligible") => {
    await editorProps.writing?.flush();
    const now = editorProps.writing?.snapshot();
    const saved = now?.projection.save_state === "saved" && now.projection.unsettled_intent_count === 0;
    const headRevisionId = now?.projection.authoritative_revision_id ?? authoritativeRevisionId;
    // The click can come before the Journal answers for the last input, so the page asks again here.
    if (!saved && await editorProps.writing?.allowsDecision() === false) return "请先完成当前输入。";
    // A Withdrawal takes the candidate away, so it does not need the saved text.
    if (!saved && control !== "withdrawEligible") {
      if (editorProps.writing?.chapterTextWaits()) return CHAPTER_NOT_SAVED_SENTENCE;
      refuseClick(target.proposalId, click, "请先保存候选文字。");
      throw new Error("请先保存候选文字。");
    }
    const { proposal: displayed } = shown;
    const current = revisionsAtClick(target.proposalId, target.revisionId).every((head) => currentRead(shown, head))
      && displayed.operations.every((operation) => {
        const revisions = now?.candidates.get(`${displayed.proposal_id}:${operation.operation_id}`)?.revisions ?? [];
        return !revisions.includes(displayed.revision_id) || revisions.at(-1) === displayed.revision_id;
      });
    const cache = proposalReads.current;
    if (current || cache === undefined) return { proposal: displayed, headRevisionId };
    const answer = waits.current.has(wait) ? await Promise.race([cache.readForDecision(shown.locator),
      new Promise<undefined>((resolve) => { endRead.current = () => resolve(undefined); })]) : undefined;
    if (answer === undefined) {
      // The display ended before the answer: the decision wrote nothing, and it sends nothing.
      wait.cancelled = true;
      throw new DecisionWaitCancelled();
    }
    const { proposal } = answer.read;
    if (proposal === undefined) return NOT_SENT_SENTENCE;
    // The display takes the latest read, and the click hides the Revision of the decision too.
    decisionReads.current += 1;
    setReadAgainCount((value) => value + 1);
    setReads((items) => items.map((item) => item.locator.proposalId === target.proposalId
      ? answer.latest : item));
    setTakenAway((items) => items.map((item) => item.proposalId !== target.proposalId ? item
      : { ...item, revisionIds: [...item.revisionIds, proposal.revision_id] }));
    const { texts, ...covered } = target;
    const decided = proposalForDecision({
      // After a failed save, the text at the press can be one that the Server does not have.
      target: saved ? target : covered, shown: displayed, read: proposal,
      permitted: (item) => controlsOf(proposal, item, proposalConditionKind(proposal))[control],
    });
    return decided === undefined ? CHANGED_SENTENCE : { proposal: decided, headRevisionId };
  };
  /** The end of a click that sent no command: the candidate shows again with `sentence`. */
  const notSent = (proposalId: string, click: number, sentence: string) => {
    setDecisionMessages((current) => ({ ...current, [proposalId]: sentence }));
    refuseClick(proposalId, click, sentence);
  };
  /** A click that the page refuses at once. */
  const refuseAtOnce = (proposalId: string, sentence: string) => {
    notSent(proposalId, clickControl(proposalId), sentence);
    setSettlementRefresh((value) => value + 1);
  };
  const shownRead = (proposalId: string) => reads.find((read): read is AnsweredRead =>
    read.proposal?.proposal_id === proposalId);

  /**
   * Opens the Project again after an Acceptance or a Rejection that failed. When a time limit ended a request of the
   * call, the page does not: its retry would wait for more answers of a Server that gives none. A page that stays shows
   * the state that the reopen would give (#2562).
   */
  const reopenAfterFailure = async (wait: DecisionWait) => {
    const opened = (wait.notApplied !== undefined || wait.limited !== true) && await openAgain(false).catch(() => false);
    if (!opened) editorProps.writing?.decisionUnconfirmed();
  };
  /** The end of an Acceptance call that failed: with no known result, or with an answer that it did not apply. */
  const acceptanceFailed = async (proposalId: string, click: number, wait: DecisionWait, message: () => string) => {
    const sentence = wait.notApplied === undefined ? undefined : NOT_APPLIED_SENTENCES[wait.notApplied];
    setDecisionMessages((current) => ({ ...current, [proposalId]: sentence ?? message() }));
    if (sentence !== undefined) notApplied(proposalId, click, sentence);
    setSettlementRefresh((value) => value + 1);
    await reopenAfterFailure(wait);
  };

  /** The sentence of an Acceptance call of the card that failed. */
  const acceptanceFailure = (error: unknown) => historicalAcknowledgementUnavailable(error)
    ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
    : error instanceof Error && error.message === "Acceptance session is closed" ? "请先恢复写作会话。系统不会自动提交。"
      : error instanceof Error && error.message.startsWith("请先") ? error.message
        : "接受结果暂不可确认。请刷新检查，或重试同一操作。";

  const acceptDisplayed = (target: DecisionTarget) => {
    if (busy()) return;
    if (pendingAcceptances.includes(target.proposalId)) {
      retryPending(target.proposalId, "card");
      return;
    }
    const shown = shownRead(target.proposalId);
    const displayed = shown?.proposal;
    const receipt = displayed?.validation_receipt;
    const projection = projections.find((item) => item.proposalId === target.proposalId
      && item.operationId === target.operationId);
    const workspace = editorProps.persistWorkspace;
    if (shown === undefined || displayed === undefined || projection?.eligible !== true
      || displayed.revision_id !== target.revisionId
      || changedSincePress(target)
      || receipt?.kind !== "present"
      || (receipt.result !== "valid" && receipt.result !== "conflicted")
      || displayed.operations.find((item) => item.operation_id === target.operationId
        && item.manuscript_block_id === projection.blockId) === undefined
      || workspace === undefined) {
      refuseAtOnce(target.proposalId, CHANGED_SENTENCE);
      return;
    }
    if (editorProps.writing?.stopsDecision()) {
      refuseAtOnce(target.proposalId, "请先完成当前输入。");
      return;
    }
    const click = startDecision(target.proposalId);
    const opened = openWait(target.proposalId);
    const operationIds = target.operationIds ?? [target.operationId];
    let token: number | undefined;
    let applied = false;
    void (async () => {
      try {
        if (editorProps.writing?.hasIncompleteInput()) {
          refuseClick(target.proposalId, click, "请先完成当前输入。");
          throw new Error("请先完成当前输入。");
        }
        // The accepted form shows at the click, before the first wait (ADR 0123).
        token = holdAtClick(target.proposalId, revisionsAtClick(target.proposalId, target.revisionId), operationIds);
        const decided = await decisionProposal(target, click, shown, opened.wait, "eligible");
        if (typeof decided === "string") {
          endHeld(token, target.proposalId);
          notSent(target.proposalId, click, decided);
          return;
        }
        const response = await acceptDisplayedBlockProposal({
          baseUrl: editorProps.baseUrl,
          fetchImpl: editorProps.fetchImpl,
          cryptoImpl: editorProps.cryptoImpl,
          workspace,
          proposalId: target.proposalId,
          operationId: target.operationId,
          operationIds: target.operationIds,
          proposalRevisionId: decided.proposal.revision_id,
          validationReceiptId: decided.proposal.validation_receipt.kind === "present"
            ? decided.proposal.validation_receipt.validation_receipt_id : "",
          authoritativeRevisionId: decided.headRevisionId,
          wait: opened.wait,
        });
        if (response.project_scope.owner_user_id !== scope.owner_user_id
          || response.project_scope.project_id !== scope.project_id
          || response.receipt.proposal_id !== target.proposalId
          || response.receipt.proposal_revision_id !== decided.proposal.revision_id
          || JSON.stringify(response.receipt.selected_operation_ids)
            !== JSON.stringify(target.operationIds ?? [target.operationId])) {
          throw new Error("接受结果的身份不匹配。");
        }
        const message = {
          applied: "已接受，正文已更新。",
          ...NOT_ACCEPTED_SENTENCES,
          refused: "此次接受已被拒绝，候选文字仍保留。",
        }[response.effect.kind];
        const refresh = response.effect.kind !== "applied" || !refreshedAcceptance.current.has(target.proposalId);
        applied = response.effect.kind === "applied";
        // The Server has the text of an applied Acceptance before the reopen shows it.
        if (applied) decisionWork.current?.("saved");
        if (!applied) endHeld(token, target.proposalId);
        if (response.effect.kind === "applied") {
          refreshedAcceptance.current.add(target.proposalId);
          // A reference to the accepted candidate text now refers to the same text in the Chapter.
          acceptDraftCandidates(scope, response.receipt, await acceptedCandidates(target.proposalId,
            response.receipt, decided.proposal), response.effect.authoritative_revision.revision_id);
          appliedHeld(token, response);
        }
        setDecisionMessages((current) => ({ ...current, [target.proposalId]: message }));
        setSettledMessages((current) => ({ ...current, [target.proposalId]: message }));
        notAccepted(target.proposalId, click, response);
        // The reopen of an applied Acceptance shows a new editor part, which reads the open suggestions and the
        // Proposals. This display reads them again only when it stays (#1937). When it stays, the accepted Operations
        // do not show from the reads before the Acceptance (#1979).
        const reopens = refresh && applied;
        const readAgain = () => {
          if (applied) {
            settleOperations(target.proposalId, response.receipt.proposal_revision_id,
              response.receipt.selected_operation_ids);
          }
          setSettlementRefresh((value) => value + 1);
        };
        if (!reopens) readAgain();
        try { if (refresh) await onAccepted(true, response, acceptedRemovals(target.proposalId, response.receipt)); }
        catch {
          endPresses();
          if (applied) acceptedNotShown(target.proposalId);
        }
        if (reopens) readAgain();
      } catch (error) {
        // The call ended by the cancel of its wait: the display is gone, and nothing of the page changes (#2188 rule 4).
        if (opened.wait.cancelled === true) return;
        if (!applied) endHeld(token, target.proposalId);
        await acceptanceFailed(target.proposalId, click, opened.wait, () => acceptanceFailure(error));
      } finally {
        if (!applied) endPresses();
        opened.close();
        if (opened.wait.cancelled !== true) finishDecision(applied);
        else endCall();
      }
    })();
  };

  /**
   * The candidate text of each accepted Operation. The displayed read can be of another Proposal Revision, for
   * example after a retry of an acceptance whose read failed, so the display then reads the Proposal again.
   */
  const acceptedCandidates = async (proposalId: string,
    receipt: { proposal_revision_id: string; selected_operation_ids: readonly string[] },
    displayed = reads.find(({ proposal }) => proposal?.proposal_id === proposalId)?.proposal) => {
    if (displayed?.revision_id === receipt.proposal_revision_id) return acceptedCandidateTexts(displayed, receipt);
    const current = await getProposal({ baseUrl: editorProps.baseUrl, fetchImpl: editorProps.fetchImpl,
      projectId: scope.project_id, proposalId }).catch(() => undefined);
    return acceptedCandidateTexts(proposalOfRead(current, scope, proposalId), receipt);
  };

  /** The target Blocks of the accepted removal Operations of a Receipt, from the shown Proposal. */
  const acceptedRemovals = (proposalId: string, receipt: { selected_operation_ids: readonly string[] }) =>
    (reads.find(({ proposal }) => proposal?.proposal_id === proposalId)?.proposal?.operations ?? [])
      .filter((operation) => operation.operation_kind === "removal"
        && receipt.selected_operation_ids.includes(operation.operation_id))
      .map((operation) => operation.manuscript_block_id);

  /** The sentence of an answer that did not accept the candidate, after the candidate comes back (ADR 0123 rule 4). */
  const notAccepted = (proposalId: string, click: number, { effect, receipt }: AcceptProposalResponse) => {
    if (effect.kind === "conflicted" || effect.kind === "invalid") {
      notApplied(proposalId, click, NOT_ACCEPTED_SENTENCES[effect.kind]);
    } else if (effect.kind === "refused" && effect.reason === "stale_proposal_revision") {
      notApplied(proposalId, click, CHANGED_SENTENCE);
    } else if (effect.kind === "refused") {
      const refusal = { revisionId: receipt.proposal_revision_id, reason: effect.reason, earlier: false };
      keepSentence(proposalId, refusalText(refusal));
      setAcceptanceRefusals((current) => ({ ...current, [proposalId]: refusal }));
    }
  };

  /** Sends the stored Acceptance again, from the retry of a card or of the status line. */
  const retryPending = (proposalId: string, place: "card" | "status line") => {
    const workspace = editorProps.persistWorkspace;
    if (busy() || workspace === undefined) return;
    const click = startDecision(proposalId);
    const opened = openWait(proposalId);
    // The retry shows the accepted form at the click when the page has each Operation of the stored command (ADR 0123).
    const stored = storedAcceptances[proposalId];
    const retried = projections.filter((item) => item.proposalId === proposalId && item.retryPending === true);
    const token = stored === undefined || retried.length !== stored.operationIds.length ? undefined
      : holdAtClick(proposalId, revisionsAtClick(proposalId, stored.revisionId), stored.operationIds);
    let applied = false;
    void (async () => {
      try {
        const response = await retryPendingDisplayedAcceptance({
          baseUrl: editorProps.baseUrl,
          fetchImpl: editorProps.fetchImpl,
          cryptoImpl: editorProps.cryptoImpl,
          workspace,
          proposalId,
          wait: opened.wait,
        });
        if (response.project_scope.owner_user_id !== scope.owner_user_id
          || response.project_scope.project_id !== scope.project_id
          || response.receipt.proposal_id !== proposalId) {
          throw new Error("Acceptance result identity changed");
        }
        const refresh = response.effect.kind !== "applied" || !refreshedAcceptance.current.has(proposalId);
        applied = response.effect.kind === "applied";
        // The Server has the text of an applied Acceptance before the reopen shows it.
        if (applied) decisionWork.current?.("saved");
        if (!applied) endHeld(token, proposalId);
        if (response.effect.kind === "applied") {
          refreshedAcceptance.current.add(proposalId);
          acceptDraftCandidates(scope, response.receipt, await acceptedCandidates(proposalId, response.receipt),
            response.effect.authoritative_revision.revision_id);
          appliedHeld(token, response);
        }
        notAccepted(proposalId, click, response);
        // Also when the reopen fails, the accepted Operations do not show from the reads before the Acceptance.
        // A failed reopen of a result that is not applied goes to the handler below, as on `main`.
        try { if (refresh) await onAccepted(true, response, acceptedRemovals(proposalId, response.receipt)); }
        catch (error) {
          endPresses();
          if (response.effect.kind !== "applied") throw error;
          acceptedNotShown(proposalId);
        } finally {
          if (response.effect.kind === "applied") {
            settleOperations(proposalId, response.receipt.proposal_revision_id, response.receipt.selected_operation_ids);
          }
        }
        setSettlementRefresh((value) => value + 1);
      } catch (error) {
        if (opened.wait.cancelled === true) return;
        if (!applied) endHeld(token, proposalId);
        await acceptanceFailed(proposalId, click, opened.wait, () => place === "card" ? acceptanceFailure(error)
          : "接受结果暂不可确认。请重试同一操作。");
      } finally {
        if (!applied) endPresses();
        opened.close();
        if (opened.wait.cancelled !== true) finishDecision(applied);
        else endCall();
      }
    })();
  };

  /**
   * Shows a settled Rejection (#1876). A resolved Rejection does not change the Chapter text, so the view reads the
   * open suggestions again, and the rejected Operations do not show from the reads before it (#1979). A changed Chapter
   * Head or a refusal opens the Project again: another tab can have applied the Operation. A refusal also reads the
   * Proposal again before the reopen, as a refused acceptance does, so the card shows its current revision (#1900).
   * `atClick` has the cards of the page at the click: ⌘Z gives the rejected ones back (ADR 0153).
   */
  const showRejection = async (response: RejectProposalOperationsResponse, atClick: readonly BlockProposalProjection[]) => {
    const { proposal_id: proposalId, proposal_revision_id: revisionId, selected_pending_operation_ids: operationIds }
      = response.receipt;
    endTakeAway(proposalId, response.effect.kind === "resolved");
    if (response.effect.kind !== "resolved") {
      if (response.effect.kind === "refused") setSettlementRefresh((value) => value + 1);
      await onAccepted(true);
      return;
    }
    const { author_action_sequence: action } = response.effect;
    historyOfProposal(proposalId)?.decided(action);
    const own = histories?.proposalChapters.get(proposalId);
    const cards = atClick.filter(ofDecision({ proposalId, operationIds }));
    if (own !== undefined && cards.length === operationIds.length) {
      histories!.of(own).decisions.set(action, { cards: cards.map(unrejectedCard) });
    }
    settleOperations(proposalId, revisionId, operationIds);
    setSettlementRefresh((value) => value + 1);
  };

  const rejectDisplayed = (target: DecisionTarget) => {
    if (busy()) return;
    if (pendingRejections.includes(target.proposalId)) {
      retryRejection(target.proposalId);
      return;
    }
    const shown = shownRead(target.proposalId);
    const displayed = shown?.proposal;
    const projection = [...projections, ...absentTargets].find((item) => item.proposalId === target.proposalId
      && item.operationId === target.operationId);
    const workspace = editorProps.persistWorkspace;
    if (shown === undefined || displayed === undefined || workspace === undefined
      || projection?.rejectEligible !== true
      || displayed.revision_id !== target.revisionId
      || changedSincePress(target)
      || displayed.operations.find((item) => item.operation_id === target.operationId
        && item.manuscript_block_id === projection.blockId) === undefined) {
      refuseAtOnce(target.proposalId, CHANGED_SENTENCE);
      return;
    }
    if (editorProps.writing?.stopsDecision()) {
      refuseAtOnce(target.proposalId, "请先完成当前输入。");
      return;
    }
    const atClick = shownCards.current;
    const click = startDecision(target.proposalId);
    const opened = openWait(target.proposalId);
    let resolved = false;
    void (async () => {
      try {
        if (editorProps.writing?.hasIncompleteInput()) {
          refuseClick(target.proposalId, click, "请先完成当前输入。");
          throw new Error("请先完成当前输入。");
        }
        takeAway({ proposalId: target.proposalId, revisionIds: revisionsAtClick(target.proposalId, target.revisionId),
          operationIds: target.operationIds ?? [target.operationId] });
        const decided = await decisionProposal(target, click, shown, opened.wait, "rejectEligible");
        if (typeof decided === "string") {
          endTakeAway(target.proposalId, false);
          notSent(target.proposalId, click, decided);
          return;
        }
        const response = await rejectDisplayedBlockProposal({
          baseUrl: editorProps.baseUrl, fetchImpl: editorProps.fetchImpl, cryptoImpl: editorProps.cryptoImpl,
          workspace, proposalId: target.proposalId, operationId: target.operationId, operationIds: target.operationIds,
          proposalRevisionId: decided.proposal.revision_id, targetRevisionId: decided.headRevisionId,
          wait: opened.wait });
        if (response.project_scope.owner_user_id !== scope.owner_user_id
          || response.project_scope.project_id !== scope.project_id
          || response.receipt.proposal_id !== target.proposalId
          || response.receipt.proposal_revision_id !== decided.proposal.revision_id
          || JSON.stringify(response.receipt.selected_pending_operation_ids)
            !== JSON.stringify(target.operationIds ?? [target.operationId])) {
          throw new Error("拒绝结果的身份不匹配。");
        }
        resolved = response.effect.kind === "resolved";
        const message = { resolved: "已拒绝，正文保持不变。",
          conflicted: "正文已变化，拒绝结果请检查。",
          refused: NOT_REJECTED_SENTENCE }[response.effect.kind];
        setDecisionMessages((current) => ({ ...current, [target.proposalId]: message }));
        setSettledMessages((current) => ({ ...current, [target.proposalId]: message }));
        // This page has the sentence from the stored answer.
        if (!resolved) keepSentence(target.proposalId, message);
        await showRejection(response, atClick);
      } catch (error) {
        if (opened.wait.cancelled === true) return;
        endTakeAway(target.proposalId, false);
        setDecisionMessages((current) => ({ ...current,
          [target.proposalId]: historicalAcknowledgementUnavailable(error)
            ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
            : error instanceof Error && error.message.startsWith("请先")
              ? error.message : "拒绝结果暂不可确认。请刷新检查，或重试同一操作。" }));
        if (opened.wait.notApplied !== undefined) notApplied(target.proposalId, click, NOT_REJECTED_SENTENCE);
        setSettlementRefresh((value) => value + 1);
        await reopenAfterFailure(opened.wait);
      } finally {
        if (!resolved) endPresses();
        opened.close();
        if (opened.wait.cancelled !== true) finishDecision(resolved);
        else endCall();
      }
    })();
  };

  const retryRejection = (proposalId: string) => {
    const workspace = editorProps.persistWorkspace;
    if (busy() || workspace === undefined) return;
    const atClick = shownCards.current;
    const click = startDecision(proposalId);
    const opened = openWait(proposalId);
    let resolved = false;
    void (async () => {
      try {
        const response = await retryPendingDisplayedRejection({
          baseUrl: editorProps.baseUrl, fetchImpl: editorProps.fetchImpl,
          cryptoImpl: editorProps.cryptoImpl, workspace, proposalId, wait: opened.wait,
        });
        if (response.project_scope.owner_user_id !== scope.owner_user_id
          || response.project_scope.project_id !== scope.project_id
          || response.receipt.proposal_id !== proposalId) {
          throw new Error("Rejection result identity changed");
        }
        resolved = response.effect.kind === "resolved";
        const message = { resolved: "已拒绝，正文保持不变。", conflicted: "正文已变化，拒绝结果请检查。",
          refused: NOT_REJECTED_SENTENCE }[response.effect.kind];
        setDecisionMessages((current) => ({ ...current, [proposalId]: message }));
        setSettledMessages((current) => ({ ...current, [proposalId]: message }));
        if (!resolved) keepSentence(proposalId, message);
        await showRejection(response, atClick);
      } catch {
        if (opened.wait.cancelled === true) return;
        setDecisionMessages((current) => ({ ...current,
          [proposalId]: "拒绝结果暂不可确认。请重试同一操作。" }));
        if (opened.wait.notApplied !== undefined) notApplied(proposalId, click, NOT_REJECTED_SENTENCE);
        setSettlementRefresh((value) => value + 1);
      } finally {
        if (!resolved) endPresses();
        opened.close();
        if (opened.wait.cancelled !== true) finishDecision(resolved);
        else endCall();
      }
    })();
  };

  const sessionReady = () => editorProps.persistWorkspace !== undefined;

  const withdrawControl = {
    baseUrl: editorProps.baseUrl, fetchImpl: editorProps.fetchImpl,
    cryptoImpl: editorProps.cryptoImpl, workspace: editorProps.persistWorkspace,
    markBusy: startDecision,
    markIdle: finishDecision,
    report: (proposalId: string, message: string) => {
      proposalReads.current?.discardOpen(proposalId);
      endTakeAway(proposalId, message === WITHDRAWN_MESSAGE);
      if (message !== WITHDRAWN_MESSAGE) endPresses();
      setDecisionMessages((current) => ({ ...current, [proposalId]: message }));
      // The sentence of the refused check, and of a Withdrawal that did not change the Proposal: the condition
      // sentence of the candidate comes first.
      if ([CHANGED_SENTENCE, NOT_SENT_SENTENCE, CHAPTER_NOT_SAVED_SENTENCE, ...WITHDRAW_UNCHANGED_MESSAGES]
        .includes(message)) {
        (WITHDRAW_UNCHANGED_MESSAGES.includes(message) ? notApplied : refuseClick)(proposalId,
          clickControl(proposalId), message);
      }
    },
    refresh: () => setSettlementRefresh((value) => value + 1),
    withdrawn: (proposalId: string, action: string | null) => {
      historyOfProposal(proposalId)?.decided(action);
      settleOperations(proposalId, undefined, "*");
    },
    // A withdrawal opens the Project with each check of the first open, as before #1875.
    onAccepted: () => onAccepted(false),
  };
  /** The control of one Withdrawal call, with its own wait. */
  const withdrawCall = (proposalId: string) => {
    const opened = openWait(proposalId, "released");
    return { ...withdrawControl, wait: opened.wait, closeWait: opened.close,
      markIdle: () => { opened.close(); finishDecision(); },
      endAfterCancel: endCall };
  };
  const withdrawDisplayed = (target: DecisionTarget) => {
    const shown = shownRead(target.proposalId);
    const projection = projections.find((item) => item.proposalId === target.proposalId
      && item.operationId === target.operationId);
    // A click during a decision opens no wait: nothing would close that wait.
    if (busy()) return;
    const pending = pendingWithdrawals.includes(target.proposalId);
    const eligible = projection?.withdrawEligible === true && !changedSincePress(target);
    if (!pending && eligible && editorProps.writing?.stopsDecision()) {
      refuseAtOnce(target.proposalId, "请先完成当前输入。");
      return;
    }
    const call = withdrawCall(target.proposalId);
    dispatchDisplayedWithdraw({
      ...call, target, pending,
      // The checks of the call refuse a target that the page does not show.
      decisionProposal: () => decisionProposal(target, lastClicks.current.get(target.proposalId) ?? 0, shown!, call.wait,
        "withdrawEligible"),
      takeAway: (proposalId) => takeAway({ proposalId,
        revisionIds: revisionsAtClick(proposalId, target.revisionId), operationIds: "*" }),
      busy: busy(), displayedRevisionId: shown?.proposal.revision_id,
      eligible, sessionReady: sessionReady(),
    });
  };
  const retryWithdraw = (proposalId: string) => {
    if (busy()) return;
    dispatchDisplayedWithdrawRetry({
      ...withdrawCall(proposalId), proposalId, busy: busy(),
    });
  };

  const copyDisplayed = (proposalId: string) => {
    const click = clickControl(proposalId);
    const displayed = reads.find(({ proposal }) => proposal?.proposal_id === proposalId)?.proposal;
    // A kept card has no read.
    if (displayed === undefined ? !projections.some((item) => item.proposalId === proposalId)
      : displayed.candidate_text.length === 0) return;
    void (async () => {
      const current = await getProposal({ baseUrl: editorProps.baseUrl,
        fetchImpl: editorProps.fetchImpl, projectId: scope.project_id, proposalId });
      if (current.project_scope.project_id !== scope.project_id
        || current.proposal.proposal_id !== proposalId) return;
      await navigator.clipboard.writeText(current.proposal.candidate_text);
      setDecisionMessages((current) => ({ ...current, [proposalId]: "已复制候选文字。" }));
    })().catch(() => {
      setDecisionMessages((current) => ({ ...current,
        [proposalId]: "候选文字暂不能复制。请检查当前版本。" }));
      refuseClick(proposalId, click, "候选文字暂不能复制。请检查当前版本。");
    });
  };

  if (arriving !== undefined) {
    // The editor of the earlier Chapter shows the Blocks of this Chapter, with its held Blocks.
    return <ManuscriptEditor key={arriving.key} blocks={arriving.blocks} editable={arriving.editable === true}
      arrival={arriving.input} initialSelection={arriving.initialSelection} focusPlace={arriving.place}
      marksLanding={false} onEditLimit={editorProps.onEditLimit} history={arriving.history}
      historyControls={editorProps.historyControls} waitingPresses={editorProps.history?.waiting}
      commandRuns={arriving.commandRuns} pressChapter={() => arriving.history?.chapterId}
      onFailure={editorProps.onFailure}
      heldBlocks={arriving.input === undefined ? shownHeld.flatMap((item) => item.blocks) : []} />;
  }
  return (
    <>
      <ManuscriptEditor key="editor" {...editorProps}
        // While a hand-over waits, the input goes to the Arrival Input, and the hand-over waits for the input check.
        editable={editorProps.editable && journalAccepts && writing?.undone?.answered !== false
          && writing?.textUndone !== true
          && (editorProps.arrival !== undefined || inputChecked || (locators.length === 0
            && recoveredProposalIds.length === 0 && writing?.projection.unsettled_intent_count === 0))}
        proposals={projections}
        heldBlocks={shownHeld.flatMap((item) => item.blocks)}
        openCandidates={openCandidates}
        onCandidateSettled={(proposalId) => {
          // An arriving Chapter can show, so the last render does not tell the Undo that got its answer.
          const undone = editorProps.writing?.snapshot().undone;
          // The card of an Undo that already shows does not need the first read of its Proposal, so the editor takes input.
          if (typeof proposalId === "string" && proposalId.length > 0 && undone === undefined) {
            setRecoveredProposalIds((current) => current.includes(proposalId)
              ? current : [...current, proposalId]);
          }
          setSettlementRefresh((value) => value + 1);
          const checks = undone !== undefined;
          if (checks) {
            const { sent: cards } = undone;
            const proposalIds = cards.map((card) => card.proposalId);
            dropReads(proposalIds);
            for (const set of [setDecisionMessages, setSettledMessages]) {
              set((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !proposalIds.includes(id))));
            }
            setKeptCards((current) => [...current, ...cards]);
          }
          return new Promise((end) => { readWaits.current.push({ list: listReadStarts.current, checks, end }); });
        }}
        candidatesRest={candidatesRest} candidatesRead={candidatesRead}
        editorStopped={() => editorProps.editorStopped?.() === true || recoveryUnavailable
          // An applied 接受 whose page did not open again keeps its Block until a reload.
          || inputChecked && accepting === undefined && (shownHeld.length === 0 || reloadIds.length > 0) && !journalAccepts
            && decisionCalls.every(({ phase }) => phase === "ended")}
        onAcceptProposal={acceptDisplayed} onRejectProposal={rejectDisplayed}
        onWithdrawProposal={withdrawDisplayed}
        onCopyProposal={copyDisplayed} />
      {recoveryUnavailable ? <p role="alert">接受记录暂不可读取，请检查本地数据。</p> : null}
      {reads.map(({ locator, proposal }) => (
        // The status of a settled decision shows only for a Proposal that the complete list has (#2105).
        <ProposalDecisionStatus key={locator.proposalId} proposalId={locator.proposalId}
          proposal={proposal} reload={reloadIds.includes(locator.proposalId) ? RELOAD_MESSAGE : undefined}
          problem={listedIds?.has(locator.proposalId) === true ? knownProblems[locator.proposalId] : undefined}
          rejectionResult={listedIds?.has(locator.proposalId) === true ? settledRejections[locator.proposalId]
            : undefined}
          sessionOpen={editorProps.persistWorkspace !== undefined}
          sessionBlocked={sessionBlockedIds.includes(locator.proposalId)}
          pendingRejection={noResult(pendingRejections, locator.proposalId)}
          pendingWithdraw={noResult(pendingWithdrawals, locator.proposalId)}
          pendingAcceptance={noResult(pendingAcceptances, locator.proposalId)}
          away={awayAtClick(proposal) || isHeld(locator.proposalId)}
          accepted={isHeld(locator.proposalId)}
          decisionMessage={listedIds?.has(locator.proposalId) !== true
            && decisionMessages[locator.proposalId] === settledMessages[locator.proposalId]
            ? undefined : decisionMessages[locator.proposalId]}
          acceptanceRefusal={currentRefusal(locator.proposalId, proposal)}
          // A closed Proposal has no card, so its refused click shows nothing.
          refusedClick={proposal === undefined || proposal.closure === "open" ? refusedClicks[locator.proposalId]
            : undefined}
          acceptanceChecked={acceptanceChecked}
          // A retry of a change that a 重新生成 hides waits for the read of its outcome (#2425).
          retryDisabled={accepting !== undefined || replacedIds.includes(locator.proposalId)}
          waiting={waitingId === locator.proposalId}
          onRetryPending={() => retryPending(locator.proposalId, "status line")}
          onRetryRejection={() => retryRejection(locator.proposalId)}
          onRetryWithdraw={() => retryWithdraw(locator.proposalId)} />
      ))}
      {/* The stored decision is sufficient for the retry of a Withdrawal: the list does not have a Proposal whose
          Withdrawal applied, and its read can have no answer (#2562). */}
      {pendingWithdrawals.filter((proposalId) => !reads.some(({ locator }) => locator.proposalId === proposalId))
        .map((proposalId) => (
          <ProposalDecisionStatus key={proposalId} proposalId={proposalId} proposal={undefined} reload={undefined}
            problem={undefined} rejectionResult={undefined} sessionOpen={editorProps.persistWorkspace !== undefined}
            sessionBlocked={false} pendingRejection={false} pendingWithdraw={noResult(pendingWithdrawals, proposalId)}
            pendingAcceptance={false} away={false} accepted={false} decisionMessage={undefined}
            acceptanceRefusal={undefined} refusedClick={undefined} acceptanceChecked
            retryDisabled={accepting !== undefined} waiting={waitingId === proposalId} onRetryPending={() => {}}
            onRetryRejection={() => {}} onRetryWithdraw={() => retryWithdraw(proposalId)} />))}
      {reloadIds.filter((proposalId) => !reads.some(({ locator }) => locator.proposalId === proposalId))
        .map((proposalId) => (
          <p key={proposalId} data-proposal-decision={proposalId} role="status">{RELOAD_MESSAGE}</p>))}
      {unavailable.filter(({ locator, proposal }) => proposal?.operation_resolution !== "applied"
        || !acceptanceChecked || pendingAcceptances.includes(locator.proposalId) || absentTarget(locator.proposalId))
        .map(({ locator, proposal }) => (
        <p className="block-proposal-unavailable" data-proposal-unavailable={locator.proposalId}
          data-proposal-revision-id={proposal?.revision_id ?? ""}
          data-proposal-operation-id={proposal?.operation_id ?? ""}
          data-proposal-source-run-id={proposal?.source.kind === "agent_run_decision" ? proposal.source.run_id : locator.runId}
          data-proposal-source-decision-id={proposal?.source.kind === "agent_run_decision" ? proposal.source.decision_id : locator.decisionId}
          data-proposal-eligibility="unavailable"
          key={locator.proposalId}>
          {proposal?.operation_resolution === "applied" && !absentTarget(locator.proposalId)
            ? !acceptanceChecked ? "正在同步正文。"
              : pendingAcceptances.includes(locator.proposalId)
                ? "正文已变化；此次接受结果尚未确认。" : "已接受，正文已更新。"
            : "候选文字暂不可用，请检查当前章节和正文。"}
          {absentTargets.filter((item) => item.proposalId === locator.proposalId
            && (item.rejectEligible || item.retryRejection)).map((item) => (
            <button type="button" className="block-proposal-reject" data-proposal-reject={item.proposalId}
              key={item.operationId} disabled={accepting !== undefined}
              onClick={() => rejectDisplayed({ proposalId: item.proposalId, operationId: item.operationId,
                revisionId: proposal?.revision_id ?? "",
                ...(proposal?.bundle_policy === "atomic" ? { operationIds: proposal.operations
                  .filter((operation) => operation.resolution === "pending").map((operation) => operation.operation_id).sort() } : {}) })}>
              {item.retryRejection ? "重试拒绝" : <><RemoveSymbol />拒绝</>}</button>))}
        </p>
      ))}
    </>
  );
}

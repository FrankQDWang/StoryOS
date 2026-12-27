import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { getProposal } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AcceptProposalResponse, BlockProposalInspect, ProjectScope,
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
import { acceptDraftCandidates, acceptedCandidateTexts, holdCandidateReferences,
  releaseAcceptedCandidates, releaseCandidateReferences } from "./selection-reference-draft.ts";
import { endTakenAway, proposalTakenAway, takenAwayAtClick, type TakenAway } from "./taken-away-at-click.ts";
import { admittedOutcome } from "./assistant-versions.ts";
import { authorEditHeads, hidesProposal, replacedAway, useReplacedVersions, type ReplacedVersionsSource }
  from "./replaced-answer-candidates.ts";
import { type DecisionAnswers, type DecisionFailure, type DecisionKind, type PageDecisionCall, sendDecision }
  from "./proposal-decision.ts";
import { editsProject } from "./project-edit-lock.ts";
import { ACCEPTANCE_REFUSED_SENTENCE, proposalConditionKind, type ProposalConditionKind } from "./proposal-recovery-surface.ts";
import { proposalCardControls } from "./proposal-card-controls.ts";
import { proposalForDecision } from "./proposal-for-decision.ts";
import { DECISION_SEND_LIMIT_MS } from "./decision-request-limit.ts";
import { ProposalDecisionStatus, refusalText, type AcceptanceRefusalStatus }
  from "./proposal-decision-status.tsx";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "./historical-acknowledgement.ts";
import { currentRead, ProposalReadCache, readProposal, type ProposalLocator, type ProposalRead }
  from "./proposal-read-cache.ts";
import { readOpenProposalList, type OpenProposalList } from "./open-proposal-list.ts";
import { retryWaits } from "./run-watch.ts";
import { RemoveSymbol } from "./ui-symbols.tsx";
import { endedInRead, ofDecision, otherCards, samePart, undoneCard, unrejectedCard, useReadAfterFailure, withKeptCards }
  from "./waiting-cards.ts";

/** The sentences of an Acceptance that the Server did not apply because the text or its check changed. */
const NOT_ACCEPTED_SENTENCES = {
  invalid: "候选文字的验证已失效，请检查当前结果。",
  conflicted: "正文已变化，候选文字尚未接受。",
} as const;

export type { ProposalLocator } from "./proposal-read-cache.ts";

/** The sentence of each decision that the Server refused. */
const REFUSED_SENTENCES: Record<DecisionKind, string> = { accept: ACCEPTANCE_REFUSED_SENTENCE,
  reject: "此次拒绝未生效，请检查当前候选文字。", withdraw: "撤回未生效，请检查当前候选文字。" };
/** The sentences of a click that sent no command (#2541, #2561). */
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
  onAccepted: onReopen, pageLeft, checkText, onDecisionEnd, sentenceStore, shownWork, decisionCall, onDecisionPhase, decisionCalls = NO_CALLS, startSuggestionRead, onSuggestionList, onSuggestionReads, arriving,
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
  /** True when the page shows another Chapter: the end of a decision then changes nothing of the page. */
  pageLeft?: (() => boolean) | undefined;
  /** Reads the Chapter, and opens the Project again when the Server has a later text. */
  checkText?: (() => Promise<void>) | undefined;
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
   * `undefined` for an incomplete list, a failed read, or a decision that stops input. The hand-over of Arrival Input waits
   * for it (ADR 0105). `refreshKey` is the key of the read that gave the answer.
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
  // The Proposals whose candidate the author copied.
  const [copied, setCopied] = useState<readonly string[]>([]);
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
    setCopied((current) => current.filter((id) => id !== proposalId));
    return click;
  };
  const refuseClick = (proposalId: string, click: number, sentence: string) => {
    if (lastClicks.current.get(proposalId) === click) {
      setRefusedClicks((current) => ({ ...current, [proposalId]: sentence }));
    }
  };
  /** Keeps the sentence of a decision that did not apply for the next editor part, when the page opens again. */
  const keepSentence = (proposalId: string, sentence: string) => {
    if (sentenceStore !== undefined && pageLeft?.() !== true) sentenceStore.current = { proposalId, sentence };
  };
  /** The sentence of a decision that did not apply, here and in the next editor part. */
  const notApplied = (proposalId: string, click: number, sentence: string) => {
    refuseClick(proposalId, click, sentence);
    keepSentence(proposalId, sentence);
  };
  const [acceptanceRefusals, setAcceptanceRefusals] = useState<Record<string, AcceptanceRefusalStatus | undefined>>({});
  const [accepting, setAccepting] = useState<string>();
  const [openList, setOpenList] = useState<OpenProposalList>({ kind: "reading" });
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
  // The last run of the Proposal reads that ended. `shownReadStart` leaves out a run that kept an earlier read.
  const [endedReadStart, setEndedReadStart] = useState(0);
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
  const onAccepted: typeof onReopen = async (...options) => {
    if (pageLeft?.() === true) return;
    if (histories !== undefined) histories.openCards = { chapterId, cards: shownCards.current };
    await onReopen(...options);
  };
  /**
   * A read-only tab (ADR 0166), a decision or an Author Undo that runs, a press of ⌘Z that waits, or a held Block: then
   * no other decision starts.
   */
  const busy = () => !editsProject(scope.project_id) || acceptingRef.current || shownHeld.length > 0 || editorProps.writing?.undoInProgress() === true
    || editorProps.history?.waiting.undoWaits === true;
  /**
   * Shows the accepted form of the Operations at the click of an Accept (ADR 0123), and gives the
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
    const base = editorProps.writing?.snapshot().session.base_snapshot;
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
  // The editor reads each Proposal of the complete list. A locator starts an earlier read only before the list of its
  // report answers (#2105).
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
  const listLocators = openList.kind === "listed" ? openList.locators : [];
  const effectiveLocators = [...new Set([...earlyLocators, ...listLocators].map((item) => item.proposalId))]
    .map((proposalId) => [...locators, ...listLocators].find((item) => item.proposalId === proposalId)!);
  const locatorKey = effectiveLocators.map((item) =>
    `${item.proposalId}:${item.runId}:${item.decisionId}`).join("|");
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
  // A decision moves the base, so no text goes from the end of its flush to the end of its call.
  const sendsGo = useRef<(() => void) | undefined>(undefined);
  const holdSends = () => { sendsGo.current ??= editorProps.persistWorkspace?.texts.pause(); };
  const letSendsGo = () => {
    sendsGo.current?.();
    sendsGo.current = undefined;
  };
  const callPhase = (proposalId: string, phase: "released" | "answered") => {
    release.current?.();
    if (phase === "released") letSendsGo();
    // A read in flight can have the state before the answer.
    if (phase === "answered") proposalReads.current?.discardOpen(proposalId);
    if (callEnd.current !== undefined) onDecisionPhaseRef.current?.(callEnd.current, phase);
  };
  // The calls that this display started, by their end functions. It handles their results itself.
  const ownCalls = useRef(new Set<() => void>());
  /** True while a call of an earlier display waits for its answer. */
  const decidedElsewhere = (proposalId: string) => decisionCalls.some((call) => call.proposalId === proposalId
    && !hasAnswer(call) && !ownCalls.current.has(call.end));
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
    letSendsGo();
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
    setAcceptanceRefusals((current) => ({ ...current, [proposalId]: undefined }));
    return clickControl(proposalId);
  };
  // A refusal shows only for the Proposal Revision that it refused.
  const currentRefusal = (proposalId: string, proposal: BlockProposalInspect | undefined) => {
    const refusal = acceptanceRefusals[proposalId];
    return refusal !== undefined && refusal.revisionId === proposal?.revision_id ? refusal : undefined;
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
  };
  /** Opens the Project again in the time of one send, so that the page does not wait longer (#2562). */
  const openAgain = async () => {
    const limit = new AbortController();
    const timer = setTimeout(() => { limit.abort(new DOMException("The open got no answer in time", "TimeoutError")); },
      DECISION_SEND_LIMIT_MS);
    try { await onAccepted(false, undefined, undefined, limit.signal); } finally { clearTimeout(timer); }
  };
  // The end of the display ends the read of a decision, which can have no answer (#2541).
  const displayEnded = useRef(false);
  const endRead = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    displayEnded.current = false;
    return () => {
      displayEnded.current = true;
      endRead.current?.();
    };
  }, []);

  const startSuggestionReadRef = useRef(startSuggestionRead);
  startSuggestionReadRef.current = startSuggestionRead;
  const onSuggestionListRef = useRef(onSuggestionList);
  onSuggestionListRef.current = onSuggestionList;
  const onSuggestionReadsRef = useRef(onSuggestionReads);
  onSuggestionReadsRef.current = onSuggestionReads;
  const [suggestionList, setSuggestionList] = useState<{ heads: readonly string[] | undefined; refreshKey: number;
    start: number; failure?: { again: boolean } | undefined }>();
  // A failed list tells nothing new, so the last list and the last reads stay. After no answer the page reads again by
  // itself, with the waits of the Proposal reads (ADR 0112).
  const listFailed = suggestionList?.failure !== undefined;
  const listFailedNow = useRef(false);
  const listRead = useRef<Promise<void>>(undefined);
  const listWaits = useRef<ReturnType<typeof retryWaits>>(undefined);
  useEffect(() => {
    if (!listFailed) listWaits.current = undefined;
    if (suggestionList?.failure?.again !== true) return undefined;
    listWaits.current ??= retryWaits();
    const timer = setTimeout(() => { setSettlementRefresh((value) => value + 1); }, listWaits.current.next());
    return () => { clearTimeout(timer); };
  }, [suggestionList]);
  useEffect(() => {
    let active = true;
    const record = startSuggestionReadRef.current?.();
    listReadStarts.current += 1;
    const listStart = listReadStarts.current;
    const listKey = refreshKey;
    const listChapterId = chapterId;
    listRead.current = readOpenProposalList(scope, chapterId, editorProps.baseUrl, editorProps.fetchImpl).then((next) => {
      if (!active) return;
      listFailedNow.current = next.kind === "failed";
      onSuggestionReadsRef.current?.("list", next.kind === "failed");
      setOpenList((current) => next.kind === "failed" && current.kind === "listed" || canonical(current) === canonical(next)
        ? current : next);
      if (next.kind === "listed") record?.(next.complete ? next.heads : undefined);
      setSuggestionList({ heads: next.kind === "listed" && next.complete ? next.heads : undefined, refreshKey,
        start: listStart, failure: next.kind === "failed" ? next : undefined });
      if (next.kind === "listed" && next.complete) {
        setShownListStart(listStart);
        setListChapter(listChapterId);
        setListAnsweredKey(listKey);
      }
    });
    return () => { active = false; };
  }, [scope.owner_user_id, scope.project_id, chapterId, refreshKey, settlementRefresh, settlements,
    locators.map((locator) => locator.proposalId).join("|"),
    editorProps.baseUrl, editorProps.fetchImpl]);
  // The part of the input rule of the editor below that does not depend on the input itself.
  const takesInput = accepting === undefined && shownHeld.length === 0;
  useEffect(() => {
    if (suggestionList === undefined) return;
    onSuggestionListRef.current?.(takesInput ? suggestionList.heads : undefined, suggestionList.refreshKey);
  }, [suggestionList]);

  // The Proposal reads of this display (#2105): `ProposalReadCache` gives the rules of a refresh and of a current read.
  const proposalReads = useRef<ProposalReadCache>(undefined);
  const [readAgainCount, setReadAgainCount] = useState(0);
  // The reads of decisions (#2541). A run of the reads that started before the last one changes nothing.
  const decisionReads = useRef(0);
  const listHeads = openList.kind === "listed" && !listFailed ? openList.heads.join("|") : "";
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
      heads: openList.kind === "reading" ? undefined : openList.kind === "listed" && !listFailed ? openList.heads : [],
    }).then(async (result) => {
      // Navigation can reorder the same locators. If the result does not change, no new Acceptance check is necessary.
      const unordered = (items: readonly ProposalRead[]) => canonical([...items].sort((left, right) =>
        left.locator.proposalId.localeCompare(right.locator.proposalId)));
      if (!active || decisionRead !== decisionReads.current) return;
      onSuggestionReadsRef.current?.("proposals", result.some((read) => read.proposal === undefined));
      // A read with no answer keeps the last one only while the list fails too.
      const lost = ({ failure }: ProposalRead) => failure === "again";
      if (result.some(lost)) {
        await listRead.current;
        if (!active || decisionRead !== decisionReads.current) return;
      }
      const keeps = listFailedNow.current && result.some(lost);
      // A read can come before the answer of a save that it has. The card keeps its Revision and the letters after that
      // save until the save settles, and then the page reads the Proposal again.
      const saves = editorProps.writing?.snapshot().projection.unsettled_proposals;
      setReads((current) => {
        const next = result.map((read) => {
          const last = current.find(({ locator }) => locator.proposalId === read.locator.proposalId);
          if (keeps && lost(read) && last !== undefined) return last;
          const known = saves?.[read.locator.proposalId];
          return known === undefined || read.proposal === undefined || known.has(read.proposal.revision_id) ? read
            : current.find(({ proposal }) => proposal?.proposal_id === read.locator.proposalId
              && known.has(proposal.revision_id)) ?? read;
        });
        return unordered(current) === unordered(next) ? current : next;
      });
      setEndedReadStart(readStart);
      if (!keeps) setShownReadStart(readStart);
      setOutcome((current) => current.hidden !== undefined && outcomeCount >= current.count
        ? { ...current, hidden: undefined } : current);
    });
    return () => { active = false; };
  }, [scope.owner_user_id, scope.project_id, chapterId, locatorKey, refreshKey,
    settlementRefresh, settlements, listHeads, readAgainCount, outcome.count,
    editorProps.baseUrl, editorProps.fetchImpl]);
  /** The last list read and the last Proposal reads ended, also when one failed. */
  const readsEnded = () => suggestionList?.start === listReadStarts.current && endedReadStart === proposalReadStarts.current;
  // An Author Undo waits here until the page has its candidates. Each entry has the last list read before that Undo.
  const readWaits = useRef<{ list: number; end: () => void }[]>([]);
  /** A read of the candidates runs, or the list has a Proposal whose read starts now. */
  const candidatesRead = () => !readsEnded() || openList.kind === "listed"
    && openList.locators.some((item) => !reads.some(({ locator }) => locator.proposalId === item.proposalId));
  /** The page has each open candidate of the Chapter. */
  const candidatesRest = () => readsEnded() && !listFailed && openList.kind === "listed" && openList.locators.every((item) =>
    reads.some(({ proposal }) => proposal?.proposal_id === item.proposalId));
  useEffect(() => {
    if (!readsEnded()) return;
    readWaits.current = readWaits.current.filter(({ list, end }) => {
      if (list === listReadStarts.current) return true;
      end();
      return false;
    });
    if (readWaits.current.length > 0 || runs || pressWaits || unknownText !== undefined || !candidatesRest()) return;
    if (keptCards.length > 0) setKeptCards([]);
    if (histories !== undefined) histories.openCards = undefined;
  });
  useEffect(() => () => { for (const { end } of readWaits.current) end(); }, []);

  // After a decision with no answer and no read, the Server can have a later text. The next good list starts one check of
  // it, and the card stays until its end, so no input goes into an earlier text. The number is the last list before that.
  const [unknownText, setUnknownText] = useState<number | "checks">();
  const checkTextRef = useRef(checkText);
  checkTextRef.current = checkText;
  useEffect(() => {
    if (typeof unknownText !== "number" || listFailed || (suggestionList?.start ?? 0) <= unknownText) return;
    setUnknownText("checks");
    void Promise.resolve(checkTextRef.current?.()).catch(() => {})
      .then(() => { setUnknownText((now) => now === "checks" ? undefined : now); });
  }, [suggestionList]);

  const blockCounts = new Map<string, number>();
  for (const block of editorProps.blocks) {
    blockCounts.set(block.manuscript_block_id,
      (blockCounts.get(block.manuscript_block_id) ?? 0) + 1);
  }
  let projections: BlockProposalProjection[] = [];
  let unavailable: ProposalRead[] = [];
  // A Proposal whose target Block is not in the Chapter Head has no candidate projection. The author can only reject it.
  const absentTargets: { proposalId: string; operationId: string; blockId: string;
    rejectEligible: boolean }[] = [];
  // An Operation whose target left the Chapter keeps its surface and Reject, also when the first Operation is applied.
  const absentTarget = (proposalId: string) => absentTargets.some((item) => item.proposalId === proposalId);
  // The complete Server list decides which Proposals the editor shows. A locator only causes an earlier read.
  const listedIds = openList.kind === "listed" && openList.complete
    ? new Set(openList.locators.map((item) => item.proposalId)) : undefined;
  // The controls depend only on the listed Proposals: an early read of an unlisted Proposal does not stop them (#2105).
  const allRead = listedIds !== undefined
    && [...listedIds].every((id) => reads.some(({ proposal }) => proposal?.proposal_id === id));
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
    condition: ProposalConditionKind) => proposalCardControls({
    proposal: {
      generation: proposal.generation, validation: proposal.validation, closure: proposal.closure, condition,
      receiptResult: proposal.validation_receipt.kind === "present" ? proposal.validation_receipt.result : undefined,
    },
    operation: { reservationState: operation.reservation_state, removal: operation.operation_kind === "removal",
      candidateEmpty: operation.candidate_text.length === 0,
      targetChanged: proposal.base_authoritative_revision_id !== authoritativeRevisionId
        && operation.base_text !== editorProps.blocks.find((block) =>
          block.manuscript_block_id === operation.manuscript_block_id)?.text },
    local: {
      allRead, sessionOpen: editorProps.persistWorkspace !== undefined,
      // While a Block is held, no decision starts (ADR 0123).
      editable: editorProps.editable && shownHeld.length === 0,
      clickInFlight: accepting === proposal.proposal_id || decidedElsewhere(proposal.proposal_id),
    },
  });
  const savedBlocks = editorParagraphs(
    editorProps.writing?.snapshot().session.base_snapshot.materialized_revision.blocks ?? []);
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
        const { rejectEligible } = controlsOf(proposal, operation, condition);
        absentTargets.push({ proposalId: proposal.proposal_id, operationId: operation.operation_id,
          blockId: operation.manuscript_block_id, rejectEligible });
      }
      continue;
    }
    const localText = candidateText(proposal, operation.operation_id);
    const controls = controlsOf(proposal, operation, condition);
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
  const ended = (card: BlockProposalProjection) => unknownText === undefined && endedInRead(card,
    reads.find(({ proposal }) => proposal?.proposal_id === card.proposalId)?.proposal);
  const shown = withKeptCards({ cards: projections, kept: keptCards, undone: writing?.undone?.cards ?? [], openCandidates,
    runs, pressWaits,
    // In 需要处理 a read-only editor has no 接受, 拒绝, or 撤回.
    stopped: !runs && !pressWaits && !(editorProps.editable && takesInput) && writing?.projection.save_state === "needs_attention",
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
  useReadAfterFailure(listFailed || reads.some(({ proposal }) => proposal === undefined),
    () => { if (readsEnded()) setSettlementRefresh((value) => value + 1); });

  /** True when a covered Operation or its candidate text is not the one that the author saw at the press (#2541). */
  const changedSincePress = ({ proposalId, texts = {}, otherParts }: DecisionTarget) => otherParts === true
    || projections.some((item) => item.proposalId === proposalId && item.operationId in texts
      && item.text !== texts[item.operationId]);

  /** The Revisions of the Proposal that a click takes away: the shown one, and the head that the list gives. */
  const revisionsAtClick = (proposalId: string, revisionId: string) => [revisionId,
    ...(openList.kind === "listed" ? openList.heads : []).flatMap((head) => head.startsWith(`${proposalId}@`)
      ? [head.slice(proposalId.length + 1)] : [])];
  /**
   * The Proposal and the Chapter Head for the command of a click on `control`, or the sentence of a refused click.
   * `undefined`: the display ended before the read of the Proposal.
   */
  const decisionProposal = async (target: DecisionTarget, shown: AnsweredRead,
    control: "eligible" | "rejectEligible" | "withdrawEligible") => {
    await editorProps.writing?.flush();
    holdSends();
    const now = editorProps.writing?.snapshot();
    const saved = now?.chapterSaved === true && now.projection.unsettled_intent_count === 0;
    const headRevisionId = now?.projection.authoritative_revision_id ?? authoritativeRevisionId;
    // The author can type during the flush, so the page asks again here.
    if (!saved && editorProps.writing?.stopsDecision() === true) return "请先完成当前输入。";
    // A Withdrawal takes the candidate away, so it does not need the saved text.
    if (!saved && control !== "withdrawEligible") {
      return editorProps.writing?.chapterTextWaits() ? CHAPTER_NOT_SAVED_SENTENCE : "请先保存候选文字。";
    }
    const { proposal: displayed } = shown;
    const current = revisionsAtClick(target.proposalId, target.revisionId).every((head) => currentRead(shown, head))
      && displayed.operations.every((operation) => {
        const revisions = now?.candidates.get(`${displayed.proposal_id}:${operation.operation_id}`)?.revisions ?? [];
        return !revisions.includes(displayed.revision_id) || revisions.at(-1) === displayed.revision_id;
      });
    const cache = proposalReads.current;
    if (current || cache === undefined) return { proposal: displayed, headRevisionId };
    const answer = displayEnded.current ? undefined : await Promise.race([cache.readForDecision(shown.locator),
      new Promise<undefined>((resolve) => { endRead.current = () => resolve(undefined); })]);
    if (answer === undefined) return undefined;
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
  /** A click that the page refuses at once. */
  const refuseAtOnce = (proposalId: string, sentence: string) => {
    refuseClick(proposalId, clickControl(proposalId), sentence);
    setSettlementRefresh((value) => value + 1);
  };
  const shownRead = (proposalId: string) => reads.find((read): read is AnsweredRead =>
    read.proposal?.proposal_id === proposalId);

  /**
   * Shows the candidate again with `sentence` after a decision that did not apply, reads the suggestions again, and opens
   * the Project again, except when the Server gives no answer.
   */
  const decisionFailed = async (kind: DecisionKind, proposalId: string, click: number, failed: DecisionFailure) => {
    const { failure } = failed;
    const sentence = failure === "closed" || failure === "session" ? undefined : failure === "no_answer" ? NOT_SENT_SENTENCE
      : failure === "historical" ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
        : failure === "later_revision" ? NOT_ACCEPTED_SENTENCES.conflicted : REFUSED_SENTENCES[kind];
    if (sentence !== undefined) notApplied(proposalId, click, sentence);
    setSettlementRefresh((value) => value + 1);
    if (failure === "no_answer" && !failed.answers) setUnknownText(listReadStarts.current);
    else await openAgain().catch(() => {});
  };

  /**
   * One decision of the author, from the press to its end. `show` shows an answer, and tells if it applied. The page keeps
   * no record of the decision: a reload before its answer shows what the Server has (ADR 0123).
   */
  const decide = <Kind extends DecisionKind>(kind: Kind, target: DecisionTarget,
    show: (answer: DecisionAnswers[Kind], press: { click: number; token: number | undefined; proposal: BlockProposalInspect;
      atClick: readonly BlockProposalProjection[] }) => Promise<boolean>) => {
    if (busy()) return;
    const { proposalId } = target;
    const operationIds = target.operationIds ?? [target.operationId];
    const shown = shownRead(proposalId);
    const workspace = editorProps.persistWorkspace;
    const control = ({ accept: "eligible", reject: "rejectEligible", withdraw: "withdrawEligible" } as const)[kind];
    const card: Partial<BlockProposalProjection> | undefined = [...projections, ...kind === "reject" ? absentTargets : []]
      .find((item) => item.proposalId === proposalId && item.operationId === target.operationId);
    if (shown === undefined || workspace === undefined || card?.[control] !== true
      || shown.proposal.revision_id !== target.revisionId || changedSincePress(target)) {
      refuseAtOnce(proposalId, CHANGED_SENTENCE);
      return;
    }
    if (editorProps.writing?.stopsDecision() || kind !== "withdraw" && editorProps.writing?.hasIncompleteInput()) {
      refuseAtOnce(proposalId, "请先完成当前输入。");
      return;
    }
    const atClick = shownCards.current;
    const click = startDecision(proposalId);
    // The result shows at the click, before the first wait (ADR 0123).
    const revisionIds = revisionsAtClick(proposalId, target.revisionId);
    const token = kind === "accept" ? holdAtClick(proposalId, revisionIds, operationIds) : undefined;
    if (kind !== "accept") takeAway({ proposalId, revisionIds, operationIds: kind === "withdraw" ? "*" : operationIds });
    const comesBack = () => { if (kind === "accept") endHeld(token, proposalId); else endTakeAway(proposalId, false); };
    void (async () => {
      let applied = false;
      try {
        const decided = await decisionProposal(target, shown, control).catch(() => NOT_SENT_SENTENCE);
        // The display ended before the decision had its Proposal, so nothing goes (#2188).
        if (decided === undefined) return;
        if (typeof decided === "string") {
          comesBack();
          refuseClick(proposalId, click, decided);
          return;
        }
        if (kind === "withdraw") callPhase(proposalId, "released");
        const end = await sendDecision(kind, { ...decided, operationIds }, { baseUrl: editorProps.baseUrl,
          projectId: scope.project_id, fetchImpl: editorProps.fetchImpl, cryptoImpl: editorProps.cryptoImpl,
          editorSessionId: workspace.partition.editor_session_id });
        callPhase(proposalId, "answered");
        if ("answer" in end) {
          applied = await show(end.answer, { click, token, proposal: decided.proposal, atClick });
          return;
        }
        comesBack();
        await decisionFailed(kind, proposalId, click, end);
      } catch {
        // The answer is not one of the Server, for example the page of a proxy.
        comesBack();
        await decisionFailed(kind, proposalId, click, { failure: "no_answer", answers: false });
      } finally {
        // With no result of a decision, a press of ⌘Z that waits for it has nothing to take back.
        if (!applied) endPresses();
        finishDecision(applied);
      }
    })();
  };

  const acceptDisplayed = (target: DecisionTarget) => {
    decide("accept", target, async (response, { click, token, proposal }) => {
      const { effect, receipt } = response;
      const { proposalId } = target;
      if (effect.kind !== "applied") {
        endHeld(token, proposalId);
        notAccepted(proposalId, click, response);
        setSettlementRefresh((value) => value + 1);
        await onAccepted(true, response).catch(() => {});
        return false;
      }
      // The Server has the text of an applied Acceptance before the reopen shows it.
      decisionWork.current?.("saved");
      // A reference to the accepted candidate text now refers to the same text in the Chapter.
      acceptDraftCandidates(scope, receipt, acceptedCandidateTexts(proposal, receipt), effect.authoritative_revision.revision_id);
      appliedHeld(token, response);
      const removed = proposal.operations.filter((operation) => operation.operation_kind === "removal"
        && receipt.selected_operation_ids.includes(operation.operation_id)).map((operation) => operation.manuscript_block_id);
      // The reopen shows a new editor part, which reads the suggestions. This display reads them again when it stays (#1937).
      try { await onAccepted(true, response, removed); } catch {
        endPresses();
        acceptedNotShown(proposalId);
      }
      setSettlementRefresh((value) => value + 1);
      return true;
    });
  };

  /** The sentence of an answer that did not accept the candidate, after the candidate comes back (ADR 0123 rule 4). */
  const notAccepted = (proposalId: string, click: number, { effect, receipt }: AcceptProposalResponse) => {
    if (effect.kind === "conflicted" || effect.kind === "invalid") {
      notApplied(proposalId, click, NOT_ACCEPTED_SENTENCES[effect.kind]);
    } else if (effect.kind === "refused" && effect.reason === "stale_proposal_revision") {
      notApplied(proposalId, click, CHANGED_SENTENCE);
    } else if (effect.kind === "refused") {
      const refusal = { revisionId: receipt.proposal_revision_id, reason: effect.reason };
      keepSentence(proposalId, refusalText(refusal));
      setAcceptanceRefusals((current) => ({ ...current, [proposalId]: refusal }));
    }
  };

  /**
   * A resolved Rejection does not change the Chapter text, so the view reads the open suggestions again, and the rejected
   * Operations do not show from the reads before it (#1979). A changed Chapter Head or a refusal opens the Project again:
   * another tab can have applied the Operation. `atClick` has the cards of the page at the click: ⌘Z gives the rejected
   * ones back (ADR 0153).
   */
  const rejectDisplayed = (target: DecisionTarget) => {
    decide("reject", target, async ({ effect, receipt }, { click, atClick }) => {
      const { proposal_id: proposalId, selected_pending_operation_ids: operationIds } = receipt;
      const resolved = effect.kind === "resolved";
      endTakeAway(proposalId, resolved);
      if (!resolved) {
        notApplied(proposalId, click, effect.kind === "conflicted" ? "正文已变化，拒绝结果请检查。" : REFUSED_SENTENCES.reject);
        setSettlementRefresh((value) => value + 1);
        await onAccepted(true).catch(() => {});
        return false;
      }
      const { author_action_sequence: action } = effect;
      historyOfProposal(proposalId)?.decided(action);
      const own = histories?.proposalChapters.get(proposalId);
      const cards = atClick.filter(ofDecision({ proposalId, operationIds }));
      if (own !== undefined && cards.length === operationIds.length) {
        histories!.of(own).decisions.set(action, { cards: cards.map(unrejectedCard) });
      }
      settleOperations(proposalId, receipt.proposal_revision_id, operationIds);
      setSettlementRefresh((value) => value + 1);
      return true;
    });
  };

  const withdrawDisplayed = (target: DecisionTarget) => {
    decide("withdraw", target, async ({ effect }, { click }) => {
      const { proposalId } = target;
      const resolved = effect.kind === "resolved";
      endTakeAway(proposalId, resolved);
      if (resolved) {
        historyOfProposal(proposalId)?.decided(effect.author_action_sequence);
        settleOperations(proposalId, undefined, "*");
      } else {
        notApplied(proposalId, click, effect.kind === "conflicted" ? "正文已变化，撤回未完成。"
          : effect.kind === "no_effect" ? "此次撤回没有改变候选文字。" : REFUSED_SENTENCES.withdraw);
      }
      setSettlementRefresh((value) => value + 1);
      // A withdrawal opens the Project with each check of the first open, as before #1875.
      await onAccepted(false).catch(() => {});
      return resolved;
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
      setCopied((current) => [...current, proposalId]);
    })().catch(() => {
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
        editable={editorProps.editable && takesInput && writing?.undone?.answered !== false
          && writing?.textUndone !== true}
        proposals={projections}
        heldBlocks={shownHeld.flatMap((item) => item.blocks)}
        openCandidates={openCandidates}
        onCandidateSettled={() => {
          // An arriving Chapter can show, so the last render does not tell the Undo that got its answer.
          const undone = editorProps.writing?.snapshot().undone;
          setSettlementRefresh((value) => value + 1);
          if (undone !== undefined) {
            const { sent: cards } = undone;
            const proposalIds = cards.map((card) => card.proposalId);
            dropReads(proposalIds);
            setKeptCards((current) => [...current, ...cards]);
          }
          return new Promise((end) => { readWaits.current.push({ list: listReadStarts.current, end }); });
        }}
        candidatesRest={candidatesRest} candidatesRead={candidatesRead}
        editorStopped={() => editorProps.editorStopped?.() === true
          // An applied 接受 whose page did not open again keeps its Block until a reload.
          || accepting === undefined && shownHeld.length > 0 && reloadIds.length > 0
            && decisionCalls.every(({ phase }) => phase === "ended")}
        onAcceptProposal={acceptDisplayed} onRejectProposal={rejectDisplayed}
        onWithdrawProposal={withdrawDisplayed}
        onCopyProposal={copyDisplayed} />
      {reads.map(({ locator, proposal }) => (
        <ProposalDecisionStatus key={locator.proposalId} proposalId={locator.proposalId}
          proposal={proposal} reload={reloadIds.includes(locator.proposalId) ? RELOAD_MESSAGE : undefined}
          sessionOpen={editorProps.persistWorkspace !== undefined}
          away={awayAtClick(proposal) || isHeld(locator.proposalId)}
          accepted={isHeld(locator.proposalId)}
          copied={copied.includes(locator.proposalId)}
          acceptanceRefusal={currentRefusal(locator.proposalId, proposal)}
          // A closed Proposal has no card, so its refused click shows nothing.
          refusedClick={proposal === undefined || proposal.closure === "open" ? refusedClicks[locator.proposalId]
            : undefined} />
      ))}
      {reloadIds.filter((proposalId) => !reads.some(({ locator }) => locator.proposalId === proposalId))
        .map((proposalId) => (
          <p key={proposalId} data-proposal-decision={proposalId} role="status">{RELOAD_MESSAGE}</p>))}
      {unavailable.filter(({ locator, proposal }) => proposal?.operation_resolution !== "applied"
        || absentTarget(locator.proposalId))
        .map(({ locator, proposal }) => (
        <p className="block-proposal-unavailable" data-proposal-unavailable={locator.proposalId}
          data-proposal-revision-id={proposal?.revision_id ?? ""}
          data-proposal-operation-id={proposal?.operation_id ?? ""}
          data-proposal-source-run-id={proposal?.source.kind === "agent_run_decision" ? proposal.source.run_id : locator.runId}
          data-proposal-source-decision-id={proposal?.source.kind === "agent_run_decision" ? proposal.source.decision_id : locator.decisionId}
          data-proposal-eligibility="unavailable"
          key={locator.proposalId}>
          候选文字暂不可用，请检查当前章节和正文。
          {absentTargets.filter((item) => item.proposalId === locator.proposalId && item.rejectEligible).map((item) => (
            <button type="button" className="block-proposal-reject" data-proposal-reject={item.proposalId}
              key={item.operationId} disabled={accepting !== undefined}
              onClick={() => rejectDisplayed({ proposalId: item.proposalId, operationId: item.operationId,
                revisionId: proposal?.revision_id ?? "",
                ...(proposal?.bundle_policy === "atomic" ? { operationIds: proposal.operations
                  .filter((operation) => operation.resolution === "pending").map((operation) => operation.operation_id).sort() } : {}) })}>
              <RemoveSymbol />拒绝</button>))}
        </p>
      ))}
    </>
  );
}

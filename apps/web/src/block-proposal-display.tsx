import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { getProposal } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AcceptProposalResponse, BlockProposalInspect, ProjectScope,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ArrivalSink } from "./arriving-chapter.tsx";
import { ManuscriptEditor, type ManuscriptEditorProps } from "./manuscript-editor.tsx";
import type { EditorReadyState } from "./editor-types.ts";
import type { BlockProposalProjection, DecisionTarget } from "./block-proposal-decoration.ts";
import type { HeldBlock } from "./accepted-at-click.ts";
import type { OpenCandidate } from "./candidate-input-rule.ts";
import { type ManuscriptParagraph, paragraphsEqual } from "./manuscript-doc.ts";
import { editorParagraphs } from "./chapter-copies.ts";
import type { ChapterHistories, HistoryMove } from "./chapter-edit-history.ts";
import type { ShownWork } from "./shown-work.ts";
import { canonicalValue as canonical } from "./canonical-value.ts";
import { acceptDraftCandidates, acceptedCandidateTexts, holdCandidateReferences,
  releaseAcceptedCandidates, releaseCandidateReferences } from "./selection-reference-draft.ts";
import { type DecisionEntry, type DecisionQueue, isCommand, isDecision, isReplace, isUndo, openWorks, type UndoEntry, undosOf } from "./author-queue.ts";
import { changeOf, type DecidedChange, heldAs, textWith } from "./undone-decision.ts";
import { latestUndo, type UndoEditor, useAuthorUndo, type UndoView } from "./use-author-undo.ts";
import { admittedOutcome } from "./assistant-versions.ts";
import { hidesProposal, replacedOperations, useReplacedVersions, type ReplacedVersionsSource }
  from "./replaced-answer-candidates.ts";
import { type DecisionAct, type DecisionAnswers, type DecisionFailure, type DecisionKind, decisionNames, sendDecision }
  from "./proposal-decision.ts";
import { editsProject } from "./project-edit-lock.ts";
import { type CardPage, cardOf, cardsOf, controlsOf, hasPlace, heldByAcceptance, openCandidatesOf, shownOperations } from "./proposal-cards.ts";
import { ACCEPTANCE_REFUSED_SENTENCE } from "./proposal-recovery-surface.ts";
import { proposalForDecision } from "./proposal-for-decision.ts";
import { DECISION_SEND_LIMIT_MS } from "./decision-request-limit.ts";
import { ProposalDecisionStatus, refusalText, type AcceptanceRefusalStatus }
  from "./proposal-decision-status.tsx";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "./historical-acknowledgement.ts";
import { currentRead, ProposalReadCache, proposalLocatorOf, readProposal, type ProposalLocator, type ProposalRead }
  from "./proposal-read-cache.ts";
import { readOpenProposalList, type OpenProposalList } from "./open-proposal-list.ts";
import { retryWaits } from "./run-watch.ts";
import { focusIsFree } from "./tree-change.ts";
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
export const NOT_SENT_SENTENCE = "本次请求未能执行。";
/** The button of each decision, as the card has it. */
const CONTROL_OF = { accept: "eligible", reject: "rejectEligible", withdraw: "withdrawEligible" } as const;
const CHAPTER_NOT_SAVED_SENTENCE = "稿件还没有保存好，这次没有执行。";
type AnsweredRead = ProposalRead & { proposal: BlockProposalInspect };
const ignoreChanges = () => () => {};
const locatorOf = ({ proposal_id: proposalId, source }: BlockProposalInspect): ProposalLocator =>
  proposalLocatorOf(proposalId, source) ?? { proposalId, runId: "", decisionId: "" };
const isOf = (act: DecisionAct, proposalId: string, operationId: string) => act.target.proposalId === proposalId
  && (act.operationIds === "*" || act.operationIds.includes(operationId));
/** The sentence of the last click on each Proposal that did not apply, over the reopen after it (#2562). */
export type DecisionSentenceStore = { current: Readonly<Record<string, string | undefined>> | undefined };
/** U9 of #2105: an applied Acceptance whose reopen failed. */
const RELOAD_MESSAGE = "接受结果已记录。请刷新查看当前正文。";

/** A part of a refresh of the open suggestions: the list read or the Proposal reads. */
export type SuggestionReadPart = "list" | "proposals";

/** The text of a Chapter with no Editor Session, and the place of its input. */
export interface ArrivingView extends Pick<ManuscriptEditorProps, "blocks" | "initialSelection" | "keptCaret" | "lastPlace" | "history"> {
  key: string;
  chapterId?: string | undefined;
  revisionId?: string | undefined;
  /** The open suggestions of its copy. */
  suggestions?: readonly BlockProposalInspect[] | undefined;
  editable?: boolean;
  /** The Chapter whose delete shows it. */
  left?: string | undefined;
  input?: ArrivalSink;
  place?: ManuscriptEditorProps["focusPlace"];
  /** Its own ones in the place of the ones of the view. */
  controls?: ManuscriptEditorProps["historyControls"];
}

export function ArrivingEditor({ arriving, historyControls, ...props }: { arriving: ArrivingView }
  & Pick<ManuscriptEditorProps, "onEditLimit" | "historyControls" | "presses" | "onFailure" | "heldBlocks" | "proposals" | "openCandidates"
    | "onAcceptProposal" | "onRejectProposal" | "onWithdrawProposal" | "onCopyProposal" | "takesPress" | "canRedo">) {
  return <ManuscriptEditor {...props} blocks={arriving.blocks} editable={arriving.editable === true} arrival={arriving.input}
    historyControls={arriving.controls ?? historyControls} initialSelection={arriving.initialSelection}
    keptCaret={arriving.keptCaret} lastPlace={arriving.lastPlace} focusPlace={arriving.place} marksLanding={false}
    history={arriving.history} />;
}

export function BlockProposalDisplay({
  scope, chapterId, authoritativeRevisionId, locators, refreshKey, reportedAt, safeToProject,
  installs, onAccepted, pageLeft, checkText, onSuggestionsChange, suggestions, onSuggestionsRead, onSuggestionsDrop, onNotSent, sentenceStore, shownWork, decisions, onDecisionPress, onUndoPress, onUndoShows, onUndoGone, onUndoTree, onUndoOpens, onUndoMoved, startSuggestionRead, onSuggestionReads, onFocusSettled, arriving,
  requestRecord, histories, ...editorProps
}: ManuscriptEditorProps & {
  /** The request record of the assistant panel: the versions whose candidates a 重新生成 takes away. */
  requestRecord?: ReplacedVersionsSource | undefined;
  /** The undo and redo steps of each Chapter. A decision belongs to the Chapter of its Proposal. */
  histories?: Pick<ChapterHistories, "of" | "proposalChapters" | "decisionsEnd" | "openCards" | "presses"> | undefined;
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
  /**
   * Shows the text of an applied Acceptance in this editor part. `removed` gives the target Blocks of its accepted removal
   * Operations (ADR 0116). False when the answer has no Editor Session state for it.
   */
  installs?: ((accepted: AcceptProposalResponse, removed: readonly string[]) => Promise<boolean>) | undefined;
  /**
   * Opens the Project again after a decision. `settled` is true when the decision has a settled response. At the end of
   * `limit`, the requests of the open end, the page stays, and the promise is refused.
   */
  onAccepted: (settled: boolean, removed: readonly string[], limit: AbortSignal) => Promise<void>;
  /** True when the page shows another Chapter: the end of a decision then changes nothing of the page. */
  pageLeft?: (() => boolean) | undefined;
  /** Reads the Chapter, and opens the Project again when the Server has a later text. */
  checkText?: (() => Promise<void>) | undefined;
  /**
   * The Server can have other open suggestions than the page knows (ADR 0168): after the end of a decision, and after an Author
   * Undo. It runs before the read of the list that follows, so that the answer of that read counts.
   */
  onSuggestionsChange?: (() => void) | undefined;
  sentenceStore?: DecisionSentenceStore | undefined;
  /** Gets each decision as work of the page from its click to its result (#2342). */
  shownWork?: Pick<ShownWork, "start"> | undefined;
  /** The queue of the page. It has each decision from its press to its end, also after the end of this display (ADR 0164). */
  decisions: DecisionQueue;
  /** Runs at the press of each decision. */
  onDecisionPress?: ((chapterId: string, decision: readonly string[]) => void) | undefined;
  onUndoPress?: UndoView["onPress"] | undefined;
  onUndoShows?: UndoView["onShows"] | undefined;
  /** ⇧⌘Z took a ⌘Z away. `opened` is the Chapter that the Server opened after the act of that one. */
  onUndoGone?: ((opened: string | undefined) => void) | undefined;
  onUndoTree?: UndoView["onTree"] | undefined;
  onUndoOpens?: UndoView["onOpens"] | undefined;
  onUndoMoved?: UndoView["onMoved"] | undefined;
  /** The open suggestions that the page has at the start of this display. Its reads correct them. */
  suggestions?: readonly BlockProposalInspect[] | undefined;
  /** Gets all open suggestions of the Chapter after each read of them. */
  onSuggestionsRead?: ((proposals: readonly BlockProposalInspect[]) => void) | undefined;
  /** The Proposals that `changed` names are not the ones of the last read now. */
  onSuggestionsDrop?: ((changed: (proposal: BlockProposalInspect) => boolean) => void) | undefined;
  /** A decision on another Chapter ended with no command. */
  onNotSent?: ((chapterId: string) => void) | undefined;
  /** Starts a read of the open suggestions. The returned function receives the Proposals of a complete list. */
  startSuggestionRead?: (() => (proposalIds: readonly string[] | undefined) => void) | undefined;
  /**
   * The text that the editor part shows during the switch to an Arriving Chapter (ADR 0168). Its input goes to `input`
   * while `editable` is true. The editor and the Proposal states of this Chapter end. The reads and the state of this
   * display stay for a switch that fails. The editor moves the Block of the search match `place` into view.
   */
  arriving?: ArrivingView | undefined;
  /** The start and the end of the list read or of the Proposal reads of the current refresh: `failed` when a read failed. */
  onSuggestionReads?: ((part: SuggestionReadPart, state: "reads" | "answered" | "failed") => void) | undefined;
  /** The page shows the card of `focusProposal`, or it read all open candidates of the Chapter and that one is gone. */
  onFocusSettled?: ((found: boolean) => void) | undefined;
  persistWorkspace: EditorReadyState | undefined;
  onFailure: (error: unknown) => void;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
}) {
  const [reads, setReads] = useState<ProposalRead[]>(() => (suggestions ?? []).map((proposal) => ({ locator: locatorOf(proposal), proposal, ofCopy: true })));
  const writing = useSyncExternalStore(editorProps.writing?.subscribe ?? ignoreChanges,
    () => editorProps.writing?.snapshot());
  const settlements = writing?.settlements ?? 0;
  // The writing controller supplies the candidate text, also input that it holds.
  const candidateText = (proposal: BlockProposalInspect, operationId: string) => {
    const shown = writing?.candidates.get(`${proposal.proposal_id}:${operationId}`);
    return shown?.revisions.includes(proposal.revision_id) === true ? shown.text : undefined;
  };
  const [settlementRefresh, setSettlementRefresh] = useState(0);
  // The decisions of the Chapter. While one waits or its answer shows, its parts are away from the page (ADR 0123).
  const { entries } = useSyncExternalStore(decisions.subscribe, decisions.snapshot);
  const decided = entries.filter(isDecision).filter(({ act }) => act.chapterId === chapterId);
  // The page shows each decision that ⌘Z takes back as not made, and its Author Undo goes after it.
  const undos = undosOf(entries).filter((entry) => entry.chapterId === chapterId || entry.chapterId === undefined);
  const undoneBy = (entry: UndoEntry) => changeOf(entry, histories?.of(chapterId).decisions);
  const unknownUndoWaits = undos.some(({ closes }) => closes);
  const undone = undos.flatMap((entry) => undoneBy(entry) ?? []);
  const undoneCards = undone.flatMap(({ cards, hidden }) => hidden === true ? [] : cards);
  const hiddenCards = undone.flatMap(({ cards, hidden }) => hidden === true ? cards : []);
  const away = decided.filter(({ phase, key }) => phase !== "back" && !undos.some(({ of }) => of === key));
  const arrivingAway = entries.filter(isDecision).filter(({ act, phase }) => act.chapterId === arriving?.chapterId && phase !== "back");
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
      onSuggestionsDrop?.((proposal) => replacedOperations(versions, proposal).length > 0);
      // The Server closes no Reversal Proposal then (ADR 0139).
      histories?.decisionsEnd(({ sourceRunId, reversal }) => hidesProposal(versions, sourceRunId, reversal === true));
    }
  }, [outcome]);
  // The holds of the references to the candidates that a 重新生成 hides: the Chapter of the Proposal and the count of
  // the list starts at the hold, or `ended` while the Proposal of an ended hold is still a replaced one.
  const versionHolds = useRef(new Map<string, { chapterId: string; listAfter: number; operationIds: string[] } | "ended">());
  const isReplaced = (proposal: BlockProposalInspect, operationId: string) =>
    replacedOperations(replaced, proposal).includes(operationId);
  const replacedProposals = reads.flatMap(({ proposal }) => proposal !== undefined
    && replacedOperations(replaced, proposal).length > 0 ? [proposal] : []);
  const replacedCards = new Set(replacedProposals.flatMap((proposal) => replacedOperations(replaced, proposal)));
  const replacedIds = replacedProposals.map((proposal) => proposal.proposal_id);
  useEffect(() => () => {
    for (const [proposalId, hold] of versionHolds.current) {
      if (hold !== "ended") releaseCandidateReferences(scope, proposalId, false);
    }
  }, []);
  // The Proposals whose candidate the author copied.
  const [copied, setCopied] = useState<readonly string[]>([]);
  // The sentence of the last click on a control of each Proposal that the page refused, or of a failed copy (#2190).
  // The next click on a control of that Proposal removes it. A press that the page does not take (`busy`) is not such a
  // click: the sentence stays.
  const [refusedClicks, setRefusedClicks] = useState<Readonly<Record<string, string | undefined>>>(sentenceStore?.current ?? {});
  const shownSentences = useRef(refusedClicks);
  shownSentences.current = refusedClicks;
  useEffect(() => { if (sentenceStore !== undefined) sentenceStore.current = undefined; }, []);
  // The number of the last such click of each Proposal. The sentence of a copy shows only while its click is the last click.
  const lastClicks = useRef(new Map<string, number>());
  const clickControl = (proposalId: string) => {
    const click = (lastClicks.current.get(proposalId) ?? 0) + 1;
    lastClicks.current.set(proposalId, click);
    if (sentenceStore !== undefined) sentenceStore.current = { ...sentenceStore.current, [proposalId]: undefined };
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
    if (sentenceStore !== undefined && pageLeft?.() !== true) {
      sentenceStore.current = { ...sentenceStore.current, [proposalId]: sentence };
    }
  };
  /** The sentence of a decision that did not apply, here and in the next editor part. */
  const notApplied = (proposalId: string, sentence: string) => {
    setRefusedClicks((current) => ({ ...current, [proposalId]: sentence }));
    keepSentence(proposalId, sentence);
  };
  const [acceptanceRefusals, setAcceptanceRefusals] = useState<Record<string, AcceptanceRefusalStatus | undefined>>({});
  const [openList, setOpenList] = useState<OpenProposalList>(() => suggestions === undefined ? { kind: "reading" }
    : { kind: "listed", complete: true, locators: suggestions.map(locatorOf),
      heads: suggestions.map(({ proposal_id, revision_id }) => `${proposal_id}@${revision_id}`) });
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
    onSuggestionsDrop?.((proposal) => proposal.proposal_id === proposalId);
    const ended = ofDecision({ proposalId, operationIds });
    shownCards.current = otherCards(shownCards.current, ended);
    setKeptCards((current) => otherCards(current, ended));
  };
  // The Proposals whose click got a resolved answer. While no candidate of such a Proposal is on the page, a read from
  // before the answer, or of the closed Proposal, does not show its status again. A later decision on it ends this.
  const [resolvedAtClick, setResolvedAtClick] = useState<readonly string[]>([]);
  // An applied Acceptance whose reopen failed. Its text stays on the page, with the message to reload (#2105).
  const [notShown, setNotShown] = useState<readonly DecisionEntry[]>([]);
  const shownRevision = useRef(authoritativeRevisionId);
  shownRevision.current = authoritativeRevisionId;
  // The text of each Acceptance from the click until the editor shows a Revision other than the one at its answer, or the
  // Revision of the answer (ADR 0123). The document has the earlier text under it, so its Block takes no input.
  const shownHeld = [...away.filter(({ act }) => act.kind === "accept"), ...notShown].filter(({ accepted }) => accepted === undefined
    || accepted.shownRevisionId === authoritativeRevisionId && accepted.revisionId !== authoritativeRevisionId);
  const accepted = shownHeld.flatMap(heldByAcceptance);
  // 全部替换 shows its text in the same way until its answer.
  const undoneText = textWith(editorProps.blocks, entries.filter((entry) => isReplace(entry) || isUndo(entry) && undos.includes(entry)),
    chapterId, histories?.of(chapterId).decisions);
  const heldBlocks = [...accepted, ...undoneText === editorProps.blocks ? [] : heldAs(editorProps.blocks, undoneText)
    .filter(({ blockId }) => !accepted.some((item) => item.blockId === blockId))];
  /** The text that the page shows. */
  const shownText = undoneText.flatMap((block) => {
    const held = accepted.find(({ blockId }) => blockId === block.manuscript_block_id);
    return held === undefined ? [block] : "removal" in held ? [] : [{ ...block, text: held.text }];
  });
  // An Undo of a Rejection changes no text, and the caret stays.
  const textUndo = undos.filter((entry) => entry.closes || undoneBy(entry)?.text !== undefined
    || decided.some(({ key, act }) => key === entry.of && act.kind === "accept")).at(-1);
  /** The text of an Acceptance shows. The sentence of another part of the Proposal that did not apply goes before it. */
  const isHeld = (proposalId: string, proposal: BlockProposalInspect | undefined) => refusedClicks[proposalId] === undefined
    && currentRefusal(proposalId, proposal) === undefined && shownHeld.some(({ act }) => act.target.proposalId === proposalId);
  // The cards at the click of a decision, and the ones that ⌘Z gave back (`returned`), until the page has them from the
  // Server (ADR 0151): a read can fail.
  const [given] = useState(() => histories?.openCards?.chapterId === chapterId ? histories.openCards : undefined);
  const [keptCards, setKeptCards] = useState<readonly BlockProposalProjection[]>(given?.cards ?? []);
  useEffect(() => { if (histories !== undefined) histories.openCards = undefined; }, []);
  const [returned, setReturned] = useState<readonly BlockProposalProjection[]>(given?.returned ?? []);
  // An Author Undo ended, and the reads of after it did not.
  const [undidCards, setUndidCards] = useState(false);
  /** The last read of each Proposal, also of an earlier display. */
  const lastProposals = useRef<Map<string, BlockProposalInspect>>(undefined);
  lastProposals.current ??= new Map((given?.proposals ?? []).map((proposal) => [proposal.proposal_id, proposal]));
  for (const { proposal } of reads) if (proposal !== undefined) lastProposals.current.set(proposal.proposal_id, proposal);
  const shownCards = useRef<readonly BlockProposalProjection[]>([]);
  /** The cards of the page, also the ones that a decision with no answer took away: it can give them back. */
  const cardsToKeep = () => [...shownCards.current, ...decisions.snapshot().entries.filter(isDecision)
    .flatMap(({ act, phase }) => act.chapterId === chapterId && phase !== "applied" ? act.cards : [])];
  /** Opens the Project again after a decision. The next part shows the other cards and the sentences from its start. */
  const opensAgain = async (settled: boolean, removed: readonly string[] = []) => {
    if (pageLeft?.() === true) return;
    const cards = cardsToKeep();
    if (histories !== undefined) histories.openCards = { chapterId, cards, returned, proposals: [...lastProposals.current!.values()]
      .filter((proposal) => cards.some((card) => card.proposalId === proposal.proposal_id)) };
    if (sentenceStore !== undefined) sentenceStore.current = { ...shownSentences.current, ...sentenceStore.current };
    // An open with no answer holds the queue, so it has the time of one send (#2562).
    const limit = new AbortController();
    const timer = setTimeout(() => { limit.abort(new DOMException("The open got no answer in time", "TimeoutError")); },
      DECISION_SEND_LIMIT_MS);
    try { await onAccepted(settled, removed, limit.signal); } finally { clearTimeout(timer); }
  };
  /**
   * A read-only tab (ADR 0166), an Author Undo whose text the page does not know, or an accepted text that needs a reload:
   * then no decision starts, and no button of one is enabled.
   */
  const busy = () => !editsProject(scope.project_id) || notShown.length > 0
    || undosOf(decisions.snapshot().entries).some(({ closes }) => closes);
  const historyOfProposal = (proposalId: string) => {
    if (histories === undefined) return editorProps.history;
    const own = histories.proposalChapters.get(proposalId);
    return own === undefined ? undefined : histories.of(own).edits;
  };
  /**
   * An applied answer: the entry keeps only the accepted Operations, and its text shows until the Revision of the answer.
   */
  const appliedHeld = ({ key, act, place }: DecisionEntry, response: AcceptProposalResponse) => {
    if (response.effect.kind !== "applied") return;
    const { proposal_id: proposalId, selected_operation_ids: accepted } = response.receipt;
    const { revision_id: revisionId, blocks: after } = response.effect.authoritative_revision;
    const base = editorProps.writing?.snapshot().session.base_snapshot;
    const text = base?.authoritative_head_revision_id !== response.receipt.prior_authoritative_revision_ids[0] ? undefined
      : { before: editorParagraphs(base!.materialized_revision.blocks), after: editorParagraphs(after) };
    historyOfProposal(proposalId)?.decided(response.effect.author_action_sequence, place, decisionNames(act), text);
    const cards = act.cards.filter((item) => accepted.includes(item.operationId));
    if (cards.length === accepted.length && text !== undefined) {
      const own = histories?.proposalChapters.get(proposalId);
      if (own !== undefined) {
        histories!.of(own).decisions.set(response.effect.author_action_sequence, { cards: cards.map(undoneCard), text });
      }
    }
    decisions.change(key, { phase: "applied", accepted: { operationIds: accepted, revisionId, shownRevisionId: shownRevision.current } },
      response.effect.author_action_sequence);
    settleOperations(proposalId, response.receipt.proposal_revision_id, accepted);
    releaseAcceptedCandidates(scope, proposalId, accepted);
  };
  // An accepted text that needs a reload has the earlier text under it, and no text of the Server comes.
  const editable = editorProps.editable && notShown.length === 0;
  const isTakenAway = (proposal: BlockProposalInspect, operationId: string) =>
    away.some(({ act }) => isOf(act, proposal.proposal_id, operationId));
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
      holds.set(proposal.proposal_id, { chapterId: proposal.chapter_id, listAfter: listReadStarts.current,
        operationIds: replacedOperations(replaced, proposal) });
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
      // A Block that joined a suggestion in a replaced answer is no more a part of the open Proposal.
      releaseCandidateReferences(scope, proposalId, true, hold.operationIds.filter((id) =>
        read?.operations.some((operation) => operation.operation_id === id && operation.resolution === "rejected")));
      releaseCandidateReferences(scope, proposalId, missing || read?.closure !== "open");
    }
  }, [replacedIds.join("|"), reads, listComplete, openList, listChapter, shownListStart]);
  const earlyLocators = listComplete && listAnsweredKey !== undefined ? locators.filter((locator) =>
    (reportedAt?.get(locator.proposalId) ?? -1) > listAnsweredKey) : locators;
  const listLocators = openList.kind === "listed" ? openList.locators : [];
  const effectiveLocators = [...new Set([...earlyLocators, ...listLocators].map((item) => item.proposalId))]
    .map((proposalId) => [...locators, ...listLocators].find((item) => item.proposalId === proposalId)!);
  const locatorKey = effectiveLocators.map((item) =>
    `${item.proposalId}:${item.runId}:${item.decisionId}`).join("|");
  /** Shows the decisions that ended before their turn: nothing of them went, and their cards are back. */
  const dropped = (ended: readonly DecisionEntry[]) => {
    for (const { key, act } of ended) {
      ran.current.add(key);
      notApplied(act.target.proposalId, NOT_SENT_SENTENCE);
    }
  };
  const acceptedNotShown = (key: string) => {
    decisions.dropDecisions();
    decisions.dropUndos();
    // The page takes no decision before a reload, so no button waits.
    setKeptCards([]);
    setReturned([]);
    if (histories !== undefined) histories.openCards = undefined;
    setNotShown((current) => [...current, ...decisions.snapshot().entries.filter(isDecision).filter((entry) => entry.key === key)]);
  };
  /** Takes away the reads of `proposalIds`, also the ones in flight: each can have the state before an answer. */
  const dropReads = (proposalIds: readonly string[]) => {
    for (const proposalId of proposalIds) proposalReads.current?.discardOpen(proposalId);
    setReads((current) => current.filter(({ locator }) => !proposalIds.includes(locator.proposalId)));
  };
  // At the end of a decision that another display did, each read of its Proposal can have the state before it. This display
  // started its reads after each answer that it knows from its start.
  const ran = useRef(new Set<string>());
  const elsewhere = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    for (const { key, act, phase } of decided) {
      if (phase === "waits" || phase === "released") elsewhere.current.set(key, act.target.proposalId);
    }
    const ended = [...elsewhere.current].filter(([key]) => !decided.some((entry) => entry.key === key));
    for (const [key] of ended) elsewhere.current.delete(key);
    const proposalIds = ended.flatMap(([key, proposalId]) => ran.current.has(key) ? [] : [proposalId]);
    if (proposalIds.length === 0) return;
    dropReads(proposalIds);
    setSettlementRefresh((value) => value + 1);
  }, [entries]);
  // A refusal shows only for the Proposal Revision that it refused.
  const currentRefusal = (proposalId: string, proposal: BlockProposalInspect | undefined) => {
    const refusal = acceptanceRefusals[proposalId];
    return refusal !== undefined && refusal.revisionId === proposal?.revision_id ? refusal : undefined;
  };
  const onSuggestionsChangeRef = useRef(onSuggestionsChange);
  onSuggestionsChangeRef.current = onSuggestionsChange;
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
  const onSuggestionReadsRef = useRef(onSuggestionReads);
  onSuggestionReadsRef.current = onSuggestionReads;
  const [suggestionList, setSuggestionList] = useState<{ start: number; failure?: { again: boolean } | undefined }>();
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
  const focus = editorProps.focusProposal?.chapterId === chapterId ? editorProps.focusProposal : undefined;
  // The candidate of a jump can be later than the last list, so only a complete list from after the jump tells that it is gone.
  const focusAfter = useRef(0);
  /** The page has the open candidate of the jump, also while it draws no card. A card from before the first list does not tell it. */
  const hasFocus = useRef(false);
  useEffect(() => {
    focusAfter.current = listReadStarts.current;
    if (focus !== undefined && focusAfter.current > 0 && !hasFocus.current) setSettlementRefresh((value) => value + 1);
  }, [focus]);
  useEffect(() => {
    let active = true;
    const record = startSuggestionReadRef.current?.();
    listReadStarts.current += 1;
    const listStart = listReadStarts.current;
    const listKey = refreshKey;
    const listChapterId = chapterId;
    onSuggestionReadsRef.current?.("list", "reads");
    listRead.current = readOpenProposalList(scope, chapterId, editorProps.baseUrl, editorProps.fetchImpl).then((next) => {
      if (!active) return;
      listFailedNow.current = next.kind === "failed";
      onSuggestionReadsRef.current?.("list", next.kind === "failed" ? "failed" : "answered");
      setOpenList((current) => next.kind === "failed" && current.kind === "listed" || canonical(current) === canonical(next)
        ? current : next);
      if (next.kind === "listed") record?.(next.complete ? next.heads : undefined);
      setSuggestionList({ start: listStart, failure: next.kind === "failed" ? next : undefined });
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

  // The Proposal reads of this display (#2105): `ProposalReadCache` gives the rules of a refresh and of a current read.
  const proposalReads = useRef<ProposalReadCache>(undefined);
  const [readAgainCount, setReadAgainCount] = useState(0);
  /** The cache of this scope, Chapter, and Server. A decision can need it before the first reads of the display. */
  const readCache = () => {
    const identity = [scope.owner_user_id, scope.project_id, chapterId, editorProps.baseUrl, editorProps.fetchImpl];
    if (proposalReads.current?.matches(identity) !== true) {
      proposalReads.current = new ProposalReadCache(identity, (locator) => readProposal(scope, locator, editorProps.baseUrl,
        editorProps.fetchImpl), () => setReadAgainCount((value) => value + 1));
    }
    return proposalReads.current;
  };
  // The reads of decisions (#2541). A run of the reads that started before the last one changes nothing.
  const decisionReads = useRef(0);
  const listHeads = openList.kind === "listed" && !listFailed ? openList.heads.join("|") : "";
  useEffect(() => {
    let active = true;
    proposalReadStarts.current += 1;
    const readStart = proposalReadStarts.current;
    // A failed list gives no heads. A truncated list gives the heads that it has.
    const outcomeCount = outcome.count;
    const decisionRead = decisionReads.current;
    onSuggestionReadsRef.current?.("proposals", "reads");
    // The read of an outcome takes no read in flight, which can have started before the outcome.
    void readCache().readsFor({ full: [settlementRefresh, settlements], restart: outcomeCount, refreshKey,
      reportedAt: reportedAt ?? new Map<string, number>(), locators: effectiveLocators,
      heads: openList.kind === "reading" ? undefined : openList.kind === "listed" && !listFailed ? openList.heads : [],
    }).then(async (result) => {
      // Navigation can reorder the same locators. If the result does not change, no new Acceptance check is necessary.
      const unordered = (items: readonly ProposalRead[]) => canonical([...items].sort((left, right) =>
        left.locator.proposalId.localeCompare(right.locator.proposalId)));
      if (!active || decisionRead !== decisionReads.current) return;
      onSuggestionReadsRef.current?.("proposals", result.some((read) => read.proposal === undefined) ? "failed" : "answered");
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
  // A step in a candidate waits here until the page shows the candidates.
  const showWaits = useRef<((shows: boolean) => void)[]>([]);
  /** The page has each open candidate of the Chapter. */
  const candidatesRest = () => readsEnded() && !listFailed && openList.kind === "listed" && openList.locators.every((item) =>
    reads.some(({ proposal }) => proposal?.proposal_id === item.proposalId));
  useEffect(() => {
    if (!readsEnded()) return;
    const rests = candidatesRest() && unknownText === undefined;
    if (rests && returned.length > 0) setReturned([]);
    else for (const show of showWaits.current.splice(0)) show(rests);
    if (!rests || decided.length > 0 || undos.length > 0) return;
    if (undidCards) setUndidCards(false);
    if (keptCards.length > 0) setKeptCards([]);
    if (histories !== undefined) histories.openCards = undefined;
  });
  useEffect(() => () => { for (const show of showWaits.current) show(false); }, []);
  useEffect(() => {
    if (openList.kind !== "listed" || !openList.complete || !candidatesRest() || settledOperations.some(earlierReadsShown)) return;
    onSuggestionsRead?.(openList.locators.map((item) => reads.find(({ proposal }) => proposal?.proposal_id === item.proposalId)!.proposal!));
  }, [openList, reads, suggestionList, endedReadStart]);

  // After a decision with no answer and no read, the Server can have a later text. The next good list starts one check of
  // it, and the card stays until its end, so no input goes into an earlier text. `list` is the last list before that, and none during the
  // check. `undo` is the action of an Author Undo with no known result, and the check asks for it.
  const [unknownText, setUnknownText] = useState<{ readonly list?: number; readonly undo?: string | undefined }>();
  const checkTextRef = useRef(checkText);
  checkTextRef.current = checkText;
  /** The Project opens again only on a later text of the Server, and never after the page left this display. */
  const checksText = async () => { if (!displayEnded.current) await checkTextRef.current?.().catch(() => {}); };
  useEffect(() => {
    if (unknownText?.list === undefined || listFailed || (suggestionList?.start ?? 0) <= unknownText.list) return;
    const { undo: asked } = unknownText;
    setUnknownText({});
    void Promise.resolve(asked === undefined ? undefined : undo.asks(asked)).then(checksText).catch(() => {})
      .then(() => { setUnknownText((now) => now?.list === undefined ? undefined : now); });
  }, [suggestionList]);

  const blockIds = new Set(editorProps.blocks.map((block) => block.manuscript_block_id));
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
  // The decisions depend only on the listed Proposals: an early read of an unlisted Proposal does not stop them (#2105).
  const allRead = listedIds !== undefined
    && [...listedIds].every((id) => reads.some(({ proposal }) => proposal?.proposal_id === id));
  const cardPage: CardPage = { chapterId, blocks: editorProps.blocks, revisionId: authoritativeRevisionId, focus: editorProps.focusProposal,
    local: { allRead, sessionOpen: editorProps.persistWorkspace !== undefined, editable },
    isTaken: (proposal, id) => settledEarlier(proposal, id) || isTakenAway(proposal, id), isReplaced, lettersOf: candidateText };
  const openCandidates = openCandidatesOf(reads.flatMap(({ proposal }) => proposal ?? []), cardPage);
  // A hidden Proposal has no card from the start of the request of the 重新生成, and `openCandidates` keeps it until the read of the outcome.
  const pendingOperations = reads.flatMap<ProposalRead & { operation: BlockProposalInspect["operations"][number] | undefined }>(({ locator, proposal }) =>
    proposal === undefined ? [{ locator, proposal, operation: undefined }]
      : shownOperations(proposal, cardPage).map((operation) => ({ locator, proposal, operation })));
  const awayAtClick = (proposal: BlockProposalInspect | undefined) => proposal !== undefined
    && (away.some(({ act }) => act.target.proposalId === proposal.proposal_id)
      && proposal.operations.every((item) => item.resolution !== "pending" || settledEarlier(proposal, item.operation_id)
        || isTakenAway(proposal, item.operation_id))
      || (resolvedAtClick.includes(proposal.proposal_id)
        && ![...projections, ...unavailable.map(({ locator }) => ({ proposalId: locator.proposalId }))]
          .some((item) => item.proposalId === proposal.proposal_id)));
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
    // The list of the copy can be from before a Proposal that a Run reported.
    if (listedIds !== undefined && listAnsweredKey !== undefined && !listedIds.has(locator.proposalId)) continue;
    const anchored = proposal !== undefined
      && operation !== undefined
      && hasPlace(proposal, operation, editorProps.blocks)
      && (safeToProject || targetsSaved(proposal)
        // An Undo that already shows changes the text of its Blocks before the save. Their cards stay.
        || undoneCards.some(({ blockId }) => blockId === operation.manuscript_block_id));
    if (!anchored || proposal === undefined || operation === undefined) {
      unavailable.push({ locator, proposal });
      if (proposal !== undefined && operation !== undefined && safeToProject
        && !blockIds.has(operation.manuscript_block_id)) {
        const { rejectEligible } = controlsOf(proposal, operation, cardPage);
        absentTargets.push({ proposalId: proposal.proposal_id, operationId: operation.operation_id,
          blockId: operation.manuscript_block_id, rejectEligible });
      }
      continue;
    }
    projections.push(cardOf(proposal, operation, cardPage));
  }

  const readCards = projections;
  const givenCards = [...undoneCards, ...returned];
  const ended = (card: BlockProposalProjection) => unknownText === undefined && endedInRead(card,
    reads.find(({ proposal }) => proposal?.proposal_id === card.proposalId)?.proposal);
  /** A kept card shows the letters of after its read. */
  const withLetters = (card: BlockProposalProjection): BlockProposalProjection => {
    const own = writing?.candidates.get(`${card.proposalId}:${card.operationId}`);
    return own?.revisions.includes(card.revisionId) === true ? { ...card, text: own.text, localPending: true } : card;
  };
  const shown = withKeptCards({ cards: projections, kept: keptCards.map(withLetters), undone: givenCards, openCandidates, stops: busy(),
    // In 需要处理 a read-only editor has no 接受, 拒绝, or 撤回.
    stopped: decided.length === 0 && undos.length === 0 && !editable && writing?.projection.save_state === "needs_attention",
    isGone: (card) => hidesProposal(replaced, card.sourceRunId, card.reversal === true)
      || replacedCards.has(card.operationId) || away.some(({ act }) => isOf(act, card.proposalId, card.operationId))
      // A read from before the Undo has the Rejection that it takes back.
      || ended(card) && !givenCards.some(samePart(card)) });
  // A decision, and an Author Undo of one, close only the candidates of their own Operations. A letter in each other candidate
  // goes after the answer. The page does not show the result of a waiting step of the text, so no candidate takes a letter then.
  const undoCloses = undos.some((entry) => entry.step !== undefined || entry.closes);
  projections = undoCloses ? shown.cards.map((card) => ({ ...card, candidateEditable: false })) : shown.cards;
  // A Reversal Proposal stands against its Chapter (ADR 0158).
  openCandidates.push(...[...shown.added, ...hiddenCards].flatMap(({ blockId, proposalId, operationId, reversal }) => (reversal === true
    ? shownText.map((block) => block.manuscript_block_id) : [blockId]).map((id) => ({ blockId: id, proposalId, operationId }))));
  unavailable = unavailable.filter(({ locator }) => !shown.added.some((card) => card.proposalId === locator.proposalId));
  shownCards.current = projections;
  hasFocus.current = focus !== undefined && suggestionList !== undefined && blockIds.has(focus.blockId) && listedIds?.has(focus.proposalId) !== false
    && openCandidates.some((item) => item.proposalId === focus.proposalId && item.operationId === focus.operationId);
  useEffect(() => {
    if (focus === undefined) return;
    if (readsEnded() && projections.some((card) => card.focused)) onFocusSettled?.(true);
    else if (!hasFocus.current && listComplete && candidatesRest() && listReadStarts.current > focusAfter.current) onFocusSettled?.(false);
  });
  // The Undo of an Acceptance puts the caret at the change. The one of a Rejection changes no text.
  const givenBack = undos.at(-1) === textUndo ? undefined : undos.at(-1)?.change?.cards.at(-1)?.operationId;
  useEffect(() => {
    if (givenBack === undefined) return;
    document.querySelector(`.block-proposal[data-proposal-operation-id="${givenBack}"]`)?.scrollIntoView({ block: "nearest" });
  }, [givenBack]);
  // A later failed read does not bring an ended card back.
  useEffect(() => { if (keptCards.some(ended)) setKeptCards((current) => current.filter((card) => !ended(card))); });
  useReadAfterFailure(listFailed || reads.some(({ proposal }) => proposal === undefined),
    () => { if (readsEnded()) setSettlementRefresh((value) => value + 1); });

  const arrivingPage: CardPage = { chapterId: arriving?.chapterId ?? "", blocks: arriving?.blocks ?? [], revisionId: arriving?.revisionId,
    focus: editorProps.focusProposal, local: { allRead: true, sessionOpen: true, editable: true }, isReplaced, lettersOf: () => undefined,
    isTaken: (proposal, operationId) => arrivingAway.some(({ act }) => isOf(act, proposal.proposal_id, operationId)) };
  // Its decisions wait for its open, and no letter goes into its candidates before that.
  const { cards: arrivingCards } = withKeptCards({ cards: cardsOf(arriving?.suggestions ?? [], arrivingPage).map((card) => ({ ...card, candidateEditable: false })),
    kept: [], undone: [], openCandidates: [], stopped: false, stops: busy(), isGone: () => false });
  /** The cards that the author sees. */
  const pressCards = arriving === undefined ? projections : arrivingCards;
  /** True when a covered Operation or its candidate text is not the one that the author saw at the press (#2541). */
  const changedSincePress = ({ proposalId, texts = {}, otherParts }: DecisionTarget) => otherParts === true
    || pressCards.some((item) => item.proposalId === proposalId && item.operationId in texts
      && item.text !== texts[item.operationId]);

  /** The Revisions of the Proposal that a click takes away: the shown one, and the head that the list gives. */
  const revisionsAtClick = (proposalId: string, revisionId: string) => [revisionId,
    ...(openList.kind === "listed" ? openList.heads : []).flatMap((head) => head.startsWith(`${proposalId}@`)
      ? [head.slice(proposalId.length + 1)] : [])];
  /**
   * The Proposal and the Chapter Head for the command of a decision at its turn, or the sentence when it does not go.
   * `silent`: its read got no answer. `undefined`: the display ended before the read of the Proposal.
   */
  const decisionProposal = async ({ text, act: { kind, target, proposal: atPress } }: DecisionEntry):
    Promise<{ proposal: BlockProposalInspect; headRevisionId: string } | { sentence: string; silent?: boolean } | undefined> => {
    // The decision needs the text from before its press. A letter after that waits for its end.
    const saved = await editorProps.writing?.flush(text) === true;
    const now = editorProps.writing?.snapshot();
    const headRevisionId = now?.projection.authoritative_revision_id ?? authoritativeRevisionId;
    if (!saved && editorProps.writing?.stopsDecision() === true) return { sentence: "请先完成当前输入。" };
    // A Withdrawal takes the candidate away, so it does not need the saved text.
    if (!saved && kind !== "withdraw") {
      return { sentence: editorProps.writing?.chapterTextWaits() ? CHAPTER_NOT_SAVED_SENTENCE : "请先保存候选文字。" };
    }
    // A save of the earlier part can have changed the Proposal, so no command goes from the copy or with no read.
    const read = shownRead(target.proposalId);
    const shown = read?.ofCopy === true ? undefined : read;
    const current = shown !== undefined && revisionsAtClick(target.proposalId, target.revisionId).every((head) => currentRead(shown, head))
      && shown.proposal.operations.every((operation) => {
        const { proposal_id: id, revision_id: revision } = shown.proposal;
        const revisions = now?.candidates.get(`${id}:${operation.operation_id}`)?.revisions ?? [];
        return !revisions.includes(revision) || revisions.at(-1) === revision;
      });
    // The decision is for what the author saw at the press, also when the page read a later Revision while it waited.
    const forDecision = (proposal: BlockProposalInspect) => {
      const { texts, ...covered } = target;
      const fits = proposalForDecision({
        // After a failed save, the text at the press can be one that the Server does not have.
        target: saved ? target : covered, shown: atPress, read: proposal,
        permitted: (item) => controlsOf(proposal, item,
          { ...cardPage, local: { allRead: true, sessionOpen: true, editable: true } })[CONTROL_OF[kind]],
      });
      return fits === undefined ? { sentence: CHANGED_SENTENCE } : { proposal: fits, headRevisionId };
    };
    if (current) {
      return shown.proposal.revision_id === atPress.revision_id ? { proposal: shown.proposal, headRevisionId } : forDecision(shown.proposal);
    }
    const answer = displayEnded.current ? undefined : await Promise.race([readCache().readForDecision(shown?.locator
      ?? proposalLocatorOf(target.proposalId, atPress.source) ?? { proposalId: target.proposalId, runId: "", decisionId: "" }),
      new Promise<undefined>((resolve) => { endRead.current = () => resolve(undefined); })]);
    if (answer === undefined) return undefined;
    const { proposal } = answer.read;
    if (proposal === undefined) return { sentence: NOT_SENT_SENTENCE, silent: answer.read.failure === "again" };
    // The display takes the latest read.
    decisionReads.current += 1;
    setReadAgainCount((value) => value + 1);
    // With no read of it yet, the list of the new part gives the Proposal, and the display then reads it.
    setReads((items) => items.map((item) => item.locator.proposalId === target.proposalId
      ? answer.latest : item));
    return forDecision(proposal);
  };
  /** A click that the page refuses at once. */
  const refuseAtOnce = (proposalId: string, sentence: string) => {
    refuseClick(proposalId, clickControl(proposalId), sentence);
    if (arriving !== undefined && sentenceStore !== undefined) sentenceStore.current = { ...sentenceStore.current, [proposalId]: sentence };
    setSettlementRefresh((value) => value + 1);
  };
  const shownRead = (proposalId: string) => reads.find((read): read is AnsweredRead =>
    read.proposal?.proposal_id === proposalId);

  /** The Server applied a Rejection or a Withdrawal. */
  const resolved = ({ key, act: { target: { proposalId }, operationIds } }: DecisionEntry, revisionId: string | undefined, action: string | null) => {
    releaseCandidateReferences(scope, proposalId, true, operationIds);
    setResolvedAtClick((current) => current.includes(proposalId) ? current : [...current, proposalId]);
    settleOperations(proposalId, revisionId, operationIds);
    decisions.change(key, { phase: "applied" }, action);
  };
  /** Shows the cards of a decision that did not apply again, before the next step can open another editor part. */
  const comesBack = ({ key }: DecisionEntry) => { flushSync(() => { decisions.change(key, { phase: "back" }); }); };

  /**
   * The sentence of a decision that did not apply. The page reads the suggestions again and opens the Project again, except
   * when the Server gives no answer: then the decisions that wait end too, because each one would wait as long.
   */
  const decisionFailed = async ({ kind, target: { proposalId } }: DecisionAct, failed: DecisionFailure) => {
    const { failure } = failed;
    const sentence = failure === "closed" || failure === "session" ? undefined : failure === "no_answer" ? NOT_SENT_SENTENCE
      : failure === "historical" ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
        : failure === "later_revision" ? NOT_ACCEPTED_SENTENCES.conflicted : REFUSED_SENTENCES[kind];
    if (sentence !== undefined) notApplied(proposalId, sentence);
    setSettlementRefresh((value) => value + 1);
    if (failure !== "no_answer" || failed.answers) {
      await opensAgain(false).catch(() => {});
      return;
    }
    setUnknownText((now) => ({ list: listReadStarts.current, undo: now?.undo }));
    decisions.dropDecisions();
  };

  /** The press of a decision. Its result shows at once (ADR 0123), and the queue does it after the acts before it. */
  const decide = (kind: DecisionKind, target: DecisionTarget) => {
    if (busy()) return;
    const { proposalId } = target;
    const operationIds = kind === "withdraw" ? "*" : target.operationIds ?? [target.operationId];
    // A second click can come before the first one took the card away.
    if (decisions.snapshot().entries.some((entry) => isDecision(entry) && entry.phase !== "back"
      && [target.operationId, ...operationIds].some((id) => isOf(entry.act, proposalId, id)))) return;
    const card: Partial<BlockProposalProjection> | undefined = [...pressCards, ...kind === "reject" ? absentTargets : []]
      .find((item) => item.proposalId === proposalId && item.operationId === target.operationId);
    const proposal = arriving === undefined ? lastProposals.current!.get(proposalId)
      : arriving.suggestions?.find((item) => item.proposal_id === proposalId);
    if (proposal === undefined || editorProps.persistWorkspace === undefined || card?.[CONTROL_OF[kind]] !== true
      || proposal.revision_id !== target.revisionId || changedSincePress(target)) {
      refuseAtOnce(proposalId, CHANGED_SENTENCE);
      return;
    }
    if (editorProps.writing?.stopsDecision() || kind !== "withdraw" && editorProps.writing?.hasIncompleteInput()) {
      refuseAtOnce(proposalId, "请先完成当前输入。");
      return;
    }
    clickControl(proposalId);
    setAcceptanceRefusals((current) => ({ ...current, [proposalId]: undefined }));
    setResolvedAtClick((current) => current.filter((id) => id !== proposalId));
    if (arriving === undefined) setKeptCards(cardsToKeep().filter((card) => !undoneCards.some(samePart(card))));
    histories?.proposalChapters.set(proposalId, proposal.chapter_id);
    holdCandidateReferences(scope, proposalId, operationIds);
    const into = proposal.chapter_id;
    onDecisionPress?.(into, decisionNames({ kind, target, operationIds }));
    const work = shownWork?.start();
    decisions.decide({ kind, chapterId: into, target, operationIds, proposal, cards: pressCards.filter(ofDecision({ proposalId, operationIds })) },
      editorProps.persistWorkspace.texts.press(0, false, into), (end) => {
        work?.(end);
        if (end !== "saved") releaseCandidateReferences(scope, proposalId, false, operationIds);
      });
    histories?.of(into).edits.redoFollows();
  };

  /** Shows an answer. `checks`: the Server did not take the decision, and it can have a later text. */
  const shows: { [Kind in DecisionKind]: (entry: DecisionEntry, answer: DecisionAnswers[Kind], proposal: BlockProposalInspect)
    => Promise<"checks" | undefined> } = {
    accept: async (entry, response, proposal) => {
      const { effect, receipt } = response;
      if (effect.kind !== "applied") {
        comesBack(entry);
        notAccepted(receipt.proposal_id, response);
        setSettlementRefresh((value) => value + 1);
        return "checks";
      }
      // A reference to the accepted candidate text now refers to the same text in the Chapter.
      acceptDraftCandidates(scope, receipt, acceptedCandidateTexts(proposal, receipt), effect.authoritative_revision.revision_id);
      appliedHeld(entry, response);
      const removed = proposal.operations.filter((operation) => operation.operation_kind === "removal"
        && receipt.selected_operation_ids.includes(operation.operation_id)).map((operation) => operation.manuscript_block_id);
      // This display reads the suggestions again when it stays (#1937).
      try { if (pageLeft?.() !== true && await installs?.(response, removed) !== true) await opensAgain(true, removed); } catch {
        acceptedNotShown(entry.key);
      }
      setSettlementRefresh((value) => value + 1);
      return undefined;
    },
    // A resolved Rejection does not change the Chapter text, so the view reads the open suggestions again, and the rejected
    // Operations do not show from the reads before it (#1979). ⌘Z gives the cards of the press back (ADR 0151).
    reject: async (entry, { effect, receipt }) => {
      const { proposal_id: proposalId, selected_pending_operation_ids: operationIds } = receipt;
      if (effect.kind !== "resolved") {
        comesBack(entry);
        notApplied(proposalId, effect.kind === "conflicted" ? "正文已变化，拒绝结果请检查。" : REFUSED_SENTENCES.reject);
        setSettlementRefresh((value) => value + 1);
        return "checks";
      }
      const { author_action_sequence: action } = effect;
      historyOfProposal(proposalId)?.decided(action, entry.place, decisionNames(entry.act));
      const own = histories?.proposalChapters.get(proposalId);
      const { cards } = entry.act;
      if (own !== undefined && cards.length === operationIds.length) {
        histories!.of(own).decisions.set(action, { cards: cards.map(unrejectedCard) });
      }
      resolved(entry, receipt.proposal_revision_id, action);
      setSettlementRefresh((value) => value + 1);
      return undefined;
    },
    withdraw: async (entry, { effect }) => {
      const { proposalId } = entry.act.target;
      setSettlementRefresh((value) => value + 1);
      if (effect.kind === "resolved") {
        historyOfProposal(proposalId)?.decided(effect.author_action_sequence, entry.place, decisionNames(entry.act));
        const own = histories?.proposalChapters.get(proposalId);
        if (own !== undefined) histories!.of(own).decisions.set(effect.author_action_sequence, { cards: entry.act.cards.map(unrejectedCard), hidden: true });
        resolved(entry, undefined, effect.author_action_sequence);
        // The open Proposal kept the base of a text that the Server did not take, and the open gives the later one.
        if (editorProps.writing?.snapshot().projection.save_state === "needs_attention") await opensAgain(false).catch(() => {});
        return undefined;
      }
      comesBack(entry);
      notApplied(proposalId, effect.kind === "conflicted" ? "正文已变化，撤回未完成。"
        : effect.kind === "no_effect" ? "此次撤回没有改变候选文字。" : REFUSED_SENTENCES.withdraw);
      return "checks";
    },
  };

  /**
   * Does one decision at its turn, to its end. The page keeps no record of it: a reload before its answer shows what the
   * Server has (ADR 0123).
   */
  const run = async <Kind extends DecisionKind>(kind: Kind, entry: DecisionEntry) => {
    const { act, key } = entry;
    const { proposalId } = act.target;
    ran.current.add(key);
    const workspace = editorProps.persistWorkspace;
    // The page went to another Chapter before the turn, so nothing goes.
    if (act.chapterId !== chapterId || workspace === undefined) {
      comesBack(entry);
      if (act.chapterId !== chapterId) onNotSent?.(act.chapterId);
      return;
    }
    try {
      const ready = await decisionProposal(entry)
        .catch((): { sentence: string; silent?: boolean } => ({ sentence: NOT_SENT_SENTENCE }));
      // The display ended before the decision had its Proposal, so nothing goes (#2188).
      if (ready === undefined) return;
      if ("sentence" in ready) {
        comesBack(entry);
        notApplied(proposalId, ready.sentence);
        // The Server is as silent for the next decision.
        if (ready.silent === true) decisions.dropDecisions();
        return;
      }
      if (kind === "withdraw") decisions.change(key, { phase: "released" });
      const end = await sendDecision(kind, { ...ready, operationIds: act.target.operationIds ?? [act.target.operationId] }, {
        baseUrl: editorProps.baseUrl, projectId: scope.project_id, fetchImpl: editorProps.fetchImpl,
        cryptoImpl: editorProps.cryptoImpl, editorSessionId: workspace.partition.editor_session_id })
        .finally(() => { onSuggestionsChangeRef.current?.(); });
      // A read in flight can have the state before the answer.
      proposalReads.current?.discardOpen(proposalId);
      if ("answer" in end) {
        const next = await shows[kind](entry, end.answer, ready.proposal);
        if (next !== undefined) await checksText();
        return;
      }
      comesBack(entry);
      await decisionFailed(act, end);
    } catch {
      // The answer is not one of the Server, for example the page of a proxy.
      comesBack(entry);
      await decisionFailed(act, { failure: "no_answer", answers: false });
    }
  };
  /** The ⌘Z that ⇧⌘Z in the Arriving Chapter takes away. `step` is the place of the next step of its text. */
  const redoes = (step = Infinity): UndoEntry | undefined => {
    const last = latestUndo(undosOf(decisions.snapshot().entries), histories?.of(chapterId).acts.last ?? 0);
    return last !== undefined && last.out !== true && last.at <= step ? last : undefined;
  };
  /**
   * A press in the Arriving Chapter. ⌘Z takes back the latest act: the delete that shows it, or a decision with no command yet.
   * ⇧⌘Z takes a ⌘Z away. `step` is the place of the next step of its text, which its editor does.
   */
  const takesPress = (move: HistoryMove, step: number | undefined, pressed: Element | null): boolean => {
    const { entries: now } = decisions.snapshot();
    const acts = histories?.of(chapterId).acts;
    if (move === "redo") {
      const undone = redoes(step);
      if (undone === undefined) return false;
      onUndoPress?.();
      const leaves = acts?.of(undone.action)?.leaves;
      decisions.dropUndo(undone.key, "gone");
      onUndoGone?.(typeof leaves === "string" ? leaves : undefined);
      return true;
    }
    const entry = openWorks(now, undosOf(now)).at(-1);
    const act = entry === undefined ? acts?.latest(chapterId, new Set(undosOf(now).map(({ action }) => action)), Infinity) : undefined;
    const last = entry ?? act;
    if (last === undefined || last.place < (step ?? 0)) return false;
    const deleted = act !== undefined ? act.deleted : isCommand(entry!) && entry.act.kind === "delete" ? entry.act.target : undefined;
    if (deleted !== undefined && deleted === arriving?.left) {
      undo.takesBack(entry === undefined ? { act: act! } : { entry }, pressed);
      return true;
    }
    if (entry === undefined || !isDecision(entry) || entry.phase !== "waits" || entry.act.chapterId !== arriving?.chapterId) return false;
    decisions.dropDecision(entry.key, "gone");
    return true;
  };
  const undoEditor = useRef<UndoEditor>(null);
  const undo = useAuthorUndo({ queue: decisions, projectId: scope.project_id, chapterId, left: arriving?.left, history: histories?.of(chapterId),
    writing: editorProps.writing, workspace: editorProps.persistWorkspace, shownWork, editor: undoEditor, openCandidates,
    baseUrl: editorProps.baseUrl, fetchImpl: editorProps.fetchImpl, cryptoImpl: editorProps.cryptoImpl,
    // A card that shows from the press of a waiting ⌘Z is not open at the Server.
    free: () => ({ blockId: editorProps.blocks.find(({ manuscript_block_id: id }) => !openCandidates.some((open) => open.blockId === id
      && !undone.some(({ cards }) => cards.some((card) => card.blockId === id && card.operationId === open.operationId))))?.manuscript_block_id,
      candidates: readCards.filter(({ candidateEditable }) => candidateEditable === true).map((card) => ({ text: card.text,
        target: { proposal_id: card.proposalId, operation_id: card.operationId, revision_id: card.revisionId, manuscript_block_id: card.blockId } })) }),
    candidatesRest, cardsWait: () => returned.length > 0,
    candidatesShow: () => readsEnded() && (returned.length === 0 || !candidatesRest()) ? Promise.resolve(candidatesRest())
      : new Promise((end) => { showWaits.current.push(end); }),
    lands: ({ change }, { noCard, reversal }) => {
      const cards = reversal === true ? [] : change?.cards ?? [];
      // The effects of the next draw start these reads, and a step that waits looks before that.
      listReadStarts.current += 1;
      proposalReadStarts.current += 1;
      // The other cards stay until the reads of after this Undo, also one that an earlier Undo gave back.
      setKeptCards(cardsToKeep().filter((card) => !undoneCards.some(samePart(card))));
      dropReads(cards.map(({ proposalId }) => proposalId));
      onSuggestionsDrop?.((proposal) => cards.some(({ proposalId }) => proposalId === proposal.proposal_id));
      if (!noCard && change?.hidden !== true) setReturned((current) => [...current, ...cards]);
      setUndidCards(true);
      onSuggestionsChange?.();
      setSettlementRefresh((value) => value + 1);
    },
    onUnknown: (action) => {
      setUnknownText({ list: listReadStarts.current, undo: action });
      onSuggestionsChange?.();
      setSettlementRefresh((value) => value + 1);
    },
    onPress: () => { onUndoPress?.(); }, onShows: (id) => { onUndoShows?.(id); }, onTree: async () => { await onUndoTree?.(); },
    onOpens: async (id, pressed) => { await onUndoOpens?.(id, pressed); }, onMoved: async (late) => { await onUndoMoved?.(late); },
    onFailure: editorProps.onFailure });
  useLayoutEffect(() => decisions.deciding({ run: (entry) => run(entry.act.kind, entry), dropped, arriving: arriving?.chapterId }));

  /** The sentence of an answer that did not accept the candidate, after the candidate comes back (ADR 0123). */
  const notAccepted = (proposalId: string, { effect, receipt }: AcceptProposalResponse) => {
    if (effect.kind === "conflicted" || effect.kind === "invalid") {
      notApplied(proposalId, NOT_ACCEPTED_SENTENCES[effect.kind]);
    } else if (effect.kind === "refused" && effect.reason === "stale_proposal_revision") {
      notApplied(proposalId, CHANGED_SENTENCE);
    } else if (effect.kind === "refused") {
      const refusal = { revisionId: receipt.proposal_revision_id, reason: effect.reason };
      keepSentence(proposalId, refusalText(refusal));
      setAcceptanceRefusals((current) => ({ ...current, [proposalId]: refusal }));
    }
  };

  const copyDisplayed = (proposalId: string) => {
    const click = clickControl(proposalId);
    const displayed = arriving === undefined ? reads.find(({ proposal }) => proposal?.proposal_id === proposalId)?.proposal
      : arriving.suggestions?.find((proposal) => proposal.proposal_id === proposalId);
    // A kept card has no read.
    if (displayed === undefined ? !pressCards.some((item) => item.proposalId === proposalId)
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

  // The button outside the text goes with its focus, and the author goes on in the text. The editor gives its controls again
  // in this draw, so the text takes the focus after it.
  const textAfterButton = useCallback((button: HTMLButtonElement | null) => () => {
    if (button !== null && document.activeElement === button) {
      queueMicrotask(() => { if (focusIsFree()) editorProps.historyControls?.current?.focus?.(); });
    }
  }, [editorProps.historyControls]);
  // A kept card with no read shows its sentence too.
  const statuses = [...reads.map(({ locator, proposal }) => ({ proposalId: locator.proposalId, proposal })),
    ...[...new Set(shown.added.map((card) => card.proposalId))].flatMap((proposalId) =>
      reads.some(({ locator }) => locator.proposalId === proposalId) ? [] : [{ proposalId, proposal: lastProposals.current!.get(proposalId) }])];
  const reloadIds = notShown.map(({ act }) => act.target.proposalId);
  if (arriving !== undefined) {
    // The editor of the earlier Chapter shows the Blocks of this Chapter, with its held Blocks.
    return (
      <>
        <ArrivingEditor key={arriving.key} arriving={arriving} onEditLimit={editorProps.onEditLimit}
          proposals={arrivingCards} openCandidates={openCandidatesOf(arriving.suggestions ?? [], arrivingPage)}
          takesPress={takesPress} canRedo={redoes() !== undefined}
          onAcceptProposal={(target) => { decide("accept", target); }} onRejectProposal={(target) => { decide("reject", target); }}
          onWithdrawProposal={(target) => { decide("withdraw", target); }} onCopyProposal={copyDisplayed}
          historyControls={editorProps.historyControls} presses={histories?.presses}
          onFailure={editorProps.onFailure} heldBlocks={arriving.input === undefined ? heldBlocks : arrivingAway.filter(({ act }) => act.kind === "accept").flatMap(heldByAcceptance)} />
        {(arriving.suggestions ?? []).filter(({ proposal_id: id }) => copied.includes(id) || refusedClicks[id] !== undefined).map((proposal) => (
          <ProposalDecisionStatus key={proposal.proposal_id} proposalId={proposal.proposal_id} proposal={proposal} reload={undefined} sessionOpen
            away={arrivingAway.some(({ act }) => act.target.proposalId === proposal.proposal_id)} accepted={false}
            copied={copied.includes(proposal.proposal_id)} acceptanceRefusal={undefined} refusedClick={refusedClicks[proposal.proposal_id]} />
        ))}
      </>
    );
  }
  return (
    <>
      <ManuscriptEditor key="editor" {...editorProps}
        editable={editable && !unknownUndoWaits}
        undo={undo} undoEditor={undoEditor} presses={histories?.presses} undidCards={undidCards}
        shownText={shownText} undone={textUndo && { key: textUndo.key, known: !textUndo.closes }}
        proposals={projections}
        heldBlocks={heldBlocks}
        openCandidates={openCandidates}
        editorStopped={() => editorProps.editorStopped?.() === true
          // An applied 接受 whose page did not open again keeps its Block until a reload.
          || decided.length === 0 && shownHeld.length > 0}
        onAcceptProposal={(target) => { decide("accept", target); }} onRejectProposal={(target) => { decide("reject", target); }}
        onWithdrawProposal={(target) => { decide("withdraw", target); }}
        onCopyProposal={copyDisplayed} />
      {statuses.map(({ proposalId, proposal }) => (
        <ProposalDecisionStatus key={proposalId} proposalId={proposalId}
          proposal={proposal} reload={reloadIds.includes(proposalId) ? RELOAD_MESSAGE : undefined}
          sessionOpen={editorProps.persistWorkspace !== undefined}
          away={awayAtClick(proposal) || isHeld(proposalId, proposal)}
          accepted={isHeld(proposalId, proposal)}
          copied={copied.includes(proposalId)}
          acceptanceRefusal={currentRefusal(proposalId, proposal)}
          // A closed Proposal has no card, so its refused click shows nothing.
          refusedClick={proposal === undefined || proposal.closure === "open" ? refusedClicks[proposalId]
            : undefined} />
      ))}
      {reloadIds.filter((proposalId) => !statuses.some((status) => status.proposalId === proposalId))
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
              key={item.operationId} ref={textAfterButton}
              onClick={() => decide("reject", { proposalId: item.proposalId, operationId: item.operationId,
                revisionId: proposal?.revision_id ?? "",
                ...(proposal?.bundle_policy === "atomic" ? { operationIds: proposal.operations
                  .filter((operation) => operation.resolution === "pending").map((operation) => operation.operation_id).sort() } : {}) })}>
              <RemoveSymbol />拒绝</button>))}
        </p>
      ))}
    </>
  );
}

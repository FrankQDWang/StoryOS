import { createContext, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type RefObject } from "react";
import type { Editor } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { FirstLine } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { TextSelection, type Transaction } from "@tiptap/pm/state";

import { heldBlocksKey, type HeldBlock } from "./accepted-at-click.ts";
import { openCandidatesKey, refusedBlocks, type OpenCandidate } from "./candidate-input-rule.ts";
import { firstOwnerRange } from "./first-owner-range.ts";
import { showLandingMark } from "./landing-mark.ts";

import type { ArrivalSink, EditorSelection } from "./arrival-input.ts";
import { chapterCharacterCount, showChapterCharacterCount } from "./chapter-character-count.ts";
import { AuthorUndoLaterChapterError, type EditorSessionWritingController, type FreePlaces }
  from "./editor-session-writing.ts";
import type { HeldPress, HeldPresses } from "./held-presses.ts";
import { candidateEditLimit, chapterEditLimit, type EditLimit } from "./author-edit-limit.ts";
import {
  captureManuscriptChange,
  type ManuscriptParagraph,
  manuscriptBlocksJson,
  paragraphsEqual,
  readManuscriptParagraphs,
} from "./manuscript-doc.ts";
import {
  capturedManuscriptEditFromTransaction,
  capturedCandidateEditFromTransaction,
  hydrateManuscriptBlocks,
  cardButton,
  isStoryosHydrateTransaction,
  originFromTransaction,
  pageSelection,
  setParagraphFirstLine,
  storyosEditorProps,
  storyosManuscriptExtensions,
} from "./manuscript-tiptap-adapter.ts";
import {
  CANDIDATE_INPUT_REFUSED, CANDIDATE_WAITS_FOR_CHAPTER, candidateNodes, capturedCandidateEdit, projectBlockProposals,
  type BlockProposalProjection, type DecisionTarget,
} from "./block-proposal-decoration.ts";

import { keptPlaces, positionOf, selectedPlaces, type KeptCaret, type Selected } from "./kept-caret.ts";
import type { ProposalFocus } from "./proposal-navigation.ts";
import { jumpEnded, onAuthorAct, showsJump } from "./chapter-open-focus.ts";
import { ParagraphRail } from "./paragraph-rail.tsx";
import type { EditorReferenceSource } from "./selection-reference-control.tsx";
import { ParagraphHandle } from "./paragraph-handle.tsx";
import { SelectionCard } from "./selection-card.tsx";
import type { HistoryControls } from "./manuscript-more.tsx";
import { HISTORY_MOVE, candidateText, changedEnd, moveHistory, nextMove, undoClock,
  type ChapterEditHistory, type HistoryEdit, type HistoryMove, type InputMark } from "./chapter-edit-history.ts";
import { focusIsFree } from "./tree-change.ts";
import { pageUndoKey, workspaceCovered } from "./undo-key.ts";
import {
  rebaseDraftReferences, showAcceptedSplits, trackableDraftReferences, trackDraftReferences,
} from "./selection-reference-draft.ts";
import { useReadOnlyTab } from "./read-only-line.tsx";

/** The range of a search match in the text of its Block (#2092). */
export interface ManuscriptPlace {
  blockId: string;
  start: number;
  end: number;
  text: string;
}

export interface ManuscriptEditorProps {
  focusProposal?: ProposalFocus | undefined;
  /**
   * Each new place is one go to it, when the editor accepts input: the editor selects the place and moves it into view.
   * When the Block no longer has the text at the place, the editor only moves the Block into view.
   */
  focusPlace?: ManuscriptPlace | undefined;
  /**
   * False for the view of an arrival: it goes to the place with no landing mark, and the editor that takes its place
   * shows the mark.
   */
  marksLanding?: boolean | undefined;
  /** Receives each place after the editor went to it, so that an editor that starts again does not go to it again. */
  onPlaceShown?: ((place: ManuscriptPlace) => void) | undefined;
  blocks: readonly ManuscriptParagraph[];
  proposals?: readonly BlockProposalProjection[];
  /** The Blocks of an Acceptance that show their accepted form until the install of the new state (ADR 0123). */
  heldBlocks?: readonly HeldBlock[];
  /** The open candidates of the Chapter, also while the page draws no card. Their Blocks refuse input (ADR 0125). */
  openCandidates?: readonly OpenCandidate[];
  editable: boolean;
  /** The writing controller of the current-writer Editor Session. */
  writing?: EditorSessionWritingController | undefined;
  /** The undo and redo steps of the Chapter. They stay when the editor starts again. */
  history?: ChapterEditHistory | undefined;
  /** Gets the undo and the redo of this editor, for the ⋯ of the manuscript. */
  historyControls?: RefObject<HistoryControls | null> | undefined;
  /** Reads the candidates again after an Author Undo. The promise ends when the page has them, or when a read failed. */
  onCandidateSettled?: (proposalId?: string) => Promise<void> | void;
  /** False while the page can miss an open candidate: the reads of the candidates run, or one failed. */
  candidatesRest?: (() => boolean) | undefined;
  /** True while a read or a check of the candidates runs, so a press of ⌘Z can wait for its end. */
  candidatesRead?: (() => boolean) | undefined;
  /**
   * Receives the end of each Author Undo: the Current Chapter after a compensation, `null` when the Project has no
   * Chapter, or `undefined` at each other end. `pressed` had the focus at the start of the Undo.
   */
  onUndoCurrentChapter?: (chapterId: string | null | undefined, pressed: Element | null) => void;
  /** True while the page opens the Chapter that an Author Undo gave. No Author Undo starts then. */
  undoOpens?: (() => boolean) | undefined;
  /** An Author Undo reversed a command of the manuscript tree. */
  onUndoTree?: (() => Promise<void>) | undefined;
  /**
   * True while a command of the tree, a decision, a Chapter switch, or the opening of a candidate runs. A press of the
   * Undo key waits for its end: before it, the press could reverse an earlier action or conflict with it (#2555, #2562).
   */
  commandRuns?: (() => boolean) | undefined;
  /** True when the editor stopped, so no press of the Undo key waits for it. The page shows the reason. */
  editorStopped?: (() => boolean) | undefined;
  /** The presses of the Undo key that wait. The default is the one of `history`. */
  waitingPresses?: HeldPresses | undefined;
  /** The Chapter of a press now, or `undefined` for the one that the page shows at the end of the open step. */
  pressChapter?: (() => string | undefined) | undefined;
  /** Gets the end of a press of the Undo key that changed nothing. */
  onFailure?: ((error: unknown) => void) | undefined;
  onAcceptProposal?: (target: DecisionTarget) => void;
  onRejectProposal?: (target: DecisionTarget) => void;
  onWithdrawProposal?: (target: DecisionTarget) => void;
  onCopyProposal?: (proposalId: string) => void;
  /** The source of the references that the author adds from a selection. */
  referenceSource?: EditorReferenceSource | undefined;
  /**
   * The input of an Arriving Chapter goes here (ADR 0105), also when `writing` exists and the hand-over waits. The sink
   * stays through each change of `editable`, so a composition that ends while the editor is read-only ends in the sink.
   */
  arrival?: ArrivalSink | undefined;
  /**
   * The selection that the editor takes, with the focus, when it starts, as the caret of a hand-over or of a source
   * link. It takes them only by the rule of chapter-open-focus.ts.
   */
  initialSelection?: EditorSelection | undefined;
  /** The selection that the editor takes from the editor part before it when it starts. The editor clears it after the use. */
  keptCaret?: { current: KeptCaret | undefined } | undefined;
  /**
   * Gets the limit of each edit that one Author Edit or the Chapter cannot have, which the editor refuses, and
   * `undefined` for each edit that it takes (ADR 0136).
   */
  onEditLimit?: ((limit: EditLimit | undefined) => void) | undefined;
}

/** The default first line of the paragraphs of the Project that the page shows (ADR 0126). */
export const ParagraphFirstLine = createContext<FirstLine>("indented");

/** The identity, the kind, and the first line of a Block: a change of one hydrates the editor (ADR 0126). */
const blockForm = (block: ManuscriptParagraph) =>
  `${block.manuscript_block_id}:${block.block_kind ?? "paragraph"}:${block.first_line ?? ""}`;

type CandidateEdit = NonNullable<ReturnType<typeof capturedCandidateEdit>["edit"]>;
/** The text of a candidate before and after an edit, as the history has it. */
const candidateTexts = ({ proposal, priorText, resultingBody }: CandidateEdit) => {
  const owner = `${proposal.proposalId}:${proposal.operationId}`;
  return { candidate: true, before: candidateText(owner, priorText), after: candidateText(owner, resultingBody) };
};

const ignoreChanges = () => () => {};
const noCandidates: readonly OpenCandidate[] = [];
type CandidateKey = Pick<OpenCandidate, "proposalId" | "operationId">;
const candidateKey = ({ proposalId, operationId }: CandidateKey) => `${proposalId}:${operationId}`;

function syncManuscriptSurface(
  dom: HTMLElement,
  blocks: readonly ManuscriptParagraph[],
): void {
  const first = blocks[0];
  if (first !== undefined) {
    dom.setAttribute("data-manuscript-block-id", first.manuscript_block_id);
  }
  dom.setAttribute(
    "data-manuscript-block-ids",
    blocks.map((block) => block.manuscript_block_id).join(" "),
  );
  dom.setAttribute(
    "data-manuscript-block-kinds",
    blocks.map((block) => block.block_kind ?? "paragraph").join(" "),
  );
}

const blockIdsOf = (blocks: readonly ManuscriptParagraph[] | undefined) => (blocks ?? []).map((block) => block.manuscript_block_id);

export function ManuscriptEditor({
  blocks,
  proposals = [],
  heldBlocks = [],
  openCandidates = noCandidates,
  editable,
  writing,
  history, historyControls,
  onCandidateSettled, candidatesRest, candidatesRead, onUndoCurrentChapter, onUndoTree, undoOpens, commandRuns,
  editorStopped, waitingPresses, pressChapter, onFailure,
  focusProposal, focusPlace, onPlaceShown, marksLanding = true,
  onAcceptProposal,
  onRejectProposal,
  onWithdrawProposal,
  onCopyProposal,
  referenceSource,
  arrival,
  initialSelection,
  keptCaret,
  onEditLimit,
}: ManuscriptEditorProps) {
  const readOnlyTab = useReadOnlyTab();
  const onEditLimitRef = useRef(onEditLimit);
  onEditLimitRef.current = onEditLimit;
  const observedBlocksRef = useRef<ManuscriptParagraph[]>(blocks.map((block) => ({ ...block })));
  const capturedInputRef = useRef(0);
  const candidateInputRef = useRef(0);
  const captureCandidate = (sink: Pick<ArrivalSink, "capture"> | undefined, { proposal, priorText, from, to, text,
    resultingBody }: CandidateEdit, origin: Parameters<ArrivalSink["capture"]>[1], mark: InputMark) => {
    candidateInputRef.current += 1;
    sink?.capture({
      kind: "candidate_selection",
      target: { proposal_id: proposal.proposalId, operation_id: proposal.operationId, revision_id: proposal.revisionId,
        manuscript_block_id: proposal.blockId },
      expectedProposalHeads: proposal.expectedHeads,
      priorText, from, to, text, resultingBody,
    }, origin, mark);
  };
  const composingRef = useRef(false);
  const [cardShown, setCardShown] = useState(false);
  const focusedProposalRef = useRef<string | undefined>(undefined);
  const placedRef = useRef<ManuscriptPlace | undefined>(undefined);
  const revealedRef = useRef<ManuscriptPlace | undefined>(undefined);
  // The place whose Block got the landing mark in this view. A view shows the mark one time for each place.
  const landedRef = useRef<ManuscriptPlace | undefined>(undefined);
  // The jump to a Proposal that has its landing mark. Each jump is a new object, so a second click marks again.
  const landedProposalRef = useRef<ProposalFocus | undefined>(undefined);
  // The Proposal focus when the editor went to the last place. The place is the later choice of the author.
  const placedFocusRef = useRef<ProposalFocus | undefined>(undefined);
  // The decision on the latest jump to a Proposal, at the first time that its candidate shows in this editor while it
  // takes input (chapter-open-focus.ts). A jump that the editor does not show has no focused look.
  const proposalJumpRef = useRef<{ focus: ProposalFocus; shown: boolean } | undefined>(undefined);
  // The first owner part of a composition over a crossing selection, and the document at its start.
  const crossingCompositionRef = useRef<{ from: number; to: number; anchor: number; head: number } | undefined>(undefined);
  const crossingCompositionStartRef = useRef<ProseMirrorNode | null>(null);
  /** From the start to the end of a composition that the candidate at its start takes. */
  const candidateTakesCompositionRef = useRef(false);
  const candidateCompositionStartRef = useRef<ProseMirrorNode | null>(null);
  /** The document, the selection, and the time at the start of the open composition. */
  const compositionStartRef = useRef<{ doc: ProseMirrorNode; from: number; to: number; anchor: number; head: number;
    at: number } | undefined>(undefined);
  /** The start of a composition that ended with text and has no undo step yet: the editor can get the text later. */
  const composedAtRef = useRef<number | undefined>(undefined);
  const candidateCompositionBlockedRef = useRef(false);
  // The reason of the latest refused input at each open candidate (ADR 0125), by `proposalId:operationId`, for its card.
  const [refusedCards, setRefusedCards] = useState<ReadonlyMap<string, string>>(() => new Map());
  const refusedCardsRef = useRef(refusedCards);
  refusedCardsRef.current = refusedCards;
  // The count of the new reasons on a card, and the latest one. A screen reader reads each one.
  const [announcements, setAnnouncements] = useState({ count: 0, reason: "" });
  /** Shows `reason` on the cards `keys`, or takes the reason away. */
  const showRefusal = (keys: readonly string[], reason: string | undefined) => {
    // A refusal can come in a transaction filter, so the cards change after it.
    queueMicrotask(() => {
      const current = refusedCardsRef.current;
      if (keys.every((key) => current.get(key) === reason)) return;
      const next = new Map(current);
      for (const key of keys) {
        if (reason === undefined) next.delete(key);
        else next.set(key, reason);
      }
      refusedCardsRef.current = next;
      setRefusedCards(next);
      if (reason !== undefined) setAnnouncements(({ count }) => ({ count: count + 1, reason }));
    });
  };
  const refuseInputRef = useRef<(blockIds: string[]) => void>(() => {});
  // A refused composition: the Blocks of its refusal, and the document and the selection of the page at its start.
  // `candidate` is the candidate of a composition that waits for the text of the Chapter (#2561).
  const refusedCompositionRef = useRef<{ blockIds: string[]; candidate: CandidateKey | undefined; doc: ProseMirrorNode;
    anchor: number; head: number } | undefined>(undefined);
  // The count of the ends of refused compositions. An end runs the projection and the hydrate again.
  const [refusedCompositions, setRefusedCompositions] = useState(0);
  const candidateCompositionDirtyRef = useRef(false);
  const writingRef = useRef(writing);
  writingRef.current = writing;
  const arrivalRef = useRef(arrival);
  arrivalRef.current = arrival;
  // The receiver of the input: the Arrival Input of an Arriving Chapter until its hand-over, or the writing controller.
  const inputRef = useRef<ArrivalSink | EditorSessionWritingController | undefined>(arrival ?? writing);
  inputRef.current = arrival ?? writing;
  const onCandidateSettledRef = useRef(onCandidateSettled);
  const onUndoCurrentChapterRef = useRef(onUndoCurrentChapter);
  const candidatesRestRef = useRef(candidatesRest);
  candidatesRestRef.current = candidatesRest;
  const candidatesReadRef = useRef(candidatesRead);
  candidatesReadRef.current = candidatesRead;
  const editorStoppedRef = useRef(editorStopped);
  editorStoppedRef.current = editorStopped;
  const pressChapterRef = useRef(pressChapter);
  pressChapterRef.current = pressChapter;
  const onFailureRef = useRef(onFailure);
  onFailureRef.current = onFailure;
  const onUndoTreeRef = useRef(onUndoTree);
  onUndoTreeRef.current = onUndoTree;
  const commandRunsRef = useRef(commandRuns);
  commandRunsRef.current = commandRuns;
  const proposalsRef = useRef(proposals);
  proposalsRef.current = proposals;
  const onAcceptProposalRef = useRef(onAcceptProposal);
  const onRejectProposalRef = useRef(onRejectProposal);
  const onWithdrawProposalRef = useRef(onWithdrawProposal);
  const onCopyProposalRef = useRef(onCopyProposal);
  const historyRef = useRef(history);
  historyRef.current = history;
  // The selection after the latest change of the editor outside a composition.
  const selectedRef = useRef<Selected>(undefined);
  /** A selection that the author moved ends a run of typing. */
  const takeSelection = (selected: Selected) => {
    if (JSON.stringify(selected) !== JSON.stringify(selectedRef.current)) historyRef.current?.endRun();
    selectedRef.current = selected;
  };
  const heldPresses = () => waitingPresses ?? historyRef.current?.waiting ?? writingRef.current?.waiting;
  const onHistoryKeyRef = useRef<(move: HistoryMove, repeat: boolean, pressed?: Element | null) => void>(() => {});
  const referenceSourceRef = useRef(referenceSource);
  referenceSourceRef.current = referenceSource;
  // The draft references of this Chapter that the editor moves with the author edits.
  const trackedReferencesRef = useRef(new Set<string>());
  const firstBlockId = blocks[0]?.manuscript_block_id ?? "";
  onCandidateSettledRef.current = onCandidateSettled;
  onUndoCurrentChapterRef.current = onUndoCurrentChapter;
  onAcceptProposalRef.current = onAcceptProposal;
  onRejectProposalRef.current = onRejectProposal;
  onWithdrawProposalRef.current = onWithdrawProposal;
  onCopyProposalRef.current = onCopyProposal;
  const editor = useEditor({
    extensions: [
      ...storyosManuscriptExtensions(firstBlockId,
        (move, repeat) => { onHistoryKeyRef.current(move, repeat); },
        (candidate) => {
          if (candidateCompositionBlockedRef.current) return false;
          // The candidate took the start of the composition, so it takes its end also when a save stopped in between.
          if (candidateTakesCompositionRef.current) return true;
          const taken = writingRef.current?.canAcceptInput(candidate) === true;
          if (taken || writingRef.current?.chapterTextWaits() === true) {
            showRefusal([candidateKey(candidate)], taken ? undefined : CANDIDATE_WAITS_FOR_CHAPTER);
          }
          return taken;
        },
        () => composingRef.current
          && (crossingCompositionRef.current !== undefined || refusedCompositionRef.current !== undefined),
        (origin) => arrivalRef.current?.accepts(origin) !== false,
        (blockIds) => refuseInputRef.current(blockIds),
        (limit) => onEditLimitRef.current?.(limit),
        () => writingRef.current?.proposalHeads(),
        () => composingRef.current),
    ],
    content: manuscriptBlocksJson(blocks),
    editable,
    injectCSS: false,
    enableInputRules: false,
    enablePasteRules: false,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: storyosEditorProps(firstBlockId, (blockIds) => refuseInputRef.current(blockIds)),
    onFocus() { arrivalRef.current?.focus(true); },
    onBlur() { arrivalRef.current?.focus(false); },
    onCreate({ editor: created }) {
      const rendered = readManuscriptParagraphs(created.state.doc);
      if (rendered === undefined || !paragraphsEqual(rendered, blocks)) {
        hydrateManuscriptBlocks(created, blocks);
      }
      observedBlocksRef.current = readManuscriptParagraphs(created.state.doc)
        ?? blocks.map((block) => ({ ...block }));
      syncManuscriptSurface(created.view.dom, observedBlocksRef.current);
      selectedRef.current = selectedPlaces(created.state.doc, created.state.selection);
    },
    onTransaction({ editor: current, transaction }) {
      // The text of a refused composition stays apart until its end draws the start document again.
      if (refusedCompositionRef.current !== undefined && !isStoryosHydrateTransaction(transaction)) return;
      arrivalRef.current?.select({ anchor: current.state.selection.anchor, head: current.state.selection.head });
      const nextBlocks = readManuscriptParagraphs(current.state.doc);
      if (nextBlocks === undefined) return;
      const source = referenceSourceRef.current;
      if (source !== undefined && transaction.docChanged) {
        trackDraftReferences(source.scope, source.chapterId, trackedReferencesRef.current, transaction, source.tree);
        // A hydrate of a saved editor shows its Revision, so the kept references take it as their base.
        // The editor also tracks the references at that Revision, for example of an accepted candidate.
        if (isStoryosHydrateTransaction(transaction)) {
          if (source.saved) rebaseDraftReferences(source.scope, source.chapterId, trackedReferencesRef.current, source.revisionId);
          showAcceptedSplits(source.scope, source.chapterId, source.revisionId, nextBlocks, source.tree);
          for (const key of trackableDraftReferences(source.scope, source.chapterId, source.revisionId)) {
            trackedReferencesRef.current.add(key);
          }
        }
      }
      syncManuscriptSurface(current.view.dom, nextBlocks);
      const selectedBefore = selectedRef.current;
      const selectedAfter = selectedPlaces(current.state.doc, current.state.selection);
      if (!composingRef.current) {
        if (transaction.docChanged) selectedRef.current = selectedAfter;
        else takeSelection(selectedAfter);
      }
      const mark = transaction.getMeta(HISTORY_MOVE) as InputMark | undefined ?? {};
      const record = (edit: Pick<HistoryEdit, "candidate" | "before" | "after">, run: boolean) => {
        if (mark.move === undefined) {
          endUndoOfInput();
          historyRef.current?.record({ ...edit, mark, selectedBefore, selectedAfter, run }, commandRunsRef.current?.(),
            composedAtRef.current);
        }
        composedAtRef.current = undefined;
      };
      if (isStoryosHydrateTransaction(transaction) || !transaction.docChanged) {
        if (!current.view.composing && !composingRef.current) observedBlocksRef.current = nextBlocks;
        return;
      }
      // A composition gives its text at its end, and a cancelled one gives none. Until then the Undo waits.
      if (composingRef.current) writingRef.current?.abandonUndo();
      const candidate = capturedCandidateEditFromTransaction(transaction);
      if (candidate !== undefined) {
        const { from, to, text } = candidate;
        const origin = originFromTransaction(transaction, { from, to, text });
        const composing = current.view.composing || composingRef.current;
        if (composing && candidateCompositionDirtyRef.current) return;
        if (composing) {
          candidateCompositionDirtyRef.current = true;
          writingRef.current?.showSaving();
          return;
        }
        record(candidateTexts(candidate), origin !== "paste" && origin !== "cut" && origin !== "drop" && text !== "\n");
        captureCandidate(writingRef.current, candidate, origin, mark);
        return;
      }
      if (current.view.composing || composingRef.current) {
        inputRef.current?.showSaving(nextBlocks);
        return;
      }
      if (paragraphsEqual(nextBlocks, observedBlocksRef.current)) return;
      const edit = capturedManuscriptEditFromTransaction(transaction);
      const before = observedBlocksRef.current;
      observedBlocksRef.current = nextBlocks;
      capturedInputRef.current += 1;
      if (edit === undefined) {
        inputRef.current?.fail(new Error("Manuscript replacement is not a supported Block edit"));
        return;
      }
      const named = edit.kind === "split_block"
        || edit.kind === "join_blocks"
        || edit.kind === "move_block"
        || edit.kind === "retype_block"
        || edit.kind === "set_first_line"
        ? edit.kind
        : originFromTransaction(transaction, edit.kind === "contiguous_replacement"
            ? {
              from: edit.from,
              to: edit.to,
              text: edit.primitives.find((primitive) =>
                primitive.kind === "replace_block_selection")?.text ?? "",
            }
            : edit);
      // A split or a join in a replacement is a flush boundary, as Enter and a join at the edge are (#2382).
      const structural = edit.kind === "contiguous_replacement" && (named === "typing" || named === "deletion"
        || named === "selection_replacement")
        ? edit.primitives.find((primitive) => primitive.kind === "split_block")?.kind
          ?? edit.primitives.find((primitive) => primitive.kind === "join_blocks")?.kind
        : undefined;
      const origin = structural ?? named;
      const given: unknown = transaction.getMeta("storyos.origin");
      record({ candidate: false, before, after: nextBlocks }, origin !== "split_block"
        && (given === undefined || given === "composition_confirmation"));
      inputRef.current?.capture(edit, origin, mark);
    },
  }, []);

  /** True while a step of the page is open: a command, which is then the latest act, or an editor with no input yet. */
  const historyWaits = () => editor === null || editor.isDestroyed || !editor.isEditable || undoOpens?.() === true
    || commandRunsRef.current?.() === true;
  // An Arriving Chapter shows a copy of its text and no candidate.
  const rests = ({ candidate }: { candidate: boolean }) => arrivalRef.current === undefined
    && (candidate ? candidatesRestRef.current?.() !== false : writingRef.current?.textRests() !== false);
  useImperativeHandle(historyControls, () => ({
    can: (move) => {
      const current = writingRef.current;
      if (editor === null || historyWaits() && editorStoppedRef.current?.() === true) return false;
      // During an open step the page keeps the press.
      if (historyWaits() || heldPresses()?.next !== undefined
        || current !== undefined && arrivalRef.current === undefined && needsResult(move, current)) {
        return move === "undo" || heldPresses()?.undoWaits === true || history?.next("redo") !== undefined;
      }
      const next = history === undefined ? undefined : nextMove(editor.state, history, move, rests);
      return next === "step" || move === "undo" && (next === "waits" || arrivalRef.current !== undefined
        || current?.canUndo(next === "act") === true);
    },
    run: (move, pressed) => { onHistoryKeyRef.current(move, false, pressed); },
    focus: () => { editor?.view.focus(); },
    caret: () => editor === null ? undefined : { selected: selectedPlaces(editor.state.doc, editor.state.selection),
      blocks: blockIdsOf(readManuscriptParagraphs(editor.state.doc)), focused: editor.view.hasFocus() },
    showCaret,
  }));
  /**
   * Takes the selection of an earlier text of the Chapter. Its focus does not come from a place that the author went to.
   * False, and nothing changes, when the editor does not show the place.
   */
  const showCaret = ({ selected, blocks: earlier, focused }: KeptCaret): boolean => {
    if (editor === null) return false;
    const places = keptPlaces(selected, earlier, blocks);
    const { doc, tr } = editor.state;
    const [anchor, head] = places === undefined ? [] : [positionOf(doc, places.anchor), positionOf(doc, places.head)];
    if (anchor === undefined || head === undefined) return false;
    editor.view.dispatch(tr.setSelection(TextSelection.create(doc, anchor, head)));
    if (focused && showsJump()) editor.view.focus();
    return true;
  };
  // A caret in a candidate waits until its card shows, or until an act of the author.
  const showKeptCaret = () => {
    if (keptCaret?.current !== undefined && showCaret(keptCaret.current)) keptCaret.current = undefined;
  };
  /**
   * True when a press must wait for a result that the page does not have (ADR 0152): from an Author Undo to its outcome,
   * and during a read that the next step needs. After the answer of an Undo that already shows, only a step in a
   * candidate and an act of the Server wait for the reads.
   */
  const needsResult = (move: HistoryMove, current: EditorSessionWritingController): boolean => {
    const { undoing, undone } = current.snapshot();
    if (editor === null || undoing || undone?.answered === false) return true;
    const next = history === undefined ? undefined : nextMove(editor.state, history, move, rests);
    // After input, an Undo can still run while the page takes that input back.
    if (current.waiting.runs !== undefined && (next !== "step" || history?.next(move)?.candidate === true)) return true;
    if (next === "waits") return undone !== undefined || candidatesReadRef.current?.() === true;
    return undone !== undefined && history !== undefined
      && (next !== "step" || history.next(move)?.candidate === true);
  };
  /**
   * As at rest, such a ⇧⌘Z does nothing, so the page does not keep it before a later press. While a Chapter opens, the
   * press has no Chapter, and the page does not know its steps.
   */
  const nothingToRedo = () => pressChapterRef.current?.() !== undefined && heldPresses()?.next === undefined
    && heldPresses()?.runs === undefined && history?.next("redo") === undefined;
  /** Does each held press whose result the page can have now. The first press that must wait keeps the ones after it. */
  const doingRef = useRef(false);
  const doWaiting = () => {
    const held = heldPresses();
    // The input of a step renders the editor at once, and the effect of that render must not start the next press in it.
    if (editor === null || held === undefined || doingRef.current) return;
    // The editor takes no key during a composition, and no undo cuts it.
    if (composingRef.current || editor.view.composing) return;
    doingRef.current = true;
    try {
      doPresses(editor, held);
      const current = writingRef.current;
      // A press after a command of the page is for that command, so it does not show before it.
      if (current === undefined || editor.isDestroyed || arrivalRef.current !== undefined || undoOpens?.() === true
        || commandRunsRef.current?.() === true || editorStoppedRef.current?.() === true) return;
      current.showHeld(() => openCandidatesKey.getState(editor.state) ?? [], (press, free) => { startUndo(current, press, free); });
    } finally {
      doingRef.current = false;
    }
  };
  const doPresses = (editor: Editor, held: HeldPresses) => {
    const current = writingRef.current;
    let leftChapter: string | undefined;
    try {
      for (let press = held.next; press !== undefined && !historyWaits(); press = held.next) {
        const { move, chapterId } = press;
        if (current === undefined || arrivalRef.current !== undefined) {
          // An Arriving Chapter takes its own steps. Each other press waits for the end of the switch (ADR 0105).
          if (chapterId !== undefined && chapterId !== history?.chapterId) return;
          const { doc } = editor.state;
          if (history !== undefined) moveHistory(editor, history, move, rests, press.pressed);
          if (editor.state.doc === doc) return;
          held.take();
          press.work?.("gone");
          continue;
        }
        if (needsResult(move, current)) return;
        // The author left the Chapter of the press. Only a command of the tree goes back from each Chapter.
        const left = chapterId !== undefined && history?.chapterId !== undefined && chapterId !== history.chapterId
          && !(move === "undo" && history.nextIsOfTree());
        if (left) {
          if (held.endOf(chapterId)) leftChapter = chapterId;
          continue;
        }
        if (history !== undefined && nextMove(editor.state, history, move, rests) === "waits") {
          held.end();
          return;
        }
        held.take();
        moveOnce(current, press, false);
      }
    } finally {
      // A later press of this Chapter, and the start of its page, end an earlier sentence, so this one comes after them.
      const error = leftChapter === undefined ? undefined : new AuthorUndoLaterChapterError(leftChapter, true);
      if (error !== undefined) queueMicrotask(() => { onFailureRef.current?.(error); });
    }
  };
  /** New input changes the Author Undo Frontier, so a press that waits and an Undo whose command did not go out end. */
  const endUndoOfInput = () => {
    writingRef.current?.abandonUndo();
    // The Server does each press that shows, also one of a Chapter that the author left.
    heldPresses()?.endHidden();
  };
  onHistoryKeyRef.current = (move, repeat, pressed = document.activeElement) => {
    const current = writingRef.current;
    const held = heldPresses();
    if (held === undefined || historyWaits() && editorStoppedRef.current?.() === true) return;
    const press = { move, chapterId: pressChapterRef.current?.(), pressed };
    if (!repeat) {
      if (move === "redo" && nothingToRedo()) return;
      // As in an ordinary editor each press counts.
      held.hold(press);
      doWaiting();
      return;
    }
    // A held key does not wait.
    if (held.next !== undefined || historyWaits() || current !== undefined && arrivalRef.current === undefined
      && needsResult(move, current)) return;
    moveOnce(current, press, true);
  };
  const moveOnce = (current: EditorSessionWritingController | undefined, press: HeldPress, repeat: boolean) => {
    const { move, pressed } = press;
    if (editor === null) return;
    const moved = history !== undefined && moveHistory(editor, history, move, rests, pressed);
    // An Arriving Chapter has no Author Undo, also while its hand-over waits (ADR 0105). A held key stops here: each
    // Author Undo takes an earlier action of the Project back, which can be outside this text.
    if (moved || move === "redo" || repeat || current === undefined || arrivalRef.current !== undefined) {
      press.work?.("gone");
      return;
    }
    const open = openCandidatesKey.getState(editor.state) ?? [];
    const free = observedBlocksRef.current.find((block) =>
      !open.some((candidate) => candidate.blockId === block.manuscript_block_id));
    const candidates = candidateNodes(editor.state.doc).filter(({ attrs }) => attrs.candidateEditable === true)
      .map(({ attrs, textContent }) => ({ text: textContent, expectedProposalHeads: attrs.expectedHeads as string[],
        target: { proposal_id: attrs.proposalId as string, operation_id: attrs.operationId as string,
          revision_id: attrs.revisionId as string, manuscript_block_id: attrs.blockId as string } }));
    startUndo(current, press, { blockId: free?.manuscript_block_id, candidates });
  };
  /** Starts the Author Undo of `press`. The editor can be closed: a press that shows goes on. */
  const startUndo = (current: EditorSessionWritingController, press: HeldPress, free: FreePlaces) => {
    // An Undo that leaves this Chapter has no result here.
    const show = (outcome: { proposalId: string | undefined }) => undoOpens?.() === true ? undefined
      : onCandidateSettledRef.current?.(outcome.proposalId);
    const { waiting } = current;
    waiting.runs = press;
    const ends = () => { if (waiting.runs === press) waiting.runs = undefined; };
    void current.undo(() => onUndoTreeRef.current?.(), free, show).then((outcome) => {
      ends();
      if (outcome !== "passed" && outcome !== "goes_on") {
        press.work?.("gone");
        onUndoCurrentChapterRef.current?.(outcome?.currentChapterId, press.pressed);
      }
      doWaiting();
    }).finally(() => {
      ends();
      // The next editor part, or the controller for the next press that shows, waits for this answer.
      if (editor?.isDestroyed !== false || waiting.next !== undefined) waiting.wake();
    });
  };

  // After a decision the focus is on the page body, and the author did not move it. So the Undo and Redo keys work
  // from each place of the workspace that is no text field (#2555).
  useEffect(() => {
    if (editor === null) return;
    const pressed = (event: KeyboardEvent) => {
      const key = pageUndoKey(event);
      if (key === undefined) return;
      event.preventDefault();
      if (!workspaceCovered()) onHistoryKeyRef.current(key, event.repeat);
    };
    document.addEventListener("keydown", pressed);
    return () => { document.removeEventListener("keydown", pressed); };
  }, [editor]);

  // The statistics panel shows the count of the Chapter on the screen at once after each change.
  useEffect(() => {
    if (editor === null) return;
    const show = () => {
      const blocks = readManuscriptParagraphs(editor.state.doc);
      showChapterCharacterCount(blocks === undefined ? undefined
        : chapterCharacterCount(blocks.map((block) => block.text)));
    };
    const changed = ({ transaction }: { transaction: Transaction }) => { if (transaction.docChanged) show(); };
    show();
    editor.on("transaction", changed);
    return () => {
      editor.off("transaction", changed);
      showChapterCharacterCount(undefined);
    };
  }, [editor]);

  useEffect(() => {
    editor?.setEditable(editable);
    // A read-only Arriving Chapter keeps the focus of a click, for the caret at the start of input (#1934).
    if (editor === null || arrival === undefined) return;
    if (editable) editor.view.dom.removeAttribute("tabindex");
    else editor.view.dom.tabIndex = -1;
  }, [editable, editor, arrival]);

  // The editor of a hand-over starts with the caret of the Arriving Chapter.
  useEffect(() => {
    if (editor === null || initialSelection === undefined || !showsJump(initialSelection)) return;
    const size = editor.state.doc.content.size;
    const clamp = (position: number) => Math.max(0, Math.min(position, size));
    const { doc } = editor.state;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.between(doc.resolve(clamp(initialSelection.anchor)),
      doc.resolve(clamp(initialSelection.head)))));
    // ProseMirror focuses only an editable view, and a read-only Arriving Chapter keeps the focus too (#1934).
    if (editor.isEditable) editor.view.focus();
    else editor.view.dom.focus({ preventScroll: true });
  }, [editor]);

  useEffect(() => {
    const kept = keptCaret?.current;
    if (editor === null || keptCaret === undefined || kept === undefined) return;
    showKeptCaret();
    // A location link from before does not move the caret of the author again. Each click of a link gives a new focus
    // (proposal-location-links.tsx).
    if (kept.focused) placedFocusRef.current = focusProposal;
    return onAuthorAct(() => { keptCaret.current = undefined; });
  }, [editor]);

  useEffect(() => {
    if (referenceSource === undefined) return;
    const tracked = trackedReferencesRef.current;
    tracked.clear();
    const shown = editor === null ? undefined : readManuscriptParagraphs(editor.state.doc);
    if (shown !== undefined) {
      showAcceptedSplits(referenceSource.scope, referenceSource.chapterId, referenceSource.revisionId, shown,
        referenceSource.tree);
    }
    for (const key of trackableDraftReferences(referenceSource.scope, referenceSource.chapterId,
      referenceSource.revisionId)) tracked.add(key);
  }, [editor, referenceSource?.chapterId]);
  useEffect(() => {
    if (referenceSource?.saved !== true) return;
    rebaseDraftReferences(referenceSource.scope, referenceSource.chapterId, trackedReferencesRef.current,
      referenceSource.revisionId);
  }, [referenceSource?.saved, referenceSource?.revisionId]);

  const heldKey = JSON.stringify(heldBlocks);
  // The two lists of the closed paragraphs go in layout effects, so that no input between the commit and the paint gets
  // the earlier ones.
  useLayoutEffect(() => {
    if (editor === null) return;
    const holds = (held: readonly HeldBlock[]) =>
      editor.view.dispatch(editor.state.tr.setMeta(heldBlocksKey, held).setMeta("addToHistory", false));
    // The end of a refused composition in a held Block leaves the element of its text, so the Block is drawn new.
    if (heldBlocks.length > 0 && refusedCompositions > 0) holds([]);
    holds(heldBlocks);
  }, [editor, heldKey, refusedCompositions]);

  const openKey = JSON.stringify(openCandidates);
  useLayoutEffect(() => {
    if (editor === null) return;
    editor.view.dispatch(editor.state.tr.setMeta(openCandidatesKey, openCandidates).setMeta("addToHistory", false));
    // A card that opens again, as after an Author Undo of an Accept, shows no reason until a new refusal.
    const open = new Set(openCandidates.map(candidateKey));
    setRefusedCards((current) => [...current.keys()].every((key) => open.has(key)) ? current
      : new Map([...current].filter(([key]) => open.has(key))));
  }, [editor, openKey]);

  // True when the editor showed the latest jump to a Proposal (chapter-open-focus.ts).
  const jumpShown = () => focusProposal !== undefined && proposalJumpRef.current?.focus === focusProposal
    && proposalJumpRef.current.shown;
  // The cards as the editor shows them: the focused look only for a shown jump, and the reason of a refused input.
  const cardsOf = (list: readonly BlockProposalProjection[]) => list.map((proposal) => {
    const focused = proposal.focused === true && jumpShown();
    const inputRefused = refusedCards.get(candidateKey(proposal));
    return (proposal.focused ?? false) === focused && inputRefused === undefined ? proposal
      : { ...proposal, focused, ...(inputRefused === undefined ? {} : { inputRefused }) };
  });
  const candidateInputAtRender = candidateInputRef.current;
  // Author input in a candidate after this render is newer than these cards. The render for that input shows them again.
  const showCards = (showsChange?: boolean) => {
    if (editor !== null && candidateInputRef.current === candidateInputAtRender) {
      projectBlockProposals(editor, cardsOf(proposals), showsChange);
    }
  };
  useEffect(() => {
    // A projection during IME composition replaces the composed text. The capture at its end renders again.
    if (editor === null || editor.view.composing || composingRef.current) return;
    if (editable && focusProposal !== undefined && focusProposal !== placedFocusRef.current
      && proposalJumpRef.current?.focus !== focusProposal && proposals.some((proposal) =>
        proposal.proposalId === focusProposal.proposalId && proposal.operationId === focusProposal.operationId
        && proposal.revisionId === focusProposal.revisionId && proposal.blockId === focusProposal.blockId)) {
      proposalJumpRef.current = { focus: focusProposal, shown: showsJump(focusProposal) };
    }
    const shown = jumpShown();
    showCards(writing?.snapshot().undoing);
    showKeptCaret();
    if (!editable) { focusedProposalRef.current = undefined; return; }
    // A jump that landed keeps its mark, and the view follows its candidate until a later act of the author.
    if (!shown || focusProposal === undefined || focusProposal === placedFocusRef.current
      || jumpEnded(focusProposal)) return;
    editor.state.doc.descendants((node, position) => {
      if (node.type.name !== "blockProposal" || node.attrs.proposalId !== focusProposal.proposalId
        || node.attrs.operationId !== focusProposal.operationId || node.attrs.revisionId !== focusProposal.revisionId
        || node.attrs.blockId !== focusProposal.blockId) return;
      const identity = `${focusProposal.proposalId}:${focusProposal.operationId}:${focusProposal.revisionId}`;
      if (focusedProposalRef.current !== identity) {
        // A removal card has no candidate text, so the caret goes to the start of its target Block.
        let target: number | undefined;
        if (node.attrs.removal === true) {
          editor.state.doc.forEach((block, start) => {
            if (block.type.name !== "blockProposal" && block.attrs.id === node.attrs.blockId) target = start + 1;
          });
        }
        editor.commands.setTextSelection(target ?? position + 1);
        editor.view.focus();
        focusedProposalRef.current = identity;
      }
      if (marksLanding && landedProposalRef.current !== focusProposal) {
        showLandingMark(editor.view, position);
        landedProposalRef.current = focusProposal;
      }
      const candidate = editor.view.nodeDOM(position);
      if (candidate instanceof HTMLElement) {
        candidate.scrollIntoView({ block: "nearest" });
      }
    });
  }, [editor, proposals, focusProposal, editable, marksLanding, refusedCards, refusedCompositions]);

  useEffect(() => {
    if (editor === null || focusPlace === undefined || placedRef.current === focusPlace) return;
    // An editor that accepts no input moves the Block of the place into view one time, and it selects the place when
    // it accepts input.
    if (!editable && revealedRef.current === focusPlace) return;
    // A place that the editor does not show shows nothing (chapter-open-focus.ts).
    if (!showsJump(focusPlace)) {
      if (editable) {
        placedRef.current = focusPlace;
        onPlaceShown?.(focusPlace);
      }
      return;
    }
    if (editable) placedRef.current = focusPlace;
    else revealedRef.current = focusPlace;
    placedFocusRef.current = focusProposal;
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name === "blockProposal" || node.attrs.id !== focusPlace.blockId) return;
      // The Block of the place gets the landing mark, also when its text changed.
      if (marksLanding && landedRef.current !== focusPlace) {
        showLandingMark(editor.view, offset);
        landedRef.current = focusPlace;
      }
      if (!editable || node.textContent.slice(focusPlace.start, focusPlace.end) !== focusPlace.text) {
        // An earlier selection does not stay, so the editor selects nothing.
        const { state } = editor;
        if (editable) editor.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, offset + 1)));
        const block = editor.view.nodeDOM(offset);
        if (block instanceof HTMLElement) block.scrollIntoView({ block: "nearest" });
        return;
      }
      // The view scrolls to a selection only when the selection of the page is in the view.
      editor.view.focus();
      const { state } = editor;
      editor.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, offset + 1 + focusPlace.start,
        offset + 1 + focusPlace.end)).scrollIntoView());
    });
    if (editable) onPlaceShown?.(focusPlace);
  }, [editor, focusPlace, editable]);

  useEffect(() => {
    if (editor === null) return;
    const targetOf = (button: Element): DecisionTarget => {
      const { proposalId = "", proposalOperationId: operationId = "", proposalRevisionId: revisionId = "" }
        = button.closest<HTMLElement>("[data-proposal-id]")!.dataset;
      const all = button.matches("[data-proposal-all], [data-proposal-withdraw]");
      const cards = candidateNodes(editor.state.doc).filter(({ attrs }) => attrs.proposalId === proposalId
        && (all || attrs.operationId === operationId));
      return { proposalId, operationId, revisionId,
        texts: Object.fromEntries(cards.map((node) => [node.attrs.operationId as string, node.textContent])),
        ...(all ? { operationIds: cards[0]?.attrs.pendingOperationIds as string[] } : {}) };
    };
    // A decision is for the text that the author saw at the press, and a new text can come before the click (#2541).
    let pressed: { button: Element; target: DecisionTarget } | undefined;
    const onPress = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && (event.repeat || event.key !== " " && event.key !== "Enter")) return;
      const button = cardButton(event.target);
      if (button !== null) pressed = { button, target: targetOf(button) };
    };
    const onClick = (event: MouseEvent) => {
      const button = cardButton(event.target);
      const press = pressed?.button === button ? pressed?.target : undefined;
      pressed = undefined;
      if (button === null) return;
      const current = targetOf(button);
      const target: DecisionTarget = press === undefined ? current : { ...press, revisionId: current.revisionId,
        otherParts: press.operationIds?.join() !== current.operationIds?.join() };
      if (button.matches("[data-proposal-copy]")) onCopyProposalRef.current?.(target.proposalId);
      else if (button.matches("[data-proposal-withdraw]")) onWithdrawProposalRef.current?.(target);
      else if (button.matches("[data-proposal-accept]")) onAcceptProposalRef.current?.(target);
      else onRejectProposalRef.current?.(target);
    };
    const { dom } = editor.view;
    dom.addEventListener("pointerdown", onPress);
    dom.addEventListener("keydown", onPress);
    dom.addEventListener("click", onClick);
    return () => {
      dom.removeEventListener("pointerdown", onPress);
      dom.removeEventListener("keydown", onPress);
      dom.removeEventListener("click", onClick);
    };
  }, [editor]);

  // The default first line shows at once: the style reads the attribute, and the keys and the rows read the editor.
  const paragraphFirstLine = useContext(ParagraphFirstLine);
  useLayoutEffect(() => {
    if (editor === null) return;
    editor.view.dom.setAttribute("data-paragraph-first-line", paragraphFirstLine);
    setParagraphFirstLine(editor.view, paragraphFirstLine);
  }, [editor, paragraphFirstLine]);

  const written = useSyncExternalStore(writing?.subscribe ?? ignoreChanges, () => writing?.snapshot());
  const inputAtRender = capturedInputRef.current;
  const textGiven = written?.textsGiven ?? 0;
  const textTakenRef = useRef(textGiven);
  const undoes = written?.undoing === true || written?.undone !== undefined;
  const undidRef = useRef(false);
  useEffect(() => {
    if (editor === null || editor.view.composing || composingRef.current) return;
    const identityKey = blocks.map(blockForm).join(" ");
    const rendered = readManuscriptParagraphs(editor.state.doc);
    const renderedKey = rendered?.map(blockForm).join(" ");
    // Author input after this render is newer than these blocks. The render for that input does this check again.
    if (capturedInputRef.current === inputAtRender && (renderedKey !== identityKey || (rendered !== undefined
      && !paragraphsEqual(rendered, blocks) && (readOnlyTab || textTakenRef.current !== textGiven
        || written?.chapterSaved === true && written.projection.unsettled_intent_count === 0)))) {
      // An Undo shows its change, and so does its failure. Each other new text keeps the caret where the author writes.
      const end = (undoes || undidRef.current) && rendered !== undefined ? changedEnd(rendered, blocks) : undefined;
      hydrateManuscriptBlocks(editor, blocks, end !== undefined ? { anchor: end, head: end }
        : keptPlaces(selectedPlaces(editor.state.doc, editor.state.selection), blockIdsOf(rendered), blocks), undoes);
      showCards();
    }
    textTakenRef.current = textGiven;
    undidRef.current = undoes;
    observedBlocksRef.current = readManuscriptParagraphs(editor.state.doc)
      ?? blocks.map((block) => ({ ...block }));
    syncManuscriptSurface(editor.view.dom, observedBlocksRef.current);
  }, [textGiven, blocks.map((block) => `${blockForm(block)}:${block.text}`).join(" "),
    written?.projection.save_state, editor, refusedCompositions, undoes]);

  useEffect(() => {
    const sink = arrival ?? writing;
    if (editor === null || sink === undefined) return;
    const { dom } = editor.view;
    const onCompositionStart = (): void => {
      const { doc } = editor.state;
      // The editor reads the selection of the page after the start of the composition (#2019).
      const made = pageSelection(editor.view) ?? editor.state.selection;
      const { from, to, anchor, head } = made;
      compositionStartRef.current = { doc, from, to, anchor, head, at: undoClock.now() };
      composingRef.current = true;
      sink.setComposing(true);
      const { parent } = made.$from;
      const candidate = { proposalId: String(parent.attrs.proposalId), operationId: String(parent.attrs.operationId),
        revisionId: String(parent.attrs.revisionId) };
      candidateTakesCompositionRef.current = parent.type.name === "blockProposal" && sink.canAcceptInput(candidate);
      const waits = parent.type.name === "blockProposal" && !candidateTakesCompositionRef.current
        && writing?.chapterTextWaits() === true ? candidate : undefined;
      const refused = refusedBlocks(editor.state, { from, to });
      // A refused composition is open input until its end, which draws the start document again (ADR 0125).
      refusedCompositionRef.current = refused.length > 0 || waits !== undefined
        ? { blockIds: refused, candidate: waits, doc, anchor, head } : undefined;
      const range = firstOwnerRange(doc, from, to);
      const crossing = refusedCompositionRef.current === undefined && (range.from !== from || range.to !== to);
      crossingCompositionRef.current = crossing ? { ...range, anchor, head } : undefined;
      crossingCompositionStartRef.current = crossing ? doc : null;
      const candidateSelected = refusedCompositionRef.current === undefined && !crossing
        && parent.type.name === "blockProposal";
      candidateCompositionBlockedRef.current = candidateSelected && !candidateTakesCompositionRef.current;
      candidateCompositionStartRef.current = candidateSelected
        && !candidateCompositionBlockedRef.current ? doc : null;
      candidateCompositionDirtyRef.current = false;
    };
    // A composition above a limit (ADR 0136): its text never becomes text of the Chapter. The start document comes
    // back, and the confirmed text goes as one ordinary input, which the filter refuses with the sentence of its limit.
    const refuseComposed = (data: string): void => {
      const start = compositionStartRef.current!;
      const restored = editor.state.tr.replaceWith(0, editor.state.doc.content.size, start.doc.content);
      editor.view.dispatch(restored.setSelection(TextSelection.create(restored.doc, start.anchor, start.head))
        .setMeta("storyos.hydrate", true));
      editor.view.dispatch(editor.state.tr.insertText(data, start.from, start.to)
        .setMeta("storyos.origin", "composition_confirmation"));
    };
    /** A composition is an input of a run of typing. */
    const recordComposed = (edit: Pick<HistoryEdit, "candidate" | "before" | "after">): InputMark => {
      const mark: InputMark = {};
      endUndoOfInput();
      const start = compositionStartRef.current;
      composedAtRef.current = undefined;
      selectedRef.current = selectedPlaces(editor.state.doc, editor.state.selection);
      historyRef.current?.record({ ...edit, mark, run: true, selectedAfter: selectedRef.current,
        selectedBefore: start === undefined ? undefined : selectedPlaces(start.doc, start) }, commandRunsRef.current?.(),
      start?.at);
      return mark;
    };
    const endComposition = (event: CompositionEvent): void => {
      composingRef.current = false;
      const refused = refusedCompositionRef.current;
      refusedCompositionRef.current = undefined;
      if (refused !== undefined) {
        const restored = editor.state.tr.replaceWith(0, editor.state.doc.content.size, refused.doc.content);
        editor.view.dispatch(restored.setSelection(TextSelection.create(restored.doc, refused.anchor, refused.head))
          .setMeta("storyos.hydrate", true));
        sink.setComposing(false);
        if (refused.candidate === undefined) refuseInputRef.current(refused.blockIds);
        else showRefusal([candidateKey(refused.candidate)], CANDIDATE_WAITS_FOR_CHAPTER);
        setRefusedCompositions((count) => count + 1);
        return;
      }
      sink.setComposing(false);
      composedAtRef.current = event.data === "" ? undefined : compositionStartRef.current?.at;
      const candidateStart = candidateCompositionStartRef.current;
      candidateCompositionStartRef.current = null;
      candidateCompositionBlockedRef.current = false;
      candidateCompositionDirtyRef.current = false;
      const crossing = crossingCompositionRef.current;
      crossingCompositionRef.current = undefined;
      const crossingStart = crossingCompositionStartRef.current;
      crossingCompositionStartRef.current = null;
      if (crossing !== undefined && crossingStart !== null) {
        // The confirmed text replaces only the first owner part, as one ordinary edit, and the caret stays
        // at its end. A cancelled composition restores the start selection.
        const restored = editor.state.tr.replaceWith(0, editor.state.doc.content.size, crossingStart.content);
        editor.view.dispatch(restored.setSelection(TextSelection.create(restored.doc, crossing.anchor, crossing.head))
          .setMeta("storyos.hydrate", true));
        if (event.data === "") return;
        const confirmed = editor.state.tr.insertText(event.data, crossing.from, crossing.to);
        editor.view.dispatch(confirmed.setSelection(TextSelection.create(confirmed.doc, crossing.from + event.data.length))
          .setMeta("storyos.origin", "composition_confirmation"));
        return;
      }
      if (candidateStart !== null) {
        const captured = capturedCandidateEdit(candidateStart, editor.state.doc);
        if (!captured.valid) {
          sink.fail(new Error("Candidate composition is not a supported edit"));
          return;
        }
        if (captured.edit !== undefined) {
          const { proposal, from, to, text, resultingBody } = captured.edit;
          if (candidateEditLimit(proposal.expectedHeads.length, from, to, text, resultingBody) !== undefined) {
            refuseComposed(event.data);
            return;
          }
          captureCandidate(sink, captured.edit, "composition_confirmation", recordComposed(candidateTexts(captured.edit)));
        }
        return;
      }
      const nextBlocks = readManuscriptParagraphs(editor.state.doc);
      if (nextBlocks === undefined || paragraphsEqual(nextBlocks, observedBlocksRef.current)) {
        return;
      }
      const edit = captureManuscriptChange(observedBlocksRef.current, nextBlocks);
      if (edit !== undefined
        && chapterEditLimit(writingRef.current?.proposalHeads() ?? 0, observedBlocksRef.current, edit) !== undefined) {
        refuseComposed(event.data);
        return;
      }
      const before = observedBlocksRef.current;
      observedBlocksRef.current = nextBlocks;
      capturedInputRef.current += 1;
      if (edit === undefined) {
        sink.fail(new Error("Manuscript replacement is not a supported Block edit"));
        return;
      }
      const mark = recordComposed({ candidate: false, before, after: nextBlocks });
      sink.capture(edit, "composition_confirmation", mark);
    };
    // The editor takes the selection of the page after the first letter in it (#2019).
    const onBeforeInput = (): void => {
      const made = pageSelection(editor.view);
      if (!composingRef.current && made !== undefined) takeSelection(selectedPlaces(editor.state.doc, made));
    };
    dom.addEventListener("beforeinput", onBeforeInput, true);
    const onCompositionEnd = (event: CompositionEvent): void => {
      endComposition(event);
      if (heldPresses()?.next !== undefined) heldPresses()?.wake();
      candidateTakesCompositionRef.current = false;
    };
    dom.addEventListener("compositionstart", onCompositionStart, true);
    dom.addEventListener("compositionend", onCompositionEnd);
    return () => {
      dom.removeEventListener("beforeinput", onBeforeInput, true);
      dom.removeEventListener("compositionstart", onCompositionStart, true);
      dom.removeEventListener("compositionend", onCompositionEnd);
      // The browser drops the composition of a closed editor with no event.
      if (arrival !== undefined && composingRef.current) sink.setComposing(false);
      // A closed editor abandons its Author Undo. The next editor does a press whose command did not go out.
      sink.abandonUndo();
    };
  }, [editor, writing, arrival]);

  // Each result that a press waits for renders the editor again. This effect comes after the ones that give the editor its
  // read-only state and its text.
  const caretWaitsRef = useRef(false);
  useEffect(() => {
    if (historyWaits() && editorStopped?.() === true) heldPresses()?.end();
    if (editor === null || writing === undefined || arrival !== undefined) return;
    const { undone, textUndone } = writing.snapshot();
    if (undone?.answered === false || textUndone) caretWaitsRef.current = true;
    if (historyWaits()) return;
    // As after a step of the text, the author types on at the change.
    if (caretWaitsRef.current && focusIsFree()) editor.view.focus();
    caretWaitsRef.current = false;
    doWaiting();
  });

  if (editor === null) return null;
  refuseInputRef.current = (blockIds) => {
    showRefusal((openCandidatesKey.getState(editor.state) ?? [])
      .filter((candidate) => blockIds.includes(candidate.blockId))
      .map(candidateKey), CANDIDATE_INPUT_REFUSED);
  };
  return <>
    <ParagraphRail editor={editor} />
    <EditorContent editor={editor} className="manuscript-editor-frame" />
    {/* A live region with no status role keeps one status line on the page; each announcement has a new text. */}
    <p className="editor-announcement" aria-live="polite" aria-atomic="true">
      {`${announcements.reason}${announcements.count > 0 && announcements.count % 2 === 0 ? "\u00A0" : ""}`}
    </p>
    {referenceSource === undefined || readOnlyTab ? null
      : <SelectionCard editor={editor} source={referenceSource} tracked={trackedReferencesRef.current}
        onShown={setCardShown} />}
    <ParagraphHandle editor={editor} editable={editable && arrival === undefined} cardShown={cardShown}
      source={referenceSource} tracked={trackedReferencesRef.current} />
  </>;
}

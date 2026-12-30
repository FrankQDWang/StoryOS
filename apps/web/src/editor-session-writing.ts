import type { ChapterHistory, InputMark } from "./chapter-edit-history.ts";
import type { CandidateSelectionEdit, EditorReadyState, InputOrigin, PendingEditProjection } from "./editor-types.ts";
import { flattenChapterBody, paragraphsEqual, type CapturedManuscriptEdit, type ManuscriptParagraph }
  from "./manuscript-doc.ts";
import type { CandidateText } from "./server-texts.ts";
import { ownerOf } from "./text-marks.ts";
import type { TextHold } from "./text-owner.ts";
import type { GetEditorSessionResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/** One edit that the editor captures. */
export type CapturedEdit = CapturedManuscriptEdit | CandidateSelectionEdit;

interface EditorWritingSnapshot {
  readonly projection: PendingEditProjection;
  /** True while the projection shows a composition, or input that is not in the store yet. */
  readonly local: boolean;
  /** The Server has each text of the Chapter, so an act can go. The projection also waits for the text of another Chapter. */
  readonly chapterSaved: boolean;
  /** The next three are the ones of `TextsView`. */
  readonly waitsForOpen: boolean;
  readonly textWaits: boolean;
  readonly onlyOnPage: boolean;
  /** Candidate texts keyed `proposal:operation`. */
  readonly candidates: ReadonlyMap<string, CandidateText>;
  /** The Editor Session, on the text of the Server that the page has. */
  readonly session: GetEditorSessionResponse;
  /** Counts the saves with an end, so a view can read the Proposal facts again. */
  readonly settlements: number;
  /** Counts the writes into 本地恢复内容, so a view can read the list again. */
  readonly listWrites: number;
  /** Counts the inputs. Each one is an act of the author, which ends an earlier sentence. */
  readonly acts: number;
  /** Counts the texts that did not come from an input of the editor. The editor shows each one, also while the state is saving. */
  readonly textsGiven: number;
}

/**
 * Why the quiet entry did not run a structural command. `earlier_base`: a save found a later Revision or a removed
 * Chapter, and the editor waits for the catch-up (ADR 0107). `journal_unavailable`: the editor stopped, so its input
 * needs the author, or the store does not take it.
 */
export type QuietRefusal = "incomplete_semantic_intent" | "unsettled_input" | "journal_unavailable" | "earlier_base";

/**
 * What one editor part of the page does with its input, ⌘Z, and the commands that need a quiet editor. The unsaved text is
 * in its one owner (`text-owner.ts`), which stays when the part goes.
 */
export interface EditorSessionWritingController {
  /**
   * Accepts one captured edit. `mark` has the `move` of an undo or a redo of the page.
   */
  capture(edit: CapturedEdit, origin: InputOrigin, mark?: InputMark): void;
  /** Shows input that is not captured yet, for example an IME composition, as `saving`. */
  showSaving(blocks?: readonly ManuscriptParagraph[]): void;
  snapshot(): EditorWritingSnapshot;
  subscribe(listener: () => void): () => void;
  /**
   * Sends the input that was captured before the call, and waits for its save. True when the Server has it and the page
   * needs no act of the author. Input after the call does not make the wait longer and does not change the result. With
   * `text`, it is for the input from before the press of an act.
   */
  flush(text?: TextHold): Promise<boolean>;
  /** Waits for the present try of the saves of the input from before (ADR 0159). */
  whenIdle(): Promise<void>;
  /**
   * Runs a structural command after the editor is quiet: the Server has the input from before the call. With `holds`, no text
   * goes to the Server before the end of the command, because the command can move the base. A letter that waits for an
   * act before it comes after the command.
   */
  runAfterQuiesce<Result>(command: (projection: PendingEditProjection) => Promise<Result>, options?: { holds?: boolean })
    : Promise<{ kind: "ran"; result: Result } | { kind: "refused"; reason: QuietRefusal }>;
  /** True during an IME composition. */
  hasIncompleteInput(): boolean;
  /**
   * True while a decision must not start, because it can open the page again and the page is the one place of its input:
   * a composition, or input that the store does not take.
   */
  stopsDecision(): boolean;
  /** Tells if a candidate takes input. `revisionId` is the Revision of its Proposal that the card shows. */
  canAcceptInput(candidate: { proposalId: string; revisionId: string }): boolean;
  /** True while the author's text of the Chapter is not settled. The text itself can be the saved one again (#2561). */
  chapterTextWaits(): boolean;
  /** The heads of open Proposals that the next Author Edit of the Chapter names, for the size of an input. */
  proposalHeads(): number;
  /** An IME composition starts or ends. The text of before it goes on to the Server, and the text of it only shows. */
  setComposing(composing: boolean): void;
  /**
   * Ends input before the tab opens again on a later Revision, or before it loses the edit. The owner of
   * the texts goes on.
   */
  endInput(): void;
  /** Resolves when no IME composition is open, after the confirmation of an open composition is captured. */
  whenComposed(): Promise<void>;
  fail(error: unknown): void;
  close(): void;
}

const shownText = (blocks: readonly ManuscriptParagraph[]): Pick<PendingEditProjection, "body" | "blocks"> => ({
  body: flattenChapterBody(blocks), blocks: blocks.map((block) => ({ manuscript_block_id: block.manuscript_block_id,
    block_kind: block.block_kind === "heading" ? "heading" as const : "paragraph" as const, text: block.text,
    ...block.first_line === undefined ? {} : { first_line: block.first_line } })) });

/** The inputs that end a run of typing, so their text goes to the Server at once. */
const ENDS_RUN: readonly InputOrigin[] = ["composition_confirmation", "paste", "cut", "drop", "split_block", "join_blocks",
  "move_block", "retype_block", "set_first_line"];

export function createEditorSessionWritingController({
  workspace,
  onFailure,
  onEarlierBase,
  history,
}: {
  workspace: EditorReadyState;
  onFailure: (error: unknown) => void;
  /**
   * The Server has another text, or did not take a save (ADR 0107, ADR 0158): the caller opens the Project again. Later
   * input stays visible, and the next part shows it on the text of the Server.
   */
  onEarlierBase?: () => void;
  /** What the page knows of its saves of this Chapter, so that a save names the actions that it takes back (ADR 0150). */
  history?: ChapterHistory | undefined;
}): EditorSessionWritingController {
  const { texts } = workspace;
  let stopped = false;
  let failed = false;
  // The page opens again for a save.
  let earlierBase = false;
  // No input: the page opens again, or it loses the edit.
  let inputEnded = false;
  // The part starts to show the texts here, so a change of the texts before the end of this call is no change of the view.
  let attached = false;
  const detach = texts.adopt(workspace.session, { history, onChange: () => { if (attached && !stopped) textsChanged(); },
    onEarlierBase: () => {
      earlierBase = true;
      if (!stopped) onEarlierBase?.();
    } });
  attached = true;
  let shownTexts = texts.snapshot();
  // The text that shows with an open composition.
  let composed: { readonly blocks: readonly ManuscriptParagraph[] | undefined } | undefined;
  let captured = 0;
  let composedWaiters: (() => void)[] = [];
  let composing = false;
  const listeners = new Set<() => void>();
  /** The part of the view that comes from the texts. */
  const textState = () => {
    const { texts: own, blocks, candidates, ends, listWrites, onlyOnPage, saveState, waitsForOpen, textWaits, session = workspace.session } = shownTexts;
    const proposals: Record<string, ReadonlySet<string>> = {};
    for (const { candidate } of own) {
      if (candidate !== undefined) {
        proposals[candidate.proposal_id] = new Set([...proposals[candidate.proposal_id] ?? [], candidate.revision_id,
          ...candidates.get(ownerOf(candidate))?.revisions ?? []]);
      }
    }
    const frontier = session.author_undo_frontier_sequence;
    const projection: PendingEditProjection = { ...shownText(composed?.blocks ?? blocks),
      save_state: earlierBase ? "saving" : failed || saveState === "needs_attention" ? "needs_attention"
        : composed !== undefined ? "saving" : saveState,
      unsettled_intent_count: own.length,
      ...Object.keys(proposals).length > 0 ? { unsettled_proposals: proposals } : {},
      authoritative_revision_id: session.base_snapshot.authoritative_head_revision_id,
      ...frontier ? { author_undo_frontier_sequence: frontier } : {} };
    return { projection, local: composed !== undefined || onlyOnPage,
      chapterSaved: shownTexts.chapterSaved && composed === undefined && projection.save_state !== "needs_attention" && !earlierBase, waitsForOpen, textWaits, onlyOnPage, candidates, session, settlements: ends, listWrites };
  };
  let state: EditorWritingSnapshot = { ...textState(), acts: 0, textsGiven: 0 };
  const isOver = () => stopped || failed || shownTexts.halted || inputEnded;
  /** Shows the text of the Server now, and what the page has on it. */
  const refresh = (): void => {
    composed = undefined;
    textsChanged();
  };
  const publish = (next: Partial<typeof state>): void => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  let haltTold = false;
  // The editor has the text of an input already.
  let joining = false;
  const textsChanged = (): void => {
    const before = shownTexts;
    shownTexts = texts.snapshot();
    const given = !joining && !paragraphsEqual(before.blocks, shownTexts.blocks);
    publish({ ...textState(), ...given ? { textsGiven: state.textsGiven + 1 } : {} });
    if (shownTexts.lost && !failed) {
      // The other page has the texts, and the last letters go to the list.
      void texts.close();
      fail(new Error("Another page edits the Project"));
    } else if (shownTexts.halted && !haltTold) {
      haltTold = true;
      onFailure(new Error("Author Edit requires attention"));
    }
  };

  const fail = (error: unknown): void => {
    const first = !failed;
    failed = true;
    publish(textState());
    // A closed controller has no owner left for the failure.
    if (first && !stopped) onFailure(error);
  };

  const flush = async (text: Pick<TextHold, "flush"> = texts): Promise<boolean> => {
    // A letter of after the call waits for its own save, and it is no failure of this one.
    if (await text.flush()) return stopped || !earlierBase && state.projection.save_state !== "needs_attention";
    // Text that did not go is in the store before a decision looks at it.
    await texts.written();
    return false;
  };

  const whenIdle = async (): Promise<void> => { await texts.flush(); };

  // A write that goes on is no stop: the decision waits for the save of its text.
  const stopsDecision = () => state.projection.save_state === "needs_attention" ? shownTexts.onlyOnPage : composing;
  /**
   * The refusal for input that the Server does not have. A caller waits for the end of that input and comes back, so an
   * editor that stopped or closed gives another reason (#2591).
   */
  const incomplete = (): { kind: "refused"; reason: QuietRefusal } => ({ kind: "refused",
    reason: failed || stopped || shownTexts.halted ? "journal_unavailable" : "incomplete_semantic_intent" });
  const textWaits = () => shownTexts.texts.some(({ candidate }) => candidate === undefined);
  const takeInput = (edit: CapturedEdit, origin: InputOrigin, mark: InputMark | undefined): void => {
    captured += 1;
    composed = undefined;
    joining = true;
    const key = texts.join(edit, { mark, atOnce: ENDS_RUN.includes(origin) });
    joining = false;
    // The text of the editor is not the one of the page, and it is in the list. The next part shows the text of the Server.
    if (key === undefined && !isOver() && !earlierBase) {
      earlierBase = true;
      onEarlierBase?.();
    }
  };
  return {
    capture(edit, origin, mark) {
      state = { ...state, acts: state.acts + 1 };
      takeInput(edit, origin, mark);
    },
    showSaving(blocks) {
      state = { ...state, acts: state.acts + 1 };
      composed = { blocks };
      publish(textState());
    },
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    flush,
    whenIdle,
    async runAfterQuiesce(command, { holds = false } = {}) {
      if (composing) return incomplete();
      const capturedBefore = captured;
      await whenIdle();
      if (earlierBase) return { kind: "refused", reason: "earlier_base" };
      // Input during the wait is newer than the saved text, so the editor is not quiet.
      if (composing || captured !== capturedBefore) return incomplete();
      if (!state.chapterSaved && !texts.waitsForAct) {
        return { kind: "refused", reason: state.projection.save_state === "needs_attention" ? "journal_unavailable" : "unsettled_input" };
      }
      const goes = holds ? texts.pause() : undefined;
      try {
        return { kind: "ran", result: await command(state.projection) };
      } finally {
        goes?.();
      }
    },
    hasIncompleteInput: () => composing,
    stopsDecision,
    chapterTextWaits: textWaits,
    proposalHeads: () => state.session.base_snapshot.proposal_head_revision_ids.length,
    // While a save of the Proposal has no result, a card at a Revision that the page does not know shows none of the unsaved
    // letters. A candidate also waits for the text of the Chapter (#2561).
    canAcceptInput: ({ proposalId, revisionId }) => !(isOver() || textWaits()
      || state.projection.unsettled_proposals?.[proposalId]?.has(revisionId) === false),
    endInput() {
      inputEnded = true;
    },
    whenComposed: () => composing ? new Promise<void>((resolve) => { composedWaiters.push(resolve); })
      : Promise.resolve(),
    fail,
    setComposing(value) {
      composing = value;
      if (value) return;
      // The editor captures the confirmed text in this task. A composition with no text has no save that shows the state.
      queueMicrotask(() => {
        if (composed !== undefined && !composing && !stopped && !failed) refresh();
      });
      // A waiter runs after the end of the composition, so the editor first captures the confirmed text.
      const waiters = composedWaiters;
      composedWaiters = [];
      for (const resolve of waiters) void Promise.resolve().then(resolve);
    },
    close() {
      stopped = true;
      detach();
      listeners.clear();
    },
  };
}

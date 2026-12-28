import type { UndoEntry } from "./author-queue.ts";
import { givesNoCard, leavesChapter, sendAuthorUndo } from "./author-undo.ts";
import { candidateText, type ChapterHistory } from "./chapter-edit-history.ts";
import type { EditorSessionWritingController } from "./editor-session-writing.ts";
import type { CandidateSelectionEdit, EditorReadyState } from "./editor-types.ts";
import { type CapturedManuscriptEdit, flattenChapterBody } from "./manuscript-doc.ts";
import { ownerOf } from "./text-marks.ts";
import { sessionWithState } from "./text-save.ts";
import { getEditorSession, type GetEditorSessionResponse, type UndoLatestAuthorActionUnavailableReason }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/** The Server reports that Author Undo is unavailable and changed nothing. */
export class AuthorUndoUnavailableError extends Error {
  readonly reason: UndoLatestAuthorActionUnavailableReason;
  constructor(reason: UndoLatestAuthorActionUnavailableReason) {
    super(`Author Undo is unavailable: ${reason}`);
    this.reason = reason;
  }
}

/** The latest open action is in another Chapter, so Author Undo takes nothing back here (ADR 0152). */
export class AuthorUndoLaterChapterError extends Error {
  readonly chapterId: string;
  constructor(chapterId: string) {
    super("The latest action is in another Chapter");
    this.chapterId = chapterId;
  }
}

/** The Author Undo changed nothing at the Server. */
export class AuthorUndoUnchangedError extends Error {
  /** The base of the page can be an earlier one. */
  readonly earlierBase: boolean;
  constructor(earlierBase = false) {
    super("Author Undo changed nothing");
    this.earlierBase = earlierBase;
  }
}

/** The places of a save with no change: a Block of the Chapter with no open candidate, and each candidate that takes input. */
export interface FreePlaces {
  readonly blockId: string | undefined;
  readonly candidates: readonly (Pick<CandidateSelectionEdit, "target" | "expectedProposalHeads"> & { readonly text: string })[];
}

/** The editor part that shows the page at the turn of an Author Undo. */
export interface UndoPage {
  readonly workspace: EditorReadyState;
  readonly history: ChapterHistory;
  readonly writing: Pick<EditorSessionWritingController, "flush" | "snapshot">;
  readonly baseUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly cryptoImpl: Crypto;
  readonly isGone: () => boolean;
  readonly free: () => FreePlaces;
  /** The request goes out now. */
  readonly onSend: () => void;
  /** The Undo of a command of the tree applied: reads the tree. */
  readonly onTree: () => Promise<void>;
}

/**
 * `applied`: `session` has the text of now, `noCard` is true for a Rejection whose card cannot come back, `reversal` for
 * an Undo that made a Reversal Proposal, and `opens` names
 * the Chapter that the Undo left the Project in, or null with none. `next`: the act has no way back, or it is no longer the
 * next one, so the press is for the act before it. `moved`: the Server has a later state than the page.
 */
export type UndoEnd =
  | { readonly kind: "applied"; readonly session: GetEditorSessionResponse | undefined; readonly noCard: boolean;
    readonly ofTree: boolean; readonly reversal?: boolean; readonly opens?: string | null | undefined }
  | { readonly kind: "next" }
  | { readonly kind: "moved"; readonly later: boolean }
  | { readonly kind: "failed"; readonly error?: unknown; readonly unknown?: string };

/** The latest open action that the page knows, and its Chapter. A command of the tree and a Barrier have none. */
export function latestOpen(history: ChapterHistory, session: GetEditorSessionResponse):
  { readonly frontier: string; readonly chapterId: string | undefined } | undefined {
  const { author_undo_frontier_sequence: frontier, author_undo_frontier_chapter_id: chapterId } = session;
  const act = history.acts.latestOpen;
  // An act after the last state of the Session: no answer of a Rejection, a Withdrawal, or a command of the tree has one.
  if (act !== undefined && (frontier == null || act.action > BigInt(frontier))) {
    return { frontier: String(act.action), chapterId: act.chapterId };
  }
  return frontier == null ? undefined : { frontier, chapterId: chapterId ?? undefined };
}

/**
 * What stops an Author Undo of `frontier`: the reason that the action has no way back, which holds in each Chapter, or
 * else the other Chapter that has the action (ADR 0152). A redo of the page has its way back in its own Chapter. The
 * Server does not examine the Chapter of a Rejection or a Withdrawal, so the page never sends the action of another one.
 */
export function undoStop(history: ChapterHistory, session: GetEditorSessionResponse, { frontier, chapterId }:
  NonNullable<ReturnType<typeof latestOpen>>): { reason?: UndoLatestAuthorActionUnavailableReason; later?: string } {
  const later = chapterId === session.base_snapshot.chapter_id ? undefined : chapterId;
  const reason = later !== undefined && history.redone.has(frontier) ? undefined : history.noWayBack.get(frontier);
  return reason !== undefined ? { reason } : later !== undefined ? { later } : {};
}

/** True when the Server has an act that the page can ask it to take back, below the saves that change nothing together. */
export function hasOpenAct(history: ChapterHistory, session: GetEditorSessionResponse): boolean {
  const open = latestOpen(history, session);
  const { blocks } = session.base_snapshot.materialized_revision;
  const saves = history.saves.at(blocks, open?.frontier);
  const frontier = saves.cancels(blocks, undefined) === undefined ? open?.frontier : saves.frontier(blocks);
  return frontier != null && undoStop(history, session, { frontier, chapterId: open?.chapterId }).reason === undefined;
}

/** The Server has `frontier` as its latest open action, so each later act of the page is closed. */
export function closedAfter(history: ChapterHistory, frontier: string | null | undefined): void {
  history.acts.frontierIs(frontier);
  for (const act of history.decisions.keys()) if (BigInt(act) > BigInt(frontier ?? 0)) history.decisions.delete(act);
}

/**
 * A letter and its deletion with no pause between them are two open actions, and the page has no step for them. Before an
 * Author Undo, one save with no change takes each such pair of the Chapter and of each candidate back, the latest first, so
 * that the Undo reaches the action before them. The Server refuses a save that names a Block with an open candidate
 * (ADR 0125), so a save of the Chapter names a free Block. False when it has none. A pair from before `act` stays.
 */
async function cancelEqualSaves(page: UndoPage, entry: UndoEntry): Promise<boolean> {
  const { workspace: { texts }, history, writing } = page;
  const { blocks } = writing.snapshot().session.base_snapshot.materialized_revision;
  const free = page.free();
  const empty = { from: 0, to: 0, text: "" };
  const pairs: { action: string | undefined; edit: CapturedManuscriptEdit | CandidateSelectionEdit | undefined }[] = [{
    action: history.saves.at(blocks).cancels(blocks, entry.action),
    edit: free.blockId === undefined ? undefined : { kind: "replace_block_selection", manuscript_block_id: free.blockId,
      ...empty, resultingBlocks: blocks, resultingBody: flattenChapterBody(blocks) },
  }, ...free.candidates.map(({ text, ...candidate }) => {
    const shown = candidateText(ownerOf(candidate.target), text);
    return { action: history.savesIn(ownerOf(candidate.target)).at(shown).cancels(shown, entry.action),
      edit: { kind: "candidate_selection" as const, ...candidate, ...empty, priorText: text, resultingBody: text } };
  })];
  const order = pairs.flatMap(({ action, edit }) => action === undefined ? [] : [{ action: BigInt(action), edit }])
    .sort((left, right) => left.action > right.action ? -1 : 1);
  for (const [index, { edit }] of order.entries()) {
    if (edit === undefined || index >= PAIR_PLACES) return false;
    texts.join(edit, { mark: { move: "cancel", above: entry.action, at: entry.text!.places + index } });
    if (!await writing.flush(entry.text)) return true;
  }
  return true;
}
/** The places that a press keeps for the saves of such pairs, or for the step of a candidate. */
export const PAIR_PLACES = 16;

/** Takes the act of `entry` back at the Server. The page then shows the result (`use-author-undo.ts`). */
export async function runUndo(entry: UndoEntry, page: UndoPage): Promise<UndoEnd> {
  const { workspace, history, writing, baseUrl, fetchImpl, cryptoImpl, isGone } = page;
  const { project_scope: { project_id: projectId }, editor_session_id: editorSessionId } = workspace.partition;
  const failed = (error?: unknown): UndoEnd => ({ kind: "failed", error });
  const { action: act, change } = entry;
  const saved = await writing.flush(entry.text);
  if (isGone()) return failed();
  // An editor that needs attention shows its own reason.
  if (writing.snapshot().projection.save_state === "needs_attention") return failed();
  if (!saved) return failed(new AuthorUndoUnchangedError());
  // An undo or a redo of the page stays the latest action, and Author Undo does not take it back.
  const stops = (at: bigint | undefined, reason: UndoLatestAuthorActionUnavailableReason): UndoEnd => {
    if (act !== undefined && at !== undefined) {
      history.acts.noWayPast(at);
      if (change === undefined) return { kind: "next" };
    }
    return failed(new AuthorUndoUnavailableError(reason));
  };
  if (!await cancelEqualSaves(page, entry)) return stops(act, "barrier");
  if (isGone()) return failed();
  const { session } = writing.snapshot();
  const open = latestOpen(history, session);
  if (open === undefined) return failed();
  const { frontier } = open;
  // The Server takes another action back first, for example of another tab, and the letters have no card.
  if (history.acts.isLetter(act) && frontier !== String(act)) {
    history.acts.dropLetters();
    return { kind: "next" };
  }
  const { reason, later } = undoStop(history, session, open);
  if (reason !== undefined) return stops(BigInt(frontier), reason);
  if (later !== undefined) return failed(new AuthorUndoLaterChapterError(later));
  if (change !== undefined && frontier !== String(act)) return failed(new AuthorUndoUnchangedError(true));
  // The page saved a step after the act, so the press is for that step.
  const step = history.edits.steps("undo").filter(({ place }) => place < entry.place).at(-1);
  if (act !== undefined && history.edits.actBefore(step) !== act) return { kind: "next" };
  // With no network, an Undo that waits for its answer takes the input of the author away.
  if (entry.closes && navigator.onLine === false) return failed(new AuthorUndoUnchangedError());
  const { base_snapshot: base } = session;
  const readSession = (limited: typeof fetch) => getEditorSession({ baseUrl, projectId, editorSessionId, fetchImpl: limited });
  let treeRead: Promise<void> | undefined;
  try {
    const end = await sendAuthorUndo({ projectId, frontier, baseUrl, fetchImpl, cryptoImpl, isGone, onSend: page.onSend,
      base: { editorSessionId, revisionId: base.authoritative_head_revision_id },
      readFrontier: async (limited) => (await readSession(limited)).author_undo_frontier_sequence,
      finish: async (answer, limited) => {
        const { effect, editor_session_state: now } = answer;
        // The Server gives the undo of a tree command a commit and no Revision (`undo_latest_author_action.rs`).
        if (effect.kind === "compensated" && effect.authoritative_commit_id !== undefined
          && effect.authoritative_revision === undefined) treeRead ??= page.onTree();
        // The reopen at another Chapter installs its own base. The stored answer of a repeat has no state.
        const stays = effect.kind === "reversal_required" || effect.kind === "compensated" && !leavesChapter(answer, base.chapter_id);
        return { answer, next: now != null ? sessionWithState(session, now) : stays ? await readSession(limited) : undefined };
      } });
    if ("failure" in end) {
      if (end.failure === "moved") {
        closedAfter(history, end.frontier);
        // A later action can be of another tab, so no press goes on with it.
        return { kind: "moved", later: BigInt(end.frontier ?? 0) > BigInt(frontier) };
      }
      return { kind: "failed", error: new AuthorUndoUnchangedError(), ...end.failure === "no_answer" ? { unknown: frontier } : {} };
    }
    const { answer, next } = end.result;
    const { effect } = answer;
    if (next !== undefined) history.acts.frontierIs(next.author_undo_frontier_sequence);
    switch (effect.kind) {
      case "reversal_required":
        return { kind: "applied", session: next, noCard: false, ofTree: false, reversal: true };
      case "compensated": {
        history.acts.frontierIs(effect.author_undo_frontier_sequence);
        history.decisions.delete(effect.source_sequence);
        // A command of the tree waits for this read, because it goes with the tree revision that it gives.
        await treeRead?.catch(() => {});
        const leaves = "project" in answer && leavesChapter(answer, base.chapter_id);
        return { kind: "applied", session: leaves ? undefined : next, noCard: givesNoCard(answer), ofTree: treeRead !== undefined,
          ...leaves ? { opens: answer.project.open.kind === "empty" ? null : answer.project.open.current_chapter_id } : {} };
      }
      case "conflicted":
        if (next !== undefined) workspace.texts.installs(next);
        return failed(new AuthorUndoUnchangedError(true));
      case "unavailable":
        history.noWayBack.set(frontier, effect.reason);
        return stops(BigInt(frontier), effect.reason);
      default:
        return failed(new Error("Author Undo did not compensate"));
    }
  } catch (error) {
    return failed(error);
  }
}

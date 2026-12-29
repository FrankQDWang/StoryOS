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

/** The latest act of this page is in another Chapter, so ⌘Z takes nothing back here (ADR 0152). */
export class AuthorUndoLaterChapterError extends Error {
  readonly title: string;
  constructor(title: string) {
    super("The latest action is in another Chapter");
    this.title = title;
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
  readonly candidates: readonly (Pick<CandidateSelectionEdit, "target"> & { readonly text: string })[];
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
 * an Undo that made a Reversal Proposal, and `opens` names the Chapter that the Undo left the Project in, or null with none:
 * the read `tree` then goes on beside the open.
 * `moved`: the Server has a later state than the page.
 */
export type UndoEnd =
  | { readonly kind: "applied"; readonly session: GetEditorSessionResponse | undefined; readonly noCard: boolean;
    readonly reversal?: boolean; readonly opens?: string | null | undefined; readonly tree?: Promise<void> | undefined }
  | { readonly kind: "moved"; readonly later: boolean }
  | { readonly kind: "failed"; readonly error?: unknown; readonly unknown?: string };

/** The latest open action that the page knows. */
function latestOpen({ acts: { latestOpen: act } }: ChapterHistory, { author_undo_frontier_sequence: frontier }: GetEditorSessionResponse): string | undefined {
  // An act after the last state of the Session: no answer of a Rejection, a Withdrawal, or a command of the tree has one.
  return act !== undefined && (frontier == null || act.action > BigInt(frontier)) ? String(act.action) : frontier ?? undefined;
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
 * (ADR 0125), so a save of the Chapter names a free Block. A pair from before the act of `entry` stays. False when a pair
 * that must go back is still there: it has no free Block or no place, or its save failed.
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
    const at = entry.text?.places[index];
    if (edit === undefined || at === undefined) return false;
    texts.join(edit, { mark: { move: "cancel", above: entry.action, at } });
    if (!await writing.flush(entry.text)) return false;
  }
  return true;
}

/**
 * Takes the act of `entry` back at the Server. The Server takes only its latest open action back, so no request goes when
 * that is another one, for example of another tab. The page then shows the result (`use-author-undo.ts`).
 */
export async function runUndo(entry: UndoEntry, page: UndoPage): Promise<UndoEnd> {
  const { workspace, history, writing, baseUrl, fetchImpl, cryptoImpl, isGone } = page;
  const { project_scope: { project_id: projectId }, editor_session_id: editorSessionId } = workspace.partition;
  const failed = (error?: unknown): UndoEnd => ({ kind: "failed", error });
  const unchanged = (earlierBase?: boolean) => failed(new AuthorUndoUnchangedError(earlierBase));
  const saved = await writing.flush(entry.text) && await cancelEqualSaves(page, entry);
  if (isGone()) return failed();
  // An editor that needs attention shows its own reason.
  if (writing.snapshot().projection.save_state === "needs_attention") return failed();
  if (!saved) return unchanged();
  const { session } = writing.snapshot();
  const frontier = String(entry.action);
  const latest = latestOpen(history, session);
  if (latest !== frontier) {
    // The Server takes nothing back past a later act, for example of another tab. So the next press is for an earlier text step of the page.
    history.acts.movedTo(latest, BigInt(frontier));
    return unchanged(true);
  }
  // With no network, an Undo that waits for its answer takes the input of the author away.
  if (entry.closes && navigator.onLine === false) return unchanged();
  const { base_snapshot: base } = session;
  const readSession = (limited: typeof fetch) => getEditorSession({ baseUrl, projectId, editorSessionId, fetchImpl: limited });
  // Another tab can set another Chapter current, so only an Undo that `closes` opens one.
  const leaves = (answer: Parameters<typeof leavesChapter>[0]) => entry.closes && leavesChapter(answer, base.chapter_id);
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
        const stays = effect.kind === "reversal_required" || effect.kind === "compensated" && !leaves(answer);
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
        history.acts.noWayPast(BigInt(frontier));
        return { kind: "applied", session: next, noCard: false, reversal: true };
      case "compensated": {
        history.acts.frontierIs(effect.author_undo_frontier_sequence);
        // The answer names the Proposal only for the Undo of an Acceptance. The cards of a decision are of one Proposal.
        const decided = history.decisions.get(effect.source_sequence)?.cards[0];
        if (decided !== undefined && answer.proposal_revision_id != null && [undefined, null, decided.proposalId].includes(answer.proposal_id)) {
          workspace.texts.follows(decided.revisionId, answer.proposal_revision_id);
        }
        // The Undo of an Acceptance can give the change to a new Proposal, and an Undo can give no card. Then the change stays decided.
        const givesBack = effect.authoritative_commit_id == null ? !givesNoCard(answer)
          : history.decisions.get(effect.source_sequence)?.cards.some((card) => card.proposalId === answer.proposal_id);
        if (givesBack === true) history.decisions.delete(effect.source_sequence);
        // A command of the tree waits for this read, because it goes with the tree revision that it gives.
        const tree = treeRead?.catch(() => {});
        const opens = "project" in answer && leaves(answer);
        if (!opens) await tree;
        return { kind: "applied", session: opens ? undefined : next, noCard: givesNoCard(answer),
          ...opens ? { tree, opens: answer.project.open.kind === "empty" ? null : answer.project.open.current_chapter_id } : {} };
      }
      case "conflicted":
        if (next !== undefined) workspace.texts.installs(next);
        // With `wrong_target_head`, the act is still the latest open one, and only the base of the page was an earlier one.
        if (effect.reason === "frontier_mismatch") history.acts.movedTo(effect.current_author_undo_frontier_sequence, BigInt(frontier));
        return unchanged(true);
      case "unavailable":
        // The Server takes nothing back past its latest action, so the next press is for an earlier text step of the page.
        history.acts.noWayPast(BigInt(frontier));
        return failed(new AuthorUndoUnavailableError(effect.reason));
      default:
        return failed(new Error("Author Undo did not compensate"));
    }
  } catch (error) {
    return failed(error);
  }
}

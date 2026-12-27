import { candidateText, type ChapterHistory, type InputMark } from "./chapter-edit-history.ts";
import type { GetEditorSessionResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UnsavedText } from "./text-record.ts";

// What ⌘Z knows of an unsaved text (ADR 0150). It is only in the memory of the page, so a text of before a load has none.

export interface TextMarks {
  readonly marks: readonly InputMark[];
  /** The history of the Chapter of the text. */
  readonly history: ChapterHistory | undefined;
}

/** The identity of a candidate in the histories and in the display. */
export const ownerOf = ({ proposal_id: proposal, operation_id: operation }: { proposal_id: string; operation_id: string }) =>
  `${proposal}:${operation}`;
const blocksOf = (text: UnsavedText, side: "before" | "after") => text.candidate === undefined ? text[side]
  : candidateText(ownerOf(text.candidate), text[side]);

/** The request of the text goes now. Gives the earliest Author Action that its steps of ⌘Z take back. */
export function marksGo(text: UnsavedText, { marks, history }: TextMarks, session: GetEditorSessionResponse): string | undefined {
  if (history === undefined) return undefined;
  for (const mark of marks) mark.after ??= history.acts.known;
  const saves = text.candidate !== undefined ? history.savesIn(ownerOf(text.candidate)).at(blocksOf(text, "before"))
    : history.saves.at(session.base_snapshot.materialized_revision.blocks, session.author_undo_frontier_sequence);
  const cancel = marks.find((mark) => mark.move === "cancel");
  return cancel !== undefined ? saves.cancels(blocksOf(text, "after"), cancel.above)
    : marks.some((mark) => mark.move === "undo") ? saves.after(blocksOf(text, "after")) : undefined;
}

/**
 * The text has its end. With no `action`, the Server changed nothing for it, and its place is after each action that the
 * page knows.. A text of the Chapter also needs `chapterMarksEnd`.
 */
export function marksEnd(text: UnsavedText, { marks, history }: TextMarks, action?: string): void {
  if (history === undefined) return;
  if (action !== undefined) history.acts.see(BigInt(action));
  for (const mark of marks) mark.action = action === undefined ? history.acts.known : BigInt(action);
  if (action === undefined) return;
  const takenBack = text.sent?.compensated_source_sequence;
  const moves = marks.filter((mark) => mark.move !== undefined);
  if (takenBack != null || moves.length > 0) history.noWayBack.set(action, "barrier");
  if (moves.at(-1)?.move === "redo") history.redone.add(action);
  if (text.candidate !== undefined) {
    history.savesIn(ownerOf(text.candidate)).settled(action, blocksOf(text, "after"), takenBack ?? undefined);
  }
}

/** The page has the Editor Session after the save `action` of a text of the Chapter. */
export function chapterMarksEnd({ sent }: UnsavedText, { history }: TextMarks, action: string, session: GetEditorSessionResponse): void {
  // An ordinary edit is the latest open action. A Compensation is not in the frontier (ADR 0150).
  const frontier = session.author_undo_frontier_sequence;
  const compensates = frontier == null || BigInt(frontier) < BigInt(action);
  history?.saves.settled(action, session.base_snapshot.materialized_revision.blocks,
    compensates ? sent?.compensated_source_sequence ?? undefined : undefined);
}

import type { UndoLatestAuthorActionUnavailableReason }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";

export const AUTHOR_UNDO_UNCHANGED_MESSAGE = "这次没有撤销，请稍后再试。";

/** The sentence of a press that ended with no undo. A delete or a switch before it that failed says the cause itself. */
export const endedPressSentence = (shown: string | undefined): string =>
  shown !== undefined && /^无法(删除|切换章节|打开这一章)/u.test(shown) ? shown : AUTHOR_UNDO_UNCHANGED_MESSAGE;

/** The status text for an Author Undo that the Server reports unavailable. */
export const AUTHOR_UNDO_UNAVAILABLE_MESSAGES: Record<UndoLatestAuthorActionUnavailableReason, string> = {
  barrier: "无法继续撤销：更早的操作不能撤销。",
  no_frontier: "没有可以撤销的操作。",
  source_unavailable: "无法撤销：这个操作的记录已不可用。",
  // Another tab made a Chapter, and the page did not see it yet (ADR 0155).
  editor_session_required: AUTHOR_UNDO_UNCHANGED_MESSAGE,
};

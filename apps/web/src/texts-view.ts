import type { AuthorEditProposalTarget, GetEditorSessionResponse, ProjectScope }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { PageTimers } from "./page-timers.ts";
import type { ChapterHistory } from "./chapter-edit-history.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";
import type { CandidateText } from "./server-texts.ts";
import type { UnsavedText } from "./text-record.ts";

/** What the owner reads of the Server with its `fetchImpl`, apart from the Editor Session. A read with no answer throws the error of the client. */
export interface TextReads {
  /** The Blocks of the Chapter that have an open candidate. */
  openBlocks(chapterId: string, fetchImpl: typeof fetch): Promise<ReadonlySet<string>>;
  /** The candidate now, or `undefined` when its Proposal is not open. `heads` are all the open Proposals of the Chapter. */
  candidate(target: AuthorEditProposalTarget, fetchImpl: typeof fetch): Promise<{ revision: string; heads: readonly string[]; text: string } | undefined>;
  /** The Chapters of the tree. */
  chapters(fetchImpl: typeof fetch): Promise<ReadonlySet<string>>;
  /** The text of a Chapter. */
  blocks(chapterId: string, fetchImpl: typeof fetch): Promise<readonly ManuscriptParagraph[]>;
}

export interface UnsavedTextsOptions extends PageTimers {
  baseUrl: string;
  scope: ProjectScope;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** Opens the store. The text of a page of before #2689 is in 本地恢复内容 then (`moveEarlierTexts`). */
  openDatabase: () => Promise<IDBDatabase>;
  /** Tells after `openDatabase` that the store has a text of such a page that this one cannot read. */
  hasUnread?: () => boolean;
  reads: TextReads;
}

/** The editor part that shows the texts. */
export interface TextsPart {
  history?: ChapterHistory | undefined;
  /** The view changed. A part gets no change after the next one adopted. */
  onChange?: () => void;
  /** The Server has another text, or did not take one: the page opens the Project again, and the next part adopts. */
  onEarlierBase: () => void;
}

export interface TextsView {
  /** The text of the Chapter, and of each candidate that the page changed, by `proposal:operation`. */
  readonly blocks: readonly ManuscriptParagraph[];
  readonly candidates: ReadonlyMap<string, CandidateText>;
  /** The Server has each text of the open Chapter. A text of another Chapter stops no act. */
  readonly chapterSaved: boolean;
  /** The page does not say 已保存 while the store has a text with no end, also one of another Chapter. */
  readonly saveState: "saving" | "saved" | "needs_attention";
  /** The texts of the open Chapter and of its candidates that have no end. */
  readonly texts: readonly UnsavedText[];
  readonly session: GetEditorSessionResponse | undefined;
  /** The Server did not take a text, and the page does not know why. No text of the Chapter goes before the next part. */
  readonly halted: boolean;
  /** The page is the one place of a letter. */
  readonly onlyOnPage: boolean;
  /** Another page has the edit, so this one takes no more input. The caller closes the owner. */
  readonly lost: boolean;
  /** Counts the texts that the Server has now, and the changes of 本地恢复内容. */
  readonly ends: number;
  readonly listWrites: number;
}

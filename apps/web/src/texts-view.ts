import type { AuthorEditProposalTarget, GetEditorSessionResponse, ProjectScope }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ChallengeAdmissionTimers } from "./challenge-admission-wait.ts";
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
}

export interface UnsavedTextsOptions extends ChallengeAdmissionTimers {
  baseUrl: string;
  scope: ProjectScope;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** Opens the store. The text of a page of before #2689 is in 本地恢复内容 then (`moveEarlierTexts`). */
  openDatabase: () => Promise<IDBDatabase>;
  reads: TextReads;
}

/** The editor part that shows the texts. */
export interface TextsPart {
  history?: ChapterHistory | undefined;
  /** The Server has another text, or did not take one: the page opens the Project again, and the next part adopts. */
  onEarlierBase: () => void;
}

export interface TextsView {
  /** The text of the Chapter, and of each candidate that the page changed, by `proposal:operation`. */
  readonly blocks: readonly ManuscriptParagraph[];
  readonly candidates: ReadonlyMap<string, CandidateText>;
  readonly saveState: "saving" | "saved" | "needs_attention";
  /** The texts of the open Chapter and of its candidates that have no end. */
  readonly texts: readonly UnsavedText[];
  readonly session: GetEditorSessionResponse | undefined;
  /** The page is the one place of a letter. */
  readonly onlyOnPage: boolean;
  /** Another page has the edit, so this one takes no more input. The caller closes the owner. */
  readonly lost: boolean;
  /** Counts the texts that the Server has now, and the changes of 本地恢复内容. */
  readonly ends: number;
  readonly listWrites: number;
}

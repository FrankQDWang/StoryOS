import { getEditorSession } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetEditorSessionResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { paragraphsEqual, type ManuscriptParagraph } from "./manuscript-doc.ts";
import { chapterMarksEnd, ownerOf, type TextMarks } from "./text-marks.ts";
import type { UnsavedCandidateText, UnsavedChapterText, UnsavedText } from "./text-record.ts";
import { unanswered } from "./command-tries.ts";
import type { SaveEnd } from "./text-save.ts";

/** A candidate of the Server: its text, and each Revision of its Proposal that this text continues. */
export interface CandidateText { readonly revisions: readonly string[]; readonly text: string }

const positionOf = ({ base_snapshot: base }: GetEditorSessionResponse) => BigInt(base.project_activity_position);

/** The text that the Server has, as this page knows it: the Editor Session with its base, and the candidates that the author changed. */
export function createServerTexts() {
  let session: GetEditorSessionResponse | undefined;
  // The last save of each Chapter that no read of its Session has yet.
  const saves = new Map<string, { readonly text: UnsavedChapterText; readonly marks: TextMarks; readonly action: string; readonly position: bigint }>();
  const saveAfter = (read: GetEditorSessionResponse | undefined) => {
    const save = read && saves.get(read.base_snapshot.chapter_id);
    return save !== undefined && save.position > positionOf(read!) ? save : undefined;
  };
  const candidates = new Map<string, CandidateText>();
  const successors = new Map<string, string>();
  /** `head` and the Revisions that the saves of the page made from it. */
  const revisionsFrom = (head: string): string[] => {
    const revisions = [head];
    for (let next = successors.get(head); next !== undefined; next = successors.get(next)) revisions.push(next);
    return revisions;
  };

  /** The next Revision of the Proposal of `from` is `to`: a save or an Author Undo made it. Its other candidates keep their texts. */
  const follows = (from: string, to: string): void => {
    successors.set(from, to);
    for (const [owner, item] of candidates) {
      if (item.revisions.includes(from)) candidates.set(owner, { ...item, revisions: [...item.revisions, to] });
    }
  };

  /**
   * Takes a read of a Session. An earlier read of the Chapter that the page has changes nothing. When the page changes to
   * another Chapter, an earlier read gives its Session, and the text stays the one of the save.
   */
  const install = (read: GetEditorSessionResponse): void => {
    const { chapter_id: chapter, materialized_revision: revision } = read.base_snapshot;
    const save = saves.get(chapter);
    if (chapter === session?.base_snapshot.chapter_id
      && (positionOf(read) < positionOf(session) || saveAfter(read) !== undefined)) return;
    session = read;
    if (save === undefined || saveAfter(read) !== undefined) return;
    saves.delete(chapter);
    if (paragraphsEqual(revision.blocks, save.text.after)) chapterMarksEnd(save.text, save.marks, save.action, read);
  };
  return {
    install,
    get session() { return session; },
    /** The Server has a save that the Session does not have. The page reads the Session again (`readAgain`) before the next one. */
    get isBehind() { return saveAfter(session) !== undefined; },
    /** The text of the open Chapter. */
    get blocks(): readonly ManuscriptParagraph[] {
      return saveAfter(session)?.text.after ?? session?.base_snapshot.materialized_revision.blocks ?? [];
    },
    /** The Project has no Chapter. */
    clear(): void { session = undefined; },
    /** The Server saved `text` of a Chapter. */
    applied(text: UnsavedChapterText, marks: TextMarks, { action, position, session: read }: Extract<SaveEnd, { kind: "applied" }>): void {
      if (position >= (saves.get(text.chapter_id)?.position ?? 0n)) saves.set(text.chapter_id, { text, marks, action, position });
      if (read !== undefined && text.chapter_id === session?.base_snapshot.chapter_id) install(read);
    },
    /** Reads the Session after a save. `other` tells that the Server has another text than the one of the save. */
    async readAgain(baseUrl: string, projectId: string, fetchImpl: typeof fetch): Promise<"next" | "no_answer" | "other"> {
      const save = saveAfter(session);
      if (save === undefined || session === undefined) return "next";
      try {
        const read = await getEditorSession({ baseUrl, projectId, editorSessionId: session.editor_session.editor_session_id, fetchImpl });
        if (saveAfter(session) !== save) return "next";
        if (read.base_snapshot.chapter_id !== save.text.chapter_id
          || !paragraphsEqual(read.base_snapshot.materialized_revision.blocks, save.text.after)) return "other";
        install(read);
        return "next";
      } catch (error) {
        return unanswered(error) ? "no_answer" : "other";
      }
    },

    candidate: (owner: string): CandidateText | undefined => candidates.get(owner),
    /** The Server has `text` in the Revision `revision`, and no save of the page made it. */
    readCandidate(owner: string, revision: string, text: string): void { candidates.set(owner, { revisions: revisionsFrom(revision), text }); },
    /** The save of `text` made the Revision `to`, which all the candidates of its Proposal have. */
    revised({ candidate, after, chapter_id: chapter }: UnsavedCandidateText, to: string, read?: GetEditorSessionResponse): void {
      if (read !== undefined && chapter === session?.base_snapshot.chapter_id) install(read);
      const from = candidate.revision_id;
      follows(from, to);
      candidates.set(ownerOf(candidate), { revisions: candidates.get(ownerOf(candidate))?.revisions ?? [from, to], text: after });
    },
    follows,
    /** The latest Revision that the saves of the page made from `head`. An editor can have an earlier one for a moment. */
    latest: (head: string): string => revisionsFrom(head).at(-1)!,
    /** The candidates with the unsaved `texts` on them. */
    candidatesWith(texts: readonly UnsavedText[]): ReadonlyMap<string, CandidateText> {
      const shown = new Map(candidates);
      for (const text of texts) {
        if (text.candidate === undefined) continue;
        const { revisions } = shown.get(ownerOf(text.candidate)) ?? { revisions: [text.candidate.revision_id] };
        shown.set(ownerOf(text.candidate), { revisions, text: text.after });
      }
      return shown;
    },
  };
}

import { getEditorSession } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetEditorSessionResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { paragraphsEqual, type ManuscriptParagraph } from "./manuscript-doc.ts";
import { chapterMarksEnd, ownerOf, type TextMarks } from "./text-marks.ts";
import type { UnsavedCandidateText, UnsavedChapterText, UnsavedText } from "./text-record.ts";
import { unanswered, type SaveEnd } from "./text-save.ts";

/** A candidate of the Server: its text, and each Revision of its Proposal that this text continues. */
export interface CandidateText { readonly revisions: readonly string[]; readonly text: string }

const positionOf = ({ base_snapshot: base }: GetEditorSessionResponse) => BigInt(base.project_activity_position);

/** The text that the Server has, as this page knows it: the Editor Session with its base, and the candidates that the author changed. */
export function createServerTexts() {
  let session: GetEditorSessionResponse | undefined;
  // A save that the Server has, and the page does not have its Session yet.
  let behind: { readonly text: UnsavedChapterText; readonly marks: TextMarks; readonly action: string } | undefined;
  // The place of the last save of each Chapter among the activities of the Project, so that an older read does not count.
  const savedAt = new Map<string, bigint>();
  const saw = (chapterId: string, position: bigint) => {
    if (position > (savedAt.get(chapterId) ?? -1n)) savedAt.set(chapterId, position);
  };
  const candidates = new Map<string, CandidateText>();
  const successors = new Map<string, string>();

  /** Takes a read of the Session, but not one of the same Session from before a save that the page knows. */
  const install = (read: GetEditorSessionResponse): void => {
    const { chapter_id: chapter, materialized_revision: revision } = read.base_snapshot;
    if (positionOf(read) < (savedAt.get(chapter) ?? 0n) && chapter === session?.base_snapshot.chapter_id
      && read.editor_session.editor_session_id === session.editor_session.editor_session_id) return;
    const save = behind;
    [session, behind] = [read, undefined];
    saw(chapter, positionOf(read));
    if (save !== undefined && paragraphsEqual(revision.blocks, save.text.after)) chapterMarksEnd(save.text, save.marks, save.action, read);
  };
  return {
    install,
    get session() { return session; },
    /** The page reads the Session again (`readAgain`) before the next save. */
    get isBehind() { return behind !== undefined; },
    /** The Session is a new one of an open that ran during a save, so it has the text from before that save. */
    get isOld() {
      return session !== undefined && behind === undefined && positionOf(session) < (savedAt.get(session.base_snapshot.chapter_id) ?? 0n);
    },
    /** The text of the open Chapter. */
    get blocks(): readonly ManuscriptParagraph[] {
      return behind?.text.after ?? session?.base_snapshot.materialized_revision.blocks ?? [];
    },
    /** The Project has no Chapter. */
    clear(): void { [session, behind] = [undefined, undefined]; },
    /** The Server saved `text` of a Chapter. */
    applied(text: UnsavedChapterText, marks: TextMarks, end: Extract<SaveEnd, { kind: "applied" }>): void {
      saw(text.chapter_id, end.position);
      if (text.chapter_id !== session?.base_snapshot.chapter_id) return;
      behind = { text, marks, action: end.action };
      if (end.session !== undefined) install(end.session);
    },
    /** Reads the Session after a save. `other` tells that the Server has another text than the one of the save. */
    async readAgain(baseUrl: string, projectId: string, fetchImpl: typeof fetch): Promise<"next" | "no_answer" | "other"> {
      const save = behind;
      if (save === undefined || session === undefined) return "next";
      try {
        const read = await getEditorSession({ baseUrl, projectId, editorSessionId: session.editor_session.editor_session_id,
          fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}) });
        if (behind !== save) return "next";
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
    readCandidate(owner: string, revision: string, text: string): void { candidates.set(owner, { revisions: [revision], text }); },
    /** The save of `text` made the Revision `to`, which all the candidates of its Proposal have. */
    revised({ candidate, after }: UnsavedCandidateText, to: string): void {
      const from = candidate.revision_id;
      successors.set(from, to);
      for (const [owner, item] of candidates) {
        if (item.revisions.includes(from)) candidates.set(owner, { ...item, revisions: [...item.revisions, to] });
      }
      candidates.set(ownerOf(candidate), { revisions: candidates.get(ownerOf(candidate))?.revisions ?? [from, to], text: after });
    },
    /** The latest Revision that the saves of the page made from `head`. An editor can have an earlier one for a moment. */
    latest(head: string): string {
      let revision = head;
      for (let next = successors.get(head); next !== undefined; next = successors.get(revision)) revision = next;
      return revision;
    },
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

import type { JournalPartition } from "./editor-types.ts";
import { blocksOnCurrent, keepCandidateText } from "./earlier-base-catch-up.ts";
import { unsavedText, type RecoveryRow } from "./local-recovery-record.ts";
import { flattenChapterBody, paragraphsEqual, type ManuscriptParagraph } from "./manuscript-doc.ts";
import { unitsOf } from "./text-save.ts";
import type { TextChange, UnsavedCandidateText, UnsavedChapterText, UnsavedText } from "./text-record.ts";

// Where an unsaved text goes when the Server has another text than the one before it, or did not take it. Each function
// gives one change of the rows, so a crash has all of it or nothing. No text whose save is open (`isOpen`) goes into one:
// the Server can have it, so the caller closes its key first.

/** The Project and the partition that a row of 本地恢复内容 names. */
type ListPlace = Pick<JournalPartition, "project_scope" | "journal_partition_id">;

/** The fields of `place` only, because the caller can give a whole partition. */
const row = ({ project_scope, journal_partition_id }: ListPlace) => ({ format_version: 1 as const, project_scope, journal_partition_id });

const targetOf = ({ chapter_id: chapterId, candidate }: UnsavedText) =>
  `${chapterId}:${candidate?.proposal_id}:${candidate?.operation_id}`;

/**
 * Moves `texts` into 本地恢复内容: one row for each target, with its last text. A target whose text did not change gets no
 * row: the Server never took the first text, so it has the text before it. `chapterRemoved` gives the reason 所在章节已被删除.
 */
export function toList(texts: readonly UnsavedText[], place: ListPlace, { chapterRemoved = false } = {}): TextChange {
  const list = [...new Set(texts.map(targetOf))].flatMap((target): RecoveryRow[] => {
    const own = texts.filter((text) => targetOf(text) === target);
    const [first, last] = [own[0]!, own.at(-1)!];
    const text = (side: UnsavedText["after"]) => typeof side === "string" ? side : flattenChapterBody(side);
    if (typeof first.before === "string" ? first.before === last.after
      : paragraphsEqual(first.before, last.after as readonly ManuscriptParagraph[])) return [];
    const candidate = last.candidate && { proposal_id: last.candidate.proposal_id, operation_id: last.candidate.operation_id };
    return [chapterRemoved ? { disposition: "retained_from_removed_chapter", ...row(place),
      chapter_id: last.chapter_id, closed_through_sequence: last.sequence,
      ...candidate === undefined ? {} : { proposal_target: candidate }, text: text(last.after) }
      : { ...unsavedText(place, text(last.after), candidate), journal_submission_group_id: first.key }];
  });
  return { remove: texts, list };
}

/**
 * Puts the unsaved texts of the open Chapter on its text `current` of the Server. All of them become one text with a new
 * key, block by block (ADR 0107), and a text with no request goes into 本地恢复内容 whole. Nothing changes when the first
 * text did not go and it starts at `current`. `ended` tells how the Server did not take the first text: "refused", or a
 * conflict with the Blocks that its request names and that have an open candidate. The text of these Blocks goes into the
 * list, and the text of each other one goes again (ADR 0135).
 */
export function onChapter(texts: readonly UnsavedChapterText[], current: readonly ManuscriptParagraph[],
  { place, heads, mintId, ended }: { place: ListPlace; heads: number; mintId: () => string;
    ended?: "refused" | ReadonlySet<string> | undefined }): TextChange {
  const [first, last] = [texts[0], texts.at(-1)];
  if (first === undefined || last === undefined) return {};
  // A text with no request is refused too, when it is above a limit.
  if (ended === "refused") return toList(texts, place);
  if (first.sent === undefined && paragraphsEqual(first.before, current)) return {};
  const shown = { base: first.before, shown: last.after };
  const { text, runs } = ended === undefined ? { text: shown, runs: [] } : keepCandidateText(shown, ended);
  const list = runs.map((run): RecoveryRow => ({ disposition: "retained_from_open_proposal", ...row(place),
    journal_submission_group_id: first.key, ...run }));
  const { sent: _sent, ...unsent } = first;
  const next = { ...unsent, key: mintId(), before: current, after: blocksOnCurrent(text, current, mintId) };
  if (paragraphsEqual(next.before, next.after)) return { remove: texts, list };
  return unitsOf(next, heads) === undefined ? toList(texts, place) : { remove: texts, put: [next], list };
}

/**
 * Puts the unsaved texts of one candidate on the Revision `current` of its Proposal, or on none when no card has it. A
 * text that did not go stays when the candidate has the text before it. Each other one goes into 本地恢复内容.
 */
export function onCandidate(texts: readonly UnsavedCandidateText[], place: ListPlace,
  current: { revision: string; heads: readonly string[]; text: string } | undefined): TextChange {
  const first = texts[0];
  if (first === undefined) return {};
  if (first.sent !== undefined || first.before !== current?.text) return toList(texts, place);
  const same = first.candidate.revision_id === current.revision && String(first.heads) === String(current.heads);
  return same ? {} : { put: texts.map((text) => ({ ...text,
    candidate: { ...text.candidate, revision_id: current.revision }, heads: current.heads })) };
}

/**
 * The texts of `texts` that wait on the Revision `from` of a Proposal, on its next Revision `to`. A text with a request
 * keeps its Revision, because its request goes again as it is.
 */
export const afterRevision = (texts: readonly UnsavedText[], from: string, to: string): UnsavedCandidateText[] =>
  texts.flatMap((text) => text.candidate !== undefined && text.sent === undefined
    && (text.candidate.revision_id === from || text.heads.includes(from))
    ? [{ ...text, candidate: { ...text.candidate, revision_id: text.candidate.revision_id === from ? to : text.candidate.revision_id },
      heads: text.heads.map((head) => head === from ? to : head) }] : []);

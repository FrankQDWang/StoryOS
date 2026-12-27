import { expect, test } from "vitest";

import type { ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { afterRevision, onCandidate, onChapter, toList } from "../../src/text-place.ts";
import type { UnsavedCandidateText, UnsavedChapterText } from "../../src/text-record.ts";

const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [OWNER, PROJECT, CHAPTER, A, B, C, FIRST, SECOND, NEW] = ["001", "002", "003", "0a1", "0a2", "0a3", "0c1", "0c2", "0c3"].map(id) as
  [string, string, string, string, string, string, string, string, string];
const [PROPOSAL, OPERATION, OTHER_OPERATION, REVISION, NEXT_REVISION, OTHER_HEAD] = ["0d1", "0d2", "0d3", "0f1", "0f2", "0e1"].map(id) as
  [string, string, string, string, string, string];
const place = { project_scope: { owner_user_id: OWNER, project_id: PROJECT }, journal_partition_id: "partition" };
const saved = [["a", A], ["b", B], ["c", C]].map(([text, manuscript_block_id]) => ({ manuscript_block_id: manuscript_block_id!, block_kind: "paragraph" as const, text: text! }));
const withText = (blocks: readonly ManuscriptParagraph[], change: Record<string, string>) =>
  blocks.map((block) => ({ ...block, text: change[block.manuscript_block_id] ?? block.text }));
const row = (sequence: number, before: readonly ManuscriptParagraph[], after: readonly ManuscriptParagraph[]): UnsavedChapterText =>
  ({ sequence, key: sequence === 1 ? FIRST : SECOND, chapter_id: CHAPTER, before, after });
const candidate = (sequence: number, before: string, after: string, operation = OPERATION): UnsavedCandidateText =>
  ({ sequence, key: sequence === 1 ? FIRST : SECOND, chapter_id: CHAPTER, before, after, heads: [OTHER_HEAD, REVISION],
    candidate: { proposal_id: PROPOSAL, operation_id: operation, revision_id: REVISION, manuscript_block_id: B } });
const sent = <Text extends object>(text: Text) => ({ ...text, sent: {} as never });
const unsaved = (text: string, target?: object) => ({ ...place, disposition: "retained_from_earlier_journal", format_version: 1,
  journal_submission_group_id: FIRST, ...target === undefined ? {} : { proposal_target: target }, text });

const typed = [row(1, saved, withText(saved, { [A]: "a1" })), row(2, withText(saved, { [A]: "a1" }), withText(saved, { [A]: "a1", [B]: "b2" }))] as const;
const both = row(1, saved, withText(saved, { [A]: "a1", [B]: "b2" }));
const deletedB = [saved[0]!, saved[2]!];
const wholeText = { remove: typed, list: [unsaved("a1\nb2\nc")] };
const oneRow = (before: readonly ManuscriptParagraph[], after: readonly ManuscriptParagraph[]) => ({ remove: typed, list: [],
  put: [{ sequence: 1, key: NEW, chapter_id: CHAPTER, before, after }] });
const PUT_ON_CHAPTER = {
  "the Server has the text before the first one": [typed, saved, undefined, {}],
  "another browser changed another paragraph": [typed, withText(saved, { [C]: "c9" }), undefined,
    oneRow(withText(saved, { [C]: "c9" }), withText(saved, { [A]: "a1", [B]: "b2", [C]: "c9" }))],
  "another browser deleted a paragraph that two texts changed": [[row(1, saved, withText(saved, { [B]: "b1" })),
    row(2, withText(saved, { [B]: "b1" }), withText(saved, { [B]: "b12" }))], deletedB, undefined, { list: [], remove: [
    row(1, saved, withText(saved, { [B]: "b1" })), row(2, withText(saved, { [B]: "b1" }), withText(saved, { [B]: "b12" }))],
    put: [{ sequence: 1, key: NEW, chapter_id: CHAPTER, before: deletedB, after: [saved[0]!, { ...saved[1]!, manuscript_block_id: NEW, text: "b12" }, saved[2]!] }] }],
  "the Server has the last text already": [typed, typed[1].after, undefined, { remove: typed, list: [] }],
  "the Server refused the first text": [typed, saved, "refused", wholeText],
  "an open candidate has a paragraph of the first text": [typed, saved, new Set([A]), { ...oneRow(saved, withText(saved, { [B]: "b2" })),
    list: [{ ...place, disposition: "retained_from_open_proposal", format_version: 1, journal_submission_group_id: FIRST, manuscript_block_id: A, text: "a1" }] }],
  "an open candidate has one of two paragraphs of the first text": [[both], saved, new Set([A]), { remove: [both],
    put: [{ sequence: 1, key: NEW, chapter_id: CHAPTER, before: saved, after: withText(saved, { [B]: "b2" }) }],
    list: [{ ...place, disposition: "retained_from_open_proposal", format_version: 1, journal_submission_group_id: FIRST, manuscript_block_id: A, text: "a1" }] }],
} satisfies Record<string, readonly [readonly UnsavedChapterText[], readonly ManuscriptParagraph[], "refused" | ReadonlySet<string> | undefined, object]>;

test.each(Object.entries(PUT_ON_CHAPTER))("puts the waiting text of a Chapter on the text of the Server: %s", (_name, [texts, current, ended, change]) => {
  const change_ = onChapter(ended === undefined ? texts : [sent(texts[0]!), ...texts.slice(1)], current,
    { place, heads: 0, mintId: () => NEW, ended });
  expect({ ...change_, ...change_.remove === undefined ? {} : { remove: change_.remove.map(({ sent: _sent, ...text }) => text) } }).toEqual(change);
});

test("gives one row for the whole text when a paragraph has an open candidate and the rest is above the limit of one save", () => {
  const [short, long] = ["a1", "雨".repeat(400_000)];
  const texts = [sent(row(1, saved, withText(saved, { [A]: short }))), row(2, withText(saved, { [A]: short }), withText(saved, { [A]: short, [B]: long }))];
  expect(onChapter(texts, saved, { place, heads: 0, mintId: () => NEW, ended: new Set([A]) })).toEqual({ remove: texts, list: [unsaved(`${short}\n${long}\nc`)] });
});

test("puts a text that is above the limit of one save into the list whole", () => {
  const big = [row(1, saved, withText(saved, { [A]: "雨".repeat(400_000) }))];
  expect(onChapter(big, withText(saved, { [C]: "c9" }), { place, heads: 0, mintId: () => NEW }).list).toEqual([unsaved(`${"雨".repeat(400_000)}\nb\nc`)]);
});

const target = { proposal_id: PROPOSAL, operation_id: OPERATION };
const waiting = [candidate(1, "x", "x1"), candidate(2, "x1", "x12")];
const CANDIDATE_ENDS = {
  "the same Revision": [waiting, { revision: REVISION, heads: [OTHER_HEAD, REVISION], text: "x" }, {}],
  "a new Revision with the same text": [waiting, { revision: NEXT_REVISION, heads: [OTHER_HEAD, NEXT_REVISION], text: "x" },
    { put: waiting.map((text) => ({ ...text, heads: [OTHER_HEAD, NEXT_REVISION], candidate: { ...text.candidate, revision_id: NEXT_REVISION } })) }],
  "the same Revision, and another Proposal is open": [waiting, { revision: REVISION, heads: [REVISION], text: "x" },
    { put: waiting.map((text) => ({ ...text, heads: [REVISION] })) }],
  "another text": [waiting, { revision: NEXT_REVISION, heads: [NEXT_REVISION], text: "y" }, { remove: waiting, list: [unsaved("x12", target)] }],
  "no open candidate": [waiting, undefined, { remove: waiting, list: [unsaved("x12", target)] }],
  "a letter and its deletion, and no open candidate": [[candidate(1, "x", "x1"), candidate(2, "x1", "x")], undefined,
    { remove: [candidate(1, "x", "x1"), candidate(2, "x1", "x")], list: [] }],
} as const;
test.each(Object.entries(CANDIDATE_ENDS))("puts the waiting text of a candidate on %s", (_name, [texts, current, change]) => {
  expect(onCandidate(texts, place, current)).toEqual(change);
});

test("puts a candidate text that the Server did not take into the list with the later text", () => {
  expect(onCandidate([sent(waiting[0]!), waiting[1]!], place, { revision: REVISION, heads: [REVISION], text: "x" }).list).toEqual([unsaved("x12", target)]);
});

test("gives one row of a deleted Chapter for each text", () => {
  const removed = { ...place, disposition: "retained_from_removed_chapter", format_version: 1, chapter_id: CHAPTER };
  expect(toList([typed[0], candidate(2, "x", "x1"), typed[1]], place, { chapterRemoved: true }).list).toEqual([
    { ...removed, closed_through_sequence: 2, text: "a1\nb2\nc" }, { ...removed, closed_through_sequence: 2, proposal_target: target, text: "x1" }]);
});

test("gives each waiting text of a Proposal the Revision that a save of the Proposal made, and none to a text with a request", () => {
  const other = candidate(2, "y", "y1", OTHER_OPERATION);
  const next = (text: UnsavedCandidateText) => ({ ...text, heads: [OTHER_HEAD, NEXT_REVISION],
    candidate: { ...text.candidate, revision_id: NEXT_REVISION } });
  expect(afterRevision([sent(waiting[1]!), typed[0], waiting[0]!, other], REVISION, NEXT_REVISION)).toEqual([next(waiting[0]!), next(other)]);
});

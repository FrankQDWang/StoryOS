import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { test } from "vitest";

import { readManuscriptParagraphs } from "../../src/manuscript-doc.ts";
import { storyosManuscriptExtensions } from "../../src/manuscript-tiptap-adapter.ts";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import {
  acceptDraftCandidates, acceptedCandidateTexts, addDraftReferences, holdCandidateReferences, proposalOfRead,
  releaseAcceptedCandidates, releaseCandidateReferences, sentDraftEntries,
  showAcceptedSplits, clearDraftReferences, copiedReferences, pasteReferences, draftCanAdd, draftEntries, rebaseDraftReferences, removeDraftReference, setRunReferences,
  trackableDraftReferences, trackDraftReferences, type DraftReference,
} from "../../src/selection-reference-draft.ts";

const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [FIRST, SECOND] = [id("b01"), id("b02")];
const CHAPTER = id("b03");
const [REVISION, NEXT] = [id("b04"), id("b05")];
const schema = getSchema(storyosManuscriptExtensions(FIRST!));
const tree = { volumes: [{ chapters: [{ chapter_id: CHAPTER, title: "渡口" }] }] };
let project = 0;

function scope() {
  project += 1;
  return { owner_user_id: id("a00"), project_id: id(`c${String(project).padStart(2, "0")}`) };
}

function state(first: string, second: string) {
  return EditorState.create({ doc: schema.nodeFromJSON({ type: "doc", content: [
    { type: "paragraph", attrs: { id: FIRST }, content: [{ type: "text", text: first }] },
    { type: "paragraph", attrs: { id: SECOND }, content: [{ type: "text", text: second }] },
  ] }) });
}

function reference(block: string, start: number, end: number, revision = REVISION): ChapterTextReference {
  return { kind: "chapter_text", chapter_id: CHAPTER, base_authoritative_revision_id: revision,
    coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    start: { manuscript_block_id: block, offset: start }, end: { manuscript_block_id: block, offset: end } };
}

const entry = (value: ChapterTextReference): Omit<DraftReference, "key"> =>
  ({ reference: value, label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 2, last: 2 } }, moved: false });
/** Adds one reference and returns its key, or undefined when the draft has it or cannot hold it. */
const add = (project: ReturnType<typeof scope>, value: ChapterTextReference) =>
  addDraftReferences(project, [entry(value)])?.[0];

test("a draft adds distinct references while the message and the active AgentRun hold fewer than eight", () => {
  const project = scope();
  const run = Array.from({ length: 6 }, (_, index) => reference(FIRST!, index, index + 1));
  setRunReferences(project, run);
  const key = add(project, reference(SECOND!, 0, 2));
  assert.ok(key !== undefined);
  assert.equal(add(project, reference(SECOND!, 0, 2)), undefined);
  // A reference that the Run already has does not count again.
  assert.ok(add(project, run[0]!) !== undefined);
  assert.equal(draftCanAdd({ entries: draftEntries(project), run }, [reference(SECOND!, 2, 4)]), true);
  assert.ok(add(project, reference(SECOND!, 2, 4)) !== undefined);
  assert.equal(add(project, reference(SECOND!, 4, 5)), undefined);
  removeDraftReference(project, key);
  assert.deepEqual(draftEntries(project).map((item) => item.reference), [run[0], reference(SECOND!, 2, 4)]);
});

test("a send removes only its references, and a reference added while it waits stays", () => {
  const project = scope();
  const sent = add(project, reference(SECOND!, 2, 4));
  const tracked = new Set(trackableDraftReferences(project, CHAPTER, REVISION));
  // An edit while the send waits moves the sent reference, and the author adds one more.
  trackDraftReferences(project, CHAPTER, tracked, state("雨夜。", "船夫在等着。").tr.insertText("冬", 7), tree);
  add(project, reference(FIRST!, 0, 2));
  clearDraftReferences(project, [sent!]);
  assert.deepEqual(draftEntries(project).map((item) => item.reference), [reference(FIRST!, 0, 2)]);
});

test("an author edit moves a tracked reference, and the saved Revision becomes its base", () => {
  const project = scope();
  const before = state("雨夜。", "船夫在等着。");
  add(project, reference(SECOND!, 2, 4));
  const tracked = new Set(trackableDraftReferences(project, CHAPTER, REVISION));
  assert.equal(tracked.size, 1);
  trackDraftReferences(project, CHAPTER, tracked, before.tr.insertText("冬", 7), tree);
  assert.deepEqual(draftEntries(project).map(({ reference: value, label, moved }) => ({ value, label, moved })),
    [{ value: reference(SECOND!, 3, 5), moved: true,
      label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 2, last: 2 } } }]);
  rebaseDraftReferences(project, CHAPTER, tracked, NEXT);
  assert.deepEqual(draftEntries(project).map((item) => [item.reference, item.moved]),
    [[reference(SECOND!, 3, 5, NEXT), false]]);
});

test("a reference disappears when its text is deleted, and a replaced block stops its tracking", () => {
  const project = scope();
  const before = state("雨夜。", "船夫在等着。");
  add(project, reference(FIRST!, 0, 2));
  add(project, reference(SECOND!, 2, 4));
  const tracked = new Set(trackableDraftReferences(project, CHAPTER, REVISION));
  trackDraftReferences(project, CHAPTER, tracked, before.tr.delete(1, 4), tree);
  assert.deepEqual(draftEntries(project).map((item) => item.reference), [reference(SECOND!, 2, 4)]);
  rebaseDraftReferences(project, CHAPTER, tracked, NEXT);
  // A replacement of all of the document with the same text keeps the tracking. The new document can be
  // a new Revision, so the reference waits for its rebase.
  const same = state("。", "船夫在等着。");
  trackDraftReferences(project, CHAPTER, tracked,
    same.tr.replaceWith(0, same.doc.content.size, state("。", "船夫在等着。").doc.content), tree);
  assert.equal(tracked.size, 1);
  assert.deepEqual(draftEntries(project).map((item) => [item.reference, item.moved]),
    [[reference(SECOND!, 2, 4, NEXT), true]]);
  trackDraftReferences(project, CHAPTER, tracked,
    same.tr.replaceWith(0, same.doc.content.size, state("。", "渔夫在等着。").doc.content), tree);
  assert.equal(tracked.size, 0);
  // Without tracking, a later edit does not move the reference, and the Host blocks its stale base.
  trackDraftReferences(project, CHAPTER, tracked, same.tr.insertText("冬", 4), tree);
  assert.deepEqual(draftEntries(project).map((item) => [item.reference, item.moved]),
    [[reference(SECOND!, 2, 4, NEXT), true]]);
});

test("a replacement of all of the document that changes only a first line keeps the tracking", () => {
  const project = scope();
  const tracked = new Set<string>();
  const before = state("雨夜。", "船夫在等着。");
  addDraftReferences(project, [entry(reference(SECOND!, 2, 4))], tracked);
  const flush = schema.nodeFromJSON({ type: "doc", content: [
    { type: "paragraph", attrs: { id: FIRST }, content: [{ type: "text", text: "雨夜。" }] },
    { type: "paragraph", attrs: { id: SECOND, firstLine: "flush" }, content: [{ type: "text", text: "船夫在等着。" }] },
  ] });
  trackDraftReferences(project, CHAPTER, tracked, before.tr.replaceWith(0, before.doc.content.size, flush.content), tree);
  // The replacement changes the first line of the Block of the reference, and nothing else.
  assert.deepEqual({ firstLines: [before.doc, flush].map((doc) => readManuscriptParagraphs(doc)?.map((block) =>
    block.first_line ?? null)), tracked: tracked.size, moved: draftEntries(project).map((item) => item.moved) },
  { firstLines: [[null, null], [null, "flush"]], tracked: 1, moved: [true] });
});

const [PROPOSAL, OPERATION, CANDIDATE_REVISION, NEXT_CANDIDATE] = [id("b06"), id("b07"), id("b08"), id("b09")];

/** 雨夜。 / [雨停了。], with a block candidate for the first block. */
function withCandidate(candidate: string, revision = CANDIDATE_REVISION) {
  return EditorState.create({ doc: schema.nodeFromJSON({ type: "doc", content: [
    { type: "paragraph", attrs: { id: FIRST }, content: [{ type: "text", text: "雨夜。" }] },
    { type: "blockProposal", attrs: { proposalId: PROPOSAL, operationId: OPERATION, revisionId: revision, blockId: FIRST },
      content: [{ type: "text", text: candidate }] },
  ] }) });
}

/** The Acceptance Receipt fields of an Acceptance of the Proposal at `revision`. */
const receiptOf = (revision = CANDIDATE_REVISION) => ({ proposal_id: PROPOSAL!, proposal_revision_id: revision!,
  prior_authoritative_revision_ids: [REVISION!] });

function candidateEntry(start: number, end: number): Omit<DraftReference, "key"> {
  return { reference: { kind: "proposal_candidate_text", chapter_id: CHAPTER, proposal_id: PROPOSAL,
    operation_id: OPERATION, revision_id: CANDIDATE_REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    start_offset: start, end_offset: end }, candidate: { blockId: FIRST! },
  label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 }, candidate: true }, moved: false };
}

test("a candidate reference moves with candidate edits and becomes Chapter text when the author accepts it", () => {
  const project = scope();
  addDraftReferences(project, [candidateEntry(1, 3)]);
  const tracked = new Set<string>();
  // The candidate block starts at 5, so its text starts at 6.
  const edited = withCandidate("雨停了。").tr.insertText("大", 6);
  trackDraftReferences(project, CHAPTER, tracked, edited, tree);
  // The saved candidate edit gives the newest Proposal Revision to the candidate.
  const revised = EditorState.create({ doc: edited.doc }).tr.setNodeMarkup(5, undefined,
    { ...edited.doc.child(1).attrs, revisionId: NEXT_CANDIDATE });
  trackDraftReferences(project, CHAPTER, tracked, revised, tree);
  assert.deepEqual(draftEntries(project).map((item) => item.reference), [{ ...candidateEntry(2, 4).reference,
    revision_id: NEXT_CANDIDATE }]);
  acceptDraftCandidates(project, receiptOf(NEXT_CANDIDATE), new Map([[OPERATION!, "雨停大了。"]]), NEXT);
  assert.deepEqual(draftEntries(project).map(({ reference: value, label, moved, candidate }) =>
    ({ value, label, moved, candidate })), [{ value: reference(FIRST!, 2, 4, NEXT), moved: false, candidate: undefined,
    label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]);
});

test("an accepted candidate reference keeps the accepted Revision when a hydrate of the older Revision comes first", () => {
  const project = scope();
  const tracked = new Set<string>();
  const [key] = addDraftReferences(project, [candidateEntry(1, 3)], tracked)!;
  assert.equal(tracked.size, 0);
  acceptDraftCandidates(project, receiptOf(), new Map([[OPERATION!, "雨停了。"]]), NEXT);
  // The Proposals refresh removes the candidate while the editor still shows the Revision before the acceptance.
  const before = withCandidate("雨停了。");
  trackDraftReferences(project, CHAPTER, tracked,
    before.tr.replaceWith(0, before.doc.content.size, state("雨夜。", "船夫在等着。").doc.content), tree);
  rebaseDraftReferences(project, CHAPTER, tracked, REVISION);
  assert.deepEqual(draftEntries(project).map((item) => [item.reference, item.moved]),
    [[reference(FIRST!, 1, 3, NEXT), false]]);
  // The hydrate of the accepted Revision then starts the tracking.
  assert.deepEqual(trackableDraftReferences(project, CHAPTER, NEXT), [key]);
});

const [ADDED, LATER] = [id("b10"), id("b11")];

/** A document of paragraphs, each with its block id and text. */
function paragraphs(...blocks: [string, string][]) {
  return EditorState.create({ doc: schema.nodeFromJSON({ type: "doc", content: blocks.map(([block, text]) =>
    ({ type: "paragraph", attrs: { id: block }, content: [{ type: "text", text }] })) }) });
}

/** A hydrate transaction that replaces the document `from` with the document `to`. */
const hydrate = (from: EditorState, to: EditorState) => from.tr.replaceWith(0, from.doc.content.size, to.doc.content);

/** The Server splits "\n雨停了。\n风起了。" into 雨停了。 in the target block and 风起了。 in a new block (ADR 0106). */
const SPLIT_CANDIDATE = "\n雨停了。\n风起了。";

test("an accepted candidate with line feeds maps each reference to the parts of the candidate", () => {
  const project = scope();
  addDraftReferences(project, [candidateEntry(2, 4), candidateEntry(1, 2), candidateEntry(6, 8),
    candidateEntry(3, 7), candidateEntry(5, 6)]);
  acceptDraftCandidates(project, receiptOf(), new Map([[OPERATION!, SPLIT_CANDIDATE]]), NEXT);
  // A reference in the first part becomes Chapter text at once, with the offsets of the part. A reference that ends
  // in a later part waits for the new blocks. A reference of only a line feed has no text and leaves.
  const parts = ["雨停了。", "风起了。"];
  assert.deepEqual(draftEntries(project).map((item) => [item.reference.kind === "chapter_text" ? item.reference
    : item.reference.kind, item.split]), [
    [reference(FIRST!, 1, 3, NEXT), undefined],
    [reference(FIRST!, 0, 1, NEXT), undefined],
    ["proposal_candidate_text", { revisionId: NEXT, priorRevisionIds: [REVISION], parts,
      start: { part: 1, offset: 0 }, end: { part: 1, offset: 2 } }],
    ["proposal_candidate_text", { revisionId: NEXT, priorRevisionIds: [REVISION], parts,
      start: { part: 0, offset: 2 }, end: { part: 1, offset: 1 } }],
  ]);
});

test("a reference across a line feed becomes Chapter text in an editor of the accepted Revision", () => {
  const project = scope();
  const [key] = addDraftReferences(project, [candidateEntry(3, 7)])!;
  acceptDraftCandidates(project, receiptOf(), new Map([[OPERATION!, SPLIT_CANDIDATE]]), NEXT);
  // The Proposals refresh can show the Revision before the acceptance first. Its hydrate, and its editor, do not
  // change a reference that waits for the new blocks.
  const older = paragraphs([FIRST!, "雨夜。"], [SECOND!, "船夫在等着。"]);
  trackDraftReferences(project, CHAPTER, new Set(), hydrate(withCandidate(SPLIT_CANDIDATE), older), tree);
  showAcceptedSplits(project, CHAPTER, REVISION, readManuscriptParagraphs(older.doc)!, tree);
  assert.equal(draftEntries(project)[0]!.reference.kind, "proposal_candidate_text");
  showAcceptedSplits(project, CHAPTER, NEXT, readManuscriptParagraphs(
    paragraphs([FIRST!, "雨停了。"], [ADDED, "风起了。"], [SECOND!, "船夫在等着。"]).doc)!, tree);
  assert.deepEqual(draftEntries(project).map(({ reference: value, label, split }) => ({ value, label, split })), [{
    value: { ...reference(FIRST!, 2, 1, NEXT), end: { manuscript_block_id: ADDED, offset: 1 } }, split: undefined,
    label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 2 } } }]);
  assert.deepEqual(trackableDraftReferences(project, CHAPTER, NEXT), [key]);
});

test("a reference to a later part leaves when the editor shows another Revision first, and a message never sends it", () => {
  const project = scope();
  addDraftReferences(project, [candidateEntry(1, 3), candidateEntry(6, 8)]);
  acceptDraftCandidates(project, receiptOf(), new Map([[OPERATION!, SPLIT_CANDIDATE]]), NEXT);
  // While the reference waits, its candidate is decided, and the Host refuses a reference to it.
  assert.deepEqual(sentDraftEntries(draftEntries(project)).map((item) => item.reference),
    [reference(FIRST!, 0, 2, NEXT)]);
  // An editor of a later Revision cannot name the new blocks: the reference leaves, as for deleted text.
  showAcceptedSplits(project, CHAPTER, LATER, readManuscriptParagraphs(
    paragraphs([FIRST!, "雨停了。"], [ADDED, "风起了。"], [SECOND!, "船夫在等着。"]).doc)!, tree);
  assert.deepEqual(draftEntries(project).map((item) => item.reference), [reference(FIRST!, 0, 2, NEXT)]);
});

test("a reference to a later part leaves when the accepted Revision has no new block after the target", () => {
  const project = scope();
  addDraftReferences(project, [candidateEntry(6, 8)]);
  acceptDraftCandidates(project, receiptOf(), new Map([[OPERATION!, SPLIT_CANDIDATE]]), NEXT);
  showAcceptedSplits(project, CHAPTER, NEXT,
    readManuscriptParagraphs(paragraphs([FIRST!, "雨停了。"], [SECOND!, "船夫在等着。"]).doc)!, tree);
  assert.deepEqual(draftEntries(project), []);
});

test("a reference to an accepted Operation leaves when only a read of another Proposal Revision is known", () => {
  const read = (revision: string) => ({ revision_id: revision, operations: [
    { operation_id: OPERATION!, candidate_text: "雨停了。" }, { operation_id: SECOND!, candidate_text: "风起了。" }] });
  const receipt = { proposal_revision_id: NEXT_CANDIDATE!, selected_operation_ids: [OPERATION!] };
  assert.deepEqual([...acceptedCandidateTexts(read(NEXT_CANDIDATE!), receipt)], [[OPERATION, "雨停了。"]]);
  // A read of an earlier Proposal Revision can show other candidates, so it gives no text.
  const unknown = acceptedCandidateTexts(read(CANDIDATE_REVISION!), receipt);
  assert.deepEqual([...unknown], [[OPERATION, undefined]]);
  const project = scope();
  addDraftReferences(project, [candidateEntry(1, 3)]);
  acceptDraftCandidates(project, receiptOf(NEXT_CANDIDATE), unknown, NEXT);
  assert.deepEqual(draftEntries(project), []);
});

test("a reference of another Proposal Revision than the Receipt leaves the draft", () => {
  const project = scope();
  // The reference has offsets of CANDIDATE_REVISION, and the author accepted NEXT_CANDIDATE.
  addDraftReferences(project, [candidateEntry(1, 3)]);
  acceptDraftCandidates(project, receiptOf(NEXT_CANDIDATE), new Map([[OPERATION!, "雨停了。"]]), NEXT);
  assert.deepEqual(draftEntries(project), []);
});

test("a Proposal read of another Project or of another Proposal gives no Proposal", () => {
  const project = scope();
  const response = (projectScope: ReturnType<typeof scope>, proposalId: string) =>
    ({ project_scope: projectScope, proposal: { proposal_id: proposalId } });
  assert.deepEqual(proposalOfRead(response(project, PROPOSAL!), project, PROPOSAL!), { proposal_id: PROPOSAL });
  assert.equal(proposalOfRead(response(scope(), PROPOSAL!), project, PROPOSAL!), undefined);
  assert.equal(proposalOfRead(response(project, OPERATION!), project, PROPOSAL!), undefined);
});

test("a candidate reference stays while a replaced document keeps its text, and goes with its candidate", () => {
  const project = scope();
  addDraftReferences(project, [candidateEntry(1, 3)]);
  const before = withCandidate("雨停了。");
  const replace = (next: EditorState) => before.tr.replaceWith(0, before.doc.content.size, next.doc.content);
  trackDraftReferences(project, CHAPTER, new Set(), replace(withCandidate("雨停了。", NEXT_CANDIDATE)), tree);
  assert.deepEqual(draftEntries(project).map((item) => item.reference),
    [{ ...candidateEntry(1, 3).reference, revision_id: NEXT_CANDIDATE }]);
  // A rejection or a withdrawal takes the candidate from the document.
  trackDraftReferences(project, CHAPTER, new Set(), replace(state("雨夜。", "船夫在等着。")), tree);
  assert.deepEqual(draftEntries(project), []);
});

// ADR 0123 and #2303: while a click took the candidate away, an edit of the document keeps its reference. A candidate
// that comes back with the same text keeps it, and a text shorter than the end of the reference removes it.
for (const [name, text, kept] of [["the same text keeps it", "雨停了。", true],
  ["a shorter text removes it", "雨", false]] as const) {
  test(`a held candidate reference stays at an edit while its candidate is away, and ${name}`, () => {
    const project = scope();
    addDraftReferences(project, [candidateEntry(1, 3)]);
    holdCandidateReferences(project, PROPOSAL!, [OPERATION!], "decision");
    const shown = withCandidate("雨停了。");
    const away = shown.tr.delete(5, shown.doc.content.size);
    trackDraftReferences(project, CHAPTER, new Set(), away, tree);
    const edited = EditorState.create({ doc: away.doc }).tr.insertText("冬", 1);
    trackDraftReferences(project, CHAPTER, new Set(), edited, tree);
    const during = draftEntries(project).map((item) => item.reference);
    const back = withCandidate(text);
    const returned = EditorState.create({ doc: edited.doc }).tr.insert(edited.doc.content.size, back.doc.child(1));
    trackDraftReferences(project, CHAPTER, new Set(), returned, tree);
    releaseCandidateReferences(project, PROPOSAL!, false, "decision");
    assert.deepEqual({ during, after: draftEntries(project).map((item) => item.reference) },
      { during: [candidateEntry(1, 3).reference], after: kept ? [candidateEntry(1, 3).reference] : [] });
  });
}

// ADR 0123 and #2296: after an applied Acceptance, the hold of its accepted Operations ends, and the hold of the other
// Operations of the Proposal stays. An edit that takes away the candidate of a held Operation keeps its reference.
for (const [name, accepted, kept] of [["ends the hold of an accepted Operation", [OPERATION!], false],
  ["keeps the hold of another Operation", ["018f0000-0000-7001-8000-000000229601"], true]] as const) {
  test(`the end of an applied Acceptance ${name}`, () => {
    const project = scope();
    addDraftReferences(project, [candidateEntry(1, 3)]);
    holdCandidateReferences(project, PROPOSAL!, [OPERATION!, "018f0000-0000-7001-8000-000000229601"], "decision");
    releaseAcceptedCandidates(project, PROPOSAL!, accepted);
    const shown = withCandidate("雨停了。");
    trackDraftReferences(project, CHAPTER, new Set(), shown.tr.delete(5, shown.doc.content.size), tree);
    assert.deepEqual(draftEntries(project).map((item) => item.reference),
      kept ? [candidateEntry(1, 3).reference] : []);
    releaseCandidateReferences(project, PROPOSAL!, false, "decision");
  });
}

// #2417: a click on Accept (D) and a 重新生成 (V) hold a candidate for two causes. A resolved answer remembers the
// closure until the last hold ends, and the end of the last hold removes a reference to a closed candidate. No release
// removes a reference that waits for the Chapter text (`split`). Each row gives the end state of a reference that D and
// V hold (Chapter text, `split`, or a candidate reference) and of one that only V holds (another Operation).
const ANOTHER_OPERATION = "018f0000-0000-7001-8000-000000241705";
for (const [name, steps, end] of [
  ["V resolved, then D refused", ["V closed", "D refused"], []],
  ["V resolved, then D applied", ["V closed", "D applied"], ["chapter text", "split"]],
  ["D refused, then V resolved", ["D refused", "V closed"], []],
  ["D applied, then V resolved", ["D applied", "V closed"], ["chapter text", "split"]],
  ["V not resolved, then D refused", ["V refused", "D refused"], ["candidate", "candidate", "another candidate"]],
] as const) {
  test(`the holds of an Accept and of a 重新生成 end in order: ${name}`, () => {
    const project = scope();
    const another = candidateEntry(1, 3);
    const reference = another.reference.kind === "proposal_candidate_text"
      ? { ...another.reference, operation_id: ANOTHER_OPERATION } : another.reference;
    addDraftReferences(project, [candidateEntry(1, 2), candidateEntry(3, 7), { ...another, reference }]);
    holdCandidateReferences(project, PROPOSAL!, [OPERATION!], "decision");
    holdCandidateReferences(project, PROPOSAL!, "*", "version");
    for (const step of steps) {
      if (step === "D applied") {
        acceptDraftCandidates(project, receiptOf(), new Map([[OPERATION!, SPLIT_CANDIDATE]]), NEXT);
        releaseAcceptedCandidates(project, PROPOSAL!, [OPERATION!]);
      } else {
        releaseCandidateReferences(project, PROPOSAL!, step === "V closed", step.startsWith("V") ? "version"
          : "decision");
      }
    }
    assert.deepEqual(draftEntries(project).map(({ reference, split }) => reference.kind === "chapter_text"
      ? "chapter text" : split !== undefined ? "split"
        : reference.operation_id === OPERATION ? "candidate" : "another candidate"), end);
    releaseCandidateReferences(project, PROPOSAL!, false, "decision");
    releaseCandidateReferences(project, PROPOSAL!, false, "version");
  });
}

test("a paste of a copy adds its references and tracks them in the editor of the copy", () => {
  const project = scope();
  const tracked = new Set<string>();
  const doc = state("雨夜。", "船夫在等着。").doc;
  const data = copiedReferences(project, tracked, [entry(reference(SECOND!, 0, 2)), candidateEntry(0, 1)], () => doc);
  assert.equal(pasteReferences(scope(), data), false);
  assert.equal(pasteReferences(project, "not data"), false);
  assert.equal(pasteReferences(project, data), true);
  assert.deepEqual(draftEntries(project).map((item) => item.reference),
    [reference(SECOND!, 0, 2), candidateEntry(0, 1).reference]);
  // The editor tracks the Chapter text reference. A candidate reference moves with its candidate.
  assert.deepEqual([...tracked], [draftEntries(project)[0]!.key]);
  // A paste that the draft cannot hold adds nothing.
  addDraftReferences(project, Array.from({ length: 6 }, (_, index) => entry(reference(FIRST!, index, index + 1))));
  assert.equal(pasteReferences(project,
    copiedReferences(project, tracked, [entry(reference(SECOND!, 2, 4))], () => doc)), false);
  assert.equal(draftEntries(project).length, 8);
});

test("a paste of incomplete clipboard data adds nothing", () => {
  const project = scope();
  const doc = state("雨夜。", "船夫在等着。").doc;
  const json = JSON.parse(copiedReferences(project, new Set(), [entry(reference(SECOND!, 0, 2))], () => doc)) as
    { entries: Record<string, unknown>[] };
  const bad = (change: (value: Record<string, unknown>) => Record<string, unknown>) =>
    JSON.stringify({ ...json, entries: [change(json.entries[0]!)] });
  const { start: _start, end: _end, ...pointless } = reference(SECOND!, 0, 2);
  const { part: _part, ...partless } = candidateEntry(0, 1).label;
  assert.equal(pasteReferences(project, bad((value) => ({ ...value, reference: pointless }))), false);
  assert.equal(pasteReferences(project, bad(() => ({ ...candidateEntry(0, 1), label: partless }))), false);
  assert.equal(pasteReferences(project, bad(({ candidate: _candidate, ...value }) =>
    ({ ...value, reference: candidateEntry(0, 1).reference }))), false);
  assert.deepEqual(draftEntries(project), []);
});

test("a paste after an edit of the copied document does not track the old range", () => {
  const project = scope();
  const tracked = new Set<string>();
  let current = state("雨夜。", "ABC");
  const copy = (value: Omit<DraftReference, "key">) => copiedReferences(project, tracked, [value], () => current.doc);
  const moved = copy({ ...entry(reference(SECOND!, 0, 1)), moved: true });
  const candidate = copy(candidateEntry(0, 1));
  const chapter = copy(entry(reference(SECOND!, 1, 2)));
  // The author inserts X before A after the copy, so the copied ranges can be old.
  current = current.apply(current.tr.insertText("X", 6));
  assert.equal(pasteReferences(project, moved), false);
  assert.equal(pasteReferences(project, candidate), false);
  // B at the base Revision is added without tracking, so a later edit and a save do not move it to A.
  assert.equal(pasteReferences(project, chapter), true);
  assert.equal(tracked.size, 0);
  trackDraftReferences(project, CHAPTER, tracked, current.tr.insertText("Y", 10), tree);
  rebaseDraftReferences(project, CHAPTER, tracked, NEXT);
  assert.deepEqual(draftEntries(project).map((item) => [item.reference, item.moved]),
    [[reference(SECOND!, 1, 2), false]]);
});

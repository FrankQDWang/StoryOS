import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, expect, it } from "vitest";

import { applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import { openCandidatesKey } from "../../src/candidate-input-rule.ts";
import { readManuscriptParagraphs } from "../../src/manuscript-doc.ts";
import {
  capturedCandidateEditFromTransaction,
  capturedManuscriptEditFromTransaction,
  isStoryosHydrateTransaction,
  storyosEditorProps,
  storyosManuscriptExtensions,
} from "../../src/manuscript-tiptap-adapter.ts";
import { selectionReferences } from "../../src/selection-reference.ts";

const LEFT = "11111111-1111-4111-8111-111111111111";
const RIGHT = "22222222-2222-4222-8222-222222222222";
const FIRST = "33333333-3333-4333-8333-333333333333";
const SECOND = "44444444-4444-4444-8444-444444444444";
const CHAPTER = "55555555-5555-4555-8555-555555555555";

const candidate = (proposalId: string) => ({ proposalId, operationId: proposalId, revisionId: proposalId,
  blockId: LEFT, eligible: true, expectedHeads: [proposalId] });
const text = (value: string) => [{ type: "text", text: value }];
const paragraph = (id: string, ...content: JSONContent[]) => ({ type: "paragraph", attrs: { id }, content });

// Hello / [Candidate] / World. The candidate text is at 8 to 17.
const BLOCK: JSONContent = { type: "doc", content: [paragraph(LEFT, ...text("Hello")),
  { type: "blockProposal", attrs: candidate(FIRST), content: text("Candidate") },
  paragraph(RIGHT, ...text("World"))] };
// Hello / [One] / [Two]. The two candidates are at 8 to 11 and 13 to 16.
const TWO: JSONContent = { type: "doc", content: [paragraph(LEFT, ...text("Hello")),
  { type: "blockProposal", attrs: candidate(FIRST), content: text("One") },
  { type: "blockProposal", attrs: candidate(SECOND), content: text("Two") }] };

// [] / [empty candidate] / Body. The first selected character of a select-all is in Body.
const EMPTY_FIRST: JSONContent = { type: "doc", content: [{ type: "paragraph", attrs: { id: LEFT } },
  { type: "blockProposal", attrs: candidate(FIRST) }, paragraph(RIGHT, ...text("Body"))] };

// [] / [Cand] / Body. The first selected character of a select-all is in the candidate.
const CANDIDATE_FIRST: JSONContent = { type: "doc", content: [{ type: "paragraph", attrs: { id: LEFT } },
  { type: "blockProposal", attrs: candidate(FIRST), content: text("Cand") }, paragraph(RIGHT, ...text("Body"))] };

let editor: Editor | undefined;

afterEach(async () => {
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
  await updateClipboardPermission({ action: "clear" });
});

function open(content: JSONContent, captured: string[]): Editor {
  const host = document.createElement("div");
  document.body.append(host);
  editor = new Editor({ element: host, injectCSS: false, content,
    extensions: storyosManuscriptExtensions(LEFT, undefined, () => true),
    editorProps: storyosEditorProps(LEFT),
    onTransaction({ transaction }) {
      if (isStoryosHydrateTransaction(transaction) || !transaction.docChanged) return;
      const chapter = capturedManuscriptEditFromTransaction(transaction);
      const proposal = capturedCandidateEditFromTransaction(transaction);
      captured.push(chapter !== undefined ? `chapter ${chapter.kind}`
        : proposal !== undefined ? `candidate ${proposal.proposal.proposalId}` : "other");
    },
  });
  // Each candidate of the document is open.
  const open: { blockId: string; proposalId: string; operationId: string }[] = [];
  editor.state.doc.forEach((node) => {
    if (node.type.name === "blockProposal") {
      open.push({ blockId: String(node.attrs.blockId), proposalId: String(node.attrs.proposalId),
        operationId: String(node.attrs.operationId) });
    }
  });
  editor.view.dispatch(editor.state.tr.setMeta(openCandidatesKey, open));
  return editor;
}

/** Applies one trusted input to the selection from `anchor` to `head` and returns what changed. */
async function edit(content: JSONContent, anchor: number, head: number, input: () => Promise<unknown>) {
  const captured: string[] = [];
  const current = open(content, captured);
  current.commands.setTextSelection({ from: anchor, to: head });
  current.view.focus();
  await input();
  const candidates: string[] = [];
  current.state.doc.descendants((node) => {
    if (node.type.name === "blockProposal") candidates.push(node.textContent);
  });
  return { chapter: readManuscriptParagraphs(current.state.doc)?.map((block) => block.text), candidates,
    selection: { anchor: current.state.selection.anchor, head: current.state.selection.head }, captured };
}

const type = (value: string) => () => applyTrustedInput({ operation: "insert_text", text: value });
const paste = (value: string) => async () => {
  await updateClipboardPermission({ action: "grant" });
  await navigator.clipboard.writeText(value);
  await applyTrustedInput({ operation: "paste" });
};
const selectAllBackspace = async () => {
  await applyTrustedInput({ operation: "select_all" });
  await applyTrustedInput({ operation: "backspace" });
};
const cut = async () => {
  await updateClipboardPermission({ action: "grant" });
  await navigator.clipboard.writeText("");
  await applyTrustedInput({ operation: "cut" });
};

// The Chapter text before a candidate is the Block of the candidate, so an input whose first owner is that text is
// refused as a whole (ADR 0125): the text and the selection stay.
it.each([
  { name: "typing from Chapter text into a candidate", anchor: 3, head: 12, input: type("X") },
  { name: "a backward selection from the next Chapter block, whose first owner in document order is the Block of the "
    + "candidate", anchor: 21, head: 3, input: type("X") },
  { name: "Backspace from Chapter text into a candidate", anchor: 3, head: 12,
    input: () => applyTrustedInput({ operation: "backspace" }) },
  { name: "Enter from Chapter text into a candidate", anchor: 3, head: 12,
    input: () => applyTrustedInput({ operation: "enter" }) },
  { name: "a multi-line paste from Chapter text into a candidate", anchor: 3, head: 12, input: paste("A\nB") },
])("refuses $name as a whole", async ({ anchor, head, input }) => {
  expect(await edit(BLOCK, anchor, head, input)).toEqual({ chapter: ["Hello", "World"], candidates: ["Candidate"],
    selection: { anchor, head }, captured: [] });
});

it.each([
  { name: "typing from a candidate into Chapter text changes only the candidate", anchor: 12, head: 21,
    input: type("X"), chapter: ["Hello", "World"], candidates: ["CandX"], caret: 13, captured: "candidate" },
  { name: "paste from a candidate into Chapter text changes only the candidate", anchor: 12, head: 21,
    input: paste("Pasted"), chapter: ["Hello", "World"], candidates: ["CandPasted"], caret: 18, captured: "candidate" },
  { name: "Delete from a candidate into Chapter text deletes only the candidate text", anchor: 12, head: 21,
    input: () => applyTrustedInput({ operation: "delete" }), chapter: ["Hello", "World"],
    candidates: ["Cand"], caret: 12, captured: "candidate" },
  { name: "Enter from a candidate into Chapter text breaks only the candidate line", anchor: 12, head: 21,
    input: () => applyTrustedInput({ operation: "enter" }), chapter: ["Hello", "World"],
    candidates: ["Cand\n"], caret: 13, captured: "candidate" },
])("$name", async ({ anchor, head, input, chapter, candidates, caret }) => {
  expect(await edit(BLOCK, anchor, head, input)).toEqual({ chapter, candidates,
    selection: { anchor: caret, head: caret }, captured: [`candidate ${FIRST}`] });
});

// A select-all names each Block, also when its first selected character is in a candidate.
for (const [name, content, chapter, candidates] of [
  ["Hello / [Candidate] / World", BLOCK, ["Hello", "World"], ["Candidate"]],
  ["[] / [empty candidate] / Body", EMPTY_FIRST, ["", "Body"], [""]],
  ["[] / [Cand] / Body", CANDIDATE_FIRST, ["", "Body"], ["Cand"]],
] as const) {
  it(`refuses Backspace after a select-all of ${name}`, async () => {
    const { selection: _selection, ...changed } = await edit(content, 1, 1, selectAllBackspace);
    expect(changed).toEqual({ chapter, candidates, captured: [] });
  });
}

it("refuses a cut from Chapter text into a candidate as a whole", async () => {
  expect(await edit(BLOCK, 3, 12, cut)).toEqual({ chapter: ["Hello", "World"], candidates: ["Candidate"],
    selection: { anchor: 3, head: 12 }, captured: [] });
});

it("typing over two candidates changes only the first candidate", async () => {
  expect(await edit(TWO, 9, 14, type("X"))).toEqual({ chapter: ["Hello"], candidates: ["OX", "Two"],
    selection: { anchor: 10, head: 10 }, captured: [`candidate ${FIRST}`] });
});

it.each([["forward", 9, 14], ["backward", 14, 9]])("typing over a candidate and one that takes no letter changes the first one: %s", async (_way, anchor, head) => {
  const [hello, one, two] = TWO.content!;
  const content = { ...TWO, content: [hello!, one!, { ...two!, attrs: { ...two!.attrs, candidateEditable: false } }] };
  expect(await edit(content, anchor, head, type("X"))).toEqual({ chapter: ["Hello"], candidates: ["OX", "Two"],
    selection: { anchor: 10, head: 10 }, captured: [`candidate ${FIRST}`] });
});

it("a crossing selection keeps both references for the Agent, and an edit of the Block of the candidate is refused",
  async () => {
    const captured: string[] = [];
    const current = open(BLOCK, captured);
    const references = selectionReferences(current.state.doc, { from: 3, to: 21 }, CHAPTER, FIRST)
      .map(({ reference }) => reference);
    expect(references).toEqual([
      { kind: "chapter_text", chapter_id: CHAPTER, base_authoritative_revision_id: FIRST,
        coordinate_profile: "storyos.editor.utf16-code-unit.v1",
        start: { manuscript_block_id: LEFT, offset: 2 }, end: { manuscript_block_id: LEFT, offset: 5 } },
      { kind: "proposal_candidate_text", chapter_id: CHAPTER, proposal_id: FIRST, operation_id: FIRST,
        revision_id: FIRST, coordinate_profile: "storyos.editor.utf16-code-unit.v1", start_offset: 0, end_offset: 9 },
      { kind: "chapter_text", chapter_id: CHAPTER, base_authoritative_revision_id: FIRST,
        coordinate_profile: "storyos.editor.utf16-code-unit.v1",
        start: { manuscript_block_id: RIGHT, offset: 0 }, end: { manuscript_block_id: RIGHT, offset: 2 } },
    ]);
    current.commands.setTextSelection({ from: 3, to: 21 });
    current.view.focus();
    await applyTrustedInput({ operation: "insert_text", text: "X" });
    expect({ chapter: readManuscriptParagraphs(current.state.doc)?.map((block) => block.text),
      candidate: selectionReferences(current.state.doc, { from: 0, to: current.state.doc.content.size }, CHAPTER, FIRST)
        .find(({ reference }) => reference.kind === "proposal_candidate_text")?.reference, captured })
      .toEqual({ chapter: ["Hello", "World"], candidate: references[1], captured: [] });
  });

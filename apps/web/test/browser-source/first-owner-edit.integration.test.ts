import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, expect, it } from "vitest";

import { applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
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

// [] / [empty candidate] / Body. The first selected character is in Body.
const EMPTY_FIRST: JSONContent = { type: "doc", content: [{ type: "paragraph", attrs: { id: LEFT } },
  { type: "blockProposal", attrs: candidate(FIRST) }, paragraph(RIGHT, ...text("Body"))] };

// [] / [Cand] / Body. The first selected character is in the candidate.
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
const cut = async () => {
  await updateClipboardPermission({ action: "grant" });
  await navigator.clipboard.writeText("");
  await applyTrustedInput({ operation: "cut" });
};

it.each([
  { name: "typing from Chapter text into a candidate changes only the Chapter text", anchor: 3, head: 12,
    input: type("X"), chapter: ["HeX", "World"], candidates: ["Candidate"], caret: 4, captured: "chapter" },
  { name: "typing from a candidate into Chapter text changes only the candidate", anchor: 12, head: 21,
    input: type("X"), chapter: ["Hello", "World"], candidates: ["CandX"], caret: 13, captured: "candidate" },
  { name: "a backward selection from the next Chapter block finds the first owner in document order",
    anchor: 21, head: 3, input: type("X"), chapter: ["HeX", "World"], candidates: ["Candidate"], caret: 4,
    captured: "chapter" },
  { name: "paste from a candidate into Chapter text changes only the candidate", anchor: 12, head: 21,
    input: paste("Pasted"), chapter: ["Hello", "World"], candidates: ["CandPasted"], caret: 18, captured: "candidate" },
  { name: "Backspace from Chapter text into a candidate deletes only the Chapter text", anchor: 3, head: 12,
    input: () => applyTrustedInput({ operation: "backspace" }), chapter: ["He", "World"],
    candidates: ["Candidate"], caret: 3, captured: "chapter" },
  { name: "Delete from a candidate into Chapter text deletes only the candidate text", anchor: 12, head: 21,
    input: () => applyTrustedInput({ operation: "delete" }), chapter: ["Hello", "World"],
    candidates: ["Cand"], caret: 12, captured: "candidate" },
  { name: "Backspace after a select-all deletes only the Chapter text before the first candidate", anchor: 3, head: 3,
    input: async () => {
      await applyTrustedInput({ operation: "select_all" });
      await applyTrustedInput({ operation: "backspace" });
    }, chapter: ["", "World"], candidates: ["Candidate"], caret: 1, captured: "chapter" },
  { name: "Enter from a candidate into Chapter text breaks only the candidate line", anchor: 12, head: 21,
    input: () => applyTrustedInput({ operation: "enter" }), chapter: ["Hello", "World"],
    candidates: ["Cand\n"], caret: 13, captured: "candidate" },
])("$name", async ({ anchor, head, input, chapter, candidates, caret, captured }) => {
  expect(await edit(BLOCK, anchor, head, input)).toEqual({ chapter, candidates,
    selection: { anchor: caret, head: caret },
    captured: [captured === "chapter" ? "chapter replace_block_selection" : `candidate ${FIRST}`] });
});

const selectAllBackspace = async () => {
  await applyTrustedInput({ operation: "select_all" });
  await applyTrustedInput({ operation: "backspace" });
};

it("Backspace after a select-all deletes the text of the first selected character after an empty candidate", async () => {
  const { selection: _selection, ...changed } = await edit(EMPTY_FIRST, 1, 1, selectAllBackspace);
  expect(changed).toEqual({ chapter: ["", ""], candidates: [""], captured: ["chapter replace_block_selection"] });
});

it("Backspace after a select-all that starts in a candidate deletes only the candidate text", async () => {
  let chapterHandled: boolean | undefined;
  const { selection: _selection, ...changed } = await edit(CANDIDATE_FIRST, 1, 1, async () => {
    await applyTrustedInput({ operation: "select_all" });
    // The Chapter handler does not delete a select-all that starts in a candidate.
    chapterHandled = storyosEditorProps(LEFT).handleKeyDown(editor!.view, new KeyboardEvent("keydown", { key: "Backspace" }));
    await applyTrustedInput({ operation: "backspace" });
  });
  expect({ chapterHandled, ...changed })
    .toEqual({ chapterHandled: false, chapter: ["", "Body"], candidates: [""], captured: [`candidate ${FIRST}`] });
});

it("cut from Chapter text into a candidate removes and copies only the Chapter text", async () => {
  expect(await edit(BLOCK, 3, 12, cut)).toEqual({ chapter: ["He", "World"], candidates: ["Candidate"],
    selection: { anchor: 3, head: 3 }, captured: ["chapter replace_block_selection"] });
  expect(await navigator.clipboard.readText()).toBe("llo");
});

it("a multi-line paste from Chapter text into a candidate keeps the caret in the Chapter text", async () => {
  // The candidate follows its target block, so the new block B comes after it. The caret is at the end of B.
  const { captured, ...changed } = await edit(BLOCK, 3, 12, paste("A\nB"));
  expect({ changed, captured: captured.length }).toEqual({ changed: { chapter: ["HeA", "B", "World"],
    candidates: ["Candidate"], selection: { anchor: 18, head: 18 } }, captured: 1 });
});

it("Enter from Chapter text into a candidate breaks only the Chapter line, and the candidate stays after its block",
  async () => {
    const { captured, ...changed } = await edit(BLOCK, 3, 12, () => applyTrustedInput({ operation: "enter" }));
    expect({ changed, captured: captured.length }).toEqual({ changed: { chapter: ["He", "", "World"],
      candidates: ["Candidate"], selection: { anchor: 16, head: 16 } }, captured: 1 });
  });

it("typing over two candidates changes only the first candidate", async () => {
  expect(await edit(TWO, 9, 14, type("X"))).toEqual({ chapter: ["Hello"], candidates: ["OX", "Two"],
    selection: { anchor: 10, head: 10 }, captured: [`candidate ${FIRST}`] });
});

it("a crossing selection keeps both references for the Agent, and an edit changes only its first owner", async () => {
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
    .toEqual({ chapter: ["HeX", "World"], candidate: references[1], captured: ["chapter replace_block_selection"] });
});

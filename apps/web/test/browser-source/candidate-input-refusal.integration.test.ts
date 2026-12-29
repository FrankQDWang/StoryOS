import { act, createElement, Fragment, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterAll, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import type { ApplyAuthorEditRequest, FirstLine } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ArrivalSink } from "../../src/arrival-input.ts";
import type { BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import { pageWriting } from "./page-writing.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import type { EditLimit } from "../../src/author-edit-limit.ts";
import { ManuscriptEditor } from "../../src/manuscript-editor.tsx";
import { MAC } from "../../src/manuscript-tiptap-adapter.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { baseColour } from "./base-colour.ts";
import { BLOCK_IDS, blocks, candidateOf, loadWorkspaceStyles, showEditor, unmountEditor }
  from "./manuscript-editor-harness.ts";
import { candidateFor, openBlocksWorkspace, proposalTransport, renderTab, SECOND_BLOCK, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";
import { revisedResponse } from "./revised-response.ts";
import { PROJECT, jsonResponse } from "./scenario.ts";

// #2358 (ADR 0125): a paragraph with an open candidate takes no input, and its card gives the reason.

const [width, height] = [innerWidth, innerHeight];
beforeAll(loadWorkspaceStyles);
afterAll(async () => { await page.viewport(width, height); });

const SENTENCE = "请先接受或拒绝。";
const INPUT = "请先完成当前输入。";
const P = `/api/v1/projects/${PROJECT}`;
const AUTHOR_EDIT = `POST ${P}/manuscript/author-edits`;
/** The requests that get no answer. */
const HELD = new Set([AUTHOR_EDIT]);

/** The Proposal of the workspace on the Block `blockId`: a change, or a removal of the Block (ADR 0116). */
function proposalOf(workspace: EditorReadyState, kind: "change" | "removal", blockId: string): Proposal {
  const proposal = candidateFor(workspace);
  return { ...proposal, manuscript_block_id: blockId, ...kind === "removal" ? { candidate_text: "" } : {},
    operations: proposal.operations.map((operation) => ({ ...operation, manuscript_block_id: blockId,
      ...kind === "removal" ? { operation_kind: "removal", candidate_text: "", explanation: "重复。" } : {} })) } as Proposal;
}

type Writing = ReturnType<typeof pageWriting>;
type Tab = { host: HTMLElement; editor: HTMLElement; routes: string[]; edits: ApplyAuthorEditRequest[];
  writing: () => Writing; failures: unknown[]; workspace: EditorReadyState; limits: (EditLimit | undefined)[] };

/**
 * Opens the Chapter `Base` / `Second`, or with the paragraphs `texts`, with the candidate of `kind` on `Base`, or on
 * `Second` for `target` 1, in a Proposal of `proposalKind`, and runs
 * `check`. The fake Server answers the reads of the Proposal, and it holds each Author Edit. `routes`
 * gets each request other than the reads.
 */
async function withCandidate(kind: "change" | "removal", check: (tab: Tab) => Promise<void>, target: 0 | 1 = 0,
  texts?: string[], proposalKind = "block_edit", firstLines: readonly (FirstLine | undefined)[] = []) {
  const test = await openBlocksWorkspace(2, texts, firstLines);
  const proposal = { ...proposalOf(test.workspace, kind, test.workspace.session.base_snapshot.materialized_revision.blocks[target]!
    .manuscript_block_id), kind: proposalKind };
  const routes: string[] = [];
  const edits: ApplyAuthorEditRequest[] = [];
  const unknown: string[] = [];
  const transport = proposalTransport(test.workspace, proposal, { proposals: [proposal], completeness: "complete" },
    async (input, init) => {
      const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
      routes.push(route);
      if (!HELD.has(route)) unknown.push(route);
      if (route === AUTHOR_EDIT && typeof init?.body === "string") edits.push(JSON.parse(init.body));
      return new Promise<Response>(() => {});
    });
  let writing: Writing | undefined;
  const limits: (EditLimit | undefined)[] = [];
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
      decisionId: proposal.source.decision_id }], transport.fetchImpl, undefined, (controller) => {
      writing = controller;
      return { onEditLimit: (limit: EditLimit | undefined) => { limits.push(limit); } };
    });
    try {
      const editor = tab.host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
      await expect.poll(() => [editor.getAttribute("contenteditable"),
        tab.host.querySelector(".block-proposal")?.getAttribute("data-proposal-eligibility")])
        .toEqual(["true", "eligible"]);
      await check({ host: tab.host, editor, routes, edits, writing: () => writing!, failures: tab.failures,
        workspace: test.workspace, limits });
      expect(unknown).toEqual([]);
    } finally {
      await tab.unmount(); await test.close();
    }
  });
}

/** The primitives of each edit that went to the Server. */
const sentPrimitives = ({ edits }: Tab) => edits.flatMap((edit) => edit.author_edit_units.map((unit) => unit.normalized_primitives));

/** A place in the text: a paragraph of the manuscript (0: `Base`, 1: `Second`) or the candidate text, and an offset. */
type Place = [number | "candidate", number];

const paragraph = (editor: HTMLElement, index: number) => editor.querySelectorAll<HTMLElement>(":scope > p")[index]!;
const textOf = (editor: HTMLElement, [where]: Place) => where === "candidate"
  ? editor.querySelector<HTMLElement>(".block-proposal-text")! : paragraph(editor, where);

/** Selects from `from` to `to`, as a pointer of the author does. */
async function select(editor: HTMLElement, from: Place, to: Place = from) {
  editor.focus();
  const node = (place: Place) => textOf(editor, place).firstChild ?? textOf(editor, place);
  getSelection()!.setBaseAndExtent(node(from), from[1], node(to), to[1]);
  document.dispatchEvent(new Event("selectionchange"));
  await new Promise(requestAnimationFrame);
}

/**
 * The offset of `place` in the text that an input method reads: the selected text from the start of the editor, as the
 * page gives it. It keeps the selection of the page.
 */
function imeOffset(editor: HTMLElement, place: Place): number {
  const selection = getSelection()!;
  const kept = selection.rangeCount === 0 ? undefined : selection.getRangeAt(0).cloneRange();
  const [anchor, anchorOffset, focus, focusOffset] = [selection.anchorNode, selection.anchorOffset,
    selection.focusNode, selection.focusOffset];
  const text = textOf(editor, place);
  selection.setBaseAndExtent(editor, 0, text.firstChild ?? text, place[1]);
  const offset = selection.toString().length;
  if (kept !== undefined) selection.setBaseAndExtent(anchor!, anchorOffset, focus!, focusOffset);
  return offset;
}

/** The place of a point of the page selection: the paragraph, the candidate text, or another element. */
function placeOf(editor: HTMLElement, node: Node | null, offset: number): [number | string, number] {
  const element = node instanceof Element ? node : node?.parentElement;
  const block = element?.closest("[data-manuscript-editor] > p, .block-proposal-text");
  if (block?.matches(".block-proposal-text") === true) return ["candidate", offset];
  const index = [...editor.querySelectorAll(":scope > p")].indexOf(block as HTMLElement);
  return [index < 0 ? element?.tagName ?? "none" : index, offset];
}

/** What the page shows: the text of each paragraph and of the candidate, the selection, and the sentence. */
function shown(tab: Tab) {
  const selection = getSelection()!;
  return { paragraphs: [...tab.editor.querySelectorAll(":scope > p")].map((block) => block.textContent),
    candidate: tab.editor.querySelector(".block-proposal-text")?.textContent ?? null,
    selection: [placeOf(tab.editor, selection.anchorNode, selection.anchorOffset),
      placeOf(tab.editor, selection.focusNode, selection.focusOffset)],
    save: tab.writing().snapshot().projection.save_state,
    sentence: tab.host.querySelector("[data-proposal-input-refused]")?.textContent ?? null };
}

const sentenceShown = (tab: Tab) => expect.poll(() =>
  tab.host.querySelector("[data-proposal-input-refused]")?.textContent ?? null).toBe(SENTENCE);

/** Pastes, cuts, or drops `text` with an event of the page, and gives the text that the event wrote to the clipboard. */
function clipboard(editor: HTMLElement, type: "paste" | "cut" | "drop", text = "雨", at?: Place, html?: string): string {
  const data = new DataTransfer();
  if (type !== "cut") data.setData("text/plain", text);
  if (html !== undefined) data.setData("text/html", html);
  if (type === "drop") {
    const box = textOf(editor, at!).getBoundingClientRect();
    editor.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data,
      clientX: box.right - 2, clientY: box.top + box.height / 2 }));
  } else {
    editor.dispatchEvent(new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: data }));
  }
  return type === "cut" ? data.getData("text/plain") : "";
}

const letter = async () => { await applyTrustedInput({ operation: "insert_text", text: "x" }); };
const key = (name: string) => async () => { await userEvent.keyboard(name); };
const selectAll = async () => { await applyTrustedInput({ operation: "select_all" }); };

/**
 * The inputs that each name the paragraph with the candidate: `Base`, or `Second` for `target` 1. A row with
 * `candidate` needs the candidate text of a change.
 */
const INPUTS: { input: string; from: Place; to?: Place; before?: () => Promise<void>; candidate?: true; target?: 1;
  firstLines?: (FirstLine | undefined)[]; act: (editor: HTMLElement) => Promise<string | void> }[] = [
  { input: "a letter", from: [0, 4], act: letter },
  { input: "Enter", from: [0, 2], act: key("{Enter}") },
  { input: "Shift-Enter", from: [0, 2], act: key("{Shift>}{Enter}{/Shift}") },
  { input: "Backspace in the text", from: [0, 4], act: key("{Backspace}") },
  { input: "Delete in the text", from: [0, 0], act: key("{Delete}") },
  { input: "a paste", from: [0, 4], act: async (editor) => clipboard(editor, "paste") },
  { input: "a paste of the same text over the paragraph", from: [0, 0], to: [0, 4],
    act: async (editor) => clipboard(editor, "paste", "Base") },
  { input: "a cut", from: [0, 1], to: [0, 3], act: async (editor) => clipboard(editor, "cut") },
  { input: "a drop in the paragraph, with the caret in the next paragraph", from: [1, 2],
    act: async (editor) => clipboard(editor, "drop", "雨", [0, 4]) },
  // The first line is an edit of the paragraph with the candidate; the next paragraph shows flush, so Backspace joins.
  { input: "Backspace at the start of the paragraph", from: [0, 0], act: key("{Backspace}") },
  { input: "Tab at the start of the paragraph", from: [0, 0], firstLines: ["flush"], act: key("{Tab}") },
  { input: "Backspace at the start of the next paragraph", from: [1, 0], firstLines: [undefined, "flush"],
    act: key("{Backspace}") },
  { input: "Delete at the end of the paragraph", from: [0, 4], act: key("{Delete}") },
  { input: "Delete at the end of the paragraph before the paragraph", target: 1, from: [0, 4], act: key("{Delete}") },
  { input: "a letter over the edge of the paragraph", from: [0, 2], to: [1, 3], act: letter },
  { input: "a letter from the end of the paragraph", from: [0, 4], to: [1, 3], act: letter },
  { input: "a paste over the edge of the paragraph", from: [0, 2], to: [1, 3],
    act: async (editor) => clipboard(editor, "paste") },
  { input: "Backspace over the edge of the paragraph", from: [0, 2], to: [1, 3], act: key("{Backspace}") },
  { input: "a paste after ⌘A", from: [1, 2], before: selectAll, act: async (editor) => clipboard(editor, "paste") },
  { input: "a formatted paste after ⌘A", from: [1, 2], before: selectAll,
    act: async (editor) => clipboard(editor, "paste", "雨", undefined, "<b>雨</b>") },
  { input: "a letter after ⌘A", from: [1, 2], before: selectAll, act: letter },
  { input: "a cut after ⌘A", from: [1, 2], before: selectAll, act: async (editor) => clipboard(editor, "cut") },
  { input: "Enter after ⌘A", from: [1, 2], before: selectAll, act: key("{Enter}") },
  { input: "Backspace after ⌘A", from: [1, 2], before: selectAll, act: key("{Backspace}") },
  { input: "Enter from the paragraph into its candidate text", from: [0, 2], to: ["candidate", 3], candidate: true,
    act: key("{Enter}") },
  { input: "a paste from the paragraph into its candidate text", from: [0, 2], to: ["candidate", 3], candidate: true,
    act: async (editor) => clipboard(editor, "paste", "雨\n夜") },
  { input: "a cut from the paragraph into its candidate text", from: [0, 2], to: ["candidate", 3], candidate: true,
    act: async (editor) => clipboard(editor, "cut") },
  { input: "a letter from the candidate text into the paragraph", from: ["candidate", 3], to: [0, 2],
    candidate: true, act: letter },
];

for (const kind of ["change", "removal"] as const) {
  it(`refuses each input that names a paragraph with an open ${kind} candidate, with no request, no move of the text `
    + "and the selection, no write of the clipboard, and the reason on the card", async () => {
    const results: Record<string, unknown> = {};
    const rows = INPUTS.filter((row) => kind === "change" || row.candidate !== true);
    for (const { input, from, to, before: prepare, act: run, target = 0, firstLines } of rows) {
      await withCandidate(kind, async (tab) => {
        await select(tab.editor, from, to);
        await prepare?.();
        const before = shown(tab);
        let written: string | void = "";
        await act(async () => { written = await run(tab.editor) ?? ""; });
        await sentenceShown(tab);
        await new Promise(requestAnimationFrame);
        results[input] = { change: { ...shown(tab), sentence: before.sentence }, sentence: shown(tab).sentence,
          written, routes: tab.routes, failures: tab.failures };
        results[`${input} before`] = before;
      }, target, undefined, undefined, firstLines);
    }
    expect(results).toEqual(Object.fromEntries(rows.flatMap(({ input }) => [[input, { change: results[`${input} before`],
      sentence: SENTENCE, written: "", routes: [], failures: [] }], [`${input} before`, results[`${input} before`]]])));
  });
}

/** The page selection, as places. */
const selectionPlaces = (editor: HTMLElement) => {
  const selection = getSelection()!;
  return [placeOf(editor, selection.anchorNode, selection.anchorOffset),
    placeOf(editor, selection.focusNode, selection.focusOffset)];
};

/** The compositions that each start over a selection that names the paragraph with the candidate, `target`. */
const COMPOSITIONS: { start: string; target: 0 | 1; from: Place; to?: Place; before?: () => Promise<void>; candidate?: true;
  ime?: [Place, Place] }[] = [
  { start: "the caret in the paragraph", target: 0, from: [0, 4] },
  { start: "a selection in the paragraph", target: 0, from: [0, 1], to: [0, 3] },
  { start: "a selection from the paragraph into the next paragraph", target: 0, from: [0, 2], to: [1, 3] },
  { start: "a selection from the paragraph above into the paragraph", target: 1, from: [0, 2], to: [1, 3] },
  { start: "a selection from the paragraph into its candidate text", target: 0, from: [0, 2], to: ["candidate", 3],
    candidate: true },
  { start: "the text of the Chapter after ⌘A", target: 0, from: [1, 2], before: selectAll, ime: [[0, 0], [1, 6]] },
  // The input method moves the selection of the page before the editor reads it.
  { start: "a selection of the input method in the paragraph, with the caret in the next paragraph", target: 0,
    from: [1, 2], ime: [[0, 1], [0, 3]] },
];

// The input method of the test replaces the range of its offsets, so the composition starts over that range.
for (const kind of ["change", "removal"] as const) {
  it(`refuses an IME composition that starts over a selection that names a paragraph with an open ${kind} candidate, `
    + "and leaves no text, the start selection, and no open composition", async () => {
    const results: Record<string, unknown> = {};
    const rows = COMPOSITIONS.filter((row) => kind === "change" || row.candidate !== true);
    for (const { start, target, from, to = from, before: prepare, ime } of rows) {
      const [imeFrom, imeTo]: [Place, Place] = ime ?? [from, to];
      await withCandidate(kind, async (tab) => {
        await select(tab.editor, from, to);
        await prepare?.();
        const before = shown(tab);
        let atStart: unknown[] = [];
        tab.editor.addEventListener("compositionstart", () => { atStart = selectionPlaces(tab.editor); },
          { capture: true, once: true });
        await applyImeComposition({ text: "zhong", replacementStart: imeOffset(tab.editor, imeFrom),
          replacementEnd: imeOffset(tab.editor, imeTo), selectionStart: 5, selectionEnd: 5 });
        const open = tab.writing().hasIncompleteInput();
        await applyTrustedInput({ operation: "insert_text", text: "中" });
        await sentenceShown(tab);
        await new Promise(requestAnimationFrame);
        const tiptap: { view: { composing: boolean } } = Reflect.get(tab.editor, "editor");
        results[start] = { open, blocks: atStart.map((place) => (place as unknown[])[0]),
          after: { ...shown(tab), selection: undefined }, selection: selectionPlaces(tab.editor),
          composing: tiptap.view.composing || tab.writing().hasIncompleteInput(), routes: tab.routes };
        results[`${start} start`] = { before: { ...before, selection: undefined }, atStart };
      }, target);
    }
    expect(results).toEqual(Object.fromEntries(rows.flatMap(({ start, from, to = from, ime }) => {
      const [imeFrom, imeTo]: [Place, Place] = ime ?? [from, to];
      const { before, atStart } = results[`${start} start`] as { before: unknown; atStart: unknown };
      return [[start, { open: true, blocks: [imeFrom[0], imeTo[0]], after: { ...before as object, sentence: SENTENCE },
        selection: atStart, composing: false,
        routes: [] }], [`${start} start`, results[`${start} start`]]];
    })));
  });
}

it("keeps a refused composition as open input, so a click on 接受 during it shows that the input is not complete",
  async () => {
    await withCandidate("change", async (tab) => {
      await select(tab.editor, [0, 4]);
      const at = imeOffset(tab.editor, [0, 4]);
      await applyImeComposition({ text: "zhong", replacementStart: at, replacementEnd: at, selectionStart: 5,
        selectionEnd: 5 });
      const open = tab.writing().hasIncompleteInput();
      const accept = [...tab.host.querySelectorAll<HTMLButtonElement>(".block-proposal button")]
        .find((button) => button.textContent === "接受")!;
      await act(async () => { accept.click(); });
      await expect.poll(() => tab.host.querySelector("[data-proposal-decision]")?.textContent ?? null).toBe(INPUT);
      expect({ open, paragraphs: shown(tab).paragraphs, routes: tab.routes })
        .toEqual({ open: true, paragraphs: ["Basezhong", "Second"], routes: [] });
    });
  });

it("takes a composition in the next paragraph after Esc in a refused composition", async () => {
  await withCandidate("change", async (tab) => {
    await select(tab.editor, [0, 4]);
    const at = imeOffset(tab.editor, [0, 4]);
    await applyImeComposition({ text: "zhong", replacementStart: at, replacementEnd: at, selectionStart: 5,
      selectionEnd: 5 });
    await applyImeComposition({ operation: "cancel" });
    await sentenceShown(tab);
    const cancelled = { paragraphs: shown(tab).paragraphs, open: tab.writing().hasIncompleteInput() };
    await select(tab.editor, [1, 6]);
    const end = imeOffset(tab.editor, [1, 6]);
    await applyImeComposition({ text: "zhong", replacementStart: end, replacementEnd: end, selectionStart: 5,
      selectionEnd: 5 });
    await applyTrustedInput({ operation: "insert_text", text: "中" });
    // The offsets of the input method of the test are not those of the page, so the test reads only the Block.
    await expect.poll(() => sentPrimitives(tab).map((primitives) => primitives.map((primitive) =>
      "manuscript_block_id" in primitive && "text" in primitive
        ? [primitive.kind, primitive.manuscript_block_id, primitive.text] : primitive.kind)))
      .toEqual([[["replace_block_selection", SECOND_BLOCK, "中"]]]);
    expect({ cancelled, paragraphs: shown(tab).paragraphs.map((text) => text?.replace("中", "")),
      composed: paragraph(tab.editor, 1).textContent?.includes("中") }).toEqual({
      cancelled: { paragraphs: ["Base", "Second"], open: false }, paragraphs: ["Base", "Second"], composed: true });
  });
});

it("takes a composition from the candidate text into the next paragraph as an edit of the candidate text only",
  async () => {
    await withCandidate("change", async (tab) => {
      const candidate = shown(tab).candidate!;
      await select(tab.editor, ["candidate", 2], [1, 3]);
      const [from, to] = [imeOffset(tab.editor, ["candidate", 2]), imeOffset(tab.editor, [1, 3])];
      await applyImeComposition({ text: "zhong", replacementStart: from, replacementEnd: to, selectionStart: 5,
        selectionEnd: 5 });
      await applyTrustedInput({ operation: "insert_text", text: "中" });
      await expect.poll(() => tab.edits.map((edit) => edit.proposal_target?.proposal_id))
        .toEqual([candidateFor(tab.workspace).proposal_id]);
      // The caret is after the composed text, in the candidate text.
      expect({ ...shown(tab), save: undefined }).toEqual({ paragraphs: ["Base", "Second"],
        candidate: `${candidate.slice(0, 2)}中`, selection: [["candidate", 3], ["candidate", 3]], save: undefined,
        sentence: null });
    });
  });

it("keeps a letter in the other paragraph as one edit of that paragraph with no Proposal head, with no reason on the "
  + "card", async () => {
  await withCandidate("change", async (tab) => {
    await select(tab.editor, [1, 6]);
    await letter();
    await expect.poll(() => tab.edits.length).toBe(1);
    const [edit] = tab.edits;
    expect({ routes: tab.routes, heads: edit!.expected_proposal_head_revision_ids, target: edit!.proposal_target,
      sent: sentPrimitives(tab), ...shown(tab), selection: undefined, save: undefined })
      .toEqual({ routes: [AUTHOR_EDIT], heads: [], target: undefined,
        sent: [[{ kind: "replace_block_selection", manuscript_block_id: SECOND_BLOCK, from: 6, to: 6, text: "x" }]],
        paragraphs: ["Base", "Secondx"], candidate: shown(tab).candidate, selection: undefined, save: undefined,
        sentence: null });
  });
});

// A sibling after the editor gets its layout effects after those of the editor, and before each passive effect.
function Probe({ run }: { run: () => void }) {
  useLayoutEffect(run, [run]);
  return null;
}

// A render from before a letter must not put the earlier text back: the caret would then stay before the letter.
it("keeps a letter in a candidate that comes between a render and its passive effects, and the next letter follows it", async () => {
  const test = await openBlocksWorkspace();
  const failures: unknown[] = [];
  const later = "018f0000-0000-7001-8000-000000262811";
  let saves = 0;
  const writing = pageWriting({ workspace: test.workspace, baseUrl: location.origin,
    fetchImpl: async (_input, init) => (saves += 1) > 1 ? new Promise(() => {})
      : jsonResponse(await revisedResponse(JSON.parse(String(init?.body)), init, later, "1", test.workspace.session)),
    onFailure: (error) => { failures.push(error); } });
  const base = test.workspace.session.base_snapshot.materialized_revision.blocks;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const card = candidateOf(base[0]!.manuscript_block_id, "新的甲。");
  const show = (text: string, revisionId: string, run: () => void) => createElement(Fragment, null,
    createElement(ManuscriptEditor, { blocks: base, editable: true, openCandidates: [], writing,
      proposals: [{ ...card, text, revisionId }] }), createElement(Probe, { run }));
  const view = () => (host.querySelector("[data-manuscript-editor]") as HTMLElement & { editor: Editor }).editor.view;
  const text = () => host.querySelector(".block-proposal-text")!.textContent;
  try {
    await withActEnvironment(async () => {
      await act(async () => { root.render(show("新的甲。", card.revisionId, () => {})); });
      let end = 0;
      view().state.doc.forEach((node, position) => { if (node.type.name === "blockProposal") end = position + node.nodeSize - 1; });
      view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, end)));
      view().dispatch(view().state.tr.insertText("零"));
      await expect.poll(() => writing.snapshot().settlements).toBe(1);
      // The save of this letter settled, so the card has a later Revision.
      await act(async () => { root.render(show("新的甲。零", later, () => { view().dispatch(view().state.tr.insertText("一")); })); });
      expect(text()).toBe("新的甲。零一");
      await act(async () => { root.render(show("新的甲。零一", later, () => {})); });
      view().dispatch(view().state.tr.insertText("二"));
    });
    expect([text(), failures]).toEqual(["新的甲。零一二", []]);
  } finally {
    root.unmount();
    host.remove();
    writing.close();
    await test.close();
  }
});

it("refuses Enter in a paragraph whose candidate opens in the same commit, before the passive effects", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const card = candidateOf(BLOCK_IDS[0]!, "新的甲。");
  const show = (openCandidates: { blockId: string; proposalId: string; operationId: string }[], run: () => void) =>
    createElement(Fragment, null, createElement(ManuscriptEditor, { blocks: blocks("甲。", "乙。"), editable: true,
      proposals: [card], openCandidates }), createElement(Probe, { run }));
  try {
    await withActEnvironment(async () => {
      await act(async () => { root.render(show([], () => {})); });
      await act(async () => {
        root.render(show([{ blockId: card.blockId, proposalId: card.proposalId, operationId: card.operationId }],
          () => {
            const { view } = (host.querySelector("[data-manuscript-editor]") as HTMLElement & { editor: Editor }).editor;
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
            view.someProp("handleKeyDown", (handle) => handle(view, new KeyboardEvent("keydown",
              { key: "Enter", bubbles: true, cancelable: true })));
          }));
      });
    });
    expect({ paragraphs: [...host.querySelectorAll("[data-manuscript-editor] > p")].map((block) =>
      block.textContent), sentence: host.querySelector("[data-proposal-input-refused]")?.textContent })
      .toEqual({ paragraphs: ["甲。", "乙。"], sentence: SENTENCE });
  } finally {
    await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
    host.remove();
  }
});

it("keeps the text and the selection at Backspace at the start and Delete at the end of the candidate text, with no "
  + "stored input and no reason", async () => {
  const results: Record<string, unknown> = {};
  for (const [name, edge] of [["Backspace at the start", "{Backspace}"], ["Delete at the end", "{Delete}"]] as const) {
    await withCandidate("change", async (tab) => {
      const end = tab.editor.querySelector(".block-proposal-text")!.textContent!.length;
      await select(tab.editor, ["candidate", name === "Delete at the end" ? end : 0]);
      const before = shown(tab);
      await userEvent.keyboard(edge);
      await new Promise(requestAnimationFrame);
      const after = shown(tab);
      // A letter in the other paragraph goes in the next request, with each stored input before it.
      await select(tab.editor, [1, 6]);
      await letter();
      await expect.poll(() => tab.edits.length).toBe(1);
      results[name] = { before, after, sent: sentPrimitives(tab) };
    });
  }
  const letterInSecond = [[{ kind: "replace_block_selection", manuscript_block_id: SECOND_BLOCK, from: 6, to: 6,
    text: "x" }]];
  expect(results).toEqual(Object.fromEntries(Object.entries(results).map(([name, result]) => [name,
    { before: (result as { before: unknown }).before, after: (result as { before: unknown }).before,
      sent: letterInSecond }])));
});

it("keeps a letter in the candidate text, with no reason on the card", async () => {
  await withCandidate("change", async (tab) => {
    await select(tab.editor, ["candidate", 5]);
    await applyTrustedInput({ operation: "insert_text", text: "y" });
    await expect.poll(() => shown(tab).candidate?.slice(0, 6)).toBe("Guardy");
    expect({ sentence: shown(tab).sentence, base: paragraph(tab.editor, 0).textContent })
      .toEqual({ sentence: null, base: "Base" });
  });
});

// A move names the Block that the Server sees move: the first Block whose place changes (manuscript-doc.ts).
it("refuses ⌘⌥1, ⌘↑, and ⌘↓ that name a paragraph with an open candidate, with the reason on the card, and takes ⌘↓ "
  + "that names only the next paragraph", async () => {
  const kinds = (tab: Tab) => [...tab.editor.querySelectorAll(":scope > :is(p, h1)")].map((block) =>
    `${block.tagName}:${block.textContent}`);
  const results: Record<string, unknown> = {};
  for (const [name, operation, at, target] of [
    ["⌘⌥1 in the paragraph", "retype_block", 0, 0],
    ["⌘↑ in the paragraph", "move_block_up", 1, 1],
    ["⌘↓ in the paragraph above", "move_block_down", 0, 1],
  ] as const) {
    await withCandidate("change", async (tab) => {
      await select(tab.editor, [at, 2]);
      await applyTrustedInput({ operation });
      await sentenceShown(tab);
      results[name] = { blocks: kinds(tab), routes: tab.routes };
    }, target);
  }
  await withCandidate("change", async (tab) => {
    await select(tab.editor, [0, 2]);
    await applyTrustedInput({ operation: "move_block_down" });
    await expect.poll(() => tab.edits.length).toBe(1);
    results["⌘↓ in the paragraph"] = { blocks: kinds(tab), sentence: shown(tab).sentence,
      sent: sentPrimitives(tab) };
  });
  const unchanged = { blocks: ["P:Base", "P:Second"], routes: [] };
  expect(results).toEqual({ "⌘⌥1 in the paragraph": unchanged, "⌘↑ in the paragraph": unchanged,
    "⌘↓ in the paragraph above": unchanged, "⌘↓ in the paragraph": { blocks: ["P:Second", "P:Base"], sentence: null,
      sent: [[{ kind: "move_block", manuscript_block_id: SECOND_BLOCK, to_index: 0 }]] } });
});

it("refuses a letter in an empty paragraph and in a small heading with an open candidate, and Backspace at the start "
  + "of a paragraph with an open candidate", async () => {
  const results: Record<string, unknown> = {};
  for (const [name, shownBlocks, target, at, input] of [
    ["an empty paragraph", blocks("", "乙。"), 0, 0, letter],
    ["a small heading", blocks({ heading: "甲" }, "乙。"), 0, 1, letter],
    ["Backspace at the start", blocks("甲。", "乙。"), 1, 0, key("{Backspace}")],
  ] as const) {
    const view = await showEditor(shownBlocks, { proposals: [candidateOf(BLOCK_IDS[target]!, "新的。")] });
    try {
      const block = view.editor.querySelectorAll(":scope > :is(p, h1)")[target]!;
      view.editor.focus();
      getSelection()!.setBaseAndExtent(block.firstChild ?? block, at, block.firstChild ?? block, at);
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise(requestAnimationFrame);
      await input();
      await expect.poll(() => view.editor.querySelector("[data-proposal-input-refused]")?.textContent).toBe(SENTENCE);
      results[name] = [...view.editor.querySelectorAll(":scope > :is(p, h1)")].map((item) => item.textContent);
    } finally {
      await unmountEditor();
    }
  }
  expect(results).toEqual({ "an empty paragraph": ["", "乙。"], "a small heading": ["甲", "乙。"],
    "Backspace at the start": ["甲。", "乙。"] });
});

/** The delete keys with a modifier of the keymap of TipTap, with their direction, and Shift-Delete of the page. */
const MODIFIED_DELETIONS: (readonly [string, string, "backward" | "forward"])[] = [
  ["Shift-Backspace", "{Shift>}{Backspace}{/Shift}", "backward"],
  ["Mod-Backspace", MAC ? "{Meta>}{Backspace}{/Meta}" : "{Control>}{Backspace}{/Control}", "backward"],
  ["Shift-Delete", "{Shift>}{Delete}{/Shift}", "forward"],
  ["Mod-Delete", MAC ? "{Meta>}{Delete}{/Meta}" : "{Control>}{Delete}{/Control}", "forward"],
  ...MAC ? [["Ctrl-h", "{Control>}h{/Control}", "backward"], ["Alt-Backspace", "{Alt>}{Backspace}{/Alt}", "backward"],
    ["Ctrl-d", "{Control>}d{/Control}", "forward"], ["Ctrl-Alt-Backspace", "{Control>}{Alt>}{Backspace}{/Alt}{/Control}",
      "forward"], ["Alt-Delete", "{Alt>}{Delete}{/Alt}", "forward"], ["Alt-d", "{Alt>}d{/Alt}", "forward"]] as const : [],
];

/** Runs `keys` after `prepare` in a tab, and gives what the page shows before and after, the requests, and the failures. */
async function refusal(tab: Tab, keys: string, prepare: () => Promise<void>) {
  await prepare();
  const before = shown(tab);
  await userEvent.keyboard(keys);
  await sentenceShown(tab);
  await new Promise(requestAnimationFrame);
  return { change: { ...shown(tab), sentence: before.sentence }, before, routes: tab.routes, failures: tab.failures };
}

it("refuses each delete key with a modifier at the edge of the paragraph next to a paragraph with an open candidate, "
  + "with no move of the text and the selection", async () => {
  const results: Record<string, unknown> = {};
  for (const [name, keys, direction] of MODIFIED_DELETIONS) {
    // A backward key at the start of `Second` names `Base`, and a forward key at the end of `Base` names `Second`.
    await withCandidate("change", async (tab) => {
      results[name] = await refusal(tab, keys, () => select(tab.editor, direction === "backward" ? [1, 0] : [0, 4]));
    }, direction === "backward" ? 0 : 1);
  }
  expect(results).toEqual(Object.fromEntries(MODIFIED_DELETIONS.map(([name]) => [name, { change: (results[name] as {
    before: unknown }).before, before: (results[name] as { before: unknown }).before, routes: [], failures: [] }])));
});

// After ⌘A the first owner of a Chapter that starts with an empty paragraph is the candidate text of that paragraph,
// and the tab takes input in the candidate text.
it("refuses each delete key with a modifier after ⌘A in a Chapter that starts with an empty paragraph with an open "
  + "candidate, with no move of the candidate text and the selection", async () => {
  const results: Record<string, unknown> = {};
  for (const [name, keys] of MODIFIED_DELETIONS) {
    await withCandidate("change", async (tab) => {
      results[name] = await refusal(tab, keys, async () => {
        await select(tab.editor, [1, 2]);
        await selectAll();
      });
    }, 0, ["", "Second"]);
  }
  expect(results).toEqual(Object.fromEntries(MODIFIED_DELETIONS.map(([name]) => [name, { change: (results[name] as {
    before: unknown }).before, before: (results[name] as { before: unknown }).before, routes: [], failures: [] }])));
});

// The rows of the keys of a Mac above run when the platform of the browser is a Mac.
it("reads a Mac from the platform of the browser", () => {
  expect(MAC).toBe(/^(Mac|iPhone|iPad|iPod)/.test(navigator.platform));
});

// On a Dvorak layout the physical H key gives the key "d", and the physical D key gives "e". The keymap reads Ctrl-d, a
// forward deletion on a Mac, and Ctrl-e, which deletes nothing. Only the row of Ctrl-e tells a match by the key from a
// match by the physical key: the transaction filter also refuses the join of Ctrl-d. On a Mac the keymap takes Ctrl-e
// (the end of the line), so only the sentence tells the rows apart.
it("reads a deletion key by its key, not by the physical key, at the end of the paragraph before a paragraph with an "
  + "open candidate", async () => {
  const results: Record<string, unknown> = {};
  for (const [name, init, refused] of [["Ctrl-d on the physical H key", { key: "d", code: "KeyH" }, MAC],
    ["Ctrl-e on the physical D key", { key: "e", code: "KeyD" }, false]] as const) {
    await withCandidate("change", async (tab) => {
      await select(tab.editor, [0, 4]);
      const key = new KeyboardEvent("keydown", { ...init, ctrlKey: true, bubbles: true, cancelable: true });
      tab.editor.dispatchEvent(key);
      if (refused) await sentenceShown(tab);
      else await new Promise(requestAnimationFrame);
      results[name] = { sentence: shown(tab).sentence, paragraphs: shown(tab).paragraphs };
    }, 1);
  }
  expect(results).toEqual({
    "Ctrl-d on the physical H key": { sentence: MAC ? SENTENCE : null, paragraphs: ["Base", "Second"] },
    "Ctrl-e on the physical D key": { sentence: null, paragraphs: ["Base", "Second"] },
  });
});

it("takes ⌥⇧D, a letter on a Mac, at the end of the paragraph before a paragraph with an open candidate", async () => {
  await withCandidate("change", async (tab) => {
    await select(tab.editor, [0, 4]);
    let taken: boolean | undefined;
    const listen = (event: KeyboardEvent) => { if (event.code === "KeyD") taken = !event.defaultPrevented; };
    document.addEventListener("keydown", listen);
    try {
      await userEvent.keyboard("{Alt>}{Shift>}D{/Shift}{/Alt}");
    } finally {
      document.removeEventListener("keydown", listen);
    }
    await new Promise(requestAnimationFrame);
    expect({ taken, sentence: shown(tab).sentence }).toEqual({ taken: true, sentence: null });
  }, 1);
});

// A forward deletion with no key of the keymap, for example Ctrl-k on a Mac or a soft keyboard, gets only this check.
it("cancels a forward deletion of the page at the end of the paragraph before a paragraph with an open candidate",
  async () => {
  await withCandidate("change", async (tab) => {
    await select(tab.editor, [0, 4]);
    const before = shown(tab);
    const input = new InputEvent("beforeinput", { inputType: "deleteContentForward", bubbles: true, cancelable: true });
    tab.editor.dispatchEvent(input);
    await sentenceShown(tab);
    expect({ cancelled: input.defaultPrevented, shown: { ...shown(tab), sentence: before.sentence } })
      .toEqual({ cancelled: true, shown: before });
  }, 1);
});

// The Server counts a Proposal that is not a Block edit as a head of each Author Edit of its Chapter (ADR 0158).
it("refuses a letter in each paragraph of the Chapter of an open Reversal Proposal, with the reason on its card",
  async () => {
  const results: Record<string, unknown> = {};
  // The card is at the first paragraph, and the second paragraph has no card. Each paragraph has its own tab, so each
  // shows the sentence from none.
  for (const place of [[0, 2], [1, 6]] satisfies Place[]) {
    await withCandidate("change", async (tab) => {
      await select(tab.editor, place);
      const before = shown(tab);
      await letter();
      await sentenceShown(tab);
      results[place[0]] = { sentence: before.sentence, shown: { ...shown(tab), sentence: before.sentence },
        routes: tab.routes, before };
    }, 0, undefined, "reversal");
  }
  const before = (name: string) => (results[name] as { before: unknown } | undefined)?.before;
  expect(results).toEqual(Object.fromEntries(["0", "1"].map((name) => [name,
    { sentence: null, shown: before(name), routes: [], before: before(name) }])));
});

/** A card with 接受, 拒绝, and 复制 on the first Block. */
const cardOf = (removal: boolean, id = BLOCK_IDS[0]!): BlockProposalProjection => ({ ...candidateOf(BLOCK_IDS[0]!, "新的甲。"),
  proposalId: id, operationId: id, rejectEligible: true, copyEligible: !removal,
  ...removal ? { removal: true, text: "", explanation: "重复。" } : {} });

// At 1000 px the text of the manuscript is at its narrowest.
for (const kind of ["change", "removal"] as const) {
  it(`shows the reason of the ${kind} card at 1000 px in one line of 12 px muted UI text after its `
    + `${kind === "change" ? "three" : "two"} controls, `
    + "in its row of 40 px, with no move of the text", async () => {
    await page.viewport(1000, 860);
    await expect.poll(() => innerWidth).toBe(1000);
    const view = await showEditor(blocks("甲。", "乙。"), { proposals: [cardOf(kind === "removal")] });
    try {
      const row = () => view.editor.querySelector<HTMLElement>(".proposal-actions")!;
      const tops = () => [paragraph(view.editor, 0), paragraph(view.editor, 1)].map((block) =>
        Math.round(block.getBoundingClientRect().top));
      const controls = () => [...row().querySelectorAll("button")].map((button) =>
        [button.textContent, Math.round(button.getBoundingClientRect().width)]);
      const before = { tops: tops(), controls: controls() };
      await select(view.editor, [0, 2]);
      await letter();
      await expect.poll(() => view.editor.querySelector("[data-proposal-input-refused]")).not.toBeNull();
      const sentence = view.editor.querySelector<HTMLElement>("[data-proposal-input-refused]")!;
      const style = getComputedStyle(sentence);
      const ui = view.panel.appendChild(Object.assign(document.createElement("span"),
        { style: "font-family: var(--font-ui)" }));
      const font = getComputedStyle(ui).fontFamily;
      expect({ tops: tops(), controls: controls(), row: Math.round(row().getBoundingClientRect().height),
        inRow: sentence.parentElement === row(), size: style.fontSize, colour: style.color, font: style.fontFamily,
        wrap: style.whiteSpace, margin: style.margin, hidden: sentence.getAttribute("aria-hidden"),
        lines: Math.round(sentence.getBoundingClientRect().height / parseFloat(style.lineHeight)),
        inside: sentence.getBoundingClientRect().right <= row().getBoundingClientRect().right })
        .toEqual({ ...before, row: 40, inRow: true, size: "12px", colour: baseColour("--muted"),
          font, wrap: "nowrap", margin: "0px", hidden: "true", lines: 1, inside: true });
      expect(before.controls.map(([label]) => label))
        .toEqual(kind === "change" ? ["接受", "拒绝", "复制"] : ["接受", "拒绝"]);
    } finally {
      await unmountEditor();
      await page.viewport(width, height);
    }
  });
}

it("announces each card one time at its first refusal, keeps the reason while its candidate is open, also when its "
  + "card goes during a save, and shows no reason on a card that opens again or that is not open", async () => {
  const other = "018f0000-0000-7001-8000-00000000c0c2";
  const first = cardOf(false);
  const second = { ...cardOf(false, other), blockId: BLOCK_IDS[1]! };
  const open = (...cards: BlockProposalProjection[]) => cards.map(({ blockId, proposalId, operationId }) =>
    ({ blockId, proposalId, operationId }));
  const view = await showEditor(blocks("甲。", "乙。", "丙。"), { proposals: [first, second] });
  try {
    const status = view.panel.querySelector<HTMLElement>(".editor-announcement[aria-live=polite]")!;
    const announced: string[] = [];
    const watch = new MutationObserver(() => { announced.push(status.textContent ?? ""); });
    watch.observe(status, { childList: true, characterData: true, subtree: true });
    const reasons = () => [...view.editor.querySelectorAll("[data-proposal-input-refused]")].map((item) =>
      item.getAttribute("data-proposal-input-refused"));
    const refuse = async (index: number) => {
      await select(view.editor, [index, 1]);
      await letter();
      await new Promise(requestAnimationFrame);
    };
    const steps: Record<string, unknown> = {};
    await refuse(0);
    await refuse(0);
    await expect.poll(reasons).toEqual([first.proposalId]);
    steps.first = [...announced];
    // During a save the page draws no card, and the candidates stay open.
    await view.render({ proposals: [], openCandidates: open(first, second) });
    await refuse(1);
    steps.saving = { reasons: reasons(), announced: [...announced] };
    await view.render({ proposals: [first, second] });
    await expect.poll(reasons).toEqual([first.proposalId, other]);
    steps.saved = [...announced];
    // An Accept closes the first candidate, and an Author Undo opens it again.
    await view.render({ proposals: [second], openCandidates: open(second) });
    await view.render({ proposals: [first, second] });
    steps.reopened = reasons();
    // A card that is not open takes input.
    await view.render({ proposals: [first, second], openCandidates: open(second) });
    await select(view.editor, [0, 1]);
    await letter();
    await expect.poll(() => paragraph(view.editor, 0).textContent).toBe("甲x。");
    watch.disconnect();
    expect({ ...steps, notOpen: reasons(), announced }).toEqual({
      first: [SENTENCE], saving: { reasons: [], announced: [SENTENCE, `${SENTENCE} `] },
      saved: [SENTENCE, `${SENTENCE} `], reopened: [other], notOpen: [other],
      announced: [SENTENCE, `${SENTENCE} `] });
  } finally {
    await unmountEditor();
  }
});

/** A sink of an Arriving Chapter that takes each input, and the state of the composition that it gets. */
function composingSink() {
  const state = { composing: false };
  const sink: ArrivalSink = { capture: () => {}, setComposing: (value) => { state.composing = value; }, fail: () => {},
    canAcceptInput: () => true, showSaving: () => {}, accepts: () => true, select: () => {},
    focus: () => {} };
  return { sink, state };
}

// The editor draws no change of the cards during a composition, because a draw replaces the composed text.
it("draws the cards again at the end of a refused composition", async () => {
  const { sink, state } = composingSink();
  const view = await showEditor(blocks("甲。", "乙。"), { proposals: [candidateOf(BLOCK_IDS[0]!, "新的甲。")] });
  try {
    await view.render({ arrival: sink });
    await select(view.editor, [0, 1]);
    await letter();
    await expect.poll(() => view.editor.querySelector("[data-proposal-input-refused]")).not.toBeNull();
    const at = imeOffset(view.editor, [0, 1]);
    await applyImeComposition({ text: "zhong", replacementStart: at, replacementEnd: at, selectionStart: 5,
      selectionEnd: 5 });
    const open = state.composing;
    // A new Revision of the Proposal changes its candidate text.
    await view.render({ arrival: sink, proposals: [{ ...candidateOf(BLOCK_IDS[0]!, "更新的甲。"),
      revisionId: "018f0000-0000-7001-8000-0000002324b9" }] });
    const during = view.editor.querySelector(".block-proposal-text")?.textContent;
    await applyTrustedInput({ operation: "insert_text", text: "中" });
    await expect.poll(() => view.editor.querySelector(".block-proposal-text")?.textContent).toBe("更新的甲。");
    expect({ open, during, composing: state.composing, paragraphs: [...view.editor.querySelectorAll(":scope > p")].map((block) =>
      block.textContent), sentence: view.editor.querySelector("[data-proposal-input-refused]")?.textContent })
      .toEqual({ open: true, during: "新的甲。", composing: false, paragraphs: ["甲。", "乙。"], sentence: SENTENCE });
  } finally {
    await unmountEditor();
  }
});

it("shows the Blocks of a new Revision that came during a refused composition after its end", async () => {
  const { sink, state } = composingSink();
  const card = candidateOf(BLOCK_IDS[0]!, "新的甲。");
  const view = await showEditor(blocks("甲。", "乙。"), { proposals: [card] });
  try {
    await view.render({ arrival: sink });
    await select(view.editor, [0, 1]);
    const at = imeOffset(view.editor, [0, 1]);
    await applyImeComposition({ text: "zhong", replacementStart: at, replacementEnd: at, selectionStart: 5,
      selectionEnd: 5 });
    const open = state.composing;
    // Another tab stored a new paragraph.
    await view.render({ arrival: sink, blocks: blocks("甲。", "乙。", "丙。") });
    await applyTrustedInput({ operation: "insert_text", text: "中" });
    await expect.poll(() => view.editor.querySelectorAll(":scope > p").length).toBe(3);
    expect({ open, composing: state.composing, paragraphs: [...view.editor.querySelectorAll(":scope > p")].map((block) =>
      block.textContent), candidate: view.editor.querySelector(".block-proposal-text")?.textContent,
      sentence: view.editor.querySelector("[data-proposal-input-refused]")?.textContent })
      .toEqual({ open: true, composing: false, paragraphs: ["甲。", "乙。", "丙。"], candidate: "新的甲。",
        sentence: SENTENCE });
  } finally {
    await unmountEditor();
  }
});

// #2389: a paste into the candidate text whose request is above the size limit of one Author Edit, or whose candidate
// text is above the limit of the Chapter, changes nothing, sends nothing, and gives its limit, which shows its sentence.
// The Local Edit Journal keeps the whole candidate text, and no Chapter of the store can have a longer one. The
// Acceptance measures the Chapter of the candidate, so a long candidate text below these limits is not refused here.
it.each([
  { name: "600,000 double quotes (JSON 1.2 MB)", text: "\"".repeat(600_000), limits: ["edit"] },
  { name: "1,100,000 letters", text: "a".repeat(1_100_000), limits: ["edit"] },
  { name: "900,000 letters twice", text: "a".repeat(900_000), limits: [undefined, "chapter"] },
] as const)("refuses a paste of $name into the candidate text above a limit", async ({ text, limits }) => {
  await withCandidate("change", async (tab) => {
    await select(tab.editor, ["candidate", 5]);
    const before = shown(tab);
    const added = () => (shown(tab).candidate?.length ?? 0) - (before.candidate?.length ?? 0);
    const unsettled = () => tab.writing().snapshot().projection.unsettled_intent_count;
    const start = unsettled();
    const taken = limits.filter((limit) => limit === undefined).length;
    for (const [index, limit] of limits.entries()) {
      await act(async () => { clipboard(tab.editor, "paste", text); });
      // The editor gives a limit only for a refused edit. A taken paste ends when the Journal has it. A failure ends
      // each wait.
      const refused = limits.slice(0, index + 1).filter((value) => value !== undefined).length;
      const kept = limits.slice(0, index + 1).filter((value) => value === undefined).length;
      await expect.poll(() => tab.failures.length > 0 || (limit === undefined ? unsettled() - start >= kept
        : tab.limits.length === refused), { timeout: 20_000 }).toBe(true);
    }
    const after = shown(tab);
    const refused = limits.filter((limit) => limit !== undefined);
    // The long-paste rows that read the alert prove the sentence of each limit on the page.
    expect({ limits: tab.limits, candidate: added(), unsettled: unsettled() - start, failures: tab.failures.map(String) })
      .toEqual({ limits: refused, candidate: taken * text.length, unsettled: taken, failures: [] });
    if (taken === 0) expect({ save: after.save, edits: tab.edits.length }).toEqual({ save: before.save, edits: 0 });
  });
});

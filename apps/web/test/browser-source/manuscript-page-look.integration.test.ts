import { afterEach, beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { ArrivalSink } from "../../src/arrival-input.ts";
import type { BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import type { ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { ManuscriptEditor } from "../../src/manuscript-editor.tsx";
import { draftEntries, removeDraftReference } from "../../src/selection-reference-draft.ts";
import { withActEnvironment } from "./proposal-display-harness.ts";
import { CHAPTER, OWNER, PROJECT, REVISION } from "./scenario.ts";

const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const BLOCK_IDS = ["018f0000-0000-7001-8000-0000001987a1", "018f0000-0000-7001-8000-0000001987a2",
  "018f0000-0000-7001-8000-0000001987a3", "018f0000-0000-7001-8000-0000001987a4"];
const PROPOSAL = "018f0000-0000-7001-8000-0000001987b1";
const LINE = "江上的雾一直没有散，渡口的人都在等那条迟到的船。";

let mounted: { root: Root; page: HTMLElement } | undefined;

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

afterEach(async () => {
  if (mounted !== undefined) {
    const { root, page } = mounted;
    await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
    page.remove();
    mounted = undefined;
  }
  for (const entry of draftEntries(SCOPE)) removeDraftReference(SCOPE, entry.key);
  sessionStorage.clear();
});

function paragraphs(...texts: string[]): ManuscriptParagraph[] {
  return texts.map((text, index) => ({ manuscript_block_id: BLOCK_IDS[index]!, text }));
}

function candidateOf(blockId: string, text: string, candidateEditable = true): BlockProposalProjection {
  return { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL, blockId, sourceRunId: PROPOSAL,
    sourceDecisionId: PROPOSAL, text, eligible: true, candidateEditable, expectedHeads: [PROPOSAL] };
}

/** Shows the editor in the editor panel of a workspace of 600 px height, with the title and the status line. */
async function showEditor(blocks: ManuscriptParagraph[], options: { editable?: boolean;
  proposals?: BlockProposalProjection[]; arrival?: ArrivalSink } = {}) {
  const page = document.createElement("section");
  page.className = "workspace";
  page.style.height = "600px";
  page.innerHTML = '<aside class="tree-panel"></aside><section class="editor-panel"><h2>第一章</h2>'
    + '<div data-editor-host=""></div><div class="editor-status">已保存</div></section><aside></aside>';
  document.body.append(page);
  const host = page.querySelector<HTMLElement>("[data-editor-host]")!;
  host.style.display = "contents";
  const root = createRoot(host);
  mounted = { root, page };
  await withActEnvironment(async () => {
    await act(async () => {
      root.render(createElement(ManuscriptEditor, {
        blocks, editable: options.editable ?? true, proposals: options.proposals ?? [], arrival: options.arrival,
        referenceSource: { scope: SCOPE, chapterId: CHAPTER, revisionId: REVISION, saved: true,
          tree: { volumes: [{ chapters: [{ chapter_id: CHAPTER, title: "第一章" }] }] } },
      }));
    });
  });
  const editor = page.querySelector<HTMLElement>("[data-manuscript-editor]")!;
  return { page, editor, panel: page.querySelector<HTMLElement>(".editor-panel")! };
}

/** The DOM caret in the editor: the text of its block and the offset in that text. */
function caret(editor: HTMLElement) {
  const selection = document.getSelection()!;
  if (selection.rangeCount === 0 || !selection.isCollapsed || !editor.contains(selection.anchorNode)) return undefined;
  const block = selection.anchorNode!.nodeType === Node.TEXT_NODE ? selection.anchorNode!.parentElement!
    : selection.anchorNode as Element;
  const range = document.createRange();
  range.setStart(block, 0);
  range.setEnd(selection.anchorNode!, selection.anchorOffset);
  return { block: block.textContent, offset: range.toString().length };
}

/** Clicks the editor `above` px over the top of the status line, at its left padding. */
async function clickBelowBlocks(editor: HTMLElement, panel: HTMLElement, above: number) {
  const status = panel.querySelector(".editor-status")!.getBoundingClientRect();
  const box = editor.getBoundingClientRect();
  await userEvent.click(editor, { position: { x: 20, y: status.top - above - box.top } });
}

function overlaps(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** The line boxes of a text range: the glyph boxes of its characters, grown to the line height of the editor. */
function lineBoxes(node: Text, from: number, to: number): DOMRect[] {
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  const lineHeight = Number.parseFloat(getComputedStyle(node.parentElement!).lineHeight);
  return [...range.getClientRects()].map((glyphs) => {
    const middle = (glyphs.top + glyphs.bottom) / 2;
    return new DOMRect(glyphs.left, middle - lineHeight / 2, glyphs.width, lineHeight);
  });
}

it("gives each paragraph and each Proposal candidate a first-line indent of two characters and a gap, and a heading none",
  async () => {
    const [, first, second] = paragraphs("", "第一段。", "第二段。");
    const blocks = [{ manuscript_block_id: BLOCK_IDS[0]!, text: "第一节", block_kind: "heading" as const }, first!, second!];
    const { editor } = await showEditor(blocks, { proposals: [candidateOf(BLOCK_IDS[2]!, "第二段，改写。")] });
    const look = (element: Element) => {
      const style = getComputedStyle(element);
      return { indent: style.textIndent, gap: style.marginBottom };
    };
    const fontSize = Number.parseFloat(getComputedStyle(editor).fontSize);
    const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight);
    expect({
      heading: look(editor.querySelector(":scope > h1")!).indent,
      paragraphs: [...editor.querySelectorAll(":scope > p")].map(look),
      candidate: { indent: look(editor.querySelector(".block-proposal-text")!).indent,
        gap: look(editor.querySelector(".block-proposal")!).gap },
    }).toEqual({
      heading: "0px",
      paragraphs: [{ indent: `${2 * fontSize}px`, gap: `${lineHeight / 2}px` },
        { indent: `${2 * fontSize}px`, gap: `${lineHeight / 2}px` }],
      candidate: { indent: `${2 * fontSize}px`, gap: `${lineHeight / 2}px` },
    });
  });

it("puts the caret in an empty Chapter after a click in the empty area at the bottom of the panel", async () => {
  const { editor, panel } = await showEditor(paragraphs(""));
  await clickBelowBlocks(editor, panel, 10);
  expect({ focused: document.activeElement === editor, caret: caret(editor), text: editor.textContent })
    .toEqual({ focused: true, caret: { block: "", offset: 0 }, text: "" });
});

it("puts the caret at the end of the last block after a click below it, and changes no text", async () => {
  const { editor, panel } = await showEditor(paragraphs("第一段。", "第二段。", "第三段。"));
  await clickBelowBlocks(editor, panel, 120);
  expect({ focused: document.activeElement === editor, caret: caret(editor),
    text: [...editor.querySelectorAll(":scope > p")].map((block) => block.textContent) })
    .toEqual({ focused: true, caret: { block: "第三段。", offset: 4 }, text: ["第一段。", "第二段。", "第三段。"] });
});

it("keeps the caret of the browser after a click beside a block that is not the last", async () => {
  const { editor } = await showEditor(paragraphs("第一段。", "第二段。", "第三段。"));
  const first = editor.querySelector(":scope > p")!.getBoundingClientRect();
  const box = editor.getBoundingClientRect();
  await userEvent.click(editor, { position: { x: 20, y: first.top + first.height / 2 - box.top } });
  expect(caret(editor)).toEqual({ block: "第一段。", offset: 0 });
});

it("leaves a click on a control of a Proposal candidate below the last block to that control", async () => {
  const { editor } = await showEditor(paragraphs("第一段。"), { proposals: [candidateOf(BLOCK_IDS[0]!, "第一段，改写。")] });
  const accept = editor.querySelector<HTMLButtonElement>("[data-proposal-accept]")!;
  await userEvent.click(accept);
  expect(document.activeElement).toBe(accept);
});

it("leaves a click below the last block of a read-only editor to the browser, so an Arriving Chapter keeps the focus",
  async () => {
    const ignore = () => {};
    const arrival: ArrivalSink = { capture: ignore, setComposing: ignore, fail: ignore, canAcceptInput: () => false,
      abandonUndo: () => false, showSaving: ignore, accepts: () => false, select: ignore, focus: ignore };
    const { editor, panel } = await showEditor(paragraphs("第一段。"), { editable: false, arrival });
    await clickBelowBlocks(editor, panel, 10);
    // A text that is not editable shows no caret. The focus of the click is for the caret at the start of input (#1934).
    expect({ focused: document.activeElement === editor, editable: editor.getAttribute("contenteditable") })
      .toEqual({ focused: true, editable: "false" });
  });

it("puts the caret at the end of the last paragraph, and not in a read-only Proposal candidate after it", async () => {
  const { editor, panel } = await showEditor(paragraphs("第一段。"),
    { proposals: [candidateOf(BLOCK_IDS[0]!, "第一段，改写。", false)] });
  expect(editor.querySelector(".block-proposal")!.getAttribute("contenteditable")).toBe("false");
  await clickBelowBlocks(editor, panel, 10);
  expect({ focused: document.activeElement === editor, caret: caret(editor) })
    .toEqual({ focused: true, caret: { block: "第一段。", offset: 4 } });
});

it("leaves a press of another mouse button below the last block to the browser", async () => {
  const { editor, panel } = await showEditor(paragraphs("第一段。", "第二段。"));
  const cancelled: boolean[] = [];
  const record = (event: MouseEvent) => { cancelled.push(event.defaultPrevented); };
  document.addEventListener("mousedown", record);
  try {
    const status = panel.querySelector(".editor-status")!.getBoundingClientRect();
    const box = editor.getBoundingClientRect();
    await userEvent.click(editor, { button: "middle", position: { x: 20, y: status.top - 10 - box.top } });
  } finally { document.removeEventListener("mousedown", record); }
  expect(cancelled).toEqual([false]);
});

/**
 * Drops 「雨」 on the editor at `clientY`, `left` px from its left edge, while 「第一」 of the first paragraph is selected,
 * and gives the paragraphs.
 */
async function dropWithSelection(editor: HTMLElement, clientY: number, left = 120) {
  editor.focus({ preventScroll: true });
  const first = editor.querySelector(":scope > p")!.firstChild!;
  document.getSelection()!.setBaseAndExtent(first, 0, first, 2);
  document.dispatchEvent(new Event("selectionchange"));
  await expect.poll(() => editor.ownerDocument.getSelection()!.toString()).toBe("第一");
  const transfer = new DataTransfer();
  transfer.setData("text/plain", "雨");
  editor.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer,
    clientX: editor.getBoundingClientRect().left + left, clientY }));
  return () => [...editor.querySelectorAll(":scope > p")].map((block) => block.textContent);
}

it("puts a drop in the gap after a block at the end of that block, and replaces no selected text", async () => {
  const { editor } = await showEditor(paragraphs("第一段。", "第二段。", "第三段。"));
  const second = editor.querySelectorAll(":scope > p")[1]!.getBoundingClientRect();
  const shown = await dropWithSelection(editor, second.bottom + 8);
  await expect.poll(shown).toEqual(["第一段。", "第二段。雨", "第三段。"]);
});

// The selection is in the first paragraph, so a drop that keeps it replaces 「第一」.
it.each([
  { side: "left", block: 0, at: "start", text: ["雨第一段。", "第二段。"] },
  { side: "right", block: 1, at: "end", text: ["第一段。", "第二段。雨"] },
])("puts a drop in the $side padding beside a block at the $at of the line beside it, as a drop in text",
  async ({ side, block, text }) => {
    const { editor } = await showEditor(paragraphs("第一段。", "第二段。"));
    const shown = editor.querySelectorAll(":scope > p")[block]!.getBoundingClientRect();
    const box = editor.getBoundingClientRect();
    // The drop is 20 px from the edge of the editor, in its side padding.
    expect([shown.left - box.left, box.right - shown.right].every((padding) => padding > 20)).toBe(true);
    const paragraphsAfter = await dropWithSelection(editor, shown.top + shown.height / 2,
      side === "left" ? 20 : box.width - 20);
    await expect.poll(paragraphsAfter).toEqual(text);
  });

it("puts a drop below the last block at the end of that block, and replaces no selected text", async () => {
  const { editor, panel } = await showEditor(paragraphs("第一段。", "第二段。"));
  const shown = await dropWithSelection(editor, panel.querySelector(".editor-status")!.getBoundingClientRect().top - 10);
  await expect.poll(shown).toEqual(["第一段。", "第二段。雨"]);
});

/** Selects the text of the second paragraph from `from` to `to`, as a keyboard selection does, and gives the card. */
async function selectSecond(editor: HTMLElement, from: number, to: number) {
  editor.focus({ preventScroll: true });
  // Only a selection after a key or a press of the author opens the card.
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
  const text = editor.querySelectorAll(":scope > p")[1]!.firstChild as Text;
  document.getSelection()!.setBaseAndExtent(text, from, text, to);
  await expect.poll(() => document.querySelector("[data-selection-card]")?.tagName).toBe("DIV");
  return text;
}

const card = () => document.querySelector("[data-selection-card]")!.getBoundingClientRect();

it("shows the card below the last selected line, with no overlap of a selected line", async () => {
  const { editor } = await showEditor(paragraphs(LINE, LINE.repeat(4), LINE));
  const text = await selectSecond(editor, 2, LINE.length * 2);
  const selected = lineBoxes(text, 2, LINE.length * 2);
  await expect.poll(() => selected.some((line) => overlaps(card(), line))).toBe(false);
  expect(card().top).toBeGreaterThanOrEqual(selected.at(-1)!.bottom);
  expect(card().width).toBe(272);
});

it("shows the card above the first selected line when the window has no room below it", async () => {
  const { editor, panel } = await showEditor(paragraphs(LINE.repeat(40), LINE.repeat(2), LINE.repeat(40)));
  mounted!.page.style.height = `${innerHeight}px`;
  const text = editor.querySelectorAll(":scope > p")[1]!.firstChild as Text;
  const [line] = lineBoxes(text, 0, 1);
  panel.scrollTop += line!.bottom - (innerHeight - 60);
  await selectSecond(editor, 0, LINE.length);
  const selected = lineBoxes(text, 0, LINE.length);
  expect(selected.at(-1)!.bottom).toBeGreaterThan(innerHeight - 100);
  await expect.poll(() => card().bottom).toBeLessThanOrEqual(selected[0]!.top);
  expect({ covers: selected.some((box) => overlaps(card(), box)), inWindow: card().top >= 0 })
    .toEqual({ covers: false, inWindow: true });
});

it("moves the card with the selected lines when the width of the editor changes", async () => {
  const { editor } = await showEditor(paragraphs(LINE.repeat(2), LINE.repeat(4), LINE));
  const text = await selectSecond(editor, 2, LINE.length * 2);
  const before = card().top;
  editor.style.width = "420px";
  const selected = () => lineBoxes(text, 2, LINE.length * 2);
  await expect.poll(() => card().top).not.toBe(before);
  expect({ covers: selected().some((line) => overlaps(card(), line)),
    below: card().top >= selected().at(-1)!.bottom }).toEqual({ covers: false, below: true });
});

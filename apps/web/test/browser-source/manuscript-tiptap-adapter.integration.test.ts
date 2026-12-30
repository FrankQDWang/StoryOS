import { Editor } from "@tiptap/core";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import {
  manuscriptJson,
  readManuscriptParagraphs,
  type CapturedManuscriptEdit,
} from "../../src/manuscript-doc.ts";
import type { EditLimit } from "../../src/author-edit-limit.ts";
import { openCandidatesKey } from "../../src/candidate-input-rule.ts";
import {
  capturedManuscriptEditFromTransaction,
  MAC,
  storyosManuscriptExtensions,
  storyosEditorProps,
} from "../../src/manuscript-tiptap-adapter.ts";
import { applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";

const BLOCK_ID = "11111111-1111-4111-8111-111111111111";

let editor: Editor | undefined;

afterEach(() => {
  vi.useRealTimers();
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

it("refuses an unsupported Block document and keeps the previous text", () => {
  const host = document.createElement("div");
  document.body.append(host);
  editor = new Editor({
    element: host,
    extensions: storyosManuscriptExtensions(BLOCK_ID),
    content: manuscriptJson(BLOCK_ID, "Hello"),
    injectCSS: false,
  });
  const before = editor.state.doc;
  editor.view.dispatch(editor.state.tr.setNodeMarkup(0, undefined, { id: "other-block" }));
  expect(editor.state.doc.eq(before)).toBe(true);
  expect(readManuscriptParagraphs(editor.state.doc)?.map((block) => block.text)).toEqual(["Hello"]);
  expect(editor.state.doc.firstChild?.attrs.id).toBe(BLOCK_ID);

  editor.commands.splitBlock();
  expect(editor.state.doc.childCount).toBe(1);
  expect(readManuscriptParagraphs(editor.state.doc)?.map((block) => block.text)).toEqual(["Hello"]);
});

function pressKey(editor: Editor, key: string, shiftKey = false): boolean {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  return editor.view.someProp("handleKeyDown", (handler) => handler(editor.view, event)) === true;
}

it("splits on Enter and keeps the starting fragment identity", () => {
  const host = document.createElement("div");
  document.body.append(host);
  editor = new Editor({
    element: host,
    extensions: storyosManuscriptExtensions(BLOCK_ID),
    content: manuscriptJson(BLOCK_ID, "HelloWorld"),
    injectCSS: false,
  });
  editor.commands.setTextSelection(6);
  expect(pressKey(editor, "Enter")).toBe(true);
  expect(editor.state.doc.childCount).toBe(2);
  expect(editor.state.doc.firstChild?.attrs.id).toBe(BLOCK_ID);
  expect(editor.state.doc.firstChild?.textContent).toBe("Hello");
  expect(editor.state.doc.lastChild?.textContent).toBe("World");
  const rightId = editor.state.doc.lastChild?.attrs.id;
  expect(typeof rightId).toBe("string");
  expect(rightId).not.toBe(BLOCK_ID);
  expect(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(rightId))
    .toBe(true);
});

it("inserts a line break in the same paragraph on Shift-Enter", () => {
  const host = document.createElement("div");
  document.body.append(host);
  editor = new Editor({
    element: host,
    extensions: storyosManuscriptExtensions(BLOCK_ID),
    content: manuscriptJson(BLOCK_ID, "HelloWorld"),
    injectCSS: false,
  });
  editor.commands.setTextSelection(6);
  expect(pressKey(editor, "Enter", true)).toBe(true);
  expect(editor.state.doc.childCount).toBe(1);
  expect(editor.state.doc.firstChild?.attrs.id).toBe(BLOCK_ID);
  expect(editor.state.doc.firstChild?.textContent).toBe("Hello\nWorld");
});

it("deletes a nonempty selection then splits on Enter", () => {
  const host = document.createElement("div");
  document.body.append(host);
  editor = new Editor({
    element: host,
    extensions: storyosManuscriptExtensions(BLOCK_ID),
    content: manuscriptJson(BLOCK_ID, "HelloWorld"),
    injectCSS: false,
  });
  editor.commands.setTextSelection({ from: 6, to: 11 });
  expect(pressKey(editor, "Enter")).toBe(true);
  expect(editor.state.doc.childCount).toBe(2);
  expect(editor.state.doc.firstChild?.attrs.id).toBe(BLOCK_ID);
  expect(editor.state.doc.firstChild?.textContent).toBe("Hello");
  expect(editor.state.doc.lastChild?.textContent).toBe("");
});

it("refuses each edit while the editor accepts no input, and accepts each one after it", () => {
  const host = document.createElement("div");
  document.body.append(host);
  let accepts = false;
  const arriving = new Editor({
    element: host,
    extensions: storyosManuscriptExtensions(BLOCK_ID, undefined, undefined, undefined, () => accepts),
    content: manuscriptJson(BLOCK_ID, "Hello"),
    injectCSS: false,
  });
  editor = arriving;
  const typed = () => {
    arriving.view.dispatch(arriving.state.tr.insertText("!", 1).setMeta("storyos.origin", "typing"));
    return readManuscriptParagraphs(arriving.state.doc)?.map((block) => block.text).join();
  };
  const before = typed();
  accepts = true;

  expect([before, typed()]).toEqual(["Hello", "!Hello"]);
});

const IDS = [BLOCK_ID, "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"] as const;

/**
 * An editor with the blocks "One", "Two", and "Three", the caret of the editor in "Two" after "T", and the selection of
 * the page out of the editor. The editor has no focus, so no focus check of the editor writes its selection to the page.
 */
function openWithPageSelectionOutside(): Editor {
  const host = document.createElement("div");
  const outside = document.createElement("p");
  outside.textContent = "Outside";
  document.body.append(host, outside);
  const current = new Editor({ element: host, injectCSS: false, editorProps: storyosEditorProps(BLOCK_ID),
    extensions: storyosManuscriptExtensions(BLOCK_ID),
    content: { type: "doc", content: ["One", "Two", "Three"].map((text, index) => ({ type: "paragraph",
      attrs: { id: IDS[index] }, content: [{ type: "text", text }] })) } });
  editor = current;
  current.commands.setTextSelection(7);
  getSelection()?.collapse(outside.firstChild, 0);
  return current;
}

function handleKey(current: Editor, init: KeyboardEventInit): boolean | void {
  return current.view.someProp("handleKeyDown", (handler) =>
    handler(current.view, new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true })));
}

it("refuses Enter from the selection of the page in a paragraph with an open candidate when the editor did not read it, "
  + "and takes that selection (#2019, ADR 0125)", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const refused: string[][] = [];
  const current = new Editor({ element: host, injectCSS: false,
    editorProps: storyosEditorProps(BLOCK_ID, (blockIds) => { refused.push(blockIds); }),
    extensions: storyosManuscriptExtensions(BLOCK_ID),
    content: { type: "doc", content: ["One", "Two", "Three"].map((text, index) => ({ type: "paragraph",
      attrs: { id: IDS[index] }, content: [{ type: "text", text }] })) } });
  editor = current;
  current.view.dispatch(current.state.tr.setMeta(openCandidatesKey,
    [{ blockId: IDS[2]!, proposalId: "proposal", operationId: "operation" }]));
  current.commands.setTextSelection(7);
  // The selection of the page is in "Three", and the editor did not read it.
  getSelection()?.collapse(current.view.dom.querySelectorAll("p")[2]?.firstChild ?? null, 2);

  expect({ handled: handleKey(current, { key: "Enter" }), refused, selection: current.state.selection.from,
    texts: readManuscriptParagraphs(current.state.doc)?.map(({ text }) => text) })
    .toEqual({ handled: true, refused: [[IDS[2]]], selection: 13, texts: ["One", "Two", "Three"] });
});

it("changes no block on a move key or a retype key when the selection of the page is not in the editor", async () => {
  const current = openWithPageSelectionOutside();
  const mod = /Mac|iP(hone|[oa]d)/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  const handled = [{ key: "ArrowDown", altKey: true, shiftKey: true }, { key: "1", altKey: true, ...mod }].map((init) => handleKey(current, init));

  expect(handled).toEqual([true, true]);
  expect(readManuscriptParagraphs(current.state.doc)).toEqual(IDS.map((id, index) => ({ manuscript_block_id: id,
    block_kind: "paragraph", text: ["One", "Two", "Three"][index] })));
});

/** An open editor with the caret after "Hel" of "Hello", and with no timer of its mount. */
const openHello = async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const current = editor = new Editor({ element: host, injectCSS: false, extensions: storyosManuscriptExtensions(BLOCK_ID),
    editorProps: storyosEditorProps(BLOCK_ID), content: manuscriptJson(BLOCK_ID, "Hello") });
  current.commands.setTextSelection(4);
  // The timers of the mount end.
  await new Promise((resolve) => { setTimeout(resolve, 40); });
  const arrow = () => { current.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); };
  const moves = (to: number) => { getSelection()?.collapse(current.view.dom.querySelector("p")!.firstChild, to); };
  const told = () => new Promise((resolve) => { document.addEventListener("selectionchange", resolve, { once: true }); });
  return { current, arrow, moves, told };
};

it("keeps the caret at the start of the text when the browser tells an arrow key after the next one came", async () => {
  const { current, arrow, moves, told } = await openHello();
  current.commands.setTextSelection(3);
  // The clock of ProseMirror stops, so each key comes less than 200 ms after the focus.
  vi.useFakeTimers({ toFake: ["Date"] });
  current.view.focus();
  await told();
  arrow();
  moves(1);
  arrow();
  await told();
  moves(0);
  await told();
  await new Promise((resolve) => { setTimeout(resolve); });
  expect([current.state.selection.from, getSelection()?.anchorOffset]).toEqual([1, 0]);
});

it.each(["the timer of ProseMirror after the focus", "a blur"])("keeps the caret of an arrow key when %s comes before the browser tells it", async (first) => {
  const { current, arrow, moves } = await openHello();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  current.view.focus();
  arrow();
  moves(2);
  if (first === "a blur") current.view.dom.blur();
  else vi.advanceTimersByTime(20);
  expect([current.state.selection.from, getSelection()?.anchorOffset]).toEqual([3, 2]);
});

it("puts the caret of the editor back after a focus with no key", async () => {
  const { current, moves } = await openHello();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  current.view.dom.focus();
  moves(1);
  vi.advanceTimersByTime(20);
  expect([current.state.selection.from, getSelection()?.anchorOffset]).toEqual([4, 3]);
});

it("splits at the selection of the editor on Enter when the selection of the page is not in the editor (#2019)", () => {
  const current = openWithPageSelectionOutside();

  expect(handleKey(current, { key: "Enter" })).toBe(true);
  expect(readManuscriptParagraphs(current.state.doc)?.map(({ text }) => text)).toEqual(["One", "T", "wo", "Three"]);
});

it("keeps the earlier handling of Shift-Enter and Shift-Delete (#2018, #2019)", () => {
  const current = openWithPageSelectionOutside();
  const texts = () => readManuscriptParagraphs(current.state.doc)?.map(({ text }) => text);
  // The selection of the page is in "Three", and the editor did not read it.
  getSelection()?.collapse(current.view.dom.querySelectorAll("p")[2]?.firstChild ?? null, 2);
  expect(handleKey(current, { key: "Enter", shiftKey: true })).toBe(true);
  expect(texts()).toEqual(["One", "T\nwo", "Three"]);

  // From the start of "One" into the second block. Shift-Delete goes to the browser, which cuts the selection on Windows.
  current.commands.setTextSelection({ from: 1, to: 7 });
  const shiftDelete = new KeyboardEvent("keydown", { key: "Delete", shiftKey: true, bubbles: true, cancelable: true });
  expect(storyosEditorProps(BLOCK_ID).handleKeyDown(current.view, shiftDelete)).toBe(false);
  expect(texts()).toEqual(["One", "T\nwo", "Three"]);
});

const [, SECOND_ID, THIRD_ID] = IDS;

// Off a Mac the keymap has no Ctrl-h, and Shift-Backspace has the same path.
it("deletes a select-all with Ctrl-h as with Backspace, and keeps the first block with its identity and kind",
  async () => {
  const captured: string[] = [];
  const current = openBlocks([[BLOCK_ID, "heading", "Title"], [SECOND_ID, "paragraph", "Body"]], captured);
  current.view.focus();

  await applyTrustedInput({ operation: "select_all" });
  await userEvent.keyboard(MAC ? "{Control>}h{/Control}" : "{Shift>}{Backspace}{/Shift}");

  expect({ blocks: readManuscriptParagraphs(current.state.doc), captured })
    .toEqual({ blocks: [{ manuscript_block_id: BLOCK_ID, block_kind: "heading", text: "" }],
      captured: ["contiguous_replacement"] });
});

/**
 * An editor with the blocks `[id, kind, text]` that records the kind of each captured Chapter edit in `captured`, and
 * the whole edit in `edits`.
 */
function openBlocks(blocks: readonly (readonly [string, "paragraph" | "heading", string])[], captured: string[],
  edits: CapturedManuscriptEdit[] = []) {
  const host = document.createElement("div");
  document.body.append(host);
  const current = new Editor({ element: host, injectCSS: false, editorProps: storyosEditorProps(BLOCK_ID),
    extensions: storyosManuscriptExtensions(BLOCK_ID),
    content: { type: "doc", content: blocks.map(([id, kind, text]) => ({ type: kind,
      attrs: kind === "heading" ? { id, level: 1 } : { id }, ...(text === "" ? {} : { content: [{ type: "text", text }] }) })) },
    onTransaction({ transaction }) {
      const edit = capturedManuscriptEditFromTransaction(transaction);
      if (edit !== undefined) captured.push(edit.kind);
      if (edit !== undefined) edits.push(edit);
    } });
  editor = current;
  return current;
}

it.each([
  { name: "a heading stays a heading", blocks: [[BLOCK_ID, "heading", "Title"], [SECOND_ID, "paragraph", "Body"]] as const,
    kind: "heading" as const },
  { name: "the first block and the last block are empty",
    blocks: [[BLOCK_ID, "paragraph", ""], [SECOND_ID, "paragraph", "Text"], [THIRD_ID, "paragraph", ""]] as const,
    kind: "paragraph" as const },
])("leaves one empty block of the kind of the first block after a select-all and Backspace: $name", async ({ blocks, kind }) => {
  const captured: string[] = [];
  const current = openBlocks(blocks, captured);
  current.view.focus();

  await applyTrustedInput({ operation: "select_all" });
  await applyTrustedInput({ operation: "backspace" });

  expect({ blocks: readManuscriptParagraphs(current.state.doc), captured })
    .toEqual({ blocks: [{ manuscript_block_id: BLOCK_ID, block_kind: kind, text: "" }], captured: ["contiguous_replacement"] });
});

it.each([
  { name: "Backspace", input: () => applyTrustedInput({ operation: "backspace" }) },
  { name: "cut", input: async () => {
    await updateClipboardPermission({ action: "grant" });
    await applyTrustedInput({ operation: "cut" });
  } },
])("deletes all blocks after an unchanged block with $name (#2015)", async ({ input }) => {
  const captured: string[] = [];
  const current = openBlocks([[BLOCK_ID, "paragraph", "Hello"], [SECOND_ID, "paragraph", "World"],
    [THIRD_ID, "paragraph", "Third"]], captured);
  // From the end of "Hello" to the end of "Third".
  current.commands.setTextSelection({ from: 6, to: 20 });
  current.view.focus();

  await input();

  expect({ blocks: readManuscriptParagraphs(current.state.doc), captured })
    .toEqual({ blocks: [{ manuscript_block_id: BLOCK_ID, block_kind: "paragraph", text: "Hello" }],
      captured: ["contiguous_replacement"] });
});

/** Pastes or drops `text` with an event of the page; a drop goes to the end of the text of the first block. */
function plainText(current: Editor, type: "paste" | "drop", text: string) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  if (type === "paste") {
    current.view.dom.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(current.view.dom.firstElementChild!);
  const box = range.getBoundingClientRect();
  current.view.dom.firstElementChild!.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true,
    dataTransfer: data, clientX: box.right - 1, clientY: box.top + box.height / 2 }));
}

// ADR 0136: the editor asks the Arriving Chapter (ADR 0168) before the limit of one Author Edit, so an input that the
// Chapter refuses tells no limit.
it.each([{ accepts: false, told: [] }, { accepts: true, told: ["edit"] }])("tells the limit of one Author Edit for a "
  + "paste of 2,001 primitives only when the Chapter takes the input: $accepts", ({ accepts, told }) => {
  const host = document.createElement("div");
  document.body.append(host);
  const limits: (EditLimit | undefined)[] = [];
  const current = new Editor({ element: host, injectCSS: false, editorProps: storyosEditorProps(BLOCK_ID),
    extensions: storyosManuscriptExtensions(BLOCK_ID, undefined, undefined, undefined, () => accepts, undefined,
      (limit) => { limits.push(limit); }),
    content: manuscriptJson(BLOCK_ID, "Hello") });
  editor = current;
  current.commands.setTextSelection(6);
  plainText(current, "paste", "\n雨".repeat(2000));
  expect({ text: readManuscriptParagraphs(current.state.doc)?.map((block) => block.text), limits })
    .toEqual({ text: ["Hello"], limits: told });
});

// #2389: the filter refuses an input over a Block with an open candidate before it measures the size, so a transaction
// of 2,001 primitives there gives the candidate refusal and no limit. A paste is refused before the filter.
it("refuses a transaction of 2,001 primitives over a Block with an open candidate as an input into that Block", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const refused: string[][] = [];
  const limits: (EditLimit | undefined)[] = [];
  const current = new Editor({ element: host, injectCSS: false, editorProps: storyosEditorProps(BLOCK_ID),
    extensions: storyosManuscriptExtensions(BLOCK_ID, undefined, undefined, undefined, () => true,
      (blockIds) => { refused.push(blockIds); }, (limit) => { limits.push(limit); }),
    content: { type: "doc", content: ["One", "Two", "Three"].map((text, index) => ({ type: "paragraph",
      attrs: { id: IDS[index] }, content: [{ type: "text", text }] })) } });
  editor = current;
  current.view.dispatch(current.state.tr.setMeta(openCandidatesKey,
    [{ blockId: IDS[2]!, proposalId: "proposal", operationId: "operation" }]));
  const { schema } = current.state;
  const added = Array.from({ length: 2000 }, (_, index) => schema.nodes.paragraph!.create(
    { id: `018f0000-0000-7001-8000-2389${index.toString(16).padStart(8, "0")}` }, schema.text("雨")));
  const end = current.state.doc.content.size;
  current.view.dispatch(current.state.tr.insert(end, added));

  expect({ refused, limits, blocks: current.state.doc.childCount })
    .toEqual({ refused: [[IDS[2]]], limits: [], blocks: 3 });
});

// #2382: a paste that keeps the text of the first block and makes new paragraphs after it. The text after the
// selection goes to the last new paragraph. "new" is a block that the paste made.
it.each([
  { name: "a paste of a line break and a line at the end of a paragraph", type: "paste" as const,
    blocks: [[BLOCK_ID, "paragraph", "一"]] as const, from: 2, to: 2, text: "\n二",
    after: [[BLOCK_ID, "paragraph", "一"], ["new", "paragraph", "二"]] },
  { name: "the same paste before a later paragraph", type: "paste" as const,
    blocks: [[BLOCK_ID, "paragraph", "一"], [SECOND_ID, "paragraph", "三"]] as const, from: 2, to: 2, text: "\n二",
    after: [[BLOCK_ID, "paragraph", "一"], ["new", "paragraph", "二"], [SECOND_ID, "paragraph", "三"]] },
  { name: "a paste of two new paragraphs", type: "paste" as const, blocks: [[BLOCK_ID, "paragraph", "一"]] as const,
    from: 2, to: 2, text: "\n二\n三",
    after: [[BLOCK_ID, "paragraph", "一"], ["new", "paragraph", "二"], ["new", "paragraph", "三"]] },
  { name: "a drop at the end of a paragraph", type: "drop" as const, blocks: [[BLOCK_ID, "paragraph", "一"]] as const,
    from: 1, to: 1, text: "\n二", after: [[BLOCK_ID, "paragraph", "一"], ["new", "paragraph", "二"]] },
  { name: "a heading keeps its kind", type: "paste" as const, blocks: [[BLOCK_ID, "heading", "一"]] as const,
    from: 2, to: 2, text: "\n二", after: [[BLOCK_ID, "heading", "一"], ["new", "paragraph", "二"]] },
  { name: "a paste over a selection from the end of a paragraph into the next one", type: "paste" as const,
    blocks: [[BLOCK_ID, "paragraph", "一"], [SECOND_ID, "paragraph", "甲乙"]] as const, from: 2, to: 5,
    text: "\n二", after: [[BLOCK_ID, "paragraph", "一"], ["new", "paragraph", "二乙"]] },
  // The text after the selection leaves the small heading for a new paragraph, as on the Server.
  { name: "a paste over a selection that ends in a small heading", type: "paste" as const,
    blocks: [[BLOCK_ID, "paragraph", "一"], [SECOND_ID, "heading", "甲乙"]] as const, from: 2, to: 5,
    text: "\n二", after: [[BLOCK_ID, "paragraph", "一"], ["new", "paragraph", "二乙"]] },
  { name: "a paste over a selection from the end of a paragraph to the end of the next one", type: "paste" as const,
    blocks: [[BLOCK_ID, "paragraph", "一"], [SECOND_ID, "paragraph", "甲"], [THIRD_ID, "paragraph", "乙"]] as const,
    from: 2, to: 5, text: "\n二",
    after: [[BLOCK_ID, "paragraph", "一"], ["new", "paragraph", "二"], [THIRD_ID, "paragraph", "乙"]] },
])("makes the new paragraphs of a paste that keeps the text of the first block: $name", ({ type, blocks, from, to,
  text, after }) => {
  const captured: string[] = [];
  const current = openBlocks(blocks, captured);
  current.commands.setTextSelection({ from, to });
  current.view.focus();

  plainText(current, type, text);

  const before = new Set<string>(blocks.map(([id]) => id));
  const shown = (readManuscriptParagraphs(current.state.doc) ?? []).map((block) => [
    before.has(block.manuscript_block_id) ? block.manuscript_block_id : "new", block.block_kind, block.text]);
  expect({ shown, captured }).toEqual({ shown: after, captured: ["contiguous_replacement"] });
});

it("gives the whole edit of a paste of a line break and a line at the end of a paragraph", () => {
  const edits: CapturedManuscriptEdit[] = [];
  const current = openBlocks([[BLOCK_ID, "paragraph", "一"], [SECOND_ID, "paragraph", "三"]], [], edits);
  current.commands.setTextSelection({ from: 2, to: 2 });
  current.view.focus();

  plainText(current, "paste", "\n二");

  const added = readManuscriptParagraphs(current.state.doc)![1]!.manuscript_block_id;
  const resultingBlocks = [{ manuscript_block_id: BLOCK_ID, block_kind: "paragraph", text: "一" },
    { manuscript_block_id: added, block_kind: "paragraph", text: "二" },
    { manuscript_block_id: SECOND_ID, block_kind: "paragraph", text: "三" }];
  expect(edits).toEqual([{ kind: "contiguous_replacement", from: 1, to: 1, primitives: [
    { kind: "replace_block_selection", manuscript_block_id: BLOCK_ID, from: 1, to: 1, text: "二" },
    { kind: "split_block", manuscript_block_id: BLOCK_ID, offset: 1, new_manuscript_block_id: added }],
  resultingBlocks, resultingBody: "一\n二\n三" }]);
});

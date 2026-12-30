import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import type { FirstLine, ManuscriptBlock } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { applyAuthorEditPrimitive } from "../../src/author-edit-primitive.ts";
import { CHAPTER_STORED_MAX_BYTES, chapterBound, type EditLimit } from "../../src/author-edit-limit.ts";
import { useShownChapterCharacterCount } from "../../src/chapter-character-count.ts";
import { publishComposerPort } from "../../src/composer-port.ts";
import { editPrimitives, type CapturedManuscriptEdit, type ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { capturedManuscriptEditFromTransaction, originFromTransaction, setParagraphFirstLine }
  from "../../src/manuscript-tiptap-adapter.ts";
import { draftEntries, removeDraftReference } from "../../src/selection-reference-draft.ts";
import {
  BLOCK_IDS, SCOPE, blocks, candidateOf, frames, keepsEdits, loadWorkspaceStyles, showEditor, unmountEditor,
} from "./manuscript-editor-harness.ts";
import { withActEnvironment } from "./proposal-display-harness.ts";
import { REVISION } from "./scenario.ts";

// The first line of a paragraph in the editor (ADR 0126; docs/design/ui-standards.md, "Manuscript"). The stored values
// with the real Server are in the exact-dist journey of #2365.

const { width: windowWidth, height: windowHeight } = { width: innerWidth, height: innerHeight };

beforeAll(async () => {
  await loadWorkspaceStyles();
  await page.viewport(1440, 860);
});

afterAll(async () => { await page.viewport(windowWidth, windowHeight); });

afterEach(async () => {
  await unmountEditor();
  publishComposerPort(SCOPE, undefined);
  for (const entry of draftEntries(SCOPE)) removeDraftReference(SCOPE, entry.key);
  sessionStorage.clear();
});

const tiptapOf = (editor: HTMLElement) => (editor as HTMLElement & { editor: Editor }).editor;
const shownBlocks = (editor: HTMLElement) => [...editor.querySelectorAll<HTMLElement>(":scope > :is(p, h1)")];
const menu = () => document.querySelector<HTMLElement>("[data-paragraph-menu]");
const card = () => document.querySelector<HTMLElement>("[data-selection-card]");

/** The given Blocks, with the first line of each one from `firstLines`. */
function withFirstLines(shown: ManuscriptParagraph[], firstLines: (FirstLine | undefined)[]) {
  return shown.map((block, index) => firstLines[index] === undefined ? block
    : { ...block, first_line: firstLines[index] });
}

/** The first line that each Block and candidate text shows, by the place of its first character. */
function indents(editor: HTMLElement) {
  return [...editor.querySelectorAll<HTMLElement>(":scope > :is(p, h1), .block-proposal-text")].map((element) => {
    const first = document.createRange();
    first.selectNodeContents(element);
    const edge = editor.getBoundingClientRect().left + parseFloat(getComputedStyle(editor).paddingLeft);
    return `${element.matches(".block-proposal-text") ? "c" : element.tagName === "H1" ? "h" : "p"}:${
      first.getClientRects()[0]!.left > edge + 1 ? "indented" : "flush"}`;
  });
}

/** A paragraph and a small heading of the editor at the place `index` of `BLOCK_IDS`. */
const paragraph = (index: number, text: string, firstLine?: FirstLine) => ({ manuscript_block_id: BLOCK_IDS[index]!,
  block_kind: "paragraph", text, ...firstLine === undefined ? {} : { first_line: firstLine } });
const heading = (index: number, text: string) => ({ manuscript_block_id: BLOCK_IDS[index]!, block_kind: "heading",
  text });
const setFirstLine = (index: number, firstLine: FirstLine) => ({ kind: "set_first_line",
  manuscript_block_id: BLOCK_IDS[index]!, first_line: firstLine });

/** Each captured edit of the editor: its origin, its primitives, and its resulting Blocks. */
function recordEdits(editor: HTMLElement) {
  const edits: unknown[] = [];
  tiptapOf(editor).on("transaction", ({ transaction }) => {
    const edit: CapturedManuscriptEdit | undefined = capturedManuscriptEditFromTransaction(transaction);
    if (edit === undefined) return;
    edits.push({ origin: originFromTransaction(transaction, { from: 0, to: 0, text: "x" }),
      primitives: editPrimitives(edit), blocks: edit.resultingBlocks });
  });
  return edits;
}

/** Puts the caret at `offset` of the Block at `index`. */
async function caretAt(editor: HTMLElement, index: number, offset: number) {
  const tiptap = tiptapOf(editor);
  let position = 0;
  tiptap.state.doc.forEach((node, start, childIndex) => { if (childIndex === index) position = start + 1 + offset; });
  editor.focus();
  tiptap.view.dispatch(tiptap.state.tr.setSelection(TextSelection.create(tiptap.state.doc, position)));
  const text = shownBlocks(editor)[index]!.firstChild;
  if (text !== null) document.getSelection()!.setBaseAndExtent(text, offset, text, offset);
  else document.getSelection()!.setBaseAndExtent(shownBlocks(editor)[index]!, 0, shownBlocks(editor)[index]!, 0);
  await frames(2);
}

it("shows the first line of each paragraph, or the default of the Project, and of each candidate by its target", async () => {
  const shown = withFirstLines(blocks("无值。", "顶格。", "空两格。", { heading: "小标题" }),
    [undefined, "flush", "indented"]);
  // One Proposal for each candidate, with its own ids.
  const proposals = ([[3, "新标题"], [1, "改写。"], [0, "改写无值。"]] as const).map(([index, text], order) => {
    const own = `018f0000-0000-7001-8000-0000002365c${order}`;
    return { ...candidateOf(BLOCK_IDS[index]!, text), proposalId: own, operationId: own, revisionId: own };
  });
  const { editor, render } = await showEditor(shown, { proposals });
  await expect.poll(() => editor.querySelectorAll(".block-proposal-text").length).toBe(3);
  const indented = indents(editor);
  await render({ paragraphFirstLine: "flush" });
  const flush = indents(editor);
  expect({ indented, flush, attribute: editor.getAttribute("data-paragraph-first-line") }).toEqual({
    // The order: the paragraph with no value and its candidate, the flush paragraph and its candidate, the indented
    // paragraph, the heading and its candidate.
    indented: ["p:indented", "c:indented", "p:flush", "c:flush", "p:indented", "h:flush", "c:flush"],
    flush: ["p:flush", "c:flush", "p:flush", "c:flush", "p:indented", "h:flush", "c:flush"],
    attribute: "flush",
  });
});

it("makes a paragraph flush at Backspace on its start, then joins, and makes it indented at Tab", async () => {
  const shown = withFirstLines(blocks("甲。", "乙。", { heading: "丙" }, "丁。"), [undefined, undefined, undefined, "flush"]);
  const { editor } = await showEditor(shown);
  const edits = recordEdits(editor);
  await caretAt(editor, 1, 0);
  await userEvent.keyboard("{Backspace}");
  await frames(2);
  const afterFirst = indents(editor);
  await userEvent.keyboard("{Backspace}");
  await frames(2);
  // Tab at the start of a flush paragraph, then Tab in the text and at the start of a heading do what they did before.
  await caretAt(editor, 2, 0);
  await userEvent.keyboard("{Tab}");
  await frames(2);
  await caretAt(editor, 2, 1);
  await userEvent.keyboard("{Tab}");
  await caretAt(editor, 1, 0);
  await userEvent.keyboard("{Tab}");
  await frames(2);
  expect({ afterFirst, edits, last: indents(editor), text: editor.textContent }).toEqual({
    afterFirst: ["p:indented", "p:flush", "h:flush", "p:flush"],
    edits: [
      { origin: "set_first_line", primitives: [setFirstLine(1, "flush")],
        blocks: [paragraph(0, "甲。"), paragraph(1, "乙。", "flush"), heading(2, "丙"), paragraph(3, "丁。", "flush")] },
      { origin: "typing", primitives: [{ kind: "join_blocks", left_manuscript_block_id: BLOCK_IDS[0],
        right_manuscript_block_id: BLOCK_IDS[1] }],
      blocks: [paragraph(0, "甲。乙。"), heading(2, "丙"), paragraph(3, "丁。", "flush")] },
      { origin: "set_first_line", primitives: [setFirstLine(3, "indented")],
        blocks: [paragraph(0, "甲。乙。"), heading(2, "丙"), paragraph(3, "丁。", "indented")] },
    ],
    last: ["p:indented", "h:flush", "p:indented"],
    text: "甲。乙。丙丁。",
  });
});

const JOINED = { origin: "typing", primitives: [{ kind: "join_blocks", left_manuscript_block_id: BLOCK_IDS[0],
  right_manuscript_block_id: BLOCK_IDS[1] }], blocks: [paragraph(0, "甲。乙。")] };
// A key with a modifier, and a key that would give the first line that the paragraph shows, do what they did before.
it.each([
  { name: "Shift+Backspace joins", firstLine: undefined, at: 1, keys: "{Shift>}{Backspace}{/Shift}", edits: [JOINED],
    shown: ["p:indented"] },
  { name: "Alt+Backspace joins", firstLine: undefined, at: 1, keys: "{Alt>}{Backspace}{/Alt}", edits: [JOINED],
    shown: ["p:indented"] },
  { name: "Shift+Tab keeps a flush paragraph", firstLine: "flush", at: 1, keys: "{Shift>}{Tab}{/Shift}", edits: [],
    shown: ["p:indented", "p:flush"] },
  { name: "Tab keeps an indented paragraph", firstLine: undefined, at: 1, keys: "{Tab}", edits: [],
    shown: ["p:indented", "p:indented"] },
  { name: "Backspace makes the first paragraph flush", firstLine: undefined, at: 0, keys: "{Backspace}{Backspace}",
    edits: [{ origin: "set_first_line", primitives: [setFirstLine(0, "flush")],
      blocks: [paragraph(0, "甲。", "flush"), paragraph(1, "乙。")] }], shown: ["p:flush", "p:indented"] },
] as const)("at the start of a paragraph: $name", async ({ firstLine, at, keys, edits: expected, shown }) => {
  const { editor } = await showEditor(withFirstLines(blocks("甲。", "乙。"), [undefined, firstLine]));
  const edits = recordEdits(editor);
  await caretAt(editor, at, 0);
  await userEvent.keyboard(keys);
  await frames(2);
  expect({ edits, shown: indents(editor) }).toEqual({ edits: expected, shown });
});

// Issue 2655: in an empty paragraph with no first line of its own, the author sees no change of the first line.
it.each([
  { name: "removes the paragraph of Enter", texts: ["甲。", "乙。"], own: undefined, at: 1, keys: "{End}{Enter}{Backspace}", after: ["p:甲。", "p:乙。"] },
  { name: "removes an empty paragraph between two others", texts: ["甲。", "", "丙。"], own: undefined, at: 1, keys: "{Backspace}", after: ["p:甲。", "p:丙。"] },
  { name: "makes an empty paragraph flush that is indented by itself", texts: ["甲。", ""], own: "indented", at: 1, keys: "{Backspace}", after: ["p:甲。", "p(flush):"] },
  { name: "makes an empty first paragraph flush", texts: ["", "乙。"], own: undefined, at: 0, keys: "{Backspace}", after: ["p(flush):", "p:乙。"] },
] as const)("Backspace $name", async ({ texts, own, at, keys, after }) => {
  const { editor } = await showEditor(withFirstLines(blocks(...texts), [undefined, own]));
  await caretAt(editor, at, 0);
  await userEvent.keyboard(keys);
  await frames(2);
  const shown: string[] = [];
  tiptapOf(editor).state.doc.forEach((node) => {
    shown.push(`p${node.attrs.firstLine === null ? "" : `(${String(node.attrs.firstLine)})`}:${node.textContent}`);
  });
  expect(shown).toEqual(after);
});

it("makes a pasted paragraph with full-width spaces indented when the Project or the paragraph is flush, and not a heading", async () => {
  const shown = withFirstLines(blocks("甲。", "", { heading: "" }), [undefined, "flush"]);
  const { editor } = await showEditor(shown, { paragraphFirstLine: "flush" });
  const edits = recordEdits(editor) as { origin: string }[];
  const paste = async (index: number, text: string) => {
    await caretAt(editor, index, shownBlocks(editor)[index]!.textContent.length);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    await frames(2);
  };
  await paste(2, "　　题");
  await paste(1, "　　乙。");
  await paste(0, "\n　　丙。\n丁。");
  const kinds: string[] = [];
  tiptapOf(editor).state.doc.forEach((node) => {
    kinds.push(`${node.type.name === "heading" ? "h" : node.attrs.firstLine ?? "default"}:${node.textContent}`);
  });
  expect({ kinds, origins: edits.map(({ origin }) => origin) }).toEqual({
    kinds: ["default:甲。", "indented:丙。", "default:丁。", "indented:乙。", "h:　　题"], origins: ["paste", "paste", "paste"] });
});

/** 删除段落 in the menu of the first Block. */
async function deleteFirst(editor: HTMLElement) {
  const box = shownBlocks(editor)[0]!.getBoundingClientRect();
  shownBlocks(editor)[0]!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: box.left + 20,
    clientY: box.top + 6 }));
  await frames(2);
  document.querySelector<HTMLButtonElement>("[data-paragraph-handle]")!.click();
  await expect.poll(() => menu()).not.toBeNull();
  menu()!.querySelector<HTMLButtonElement>('[data-paragraph-action="delete"]')!.click();
  await frames(2);
}

// ADR 0136: above the bound of the page, a change of a first line is refused, so a Chapter there becomes smaller with
// the edits that change one: Backspace at the start of an indented paragraph after a Block joins it at once, and
// 删除段落 of the first Block gives it the look of the next one, as below the bound. Backspace at the start of the first
// paragraph cannot join, so it gives the refusal with its sentence. Below the bound, Backspace makes the paragraph flush
// first (#2395). The Chapter is one that the store holds: its stored form is 1,048,521 bytes, or 1,048,566 with the
// first lines of the delete. The bound of the page is 1,048,810 bytes, and it stays above 1,048,576 after the join
// (1,048,680) and after the delete (1,048,674), so the rule of the pairs takes each of the two edits.
it.each([
  { size: "above", backspace: [{ origin: "typing", kinds: ["join_blocks"], firstLines: Array(7).fill(undefined) }],
    first: { edits: [], limits: ["chapter"] } },
  { size: "below", backspace: [{ origin: "set_first_line", kinds: ["set_first_line"],
    firstLines: [undefined, "flush", ...Array(6).fill(undefined)] }],
  first: { edits: [{ origin: "set_first_line", kinds: ["set_first_line"],
    firstLines: ["flush", ...Array(7).fill(undefined)] }], limits: [] } },
])("in a Chapter $size the bound, joins at Backspace and removes the first paragraph at 删除段落", async ({ size,
  backspace, first }) => {
  const block = (index: number, text: string): ManuscriptParagraph => ({
    manuscript_block_id: BLOCK_IDS[index] ?? `018f0000-0000-7001-8000-000000239${index.toString(16).padStart(3, "0")}`,
    block_kind: "paragraph", text });
  const chapter = [block(0, "甲。"), block(1, size === "above" ? "a".repeat(CHAPTER_STORED_MAX_BYTES - 940) : "乙。"),
    ...[2, 3, 4, 5, 6, 7].map((index) => block(index, ""))];
  const deleted = [{ origin: "join_blocks", kinds: ["join_blocks", "replace_block_selection", "set_first_line"],
    firstLines: ["indented", ...Array(6).fill(undefined)] }];
  const results: Record<string, unknown> = { bound: chapterBound(chapter) > CHAPTER_STORED_MAX_BYTES };
  const steps = [
    { step: "backspace", shown: chapter, act: async (editor: HTMLElement) => {
      await caretAt(editor, 1, 0);
      await userEvent.keyboard("{Backspace}");
      await frames(2);
    } },
    // The first Block is flush and the next one indented: the first Block takes the look of the next one.
    { step: "deleted", shown: [{ ...chapter[0]!, first_line: "flush" as const },
      { ...chapter[1]!, first_line: "indented" as const }, ...chapter.slice(2)],
      act: deleteFirst },
    { step: "first", shown: chapter, act: async (editor: HTMLElement) => {
      await caretAt(editor, 0, 0);
      await userEvent.keyboard("{Backspace}");
      await frames(2);
    } },
  ];
  for (const { step, shown, act } of steps) {
    const limits: (EditLimit | undefined)[] = [];
    const { editor } = await showEditor(shown, { onEditLimit: (limit) => { limits.push(limit); } });
    const edits: unknown[] = [];
    tiptapOf(editor).on("transaction", ({ transaction }) => {
      const edit = capturedManuscriptEditFromTransaction(transaction);
      if (edit === undefined) return;
      edits.push({ origin: originFromTransaction(transaction, { from: 0, to: 0, text: "x" }),
        kinds: editPrimitives(edit).map((primitive) => primitive.kind),
        firstLines: edit.resultingBlocks.map((each) => each.first_line) });
    });
    await act(editor);
    results[step] = step === "first" ? { edits, limits } : edits;
    await unmountEditor();
  }
  expect(results).toEqual({ bound: size === "above", backspace, deleted, first });
});

it("gives a new paragraph of Enter no first line, and the first paragraph that takes the place of the next one its look",
  async () => {
    const shown = withFirstLines(blocks("甲乙。", "丙。", "丁。"), ["flush", "flush"]);
    const { editor } = await showEditor(shown);
    const edits = recordEdits(editor);
    await caretAt(editor, 0, 1);
    await userEvent.keyboard("{Enter}");
    await frames(2);
    const entered = indents(editor);
    const added = tiptapOf(editor).state.doc.child(1).attrs.id as string;
    // 删除段落 on the first Block: the first Block takes the place, the kind, and the look of the next one.
    await deleteFirst(editor);
    const deleted = indents(editor);
    await deleteFirst(editor);
    expect({ entered, deleted, edits, last: indents(editor) }).toEqual({
      entered: ["p:flush", "p:indented", "p:flush", "p:indented"],
      deleted: ["p:indented", "p:flush", "p:indented"],
      edits: [
        { origin: "typing", primitives: [{ kind: "split_block", manuscript_block_id: BLOCK_IDS[0], offset: 1,
          new_manuscript_block_id: added }], blocks: [paragraph(0, "甲", "flush"),
          { manuscript_block_id: added, block_kind: "paragraph", text: "乙。" }, paragraph(1, "丙。", "flush"),
          paragraph(2, "丁。")] },
        // The first Block has a value of its own and the next one has none: it takes the default that the next showed.
        { origin: "join_blocks", primitives: [{ kind: "join_blocks", left_manuscript_block_id: BLOCK_IDS[0],
          right_manuscript_block_id: added }, { kind: "replace_block_selection", manuscript_block_id: BLOCK_IDS[0],
          from: 0, to: 1, text: "" }, setFirstLine(0, "indented")],
        blocks: [paragraph(0, "乙。", "indented"), paragraph(1, "丙。", "flush"), paragraph(2, "丁。")] },
        // The next Block has a value of its own: the first Block takes it.
        { origin: "join_blocks", primitives: [{ kind: "join_blocks", left_manuscript_block_id: BLOCK_IDS[0],
          right_manuscript_block_id: BLOCK_IDS[1] }, { kind: "replace_block_selection",
          manuscript_block_id: BLOCK_IDS[0], from: 0, to: 2, text: "" }, setFirstLine(0, "flush")],
        blocks: [paragraph(0, "丙。", "flush"), paragraph(2, "丁。")] },
      ],
      last: ["p:flush", "p:indented"],
    });
  });

it("has one checked row 首行空两格 in the menu of a paragraph and none in the menu of a small heading", async () => {
  const { editor } = await showEditor(blocks("甲。", { heading: "乙" }));
  const edits = recordEdits(editor);
  const open = async (index: number) => {
    const box = shownBlocks(editor)[index]!.getBoundingClientRect();
    shownBlocks(editor)[index]!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: box.left + 20,
      clientY: box.top + 6 }));
    await frames(2);
    document.querySelector<HTMLButtonElement>("[data-paragraph-handle]")!.click();
    await expect.poll(() => menu()).not.toBeNull();
    return menu()!.querySelector<HTMLButtonElement>('[data-paragraph-action="first-line"]');
  };
  const row = (await open(0))!;
  const before = [row.getAttribute("role"), row.getAttribute("aria-checked"), row.textContent];
  row.click();
  await frames(2);
  const after = (await open(0))!.getAttribute("aria-checked");
  await userEvent.keyboard("{Escape}");
  await frames(2);
  const inHeading = await open(1);
  expect({ before, after, inHeading, edits, shown: indents(editor) }).toEqual({
    before: ["menuitemcheckbox", "true", "首行空两格"], after: "false", inHeading: null,
    edits: [{ origin: "set_first_line", primitives: [setFirstLine(0, "flush")],
      blocks: [paragraph(0, "甲。", "flush"), heading(1, "乙")] }], shown: ["p:flush", "h:flush"],
  });
});

it("shows 首行空两格 and 顶格 on the card of a selection in one paragraph, and disabled for a small heading", async () => {
  const { editor } = await showEditor(blocks("江上的雾一直没有散。", { heading: "渡口" }));
  const edits = recordEdits(editor);
  const select = async (index: number) => {
    const text = shownBlocks(editor)[index]!.firstChild as Text;
    editor.focus({ preventScroll: true });
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    document.getSelection()!.setBaseAndExtent(text, 0, text, 2);
    await frames(2);
    await expect.poll(() => card()?.tagName).toBe("DIV");
    return [...card()!.querySelectorAll<HTMLButtonElement>("[data-selection-first-line]")];
  };
  const states = (buttons: HTMLButtonElement[]) => buttons.map((button) =>
    `${button.getAttribute("aria-label")}:${button.getAttribute("aria-pressed")}${button.disabled ? ":off" : ""}`);
  const buttons = await select(0);
  const inParagraph = states(buttons);
  buttons[1]!.click();
  await frames(2);
  const pressed = states([...card()!.querySelectorAll<HTMLButtonElement>("[data-selection-first-line]")]);
  const inHeading = states(await select(1));
  expect({ inParagraph, pressed, inHeading, edits }).toEqual({
    inParagraph: ["首行空两格:true", "顶格:false"], pressed: ["首行空两格:false", "顶格:true"],
    inHeading: ["首行空两格:false:off", "顶格:false:off"], edits: [{ origin: "set_first_line",
      primitives: [setFirstLine(0, "flush")], blocks: [paragraph(0, "江上的雾一直没有散。", "flush"), heading(1, "渡口")] }],
  });
});

// The card of a selection that stays open follows a new default of the Project, so a press of the new value is no edit.
it("marks the new default of the Project on the open card of a selection in a paragraph with no value", async () => {
  const { editor } = await showEditor(blocks("江上的雾一直没有散。"));
  const text = shownBlocks(editor)[0]!.firstChild as Text;
  editor.focus({ preventScroll: true });
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
  document.getSelection()!.setBaseAndExtent(text, 0, text, 2);
  await frames(2);
  await expect.poll(() => card()?.tagName).toBe("DIV");
  const states = () => [...card()!.querySelectorAll<HTMLButtonElement>("[data-selection-first-line]")]
    .map((button) => `${button.getAttribute("aria-label")}:${button.getAttribute("aria-pressed")}`);
  const before = states();
  setParagraphFirstLine(tiptapOf(editor).view, "flush");
  await expect.poll(states).toEqual(["首行空两格:false", "顶格:true"]);
  expect(before).toEqual(["首行空两格:true", "顶格:false"]);
});

it("shows a first line that a new Revision gives to a Block with no other change", async () => {
  const shown = blocks("甲。", "乙。");
  const { editor, render } = await showEditor(shown);
  await render({ blocks: withFirstLines(shown, [undefined, "flush"]) });
  await frames(2);
  expect({ shown: indents(editor), attribute: shownBlocks(editor)[1]!.getAttribute("data-first-line") })
    .toEqual({ shown: ["p:indented", "p:flush"], attribute: "flush" });
});

it("makes a paragraph of an Arriving Chapter flush at Backspace on its start, joins at the next, and gives both edits",
  async () => {
    const shown = blocks("甲。", "乙。");
    const { sink, held } = keepsEdits();
    const { editor, render } = await showEditor(shown);
    await render({ arrival: sink });
    await caretAt(editor, 1, 0);
    await userEvent.keyboard("{Backspace}");
    await frames(2);
    const flush = indents(editor);
    await userEvent.keyboard("{Backspace}");
    await frames(2);
    expect({ flush, held: held.map((item) => [item.origin, item.blocks]), shown: indents(editor) }).toEqual({
      flush: ["p:indented", "p:flush"],
      held: [["set_first_line", [paragraph(0, "甲。"), paragraph(1, "乙。", "flush")]],
        ["join_blocks", [paragraph(0, "甲。乙。")]]],
      shown: ["p:indented"],
    });
  });

/** Pastes `text` as plain text at the selection of the editor, with an event of the page. */
function paste(editor: HTMLElement, text: string) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
}

/** Each held edit of an Arriving Chapter: its origin, its primitives, and its Blocks, with "new" for a new Block id. */
function heldEdits(held: ReturnType<typeof keepsEdits>["held"]) {
  const known = new Set<string>(BLOCK_IDS);
  const named = (id: unknown) => typeof id === "string" && !known.has(id) ? "new" : id;
  return held.map(({ origin, edit, blocks: shown }) => ({ origin,
    primitives: editPrimitives(edit).map((primitive) => Object.fromEntries(Object.entries(primitive).map(([key, value]) =>
      [key, key.endsWith("manuscript_block_id") ? named(value) : value]))),
    blocks: shown.map((block) => ({ ...block, manuscript_block_id: named(block.manuscript_block_id) })) }));
}

/** The Blocks that the primitives of `edit` give from `before`, as the Journal and the Server apply them. */
function applied(before: ManuscriptParagraph[], edit: CapturedManuscriptEdit) {
  const result = before.map((block) => ({ block_kind: "paragraph", ...block })) as ManuscriptBlock[];
  for (const primitive of editPrimitives(edit)) applyAuthorEditPrimitive(result, primitive);
  return result;
}

// #2382 and ADR 0126: a paste keeps the first line of the Block that keeps its identity, and a new paragraph of the
// paste has no value of its own, as a new paragraph of Enter. The text of a paste starts with a line break at the end
// of a paragraph: before #2382 such a paste did nothing.
it.each([
  { name: "a line break and a line at the end of a flush paragraph", texts: ["一", "三"],
    firstLines: ["flush", "flush"], select: [[0, 1]], text: "\n二",
    blocks: [paragraph(0, "一", "flush"), { manuscript_block_id: "new", block_kind: "paragraph", text: "二" },
      paragraph(1, "三", "flush")], shown: ["p:flush", "p:indented", "p:flush"] },
  { name: "two new paragraphs at the end of a flush paragraph", texts: ["一"], firstLines: ["flush"],
    select: [[0, 1]], text: "\n二\n三",
    blocks: [paragraph(0, "一", "flush"), { manuscript_block_id: "new", block_kind: "paragraph", text: "二" },
      { manuscript_block_id: "new", block_kind: "paragraph", text: "三" }],
    shown: ["p:flush", "p:indented", "p:indented"] },
  { name: "a selection from the end of an indented paragraph into a flush one", texts: ["一", "甲乙"],
    firstLines: ["indented", "flush"], select: [[0, 1], [1, 1]], text: "\n二",
    blocks: [paragraph(0, "一", "indented"), { manuscript_block_id: "new", block_kind: "paragraph", text: "二乙" }],
    shown: ["p:indented", "p:indented"] },
] as const)("gives each new paragraph of a paste no first line of its own: $name", async ({ texts, firstLines, select,
  text, blocks: expected, shown }) => {
  const before = withFirstLines(blocks(...texts), [...firstLines]);
  const { sink, held } = keepsEdits();
  const { editor, render } = await showEditor(before);
  await render({ arrival: sink });
  const [from, to = from] = select;
  const tiptap = tiptapOf(editor);
  const position = ([index, offset]: readonly [number, number]) => {
    let found = 0;
    tiptap.state.doc.forEach((_node, start, childIndex) => { if (childIndex === index) found = start + 1 + offset; });
    return found;
  };
  editor.focus();
  tiptap.view.dispatch(tiptap.state.tr.setSelection(TextSelection.create(tiptap.state.doc, position(from),
    position(to))));
  paste(editor, text);
  await frames(2);
  expect({ held: heldEdits(held).map((item) => [item.origin, item.blocks,
    item.primitives.some((primitive) => primitive.kind === "set_first_line")]),
  stored: held.length === 1 ? applied(before, held[0]!.edit) : [], shown: indents(editor) }).toEqual({
    held: [["paste", expected, false]], stored: held[0]?.blocks, shown });
});

// The origin of a split or a join in a replacement (#2382) and the origin set_first_line (ADR 0126) do not cross: a
// paste keeps its origin and gives no first line, a first-line key gives only set_first_line, and a deletion over the
// edge of two paragraphs is a join that keeps the first line of the left paragraph, as an ordinary join does.
it("keeps the origin of a split or a join in a replacement apart from the origin of a first-line key", async () => {
  const before = withFirstLines(blocks("一", "三"), [undefined, "flush"]);
  const { sink, held } = keepsEdits();
  const { editor, render } = await showEditor(before);
  await render({ arrival: sink });
  await caretAt(editor, 0, 1);
  paste(editor, "\n二");
  await frames(2);
  await caretAt(editor, 1, 0);
  await userEvent.keyboard("{Backspace}");
  await frames(2);
  // From the start of 一 to the start of the flush 二: the Block of 一 keeps its identity and its first line.
  const tiptap = tiptapOf(editor);
  editor.focus();
  tiptap.view.dispatch(tiptap.state.tr.setSelection(TextSelection.create(tiptap.state.doc, 1, 4)));
  await userEvent.keyboard("{Backspace}");
  await frames(2);
  expect({ held: heldEdits(held).map((item) => [item.origin, item.primitives]), shown: indents(editor) })
    .toEqual({ held: [
      ["paste", [{ kind: "replace_block_selection", manuscript_block_id: BLOCK_IDS[0], from: 1, to: 1, text: "二" },
        { kind: "split_block", manuscript_block_id: BLOCK_IDS[0], offset: 1, new_manuscript_block_id: "new" }]],
      ["set_first_line", [{ kind: "set_first_line", manuscript_block_id: "new", first_line: "flush" }]],
      ["join_blocks", [{ kind: "join_blocks", left_manuscript_block_id: BLOCK_IDS[0],
        right_manuscript_block_id: "new" }, { kind: "replace_block_selection", manuscript_block_id: BLOCK_IDS[0],
        from: 0, to: 1, text: "" }]],
    ], shown: ["p:indented", "p:flush"] });
});

it("keeps the lines at the right edge and the character count when the first line changes", async () => {
  const counts: (number | undefined)[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const Count = () => {
    counts.push(useShownChapterCharacterCount());
    return null;
  };
  await withActEnvironment(async () => { await act(async () => { root.render(createElement(Count)); }); });
  try {
    const { editor } = await showEditor(blocks({ heading: "渡口" }, "江上的雾。", "船来了。"));
    const shown = () => ({ lines: [...document.querySelectorAll(".paragraph-rail-lines span")]
      .map((line) => `${line.hasAttribute("data-heading") ? "h" : "p"}:${(line as HTMLElement).style.cssText}`),
    count: counts.at(-1) });
    await expect.poll(() => shown().lines.length).toBe(3);
    const before = shown();
    await caretAt(editor, 1, 0);
    await userEvent.keyboard("{Backspace}");
    await frames(2);
    expect({ indents: indents(editor), after: shown() }).toEqual({ indents: ["h:flush", "p:flush", "p:indented"],
      after: before });
    expect(before.count).toBe(11);
  } finally {
    await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
    host.remove();
  }
});

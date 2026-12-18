import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import type { FirstLine } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { publishComposerPort } from "../../src/composer-port.ts";
import { editPrimitives, type CapturedManuscriptEdit, type ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { capturedManuscriptEditFromTransaction, originFromTransaction } from "../../src/manuscript-tiptap-adapter.ts";
import { draftEntries, removeDraftReference } from "../../src/selection-reference-draft.ts";
import {
  BLOCK_IDS, SCOPE, blocks, candidateOf, frames, loadWorkspaceStyles, showEditor, unmountEditor,
} from "./manuscript-editor-harness.ts";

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

/** The first line that each Block and candidate text shows: `2em` or `0`, as `text-indent` gives it. */
function indents(editor: HTMLElement) {
  return [...editor.querySelectorAll<HTMLElement>(":scope > :is(p, h1), .block-proposal-text")].map((element) =>
    `${element.matches(".block-proposal-text") ? "c" : element.tagName === "H1" ? "h" : "p"}:${
      parseFloat(getComputedStyle(element).textIndent) > 0 ? "indented" : "flush"}`);
}

/** Each captured edit of the editor as `primitives:origin first lines`, with the origin that the editor gave it. */
function recordEdits(editor: HTMLElement) {
  const edits: string[] = [];
  tiptapOf(editor).on("transaction", ({ transaction }) => {
    const edit: CapturedManuscriptEdit | undefined = capturedManuscriptEditFromTransaction(transaction);
    if (edit === undefined) return;
    const origin = originFromTransaction(transaction, { from: 0, to: 0, text: "x" });
    edits.push(`${editPrimitives(edit).map((primitive) => primitive.kind).join(",")}${
      origin === "typing" ? "" : `:${origin}`} ${edit.resultingBlocks.map((block) => block.first_line ?? "-").join(",")}`);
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
    return { ...candidateOf(BLOCK_IDS[index]!, text), proposalId: own, operationId: own, revisionId: own,
      expectedHeads: [own] };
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
    edits: ["set_first_line:set_first_line -,flush,-,flush", "join_blocks -,-,flush",
      "set_first_line:set_first_line -,-,indented"],
    last: ["p:indented", "h:flush", "p:indented"],
    text: "甲。乙。丙丁。",
  });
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
    // 删除段落 on the first Block: the first Block takes the place, the kind, and the look of the next one.
    const deleteFirst = async () => {
      const box = shownBlocks(editor)[0]!.getBoundingClientRect();
      shownBlocks(editor)[0]!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: box.left + 20,
        clientY: box.top + 6 }));
      await frames(2);
      document.querySelector<HTMLButtonElement>("[data-paragraph-handle]")!.click();
      await expect.poll(() => menu()).not.toBeNull();
      menu()!.querySelector<HTMLButtonElement>('[data-paragraph-action="delete"]')!.click();
      await frames(2);
    };
    await deleteFirst();
    const deleted = indents(editor);
    await deleteFirst();
    expect({ entered, deleted, edits, last: indents(editor) }).toEqual({
      entered: ["p:flush", "p:indented", "p:flush", "p:indented"],
      deleted: ["p:indented", "p:flush", "p:indented"],
      edits: ["split_block flush,-,flush,-",
        // The first Block has a value of its own and the next one has none: it takes the default that the next showed.
        "join_blocks,replace_block_selection,set_first_line:join_blocks indented,flush,-",
        // The next Block has a value of its own: the first Block takes it.
        "join_blocks,replace_block_selection,set_first_line:join_blocks flush,-"],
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
    edits: ["set_first_line:set_first_line flush,-"], shown: ["p:flush", "h:flush"],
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
  const paragraph = states(buttons);
  buttons[1]!.click();
  await frames(2);
  const pressed = states([...card()!.querySelectorAll<HTMLButtonElement>("[data-selection-first-line]")]);
  const inHeading = states(await select(1));
  expect({ paragraph, pressed, inHeading, edits }).toEqual({
    paragraph: ["首行空两格:true", "顶格:false"], pressed: ["首行空两格:false", "顶格:true"],
    inHeading: ["首行空两格:false:off", "顶格:false:off"], edits: ["set_first_line:set_first_line flush,-"],
  });
});

it("shows a first line that a new Revision gives to a Block with no other change", async () => {
  const shown = blocks("甲。", "乙。");
  const { editor, render } = await showEditor(shown);
  await render({ blocks: withFirstLines(shown, [undefined, "flush"]) });
  await frames(2);
  expect({ shown: indents(editor), attribute: shownBlocks(editor)[1]!.getAttribute("data-first-line") })
    .toEqual({ shown: ["p:indented", "p:flush"], attribute: "flush" });
});

import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Editor } from "@tiptap/core";

import type { ArrivalSink } from "../../src/arriving-chapter.tsx";
import { publishComposerPort, takeKeptTexts, type ComposerPort } from "../../src/composer-port.ts";
import type { CapturedManuscriptEdit } from "../../src/manuscript-doc.ts";
import { capturedManuscriptEditFromTransaction, originFromTransaction } from "../../src/manuscript-tiptap-adapter.ts";
import { draftEntries, removeDraftReference } from "../../src/selection-reference-draft.ts";
import { baseColour } from "./base-colour.ts";
import {
  BLOCK_IDS, SCOPE, blocks, candidateOf, frames, loadWorkspaceStyles, showEditor, unmountEditor,
} from "./manuscript-editor-harness.ts";

// The handle of a paragraph and the card of its text (docs/design/ui-standards.md, "Manuscript"). The Author Edits and their Undo with the real Server are in s2-move-retype.

const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** The keys of 上移 and 下移. */
const MOVE = { up: "{Alt>}{Shift>}{ArrowUp}{/Shift}{/Alt}", down: "{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}" };

const { width: windowWidth, height: windowHeight } = { width: innerWidth, height: innerHeight };

beforeAll(async () => {
  await loadWorkspaceStyles();
  await page.viewport(1440, 860);
});

afterAll(async () => { await page.viewport(windowWidth, windowHeight); });

afterEach(async () => {
  await unmountEditor();
  publishComposerPort(SCOPE, undefined);
  takeKeptTexts(SCOPE);
  for (const entry of draftEntries(SCOPE)) removeDraftReference(SCOPE, entry.key);
  sessionStorage.clear();
});

const handle = () => document.querySelector<HTMLButtonElement>("[data-paragraph-handle]");
const menu = () => document.querySelector<HTMLElement>("[data-paragraph-menu]");
const blockElement = (editor: HTMLElement, index: number) =>
  editor.querySelectorAll<HTMLElement>(":scope > :is(p, h1)")[index]!;
const tiptapOf = (editor: HTMLElement) => (editor as HTMLElement & { editor: Editor }).editor;

/** Moves the pointer over the first line of `element`, as the author does before a press. */
async function hover(element: HTMLElement, buttons = 0) {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: box.left + 20,
    clientY: box.top + 6, buttons }));
  await frames(2);
}

/** Opens the menu of the Block at `index` from its handle. */
async function openMenu(editor: HTMLElement, index: number) {
  await hover(blockElement(editor, index));
  handle()!.click();
  await frames(2);
  await expect.poll(() => menu()).not.toBeNull();
}

/** Each group of the open card: the name of each control, `*` when it is pressed, and `off` when it is disabled. */
function rows() {
  return [...menu()!.querySelectorAll<HTMLElement>(".menu-group")].map((group) =>
    [...group.querySelectorAll<HTMLElement>("button, input, [data-selection-count]")].map((control) =>
      `${control.getAttribute("aria-label") ?? control.textContent}${control.getAttribute("aria-pressed") === "true" ? "*" : ""}`
        + `${control.matches(":disabled") ? " off" : ""}`));
}

const slash = MAC ? "{Meta>}/{/Meta}" : "{Control>}/{/Control}";

/** Puts the caret at `position` in the editor, with the focus, and waits for the selection of the page. */
async function caretAt(editor: HTMLElement, position: number) {
  const tiptap = tiptapOf(editor);
  tiptap.commands.focus();
  tiptap.commands.setTextSelection(position);
  await frames(2);
}

const choose = async (action: string) => {
  menu()!.querySelector<HTMLButtonElement>(`[data-paragraph-action="${action}"]`)!.click();
  await frames(2);
};

/** Records each captured Author Edit of the editor, with the origin of its transaction in `origins`. */
function recordEdits(editor: HTMLElement) {
  const edits: CapturedManuscriptEdit[] & { origins: string[] } = Object.assign([], { origins: [] });
  tiptapOf(editor).on("transaction", ({ transaction }) => {
    const edit = capturedManuscriptEditFromTransaction(transaction);
    if (edit === undefined) return;
    edits.push(edit);
    // A deletion with no origin of its own counts as typing and joins the next letter in one Undo step.
    edits.origins.push(originFromTransaction(transaction, { from: 0, to: 1, text: "" }));
  });
  return edits;
}

/** The Blocks of the editor as `id:kind:text`, with the short ids of the test. */
function shownBlocks(editor: HTMLElement) {
  return [...editor.querySelectorAll<HTMLElement>(":scope > :is(p, h1)")].map((block) =>
    `${BLOCK_IDS.indexOf(block.dataset.id ?? block.getAttribute("id") ?? "")}:${block.tagName === "H1" ? "h" : "p"}:`
    + block.textContent);
}

it("shows the handle at the left of the first line of the Block under the pointer, and not on a candidate", async () => {
  const { editor } = await showEditor(blocks("第一段的文字。", { heading: "小标题" }, "第三段。"),
    { proposals: [candidateOf(BLOCK_IDS[2]!, "候选的文字。")] });
  const text = editor.textContent;
  await hover(blockElement(editor, 0));
  const first = blockElement(editor, 0).getBoundingClientRect();
  const shown = handle()!.getBoundingClientRect();
  const line = parseFloat(getComputedStyle(blockElement(editor, 0)).lineHeight);
  const atFirst = { id: handle()!.dataset.paragraphHandle, size: `${shown.width}x${shown.height}`,
    gap: Math.round(first.left - shown.right), middle: Math.round(shown.top + shown.height / 2 - first.top - line / 2),
    inEditor: editor.contains(handle()), tabIndex: handle()!.tabIndex, text: editor.textContent === text };
  await hover(blockElement(editor, 1));
  const atHeading = handle()?.dataset.paragraphHandle;
  await hover(editor.querySelector<HTMLElement>(".block-proposal-text")!);
  expect({ atFirst, atHeading, onCandidate: handle() }).toEqual({
    atFirst: { id: BLOCK_IDS[0], size: "28x28", gap: 8, middle: 0, inEditor: false, tabIndex: -1, text: true },
    atHeading: BLOCK_IDS[1], onCandidate: null });
});

it("shows the controls of each kind of Block, and one is disabled and stays when its edit has no effect or names a candidate",
  async () => {
  const shownRows = async (texts: Parameters<typeof blocks>, candidate: number | undefined, index: number) => {
    const { editor } = await showEditor(blocks(...texts),
      { proposals: candidate === undefined ? [] : [candidateOf(BLOCK_IDS[candidate]!, "候选。")] });
    await openMenu(editor, index);
    const shown = rows();
    await unmountEditor();
    return shown;
  };
  const four: Parameters<typeof blocks> = ["第一段。", { heading: "小标题" }, "", "末段。"];
  const three: Parameters<typeof blocks> = ["甲。", "乙。", "丙。"];
  expect({
    first: await shownRows(four, undefined, 0),
    heading: await shownRows(four, undefined, 1),
    empty: await shownRows(four, undefined, 2),
    only: await shownRows(["唯一的一段。"], undefined, 0),
    onlyEmpty: await shownRows([""], undefined, 0),
    // A row is enabled only when its edit names no Block with a candidate, as the Server checks
    // (proposal_head_present). A move of two Blocks names the later Block, so 下移 of the Block with a candidate and 上移
    // of the Block after it are enabled, and 上移 of the Block with a candidate and 下移 of the Block before it are not.
    withCandidate: await shownRows(three, 1, 1),
    beforeCandidate: await shownRows(three, 1, 0),
    afterCandidate: await shownRows(three, 1, 2),
    firstWithCandidate: await shownRows(["第一段。", "第二段。"], 0, 0),
  }).toEqual({
    first: [["正文*", "小标题", "首行空两格*", "顶格", "4 字"], ["上移 off", "下移", "删除段落"], ["添加到对话"]],
    heading: [["正文", "小标题*", "首行空两格 off", "顶格 off", "3 字"], ["上移", "下移", "删除段落"], ["添加到对话"]],
    empty: [["正文*", "小标题", "首行空两格*", "顶格", "0 字"], ["上移", "下移", "删除段落"]],
    only: [["正文*", "小标题", "首行空两格*", "顶格", "6 字"], ["上移 off", "下移 off", "删除段落"], ["添加到对话"]],
    onlyEmpty: [["正文*", "小标题", "首行空两格*", "顶格", "0 字"], ["上移 off", "下移 off", "删除段落 off"]],
    withCandidate: [["正文* off", "小标题 off", "首行空两格* off", "顶格 off", "2 字"], ["上移 off", "下移", "删除段落 off"], ["添加到对话"]],
    beforeCandidate: [["正文*", "小标题", "首行空两格*", "顶格", "2 字"], ["上移 off", "下移 off", "删除段落 off"], ["添加到对话"]],
    afterCandidate: [["正文*", "小标题", "首行空两格*", "顶格", "2 字"], ["上移", "下移 off", "删除段落 off"], ["添加到对话"]],
    firstWithCandidate: [["正文* off", "小标题 off", "首行空两格* off", "顶格 off", "4 字"], ["上移 off", "下移", "删除段落 off"], ["添加到对话"]],
  });
});

it("shows the handle and opens the card of a Block whose controls are all disabled, with the disabled look and no edit",
  async () => {
    const { editor } = await showEditor(blocks(""), { proposals: [candidateOf(BLOCK_IDS[0]!, "候选。")] });
    const edits = recordEdits(editor);
    await hover(blockElement(editor, 0));
    const hovered = handle()?.dataset.paragraphHandle;
    await caretAt(editor, 1);
    await userEvent.keyboard(slash);
    await frames(2);
    await expect.poll(() => menu()).not.toBeNull();
    const shown = rows();
    const up = menu()!.querySelector<HTMLButtonElement>('[data-paragraph-action="up"]')!;
    // The one disabled look: the colour of `--faint`.
    const look = getComputedStyle(up).color === baseColour("--faint");
    up.click();
    await userEvent.keyboard("{Enter}");
    await frames(2);
    expect({ hovered, shown, look, edits: edits.length, blocks: shownBlocks(editor) }).toEqual({
      hovered: BLOCK_IDS[0], shown: [["正文* off", "小标题 off", "首行空两格* off", "顶格 off", "0 字"],
        ["上移 off", "下移 off", "删除段落 off"]],
      look: true, edits: 0, blocks: ["0:p:"] });
  });

it("goes to the start and the end of the Chapter at ⌘↑ and ⌘↓ (Ctrl+Home and Ctrl+End), and changes no text", async () => {
  const { editor } = await showEditor(blocks("甲。", "乙。", "丙。"));
  const edits = recordEdits(editor);
  await caretAt(editor, tiptapOf(editor).state.doc.child(0).nodeSize + 2);
  const caret = () => {
    const { anchorNode, anchorOffset, isCollapsed } = document.getSelection()!;
    return [anchorNode?.textContent, anchorOffset, isCollapsed];
  };
  await userEvent.keyboard(MAC ? "{Meta>}{ArrowUp}{/Meta}" : "{Control>}{Home}{/Control}");
  await frames(2);
  const up = caret();
  await userEvent.keyboard(MAC ? "{Meta>}{ArrowDown}{/Meta}" : "{Control>}{End}{/Control}");
  await frames(2);
  expect({ up, down: caret(), edits: edits.length }).toEqual({ up: ["甲。", 0, true], down: ["丙。", 2, true], edits: 0 });
});

it("does nothing with ⌥⇧↑ and ⌘⌥1 when the edit names a Block with a candidate, as the controls", async () => {
  const { editor } = await showEditor(blocks("甲。", "乙。", "丙。"), { proposals: [candidateOf(BLOCK_IDS[1]!, "候选。")] });
  const edits = recordEdits(editor);
  await caretAt(editor, tiptapOf(editor).state.doc.child(0).nodeSize + 2);
  await userEvent.keyboard(MOVE.up);
  await userEvent.keyboard(MAC ? "{Meta>}{Alt>}1{/Alt}{/Meta}" : "{Control>}{Alt>}1{/Alt}{/Control}");
  await frames(2);
  const refused = { edits: edits.map((edit) => edit.kind), blocks: shownBlocks(editor) };
  // ⌥⇧↓ names the Block after it, so it moves, as its control shows.
  await userEvent.keyboard(MOVE.down);
  await frames(2);
  expect({ refused, down: { edits: edits.map((edit) => edit.kind), blocks: shownBlocks(editor) } }).toEqual({
    refused: { edits: [], blocks: ["0:p:甲。", "1:p:乙。", "2:p:丙。"] },
    down: { edits: ["move_block"], blocks: ["0:p:甲。", "2:p:丙。", "1:p:乙。"] } });
});

it("does the edit of each control on its Block with the focus in the editor, and only a new kind and first line keep the card", async () => {
  const run = async (action: string, index: number, texts: Parameters<typeof blocks>) => {
    const { editor } = await showEditor(blocks(...texts));
    const edits = recordEdits(editor);
    await openMenu(editor, index);
    await choose(action);
    const { $from } = tiptapOf(editor).state.selection;
    const result = { edits: edits.map((edit) => edit.kind === "contiguous_replacement"
      ? edit.primitives.map((primitive) => primitive.kind).join("+") : edit.kind), origins: edits.origins,
      blocks: shownBlocks(editor), menu: menu() === null,
      focus: document.activeElement === editor, caret: BLOCK_IDS.indexOf($from.parent.attrs.id as string) };
    await unmountEditor();
    return result;
  };
  const three: Parameters<typeof blocks> = ["甲。", "乙。", "丙。"];
  expect({
    retype: await run("heading", 1, three),
    firstLine: await run("flush", 1, three),
    up: await run("up", 1, three),
    down: await run("down", 1, three),
    deleteMiddle: await run("delete", 1, three),
    deleteEmpty: await run("delete", 1, ["甲。", "", "丙。"]),
    deleteLast: await run("delete", 2, three),
    deleteOnly: await run("delete", 0, [{ heading: "唯一" }]),
    // The first Block keeps its identity, with the text and the kind of the second Block.
    deleteFirst: await run("delete", 0, [{ heading: "小标题" }, "乙。", "丙。"]),
    deleteFirstSameKind: await run("delete", 0, three),
    deleteFirstEmpty: await run("delete", 0, [{ heading: "" }, "乙。", "丙。"]),
    // The text does not change: an empty small heading before an empty paragraph, and two Blocks with equal text.
    deleteFirstNoText: await run("delete", 0, [{ heading: "" }, ""]),
    deleteFirstEqualText: await run("delete", 0, [{ heading: "甲。" }, "甲。"]),
  }).toEqual({
    retype: { edits: ["retype_block"], origins: ["retype_block"], blocks: ["0:p:甲。", "1:h:乙。", "2:p:丙。"], menu: false, focus: true, caret: 1 },
    firstLine: { edits: ["set_first_line"], origins: ["set_first_line"], blocks: ["0:p:甲。", "1:p:乙。", "2:p:丙。"], menu: false, focus: true, caret: 1 },
    up: { edits: ["move_block"], origins: ["move_block"], blocks: ["1:p:乙。", "0:p:甲。", "2:p:丙。"], menu: true, focus: true, caret: 1 },
    down: { edits: ["move_block"], origins: ["move_block"], blocks: ["0:p:甲。", "2:p:丙。", "1:p:乙。"], menu: true, focus: true, caret: 1 },
    deleteMiddle: { edits: ["join_blocks+replace_block_selection"], origins: ["join_blocks"], blocks: ["0:p:甲。", "2:p:丙。"], menu: true, focus: true,
      caret: 2 },
    deleteEmpty: { edits: ["join_blocks"], origins: ["join_blocks"], blocks: ["0:p:甲。", "2:p:丙。"], menu: true, focus: true, caret: 2 },
    deleteLast: { edits: ["join_blocks+replace_block_selection"], origins: ["join_blocks"], blocks: ["0:p:甲。", "1:p:乙。"], menu: true, focus: true,
      caret: 1 },
    deleteOnly: { edits: ["replace_block_selection"], origins: ["join_blocks"], blocks: ["0:h:"], menu: true, focus: true, caret: 0 },
    deleteFirst: { edits: ["join_blocks+replace_block_selection+retype_block"], origins: ["join_blocks"], blocks: ["0:p:乙。", "2:p:丙。"],
      menu: true, focus: true, caret: 0 },
    deleteFirstSameKind: { edits: ["join_blocks+replace_block_selection"], origins: ["join_blocks"], blocks: ["0:p:乙。", "2:p:丙。"],
      menu: true, focus: true, caret: 0 },
    deleteFirstEmpty: { edits: ["join_blocks+replace_block_selection+retype_block"], origins: ["join_blocks"], blocks: ["0:p:乙。", "2:p:丙。"],
      menu: true, focus: true, caret: 0 },
    deleteFirstNoText: { edits: ["join_blocks+replace_block_selection+retype_block"], origins: ["join_blocks"], blocks: ["0:p:"],
      menu: true, focus: true, caret: 0 },
    deleteFirstEqualText: { edits: ["join_blocks+replace_block_selection+retype_block"], origins: ["join_blocks"], blocks: ["0:p:甲。"],
      menu: true, focus: true, caret: 0 },
  });
});

it("opens the card of the Block at the caret with ⌘/ and the focus on its first control, and Esc gives the focus back to the editor", async () => {
  const { editor } = await showEditor(blocks("甲。", "乙。", "丙。"));
  const edits = recordEdits(editor);
  const tiptap = tiptapOf(editor);
  tiptap.commands.focus();
  tiptap.commands.setTextSelection(tiptap.state.doc.child(0).nodeSize + 2);
  await frames(2);
  await userEvent.keyboard(MAC ? "{Meta>}/{/Meta}" : "{Control>}/{/Control}");
  await frames(2);
  const opened = { handle: handle()?.dataset.paragraphHandle, focus: document.activeElement?.getAttribute("aria-label") };
  await userEvent.keyboard("{Escape}");
  await frames(2);
  const closed = { menu: menu() === null, focus: document.activeElement === editor };
  await userEvent.keyboard(MAC ? "{Meta>}/{/Meta}" : "{Control>}/{/Control}");
  await frames(2);
  await userEvent.tab();
  await userEvent.keyboard("{Enter}");
  await frames(2);
  const retyped = { edits: edits.map((edit) => edit.kind), kinds: rows()[0], focus: document.activeElement?.getAttribute("aria-label") };
  await userEvent.keyboard("{Escape}");
  await frames(2);
  // A press on the handle keeps the focus in the editor.
  const kept = handle()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  const focus = document.activeElement === editor;
  // The second press on the handle closes the menu, and the focus goes back to the editor.
  await openMenu(editor, 2);
  await userEvent.click(handle()!);
  await frames(2);
  expect({ opened, closed, retyped, blocks: shownBlocks(editor), kept, focus,
    second: { menu: menu() === null, focus: document.activeElement === editor } }).toEqual({
    opened: { handle: BLOCK_IDS[1], focus: "正文" }, closed: { menu: true, focus: true },
    retyped: { edits: ["retype_block"], kinds: ["正文", "小标题*", "首行空两格 off", "顶格 off", "2 字"], focus: "小标题" },
    blocks: ["0:p:甲。", "1:h:乙。", "2:p:丙。"], kept: false, focus: true, second: { menu: true, focus: true } });
});

it("opens with ⌘/ the menu of the Block of a click at once, from the selection of the page", async () => {
  const { editor } = await showEditor(blocks("甲。", "乙。", "丙。"));
  await caretAt(editor, 1);
  await userEvent.click(blockElement(editor, 2));
  await userEvent.keyboard(slash);
  await frames(2);
  expect(handle()?.dataset.paragraphHandle).toBe(BLOCK_IDS[2]);
});

it("opens with ⌘/ the menu at the line of the caret when the first line is out of view, and does not scroll", async () => {
  const long = "江上的雾一直没有散，渡口的船也没有来。".repeat(60);
  const { editor, panel } = await showEditor(blocks(long, "乙。"), { height: "400px" });
  panel.scrollTop = 300;
  await frames(2);
  const box = panel.getBoundingClientRect();
  const at = tiptapOf(editor).view.posAtCoords({ left: blockElement(editor, 0).getBoundingClientRect().left + 40,
    top: box.top + box.height / 2 })!.pos;
  await caretAt(editor, at);
  const scrolled = panel.scrollTop;
  await userEvent.keyboard(slash);
  await frames(2);
  const caret = tiptapOf(editor).view.coordsAtPos(at);
  const shown = handle()!.getBoundingClientRect();
  expect({ menu: menu() !== null, scroll: panel.scrollTop === scrolled,
    middle: Math.round(shown.top + shown.height / 2 - (caret.top + caret.bottom) / 2) })
    .toEqual({ menu: true, scroll: true, middle: 0 });
});

it("shows no handle and opens no menu before the open of an Arriving Chapter", async () => {
  const { editor, render } = await showEditor(blocks("甲。", "乙。"));
  const arrival: ArrivalSink = { capture() {}, setComposing() {}, fail() {}, canAcceptInput: () => true,
    showSaving() {}, accepts: () => true };
  await render({ arrival });
  await hover(blockElement(editor, 0));
  const hovered = handle();
  await caretAt(editor, 1);
  await userEvent.keyboard(slash);
  await frames(2);
  expect({ hovered, menu: menu() }).toEqual({ hovered: null, menu: null });
});

it("moves the handle with its Block when the panel gets another width, as when a panel opens or a divider moves", async () => {
  const { editor, panel } = await showEditor(blocks("甲。", "乙。"));
  // The editor has at most 850 px: from a wide panel to a wider one, it moves and keeps its own width.
  const workspace = panel.closest<HTMLElement>(".workspace")!;
  workspace.style.setProperty("--assistant-panel-width", "80px");
  await frames(3);
  await hover(blockElement(editor, 1));
  const before = handle()!.getBoundingClientRect().left;
  const width = editor.getBoundingClientRect().width;
  workspace.style.setProperty("--assistant-panel-width", "0px");
  await expect.poll(() => Math.round(handle()!.getBoundingClientRect().left)).not.toBe(Math.round(before));
  expect({ width: editor.getBoundingClientRect().width === width,
    gap: Math.round(blockElement(editor, 1).getBoundingClientRect().left - handle()!.getBoundingClientRect().right) })
    .toEqual({ width: true, gap: 8 });
});

it("hides the handle while the author types, presses, or composes, and in a read-only editor", async () => {
  const { editor } = await showEditor(blocks("甲。", "乙。"));
  const first = blockElement(editor, 0);
  const shown = () => handle() !== null;
  await hover(first);
  const states: Record<string, boolean> = { hover: shown() };
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
  await frames(2);
  states.typing = shown();
  await hover(first);
  states.moveAfterTyping = shown();
  editor.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 }));
  await frames(2);
  states.press = shown();
  await hover(blockElement(editor, 1), 1);
  states.drag = shown();
  dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  await hover(first);
  states.moveAfterPress = shown();
  editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  await frames(2);
  states.composition = shown();
  await hover(first);
  states.moveInComposition = shown();
  editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  await unmountEditor();
  const { editor: readOnly } = await showEditor(blocks("甲。"), { editable: false });
  await hover(blockElement(readOnly, 0));
  states.readOnly = shown();
  expect(states).toEqual({ hover: true, typing: false, moveAfterTyping: true, press: false, drag: false,
    moveAfterPress: true, composition: false, moveInComposition: false, readOnly: false });
});

it("closes the menu and the handle when the editor stops taking input", async () => {
  const { editor, render } = await showEditor(blocks("甲。", "乙。"));
  await openMenu(editor, 0);
  await render({ editable: false });
  await frames(2);
  expect({ menu: menu(), handle: handle() }).toEqual({ menu: null, handle: null });
});

it("shows no handle while the card of selected text shows, and ⌘/ closes it for the card of the paragraph", async () => {
  const { editor } = await showEditor(blocks("江上的雾一直没有散。", "乙。"));
  const text = blockElement(editor, 0).firstChild as Text;
  editor.focus();
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
  document.getSelection()!.setBaseAndExtent(text, 0, text, 4);
  await expect.poll(() => document.querySelector("[data-selection-card]")).not.toBeNull();
  await hover(blockElement(editor, 1));
  const withCard = handle();
  await userEvent.keyboard(MAC ? "{Meta>}/{/Meta}" : "{Control>}/{/Control}");
  await frames(2);
  expect({ withCard, card: document.querySelector("[data-selection-card]"), menu: menu() !== null,
    handle: handle()?.dataset.paragraphHandle }).toEqual({ withCard: null, card: null, menu: true,
    handle: BLOCK_IDS[0] });
});

it("shows the handle again when the card of selected text goes away with its editor part", async () => {
  const { editor, render } = await showEditor(blocks("江上的雾一直没有散。", "乙。"));
  const text = blockElement(editor, 0).firstChild as Text;
  editor.focus();
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
  document.getSelection()!.setBaseAndExtent(text, 0, text, 4);
  await expect.poll(() => document.querySelector("[data-selection-card]")).not.toBeNull();
  await render({ source: false });
  await hover(blockElement(editor, 1));
  expect(handle()?.dataset.paragraphHandle).toBe(BLOCK_IDS[1]);
});

it("adds the whole paragraph to the message with 添加到对话, and opens the panel", async () => {
  const calls: string[] = [];
  const port: ComposerPort = { canSend: true, skills: [], send: () => true, addSkill: () => {}, regenerable: undefined,
    regenerate: () => false, reveal: () => { calls.push("reveal"); } };
  publishComposerPort(SCOPE, port);
  const { editor } = await showEditor(blocks("甲。", "江上的雾一直没有散。"));
  await openMenu(editor, 1);
  menu()!.querySelector<HTMLButtonElement>("[data-add-selection-reference]")!.click();
  await frames(2);
  expect({ references: draftEntries(SCOPE).map(({ reference }) => reference.kind === "chapter_text"
    ? [BLOCK_IDS.indexOf(reference.start.manuscript_block_id), reference.start.offset, reference.end.offset] : []),
  calls, focus: document.activeElement === editor }).toEqual({ references: [[1, 0, 10]], calls: ["reveal"],
    focus: true });
});

it("keeps a reference to the text of the second Block after 删除段落 on the first Block", async () => {
  publishComposerPort(SCOPE, { canSend: true, skills: [], send: () => true, addSkill: () => {}, reveal: () => {},
    regenerable: undefined, regenerate: () => false });
  const { editor } = await showEditor(blocks({ heading: "小标题" }, "江上的雾一直没有散。", "丙。"));
  await openMenu(editor, 1);
  menu()!.querySelector<HTMLButtonElement>("[data-add-selection-reference]")!.click();
  await frames(2);
  await openMenu(editor, 0);
  await choose("delete");
  const tiptap = tiptapOf(editor);
  expect(draftEntries(SCOPE).map(({ reference }) => reference.kind !== "chapter_text" ? [] : [
    BLOCK_IDS.indexOf(reference.start.manuscript_block_id), reference.start.offset, reference.end.offset,
    tiptap.state.doc.textBetween(1 + reference.start.offset, 1 + reference.end.offset)]))
    .toEqual([[0, 0, 10, "江上的雾一直没有散。"]]);
});

it("opens the card below the handle, and marks its Block 6 px past its text, with no move of the text",
  async () => {
    const { editor } = await showEditor(blocks({ heading: "小标题" }, "乙。", "丙。"));
    // The fill is the layer under the text of a marked Block.
    const look = (element: HTMLElement) => {
      const style = getComputedStyle(element, "::before");
      const box = element.getBoundingClientRect();
      return style.content === "none" ? "none" : { background: style.backgroundColor, radius: style.borderRadius,
        pointer: style.pointerEvents,
        wider: [Math.round(parseFloat(style.width) - box.width), Math.round(parseFloat(style.height) - box.height)] };
    };
    const text = (index: number) => {
      const range = document.createRange();
      range.selectNodeContents(blockElement(editor, index));
      const box = range.getBoundingClientRect();
      return [box.left, box.top, box.width];
    };
    const marks = [];
    for (const index of [0, 1]) {
      const before = text(index);
      await openMenu(editor, index);
      const shown = { marked: look(blockElement(editor, index)), others: look(blockElement(editor, 2)),
        moved: text(index).some((value, at) => value !== before[at]) };
      await userEvent.keyboard("{Escape}");
      await frames(2);
      marks.push({ ...shown, closed: look(blockElement(editor, index)),
        movedAfter: text(index).some((value, at) => value !== before[at]) });
    }
    await openMenu(editor, 1);
    const box = menu()!.getBoundingClientRect();
    const at = handle()!.getBoundingClientRect();
    const open = { left: box.left - at.left, top: Math.round(box.top - at.bottom), cursor: getComputedStyle(handle()!).cursor };
    const mark = { marked: { background: baseColour("--fill"), radius: "8px", pointer: "none", wider: [12, 12] }, others: "none",
      moved: false, closed: "none", movedAfter: false };
    expect({ open, marks }).toEqual({
      open: { left: 0, top: 4, cursor: "pointer" },
      marks: [mark, mark] });
  });

/** Publishes a composer that records what it gets from the card. */
function composer() {
  const calls: unknown[] = [];
  publishComposerPort(SCOPE, { canSend: true, addSkill: ({ name }) => { calls.push(name); }, reveal: () => {},
    skills: [{ description: "核对：说明", reference: { name: "check", package_digest: `sha256:${"0".repeat(64)}` } }],
    regenerable: undefined, regenerate: () => false,
    send: (text, entries) => { calls.push([text, entries.map(({ reference }) => reference)]); return true; } });
  return calls;
}
/** The reference to the whole text of the Block `index`, with `length` characters. */
const whole = (index: number, length: number) => expect.objectContaining({
  start: { manuscript_block_id: BLOCK_IDS[index], offset: 0 }, end: { manuscript_block_id: BLOCK_IDS[index], offset: length } });
const field = () => menu()!.querySelector<HTMLInputElement>('input[name="selection-card-message"]')!;

it("sends the text of the field with the whole paragraph, and gives a Skill the whole paragraph", async () => {
  const calls = composer();
  const { editor } = await showEditor(blocks("甲。", "江上的雾。"));
  await openMenu(editor, 1);
  const shown = rows();
  await userEvent.click(field());
  await userEvent.keyboard("改短{Enter}");
  await frames(2);
  const sent = { menu: menu(), focus: document.activeElement === editor, draft: draftEntries(SCOPE).length };
  await openMenu(editor, 1);
  menu()!.querySelector<HTMLButtonElement>("[data-selection-skill]")!.click();
  await frames(2);
  expect({ shown, sent, calls, menu: menu(), draft: draftEntries(SCOPE).map(({ reference }) => reference) }).toEqual({
    shown: [["正文*", "小标题", "首行空两格*", "顶格", "5 字"], ["上移", "下移 off", "删除段落"], ["添加到对话"], ["核对"],
      ["让助手怎么改这段"]],
    sent: { menu: null, focus: true, draft: 0 }, calls: [["改短", [whole(1, 5)]], "check"], menu: null, draft: [whole(1, 5)] });
});

it("closes at a press outside and at a key in the editor, and then the text of its field goes into the composer", async () => {
  composer();
  const { editor } = await showEditor(blocks("甲。", "江上的雾。"));
  await openMenu(editor, 1);
  await userEvent.click(field());
  await userEvent.keyboard("改短");
  await userEvent.click(blockElement(editor, 0));
  await frames(2);
  const pressed = { menu: menu(), kept: takeKeptTexts(SCOPE).texts, draft: draftEntries(SCOPE).map(({ reference }) => reference) };
  await openMenu(editor, 0);
  await userEvent.keyboard("{Shift}");
  const afterShift = menu() !== null;
  await userEvent.keyboard("x");
  await frames(2);
  expect({ pressed, afterShift, typed: menu(), text: shownBlocks(editor)[0]!.includes("x") }).toEqual({
    pressed: { menu: null, kept: ["改短"], draft: [whole(1, 5)] }, afterShift: true, typed: null, text: true });
});

it("gives Tab to the card, and not to the start of a flush paragraph with the caret", async () => {
  const { editor } = await showEditor(blocks("甲。", "乙。"), { paragraphFirstLine: "flush" });
  const edits = recordEdits(editor);
  await caretAt(editor, 1);
  await openMenu(editor, 0);
  await userEvent.keyboard("{Tab}");
  await frames(2);
  expect({ edits: edits.length, first: document.activeElement === menu()!.querySelector("button:not(:disabled)") })
    .toEqual({ edits: 0, first: true });
});

it.each([
  { action: "up", order: [1, 0, 2], names: [1] },
  { action: "down", order: [0, 2, 1], names: [1] },
  // The text of the reference goes with its paragraph.
  { action: "delete", order: [0, 2], names: [] },
] as const)("gives the text of the field and its reference to the composer before the edit of $action", async ({ action, order, names }) => {
  composer();
  const shown = blocks("甲。", "江上的雾。", "丙。");
  const { editor, render } = await showEditor(shown);
  await openMenu(editor, 1);
  await userEvent.click(field());
  await userEvent.keyboard("改短");
  await choose(action);
  // The save of the edit makes a new Revision.
  const saved = "018f0000-0000-7001-8000-000000275301";
  await render({ blocks: order.map((index) => shown[index]!), revisionId: saved });
  expect({ kept: takeKeptTexts(SCOPE).texts, draft: draftEntries(SCOPE).map(({ reference }) => reference.kind !== "chapter_text" ? []
    : [BLOCK_IDS.indexOf(reference.start.manuscript_block_id), reference.start.offset, reference.end.offset,
      reference.base_authoritative_revision_id]) })
    .toEqual({ kept: ["改短"], draft: names.map((index) => [index, 0, 5, saved]) });
});

it("hides the card while its line is out of view, and keeps its text", async () => {
  composer();
  const { editor, panel } = await showEditor(blocks("甲。", "江上的雾。".repeat(300)), { height: "400px" });
  await openMenu(editor, 0);
  await userEvent.click(field());
  await userEvent.keyboard("改短");
  panel.scrollTop = panel.scrollHeight;
  await expect.poll(() => menu()?.hidden).toBe(true);
  const away = { handle: handle(), kept: takeKeptTexts(SCOPE).texts };
  panel.scrollTop = 0;
  await expect.poll(() => menu()?.hidden).toBe(false);
  expect({ away, text: field().value, handle: handle()?.dataset.paragraphHandle })
    .toEqual({ away: { handle: null, kept: [] }, text: "改短", handle: BLOCK_IDS[0] });
});

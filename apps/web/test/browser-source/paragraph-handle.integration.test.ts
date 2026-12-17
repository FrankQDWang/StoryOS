import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Editor } from "@tiptap/core";

import { publishComposerPort, type ComposerPort } from "../../src/composer-port.ts";
import type { CapturedManuscriptEdit } from "../../src/manuscript-doc.ts";
import { capturedManuscriptEditFromTransaction } from "../../src/manuscript-tiptap-adapter.ts";
import { draftEntries, removeDraftReference } from "../../src/selection-reference-draft.ts";
import {
  BLOCK_IDS, SCOPE, blocks, candidateOf, frames, loadWorkspaceStyles, showEditor, unmountEditor,
} from "./manuscript-editor-harness.ts";

// The handle of a paragraph and its menu (docs/design/ui-standards.md, "Manuscript"). The rows of the case table of
// #2325 are the tests below. The Author Edits and their Undo with the real Server are in s2-move-retype.

const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
const KEY = MAC ? { retype: "⌘⌥1", up: "⌘↑", down: "⌘↓" } : { retype: "Ctrl+Alt+1", up: "Ctrl+↑", down: "Ctrl+↓" };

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

/** Each row of the open menu as its label, its key, and `-` when it is disabled. */
function rows() {
  return [...menu()!.querySelectorAll<HTMLButtonElement>("[data-menu-row]")].map((row) =>
    [row.querySelector(".menu-label")!.textContent, row.querySelector("small")?.textContent, row.disabled ? "-" : ""]
      .filter((part) => part !== undefined && part !== "").join(" "));
}

const choose = async (action: string) => {
  menu()!.querySelector<HTMLButtonElement>(`[data-paragraph-action="${action}"]`)!.click();
  await frames(2);
};

/** Records each captured Author Edit of the editor. */
function recordEdits(editor: HTMLElement) {
  const edits: CapturedManuscriptEdit[] = [];
  tiptapOf(editor).on("transaction", ({ transaction }) => {
    const edit = capturedManuscriptEditFromTransaction(transaction);
    if (edit !== undefined) edits.push(edit);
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

it("shows the rows of each kind of Block, with the key of each row at its right", async () => {
  const shownRows = async (texts: Parameters<typeof blocks>, candidate: number | undefined, index: number) => {
    const { editor } = await showEditor(blocks(...texts),
      { proposals: candidate === undefined ? [] : [candidateOf(BLOCK_IDS[candidate]!, "候选。")] });
    await openMenu(editor, index);
    const shown = rows();
    await unmountEditor();
    return shown;
  };
  const four: Parameters<typeof blocks> = ["第一段。", { heading: "小标题" }, "", "末段。"];
  expect({
    first: await shownRows(four, undefined, 0),
    heading: await shownRows(four, undefined, 1),
    empty: await shownRows(four, undefined, 2),
    withCandidate: await shownRows(four, 3, 3),
    only: await shownRows(["唯一的一段。"], undefined, 0),
    firstBeforeCandidate: await shownRows(["第一段。", "第二段。"], 1, 0),
    firstWithCandidate: await shownRows(["第一段。", "第二段。"], 0, 0),
  }).toEqual({
    first: [`改成小标题 ${KEY.retype}`, `下移 ${KEY.down}`, "添加到对话", "删除段落"],
    heading: [`改成正文 ${KEY.retype}`, `上移 ${KEY.up}`, `下移 ${KEY.down}`, "添加到对话", "删除段落"],
    empty: [`改成小标题 ${KEY.retype}`, `上移 ${KEY.up}`, `下移 ${KEY.down}`, "删除段落"],
    withCandidate: [`上移 ${KEY.up}`, "添加到对话"],
    only: [`改成小标题 ${KEY.retype}`, "添加到对话", "删除段落"],
    firstBeforeCandidate: [`改成小标题 ${KEY.retype}`, `下移 ${KEY.down}`, "添加到对话"],
    firstWithCandidate: [`下移 ${KEY.down}`, "添加到对话"],
  });
});

it("does the edit of the key of each row on its Block, and gives the focus back to the editor", async () => {
  const run = async (action: string, index: number, texts: Parameters<typeof blocks>) => {
    const { editor } = await showEditor(blocks(...texts));
    const edits = recordEdits(editor);
    await openMenu(editor, index);
    await choose(action);
    const { $from } = tiptapOf(editor).state.selection;
    const result = { edits: edits.map((edit) => edit.kind === "contiguous_replacement"
      ? edit.primitives.map((primitive) => primitive.kind).join("+") : edit.kind), blocks: shownBlocks(editor), menu: menu() === null,
      focus: document.activeElement === editor, caret: BLOCK_IDS.indexOf($from.parent.attrs.id as string) };
    await unmountEditor();
    return result;
  };
  const three: Parameters<typeof blocks> = ["甲。", "乙。", "丙。"];
  expect({
    retype: await run("retype", 1, three),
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
    retype: { edits: ["retype_block"], blocks: ["0:p:甲。", "1:h:乙。", "2:p:丙。"], menu: true, focus: true, caret: 1 },
    up: { edits: ["move_block"], blocks: ["1:p:乙。", "0:p:甲。", "2:p:丙。"], menu: true, focus: true, caret: 1 },
    down: { edits: ["move_block"], blocks: ["0:p:甲。", "2:p:丙。", "1:p:乙。"], menu: true, focus: true, caret: 1 },
    deleteMiddle: { edits: ["join_blocks+replace_block_selection"], blocks: ["0:p:甲。", "2:p:丙。"], menu: true, focus: true,
      caret: 2 },
    deleteEmpty: { edits: ["join_blocks"], blocks: ["0:p:甲。", "2:p:丙。"], menu: true, focus: true, caret: 2 },
    deleteLast: { edits: ["join_blocks+replace_block_selection"], blocks: ["0:p:甲。", "1:p:乙。"], menu: true, focus: true,
      caret: 1 },
    deleteOnly: { edits: ["replace_block_selection"], blocks: ["0:h:"], menu: true, focus: true, caret: 0 },
    deleteFirst: { edits: ["join_blocks+replace_block_selection+retype_block"], blocks: ["0:p:乙。", "2:p:丙。"],
      menu: true, focus: true, caret: 0 },
    deleteFirstSameKind: { edits: ["join_blocks+replace_block_selection"], blocks: ["0:p:乙。", "2:p:丙。"],
      menu: true, focus: true, caret: 0 },
    deleteFirstEmpty: { edits: ["join_blocks+replace_block_selection+retype_block"], blocks: ["0:p:乙。", "2:p:丙。"],
      menu: true, focus: true, caret: 0 },
    deleteFirstNoText: { edits: ["join_blocks+replace_block_selection+retype_block"], blocks: ["0:p:"],
      menu: true, focus: true, caret: 0 },
    deleteFirstEqualText: { edits: ["join_blocks+replace_block_selection+retype_block"], blocks: ["0:p:甲。"],
      menu: true, focus: true, caret: 0 },
  });
});

it("opens the menu of the Block at the caret with ⌘/, and Esc gives the focus back to the editor", async () => {
  const { editor } = await showEditor(blocks("甲。", "乙。", "丙。"));
  const edits = recordEdits(editor);
  const tiptap = tiptapOf(editor);
  tiptap.commands.focus();
  tiptap.commands.setTextSelection(tiptap.state.doc.child(0).nodeSize + 2);
  await frames(2);
  await userEvent.keyboard(MAC ? "{Meta>}/{/Meta}" : "{Control>}/{/Control}");
  await frames(2);
  const opened = { handle: handle()?.dataset.paragraphHandle, focus: menu()?.contains(document.activeElement) };
  await userEvent.keyboard("{Escape}");
  await frames(2);
  const closed = { menu: menu() === null, focus: document.activeElement === editor };
  await userEvent.keyboard(MAC ? "{Meta>}/{/Meta}" : "{Control>}/{/Control}");
  await frames(2);
  await userEvent.keyboard("{Enter}");
  await frames(2);
  // A press on the handle keeps the focus in the editor.
  const kept = handle()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect({ opened, closed, edits: edits.map((edit) => edit.kind), blocks: shownBlocks(editor), kept,
    focus: document.activeElement === editor }).toEqual({
    opened: { handle: BLOCK_IDS[1], focus: true }, closed: { menu: true, focus: true }, edits: ["retype_block"],
    blocks: ["0:p:甲。", "1:h:乙。", "2:p:丙。"], kept: false, focus: true });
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
  await render(false);
  await frames(2);
  expect({ menu: menu(), handle: handle() }).toEqual({ menu: null, handle: null });
});

it("shows no handle while the card of selected text shows, and ⌘/ closes the card for the menu", async () => {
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

it("adds the whole paragraph to the message with 添加到对话, and opens the panel", async () => {
  const calls: string[] = [];
  const port: ComposerPort = { canSend: true, skills: [], send: () => true, addSkill: () => {},
    reveal: () => { calls.push("reveal"); } };
  publishComposerPort(SCOPE, port);
  const { editor } = await showEditor(blocks("甲。", "江上的雾一直没有散。"));
  await openMenu(editor, 1);
  await choose("chat");
  expect({ references: draftEntries(SCOPE).map(({ reference }) => reference.kind === "chapter_text"
    ? [BLOCK_IDS.indexOf(reference.start.manuscript_block_id), reference.start.offset, reference.end.offset] : []),
  calls, focus: document.activeElement === editor }).toEqual({ references: [[1, 0, 10]], calls: ["reveal"],
    focus: true });
});

it("keeps a reference to the text of the second Block after 删除段落 on the first Block", async () => {
  publishComposerPort(SCOPE, { canSend: true, skills: [], send: () => true, addSkill: () => {}, reveal: () => {} });
  const { editor } = await showEditor(blocks({ heading: "小标题" }, "江上的雾一直没有散。", "丙。"));
  await openMenu(editor, 1);
  await choose("chat");
  await openMenu(editor, 0);
  await choose("delete");
  const tiptap = tiptapOf(editor);
  expect(draftEntries(SCOPE).map(({ reference }) => reference.kind !== "chapter_text" ? [] : [
    BLOCK_IDS.indexOf(reference.start.manuscript_block_id), reference.start.offset, reference.end.offset,
    tiptap.state.doc.textBetween(1 + reference.start.offset, 1 + reference.end.offset)]))
    .toEqual([[0, 0, 10, "江上的雾一直没有散。"]]);
});

it("opens a menu of 172 px beside the handle, with the keys at the right of the rows", async () => {
  const { editor } = await showEditor(blocks("甲。", "乙。", "丙。"));
  await openMenu(editor, 1);
  const box = menu()!.getBoundingClientRect();
  const at = handle()!.getBoundingClientRect();
  const row = menu()!.querySelector<HTMLElement>('[data-paragraph-action="up"]')!;
  const key = row.querySelector("small")!.getBoundingClientRect();
  expect({ width: box.width, left: box.left - at.left, top: Math.round(box.top - at.bottom),
    keyEnd: Math.round(row.getBoundingClientRect().right - key.right),
    last: [...menu()!.querySelectorAll(".menu-group")].at(-1)!.textContent }).toEqual({
    width: 172, left: 0, top: 4, keyEnd: 10, last: "删除段落" });
});

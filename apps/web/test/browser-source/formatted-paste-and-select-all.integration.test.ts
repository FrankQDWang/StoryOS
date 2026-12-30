import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import "../../src/manuscript.css";
import { applyImeComposition, applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import { authorWaits, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";

useArrivalWorkspace();

// The page of the Server refuses each Trusted Types policy, and the pages of these tests have no security policy.
beforeEach(() => {
  const policies: { createPolicy: (name: string) => unknown } = Reflect.get(globalThis, "trustedTypes");
  vi.spyOn(policies, "createPolicy").mockImplementation((name) => {
    throw new TypeError(`Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': Policy "${name}" disallowed.`);
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await updateClipboardPermission({ action: "clear" });
});

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

const blocks = (workspace: Workspace) =>
  [...workspace.editor().querySelectorAll<HTMLElement>(":scope > p")].map((block) => block.textContent);

/** Selects from `from` to `to`, each the index of a paragraph and an offset in it. */
async function select(workspace: Workspace, from: [number, number], to = from) {
  const editor = workspace.editor();
  editor.focus();
  const place = ([index, offset]: [number, number]) => {
    const block = editor.querySelectorAll(":scope > p")[index]!;
    return [block.firstChild instanceof Text ? block.firstChild : block, offset] as const;
  };
  getSelection()!.setBaseAndExtent(...place(from), ...place(to));
  document.dispatchEvent(new Event("selectionchange"));
  await new Promise(requestAnimationFrame);
}

type Clipboard = { "text/plain"?: string; "text/html"?: string };

/** Pastes `data`, or drops it at the end of the paragraph `at`. */
async function put(workspace: Workspace, data: Clipboard, at?: number) {
  const transfer = new DataTransfer();
  for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
  const editor = workspace.editor();
  const text = document.createRange();
  if (at !== undefined) text.selectNodeContents(editor.querySelectorAll(":scope > p")[at]!);
  const box = text.getBoundingClientRect();
  await act(async () => {
    editor.dispatchEvent(at === undefined
      ? new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer })
      : new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: box.right - 1,
        clientY: box.top + box.height / 2 }));
  });
}

/** The Chapter with the paragraphs `texts`, saved. */
async function openWith(texts: readonly string[]) {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await select(workspace, [0, 0]);
  await applyTrustedInput({ operation: "select_all" });
  await applyTrustedInput({ operation: "backspace" });
  if (texts.join("") !== "") await put(workspace, { "text/plain": texts.join("\n") });
  await expect.poll(() => workspace.saveState()).toBe("saved");
  expect(blocks(workspace)).toEqual(texts);
  authorWaits();
  return workspace;
}

const html = (...paragraphs: string[]) => paragraphs.map((text) => `<p>${text}</p>`).join("");
const TWO: Clipboard = { "text/plain": "甲\n\n乙", "text/html": html("甲", "乙") };

it.each<{ name: string; texts: string[]; from: [number, number]; to?: [number, number]; data: Clipboard; after: string[] }>([
  { name: "two paragraphs at a caret", texts: ["一二", "三"], from: [0, 1], data: TWO, after: ["一甲", "乙二", "三"] },
  { name: "two paragraphs in an empty Chapter", texts: [""], from: [0, 0], data: TWO, after: ["甲", "乙"] },
  { name: "two paragraphs on a selection of two paragraphs", texts: ["一二", "三四"], from: [0, 1], to: [1, 1], data: TWO,
    after: ["一甲", "乙四"] },
  { name: "one break of a source", texts: ["一"], from: [0, 1],
    data: { "text/plain": "甲\r\n乙", "text/html": "<div>甲</div><div>乙</div>" }, after: ["一甲", "乙"] },
  { name: "an empty paragraph of the source", texts: ["一"], from: [0, 1],
    data: { "text/plain": "甲\n\n\n\n乙", "text/html": html("甲", "", "乙") }, after: ["一甲", "", "乙"] },
  { name: "bold text of one paragraph", texts: ["一"], from: [0, 1],
    data: { "text/plain": "甲", "text/html": "<b>甲</b>" }, after: ["一甲"] },
  { name: "plain text alone, with its empty line", texts: ["一"], from: [0, 1], data: { "text/plain": "甲\n\n乙" },
    after: ["一甲", "", "乙"] },
  { name: "a clipboard with no text, over a selection", texts: ["一二"], from: [0, 0], to: [0, 2],
    data: { "text/html": "<img>" }, after: ["一二"] },
])("pastes $name as plain text, and the text stays after a load", async ({ texts, from, to, data, after }) => {
  const workspace = await openWith(texts);
  await select(workspace, from, to);
  await put(workspace, data);
  expect(blocks(workspace)).toEqual(after);
  await expect.poll(() => workspace.saveState()).toBe("saved");
  await workspace.reload();
  await expect.poll(() => blocks(workspace)).toEqual(after);
});

/** Each paragraph: the first line of its own, when it has one, and its text. */
const firstLines = (workspace: Workspace) => [...workspace.editor().querySelectorAll<HTMLElement>(":scope > :is(p, h1)")]
  .map((block) => `${block.dataset.firstLine ?? ""}|${block.textContent}`);

// Issue 2658: the page shows and exports the indent of a paragraph, so the characters of the source for it go.
it.each<{ name: string; texts: string[]; from: [number, number]; to?: [number, number]; text: string; after: string[] }>([
  { name: "each paragraph of a book", texts: [""], from: [0, 0], text: "　　甲\n　　乙\n丙", after: ["|甲", "|乙", "|丙"] },
  { name: "the last paragraph before the rest of the line", texts: ["一二"], from: [0, 1], text: "甲\n　　乙", after: ["|一甲", "|乙二"] },
  { name: "no text in a line", texts: ["一二"], from: [0, 1], text: "　　甲", after: ["|一　　甲二"] },
  { name: "one paragraph at its start", texts: ["一二"], from: [0, 0], text: "　　甲", after: ["|甲一二"] },
  { name: "over two paragraphs", texts: ["一二", "三四"], from: [0, 0], to: [1, 1], text: "　　甲\n　　乙", after: ["|甲", "|乙四"] },
  { name: "a line with only the characters", texts: ["一"], from: [0, 1], text: "甲\n　　\n　　乙", after: ["|一甲", "|", "|乙"] },
  { name: "no text of only the characters", texts: ["一"], from: [0, 0], text: "　　", after: ["|　　一"] },
  { name: "no single character", texts: ["一"], from: [0, 1], text: "甲\n　乙", after: ["|一甲", "|　乙"] },
])("takes the full-width spaces of the first line away at a paste: $name", async ({ texts, from, to, text, after }) => {
  const workspace = await openWith(texts);
  await select(workspace, from, to);
  await put(workspace, { "text/plain": text });
  expect(firstLines(workspace)).toEqual(after);
  // The next letter goes to the end of the pasted text.
  await userEvent.keyboard("x");
  const typed = firstLines(workspace);
  expect(typed.join("\n").replace("x", "")).toBe(after.join("\n"));
  await expect.poll(() => workspace.saveState()).toBe("saved");
  await workspace.reload();
  await expect.poll(() => firstLines(workspace)).toEqual(typed);
});

it.each(["copy", "cut"] as const)("keeps the full-width spaces that the author typed at a %s and a paste of the manuscript", async (kind) => {
  await updateClipboardPermission({ action: "grant" });
  const workspace = await openWith(["一", "二"]);
  await select(workspace, [0, 0]);
  await applyTrustedInput({ operation: "insert_text", text: "　　" });
  await expect.poll(() => blocks(workspace)).toEqual(["　　一", "二"]);
  await select(workspace, [0, 0], [0, 3]);
  const data = new DataTransfer();
  workspace.editor().dispatchEvent(new ClipboardEvent(kind, { bubbles: true, cancelable: true, clipboardData: data }));
  await select(workspace, [1, 0]);
  workspace.editor().dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  await expect.poll(() => firstLines(workspace)).toEqual([kind === "copy" ? "|　　一" : "|", "|　　一二"]);
});

it("keeps the full-width spaces that the author typed at a drag of two paragraphs", async () => {
  const workspace = await openWith(["一", "二", "三"]);
  await select(workspace, [1, 0]);
  await applyTrustedInput({ operation: "insert_text", text: "　　" });
  await select(workspace, [0, 0], [1, 3]);
  const [editor, dataTransfer, end] = [workspace.editor(), new DataTransfer(), document.createRange()];
  const paragraphs = editor.querySelectorAll(":scope > p");
  paragraphs[0]!.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
  end.selectNodeContents(paragraphs[2]!);
  const { right, top, height } = end.getBoundingClientRect();
  editor.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer, clientX: right - 1, clientY: top + height / 2 }));
  await expect.poll(() => firstLines(workspace)).toEqual(["|一", "|　　二", "|三一", "|　　二"]);
});

it("takes a paste with full-width spaces back with one ⌘Z, and keeps the ones that the author types", async () => {
  const workspace = await openWith(["一"]);
  await select(workspace, [0, 1]);
  await put(workspace, { "text/plain": "甲\n　　乙" });
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => blocks(workspace)).toEqual(["一"]);
  await select(workspace, [0, 0]);
  await applyTrustedInput({ operation: "insert_text", text: "　　" });
  await expect.poll(() => blocks(workspace)).toEqual(["　　一"]);
});

it("copies three paragraphs of the manuscript, one of them empty, and pastes the same three", async () => {
  await updateClipboardPermission({ action: "grant" });
  const workspace = await openWith(["一", "", "二"]);
  await applyTrustedInput({ operation: "select_all" });
  const copied = new DataTransfer();
  workspace.editor().dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: copied }));
  await select(workspace, [2, 1]);
  await put(workspace, { "text/plain": copied.getData("text/plain"), "text/html": copied.getData("text/html") });
  expect(blocks(workspace)).toEqual(["一", "", "二一", "", "二"]);
});

it("drops formatted text at its place, and the text of a select-all stays", async () => {
  const workspace = await openWith(["一", "二"]);
  await applyTrustedInput({ operation: "select_all" });
  await put(workspace, TWO, 0);
  expect(blocks(workspace)).toEqual(["一甲", "乙", "二"]);
});

const key = (operation: "enter" | "backspace" | "delete" | "cut") => () => applyTrustedInput({ operation });
const press = (keys: string) => () => userEvent.keyboard(keys);
/** An input method that composes and confirms 「雨」 over the selection. */
const composes = async () => {
  await applyImeComposition({ text: "y", selectionStart: 1, selectionEnd: 1 });
  await applyImeComposition({ text: "yu", selectionStart: 2, selectionEnd: 2 });
  await applyTrustedInput({ operation: "insert_text", text: "雨" });
};

const INPUTS: { input: string; after: string[]; act: (workspace: Workspace) => Promise<unknown> }[] = [
  { input: "a paste", after: ["甲", "乙"], act: (workspace) => put(workspace, { "text/plain": "甲\n乙" }) },
  { input: "a paste of formatted text", after: ["甲", "乙"], act: (workspace) => put(workspace, TWO) },
  { input: "a letter", after: ["x"], act: press("x") },
  { input: "a digit", after: ["1"], act: press("1") },
  { input: "a space", after: [" "], act: press(" ") },
  { input: "a text with no key", after: ["字 "], act: () => applyTrustedInput({ operation: "insert_text", text: "字 " }) },
  { input: "a space with no key", after: [" "], act: () => applyTrustedInput({ operation: "insert_text", text: " " }) },
  { input: "Enter", after: ["", ""], act: key("enter") },
  { input: "a cut", after: [""], act: key("cut") },
  { input: "Backspace", after: [""], act: key("backspace") },
  { input: "Delete", after: [""], act: key("delete") },
  { input: "an input method", after: ["雨"], act: composes },
];

for (const texts of [["一二", "三", "四五"], ["一二"], [""], ["", "三", ""]]) {
  // The browser keeps an empty last paragraph at a composition, also after a selection by hand.
  it.each(texts.length > 1 && texts.at(-1) === "" ? INPUTS.filter((row) => row.act !== composes) : INPUTS)(`replaces all text with $input after the key of select-all, and one ⌘Z gives it back: ${JSON.stringify(texts)}`,
    async ({ after, act: input }) => {
      await updateClipboardPermission({ action: "grant" });
      const workspace = await openWith(texts);
      await applyTrustedInput({ operation: "select_all" });
      await input(workspace);
      await expect.poll(() => blocks(workspace)).toEqual(after);
      await applyTrustedInput({ operation: "undo_latest_author_action" });
      // An input that changed nothing gives no step.
      if (JSON.stringify(after) !== JSON.stringify(texts)) await expect.poll(() => blocks(workspace)).toEqual(texts);
    });
}

// Issue 2649: an input method gives the mark with no composition, and it is also the first selected character.
it("replaces two of three paragraphs with a text that starts with the same quotation mark as they do", async () => {
  const texts = ["“你来了。”她说。", "“我来了。”他答。", "窗外下着雨。"];
  const workspace = await openWith(texts);
  await select(workspace, [0, 0], [1, texts[1]!.length]);
  for (const text of ["“", "走吧。”"]) await applyTrustedInput({ operation: "insert_text", text });
  await expect.poll(() => blocks(workspace)).toEqual(["“走吧。”", "窗外下着雨。"]);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => blocks(workspace)).toEqual(texts);
});

it("puts the text of a select-all in the clipboard at a cut", async () => {
  await updateClipboardPermission({ action: "grant" });
  await openWith(["一", "二"]);
  await applyTrustedInput({ operation: "select_all" });
  await applyTrustedInput({ operation: "cut" });
  await expect.poll(() => navigator.clipboard.readText()).toBe("一\n二");
});

import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import type { FirstLine } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { applyImeComposition, applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { answer, decide, FIRST_PART, open as openPage, useDecisionPage } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK_IDS, blocks, candidateOf, showEditor, unmountEditor } from "./manuscript-editor-harness.ts";
import { CHAPTER } from "./scenario.ts";

// Each line of a candidate has the look of the paragraph that 接受 makes of it (ADR 0106; docs/design/ui-standards.md,
// "Proposal"). In the texts, `↵` is a line feed and `|` is the caret.
useDecisionPage();

const LONG = "渡口的风很冷，林舟把船推下了水，回头看了一眼岸上的灯火，心里却想着昨夜那封没有拆开的信。".repeat(3);
const candidate = () => document.querySelector<HTMLElement>(".block-proposal-text")!;
const feeds = (text: string) => text.replaceAll("↵", "\n");

/** The place of each line of text in `parts`, from the text edge of the editor and from the first line. */
function linePlaces(parts: Iterable<Element>): number[][] {
  const places: number[][] = [];
  for (const part of parts) {
    const editor = part.closest("[data-manuscript-editor]")!;
    const edge = editor.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(editor).paddingLeft);
    const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      for (const { left, top, right } of range.getClientRects()) {
        if (right === left) continue;
        const line = places.at(-1);
        // The marks of the changed words cut a line into parts.
        if (line !== undefined && Math.abs(line[1]! - top) < 2) line[2] = right - edge;
        else places.push([left - edge, top, right - edge]);
      }
    }
  }
  return places.map(([left, top, right]) => [left!, top! - places[0]![1]!, right!].map(Math.round));
}

/** The height from the top of the first line to the end of the last one. */
const contentHeight = (parts: readonly Element[]) => {
  const [first, last] = [parts[0]!, parts.at(-1)!];
  const { paddingTop, paddingBottom } = getComputedStyle(first);
  return Math.round(last.getBoundingClientRect().bottom - Number.parseFloat(paddingBottom) - first.getBoundingClientRect().top - Number.parseFloat(paddingTop));
};

const paragraph = (text: string, first_line?: FirstLine): ManuscriptParagraph =>
  ({ manuscript_block_id: BLOCK_IDS[0]!, text, ...first_line === undefined ? {} : { first_line } });
/** The candidate, the default of the Project, the first line of the target, and the paragraphs of the same look (`split_accepted_candidate`). */
it.each<[string, FirstLine, FirstLine | undefined, string[]]>([
  ["雨停了。", "indented", undefined, ["雨停了。"]],
  [`雨停了。↵${LONG}↵「走吧。」`, "indented", undefined, ["雨停了。", LONG, "「走吧。」"]],
  [`雨停了。↵${LONG}↵「走吧。」`, "flush", undefined, ["雨停了。", LONG, "「走吧。」"]],
  [`${LONG}↵${LONG}`, "indented", "flush", [LONG, LONG]],
  [`${LONG}↵${LONG}`, "flush", "indented", [LONG, LONG]],
  ["雨停了。↵ ↵他没有回头。", "indented", undefined, ["雨停了。", " ", "他没有回头。"]],
  // The Server gives no empty line of the model, but the author can make one. 接受 takes it away.
  ["↵雨停了。↵↵他没有回头。↵", "indented", undefined, ["", "雨停了。", "", "他没有回头。", ""]],
])("shows %s with the default %s and the first line %s as its paragraphs", async (text, paragraphFirstLine, own, paragraphs) => {
  await showEditor([paragraph("旧文字。", own)], { paragraphFirstLine, proposals: [candidateOf(BLOCK_IDS[0]!, feeds(text))] });
  const [before, stored] = [{ places: linePlaces([candidate()]), height: contentHeight([candidate()]) }, candidate().textContent];
  await unmountEditor();
  const { editor } = await showEditor(paragraphs.map((part, index) =>
    ({ ...paragraph(part, index === 0 ? own : undefined), manuscript_block_id: BLOCK_IDS[index]! })), { paragraphFirstLine });
  const parts = [...editor.querySelectorAll(":scope > p")];
  const after = { places: linePlaces(parts), height: contentHeight(parts) };
  await unmountEditor();

  expect({ before, stored }).toEqual({ before: after, stored: feeds(text) });
});

it("keeps the marks of the changed words over a line feed, and the places of the lines", async () => {
  await showEditor([paragraph("雨停了。他没有回头。")], { proposals: [candidateOf(BLOCK_IDS[0]!, "雨停了。\n风小了。\n他没有回头。")] });
  const marks = [...candidate().querySelectorAll(".proposal-change-mark")].map((mark) => mark.textContent).join("");
  const before = linePlaces([candidate()]);
  await unmountEditor();
  const { editor } = await showEditor(blocks("雨停了。", "风小了。", "他没有回头。"));
  const after = linePlaces(editor.querySelectorAll(":scope > p"));
  await unmountEditor();

  expect({ marks: marks.trim(), before }).toEqual({ marks: "风小了。", before: after });
});

it("changes no candidate of a small heading", async () => {
  await showEditor(blocks({ heading: "旧标题" }), { proposals: [candidateOf(BLOCK_IDS[0]!, "一\n二")] });
  const places = linePlaces([candidate()]).map(([left, top]) => [left, top]);
  const lineHeight = Number.parseFloat(getComputedStyle(candidate()).lineHeight);
  await unmountEditor();

  expect(places).toEqual([[0, 0], [0, lineHeight]]);
});

it.each(["change", "removal"] as const)("puts the tick of 接受 at the left edge of the manuscript text below a %s", async (kind) => {
  const removal = kind === "removal";
  await showEditor(blocks(LONG, "雨停了。"), { proposals: [{ ...candidateOf(BLOCK_IDS[0]!, removal ? "" : "风小了。"), removal }] });
  const text = document.createRange();
  text.selectNodeContents(document.querySelector("[data-manuscript-editor] > p")!);
  const edge = Math.min(...[...text.getClientRects()].map(({ left }) => left));
  const symbol = document.querySelector("[data-proposal-accept] path")!;
  // The box of the symbol does not have the width of its line.
  const tick = symbol.getBoundingClientRect().left - Number.parseFloat(getComputedStyle(symbol).strokeWidth) / 2;
  await unmountEditor();

  expect(Math.abs(tick - edge), `the tick at ${tick} px, and the text at ${edge} px`).toBeLessThanOrEqual(1);
});

/** The page with one candidate of `text`, where the caret is at `|`, or the selection is between two of them. */
async function openAt(text: string) {
  const [from, to = from] = [...text.matchAll(/\|/g)].map(({ index }, before) => index - before) as [number, number?];
  const candidate_text = feeds(text.replaceAll("|", ""));
  const workspace = await openPage({ candidate_text, operations: [{ ...FIRST_PART, candidate_text }] },
    (server) => { Object.assign(server, { undoEdits: true, sessionBases: true }); });
  await expect.poll(candidate).not.toBeNull();
  const editor = (workspace.editor() as TiptapEditorHTMLElement).editor!;
  let start = 0;
  editor.state.doc.forEach((node, position) => { if (node.type.name === "blockProposal") start = position + 1; });
  const select = async (anchor: number, head = anchor) => {
    editor.view.focus();
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, start + anchor, start + head)));
    await frames(2);
  };
  await select(from, to);
  /** The text with the caret. */
  const shown = () => {
    const now = editor.state.doc.nodeAt(start - 1)!.textContent;
    const { from: at, to: end, $from } = editor.state.selection;
    const marked = $from.parent.type.name !== "blockProposal" ? now : at === end ? `${now.slice(0, at - start)}|${now.slice(at - start)}`
      : `${now.slice(0, at - start)}|${now.slice(at - start, end - start)}|${now.slice(end - start)}`;
    return marked.replaceAll("\n", "↵");
  };
  return { workspace, shown, select };
}

const [LINE_START, LINE_END] = ["{Meta>}{ArrowLeft}{/Meta}", "{Meta>}{ArrowRight}{/Meta}"];
it.each<[string, string[], string]>([
  ["甲|乙↵丙", ["{Enter}", "x"], "甲↵x|乙↵丙"],
  ["甲↵丙|", ["{Enter}", "{Enter}", "x"], "甲↵丙↵↵x|"],
  ["甲↵|丙", ["{Enter}"], "甲↵↵|丙"],
  ["|甲↵丙", ["{Enter}"], "↵|甲↵丙"],
  ["甲↵|丙", ["{Backspace}", "x"], "甲x|丙"],
  ["甲↵↵|丙", ["{Backspace}"], "甲↵|丙"],
  ["甲|↵丙", ["{Delete}"], "甲|丙"],
  ["甲|↵丙", ["{ArrowRight}", "x"], "甲↵x|丙"],
  ["甲↵|丙", ["{ArrowLeft}", "x"], "甲x|↵丙"],
  ["甲|乙↵丙丁", ["{ArrowDown}", "x", "{ArrowUp}"], "甲|乙↵丙x丁"],
  ["甲|乙↵↵丙丁", ["{ArrowDown}", "x"], "甲乙↵x|↵丙丁"],
  ["甲↵丙|丁↵戊", [LINE_START, "x", LINE_END, "y"], "甲↵x丙丁y|↵戊"],
  ["甲|乙↵丙丁", ["{Shift>}{ArrowDown}{/Shift}", "x"], "甲x|丁"],
])("goes from %s with %j to %s", async (from, keys, to) => {
  const { shown } = await openAt(from);
  for (const key of keys) {
    await userEvent.keyboard(key);
    await frames(2);
  }

  await expect.poll(shown).toBe(to);
});

it("copies the text with its line feeds, and shows each line of a paste as a paragraph", async () => {
  await updateClipboardPermission({ action: "grant" });
  onTestFinished(async () => { await updateClipboardPermission({ action: "clear" }); });
  const { shown, select } = await openAt("甲|乙↵丙|丁");
  await userEvent.keyboard("{Meta>}c{/Meta}");
  await expect.poll(() => navigator.clipboard.readText()).toBe("乙\n丙");
  await navigator.clipboard.writeText("一\n二");
  await select(5);
  await userEvent.keyboard("{Meta>}v{/Meta}");

  await expect.poll(shown).toBe("甲乙↵丙丁一↵二|");
  expect(linePlaces([candidate()]).map(([left]) => left)).toEqual(Array(3).fill(linePlaces([candidate()])[0]![0]));
});

it("keeps one composition and the place of its line at the start of a line", async () => {
  const { workspace, shown } = await openAt("甲↵|丙");
  const places = () => linePlaces([candidate()]).map(([left, top]) => [left, top]);
  const before = places();
  const events: string[] = [];
  for (const name of ["compositionstart", "compositionend"]) workspace.editor().addEventListener(name, () => { events.push(name); });
  const during = [];
  for (const text of ["z", "zhong"]) {
    await applyImeComposition({ text, selectionStart: text.length, selectionEnd: text.length });
    await frames(2);
    during.push([shown(), places()]);
  }
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  await expect.poll(shown).toBe("甲↵中|丙");

  expect({ during, after: places(), events }).toEqual({ during: [["甲↵z|丙", before], ["甲↵zhong|丙", before]],
    after: before, events: ["compositionstart", "compositionend"] });
});

it("keeps the lines at their distances from the press of 接受 to the saved text, and the view does not scroll to another place", async () => {
  const { workspace } = await openAt(`雨停了|。↵${LONG}↵他没有回头。`);
  const lines = ["雨停了。", LONG, "他没有回头。"];
  const seen = () => {
    const paragraphs = [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > p")].slice(0, 3);
    return { texts: paragraphs.map((part) => part.innerText), places: linePlaces(paragraphs), scroll: document.querySelector(".editor-panel")!.scrollTop };
  };
  const shows = { texts: lines, places: linePlaces([candidate()]), scroll: seen().scroll };
  await decide(workspace, "accept");
  const pressed = seen();
  await answer(workspace, "accept");
  await expect.poll(workspace.saveState).toBe("saved");

  expect({ pressed, saved: seen(), stored: workspace.server.texts[CHAPTER]!.body })
    .toEqual({ pressed: shows, saved: shows, stored: [...lines, "Second", "Third"].join("\n") });
});

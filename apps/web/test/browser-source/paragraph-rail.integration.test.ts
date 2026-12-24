import { afterEach, beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { HeldBlock } from "../../src/accepted-at-click.ts";
import type { BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import type { ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { ManuscriptEditor } from "../../src/manuscript-editor.tsx";
import { RailCard } from "../../src/paragraph-rail.tsx";
import { withActEnvironment } from "./proposal-display-harness.ts";

const PROPOSAL = "018f0000-0000-7001-8000-0000002321b1";
const LINE = "江上的雾一直没有散，渡口的人都在等那条迟到的船。";
const LONG = LINE.repeat(4);

let mounted: { root: Root; page: HTMLElement } | undefined;

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

async function unmount() {
  if (mounted === undefined) return;
  const { root, page } = mounted;
  await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
  page.remove();
  mounted = undefined;
}

afterEach(unmount);

const blockId = (index: number) => `018f0000-0000-7001-8000-${(0x2321000 + index).toString(16).padStart(12, "0")}`;

/** The Blocks of a Chapter: `h` is a small heading, `-` an empty paragraph, and each other text a paragraph. */
function chapter(texts: string[]): ManuscriptParagraph[] {
  return texts.map((text, index) => text.startsWith("h:")
    ? { manuscript_block_id: blockId(index), text: text.slice(2), block_kind: "heading" as const }
    : { manuscript_block_id: blockId(index), text: text === "-" ? "" : text });
}

/** Shows the editor in the editor panel of a workspace of 600 px height, with the title and the status line. */
async function showEditor(blocks: ManuscriptParagraph[], proposals: BlockProposalProjection[] = []) {
  const page = document.createElement("section");
  page.className = "workspace";
  page.style.height = "600px";
  page.innerHTML = '<aside class="tree-panel"></aside><section class="editor-panel"><h2>第一章</h2>'
    + '<div data-editor-host=""></div><div class="editor-status"></div></section><aside></aside>';
  document.body.append(page);
  const host = page.querySelector<HTMLElement>("[data-editor-host]")!;
  host.style.display = "contents";
  const root = createRoot(host);
  mounted = { root, page };
  await withActEnvironment(async () => {
    await act(async () => { root.render(createElement(ManuscriptEditor, { blocks, editable: true, proposals })); });
  });
  await frames();
  const editor = page.querySelector<HTMLElement>("[data-manuscript-editor]")!;
  return { editor, panel: page.querySelector<HTMLElement>(".editor-panel")! };
}

const frames = async () => {
  for (let count = 0; count < 2; count += 1) await new Promise(requestAnimationFrame);
};

/** Each short line: `h` for a small heading, `p` for a paragraph, and `*` after the line of the current place. */
const lines = () => [...document.querySelectorAll(".paragraph-rail-lines span")]
  .map((line) => (line.hasAttribute("data-heading") ? "h" : "p") + (line.hasAttribute("data-current") ? "*" : ""));

async function openCard() {
  await userEvent.hover(document.querySelector(".paragraph-rail-lines")!);
  return [...document.querySelectorAll<HTMLButtonElement>("[data-paragraph-rail-card] button")];
}

const topInPanel = (block: Element, panel: HTMLElement) =>
  Math.round(block.getBoundingClientRect().top - panel.getBoundingClientRect().top);

it("shows at most 24 lines, the small headings first, and lists each paragraph with text in the card", async () => {
  await showEditor(chapter(Array.from({ length: 330 }, (_, index) => index % 11 === 0 ? `h:第${index}节` : LINE)));
  const headings = lines();
  await unmount();
  const texts = Array.from({ length: 303 }, (_, index) => [0, 100, 200].includes(index) ? `h:第${index}节`
    : [50, 51].includes(index) ? "-" : `${index}${LINE}`);
  await showEditor(chapter(texts), [{ proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL,
    blockId: blockId(5), sourceRunId: PROPOSAL, sourceDecisionId: PROPOSAL, text: "候选的文字。", eligible: true,
    candidateEditable: true, expectedHeads: [PROPOSAL] }]);
  const mixed = lines();
  const rows = await openCard();
  expect({ headings, mixed: { count: mixed.length, headings: mixed.filter((line) => line.startsWith("h")).length },
    rows: { count: rows.length, first: rows[0]!.textContent, heading: rows[1]!.hasAttribute("data-heading"),
      candidate: rows.some((row) => row.textContent === "候选的文字。") } }).toEqual({
    headings: ["h*", ...Array.from({ length: 23 }, () => "h")],
    mixed: { count: 24, headings: 3 },
    rows: { count: 301, first: "第0节", heading: false, candidate: false },
  });
});

it("shows the paragraphs of the text from the click of 接受 to the install of the new state", async () => {
  const blocks = chapter(["甲。", "乙。", "丙。", "丁。"]);
  await showEditor(blocks);
  const render = (props: { blocks: ManuscriptParagraph[]; heldBlocks?: HeldBlock[] }) => withActEnvironment(async () => {
    await act(async () => {
      mounted!.root.render(createElement(ManuscriptEditor, { editable: true, proposals: [], ...props }));
    });
  });
  const texts = async () => {
    await frames();
    const rows = (await openCard()).map((row) => row.textContent);
    await userEvent.unhover(document.querySelector(".paragraph-rail-lines")!);
    return rows;
  };
  const saved = await texts();
  // 接受 of a removal of 乙, and of a replacement of 丙 by three paragraphs: the page shows them at the click.
  await render({ blocks, heldBlocks: [{ blockId: blockId(1), removal: true },
    { blockId: blockId(2), text: "新丙。\n新段。\n再段。" }] });
  const held = await texts();
  const shown = [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > *")]
    .filter((node) => node.getClientRects().length > 0).map((node) => node.innerText);
  // Each paragraph of the candidate is a row of its own, which goes to its paragraph.
  const marked: string[][] = [];
  for (const text of ["再段。", "新段。"]) {
    (await openCard()).find((row) => row.textContent === text)!.click();
    await frames();
    // The mark of the click before still fades.
    marked.push([...document.querySelectorAll<HTMLElement>(".landing-mark")].map((node) => node.innerText)
      .filter((mark) => !marked.flat().includes(mark)));
    await userEvent.unhover(document.querySelector(".paragraph-rail-lines")!);
  }
  await render({ blocks: [blocks[0]!, { ...blocks[2]!, text: "新丙。" }, { manuscript_block_id: blockId(9), text: "新段。" },
    { manuscript_block_id: blockId(10), text: "再段。" }, blocks[3]!] });
  const installed = await texts();

  expect({ saved, held, shown, marked, installed }).toEqual({ saved: ["甲。", "乙。", "丙。", "丁。"],
    held: ["甲。", "新丙。", "新段。", "再段。", "丁。"], shown: ["甲。", "新丙。", "新段。", "再段。", "丁。"],
    marked: [["再段。"], ["新段。"]], installed: ["甲。", "新丙。", "新段。", "再段。", "丁。"] });
});

it("closes a kept card when the pointer moves at another place", async () => {
  const blocks = chapter(["甲。", "乙。"]);
  const { panel } = await showEditor(blocks);
  // The pointer left the rail while this new one replaced the earlier one.
  await userEvent.hover(panel, { position: { x: 5, y: 5 } });
  await withActEnvironment(async () => {
    await act(async () => {
      mounted!.root.render(createElement(RailCard.Provider, { value: { current: {} } },
        createElement(ManuscriptEditor, { blocks, editable: true, proposals: [] })));
    });
  });
  const card = () => document.querySelector("[data-paragraph-rail-card]");
  await expect.poll(card).not.toBeNull();
  await userEvent.hover(document.querySelector("[data-manuscript-editor] > p")!);
  await expect.poll(card).toBeNull();
});

it("moves the line of the current place while the author scrolls and writes", async () => {
  const { editor, panel } = await showEditor(chapter(Array.from({ length: 20 }, (_, index) => `${index}${LONG}`)));
  const start = lines().indexOf("p*");
  const tenth = editor.children[10]!;
  panel.scrollTop += topInPanel(tenth, panel) - 100;
  await frames();
  const scrolled = { current: lines().indexOf("p*"), scrollbar: panel.hasAttribute("data-scrolling") };
  const ninth = editor.children[9]!.firstChild!;
  editor.focus({ preventScroll: true });
  document.getSelection()!.collapse(ninth, ninth.textContent!.length);
  await frames();
  await userEvent.keyboard("{Enter}{Enter}{Enter}{Enter}");
  await frames();
  expect({ start, scrolled, written: lines().indexOf("p*"), count: lines().length })
    .toEqual({ start: 0, scrolled: { current: 10, scrollbar: true }, written: 9, count: 20 });
});

it("moves the line of the current place when the panel becomes narrower, with no scroll", async () => {
  const { editor, panel } = await showEditor(chapter(Array.from({ length: 20 }, (_, index) => `${index}${LONG}`)));
  panel.style.width = "760px";
  await frames();
  panel.scrollTop += topInPanel(editor.children[10]!, panel) - 100;
  await frames();
  const before = lines().indexOf("p*");
  // A divider or a collapse changes the width of the panel. The paragraphs above get more lines and move down.
  panel.style.width = "520px";
  await expect.poll(() => lines().indexOf("p*")).toBeLessThan(10);
  expect(before).toBe(10);
});

it("goes to the paragraph of a row of the card and marks it with the landing mark", async () => {
  const { editor, panel } = await showEditor(chapter(Array.from({ length: 20 }, (_, index) => `${index}${LONG}`)));
  const rows = await openCard();
  await userEvent.click(rows[15]!);
  const target = editor.children[15]!;
  await expect.poll(() => topInPanel(target, panel)).toBe(120);
  await frames();
  expect({ mark: getComputedStyle(target).animationName, current: lines().indexOf("p*"),
    row: document.querySelector("[data-paragraph-rail-card] [aria-current]")?.textContent?.slice(0, 2) })
    .toEqual({ mark: "landing-mark-1", current: 15, row: "15" });
});

it("reads the layout a few times for one key press in a Chapter of 300 paragraphs, not once for each paragraph",
  async () => {
    const { editor, panel } = await showEditor(chapter(Array.from({ length: 300 }, (_, index) => `${index}${LINE}`)));
    // Paragraph 25 has a line and is the current place. A new paragraph after paragraph 24 moves it below the reading
    // line, so the current line goes to paragraph 12, the line before it.
    panel.scrollTop += topInPanel(editor.children[25]!, panel) - 115;
    await frames();
    const before = lines().indexOf("p*");
    const text = editor.children[24]!.firstChild!;
    editor.focus({ preventScroll: true });
    document.getSelection()!.collapse(text, text.textContent!.length);
    await frames();
    let reads = 0;
    const counted = <T extends object>(owner: T, name: string) => {
      const original = Object.getOwnPropertyDescriptor(owner, name)!;
      Object.defineProperty(owner, name, original.get === undefined
        ? { ...original, value: function read(this: unknown, ...values: unknown[]) {
          reads += 1;
          return (original.value as (...values: unknown[]) => unknown).apply(this, values);
        } }
        : { ...original, get() { reads += 1; return original.get!.call(this); } });
      return () => Object.defineProperty(owner, name, original);
    };
    const restore = [counted(Element.prototype, "getBoundingClientRect"), counted(Element.prototype, "getClientRects"),
      counted(HTMLElement.prototype, "offsetTop"), counted(HTMLElement.prototype, "offsetHeight")];
    try {
      await userEvent.keyboard("{Enter}");
      await frames();
    } finally {
      for (const undo of restore) undo();
    }
    // A read for each paragraph would be 300 reads.
    expect({ before, after: lines().indexOf("p*"), count: lines().length, fewReads: reads < 30 })
      .toEqual({ before: 2, after: 1, count: 24, fewReads: true });
  });

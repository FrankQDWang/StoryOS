import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { afterEach, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { HeldBlock } from "../../src/accepted-at-click.ts";
import type { BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import { ManuscriptEditor } from "../../src/manuscript-editor.tsx";
import type { ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { withActEnvironment } from "./proposal-display-harness.ts";

// The held form of an accepted Block is the page of the installed state (ADR 0123, #2296).

const [FIRST, SECOND, THIRD] = ["018f0000-0000-7001-8000-000000229601", "018f0000-0000-7001-8000-000000229602",
  "018f0000-0000-7001-8000-000000229603"];
const OTHER = "018f0000-0000-7001-8000-000000229604";
const BLOCKS: ManuscriptParagraph[] = [{ manuscript_block_id: FIRST, text: "Base" },
  { manuscript_block_id: SECOND, text: "Second" }, { manuscript_block_id: THIRD, text: "Third" }];

let mounted: { root: Root; host: HTMLElement; styles: HTMLLinkElement } | undefined;
afterEach(async () => {
  if (mounted === undefined) return;
  const { root, host, styles } = mounted;
  await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
  host.remove();
  styles.remove();
  mounted = undefined;
});

/** An editor with the look of the writing page. */
async function editorHost() {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const host = document.createElement("div");
  host.className = "writing-workspace";
  // The first render of React clears the host, so the style sheet is in the head.
  document.head.append(styles);
  document.body.append(host);
  await new Promise((resolve) => { styles.onload = resolve; });
  const root = createRoot(host);
  mounted = { root, host, styles };
  // The install of a new state starts a new editor (`editorKey` of `stage1-view.tsx`), so `installed` does too.
  let editors = 0;
  const show = (blocks: readonly ManuscriptParagraph[], heldBlocks: readonly HeldBlock[] = [],
    proposals: readonly BlockProposalProjection[] = [], installed = false) => withActEnvironment(async () => {
    if (installed) editors += 1;
    await act(async () => { root.render(createElement(ManuscriptEditor, { key: editors, blocks, editable: false,
      heldBlocks, proposals })); });
  });
  /** The text of each Block of the document of the editor. */
  const saved = () => {
    const doc = host.querySelector<TiptapEditorHTMLElement>("[data-manuscript-editor]")?.editor?.state.doc;
    if (doc === undefined) throw new Error("The editor has no document.");
    return Array.from({ length: doc.childCount }, (_, index) => doc.child(index).textContent);
  };
  /** The text and the place of each top-level node that the page shows. */
  const shown = () => [...host.querySelectorAll<HTMLElement>("[data-manuscript-editor] > *")]
    .filter((node) => node.getClientRects().length > 0).map((node) => {
      const { top, height } = node.getBoundingClientRect();
      return { text: node.innerText, top, height };
    });
  return { host, show, shown, saved };
}

const other: BlockProposalProjection = { proposalId: OTHER, operationId: OTHER, revisionId: OTHER, blockId: FIRST,
  sourceRunId: OTHER, sourceDecisionId: OTHER, text: "Other text.", eligible: false, expectedHeads: [OTHER] };

const NEW = ["018f0000-0000-7001-8000-000000229605", "018f0000-0000-7001-8000-000000229606"];
const paragraph = (manuscript_block_id: string, text: string): ManuscriptParagraph => ({ manuscript_block_id, text });
// Each row has the Blocks before the Acceptance, the held Blocks, and the Blocks that the Server installs
// (`accepted_chapter_blocks`, crates/storyos-core/src/accepted_chapter.rs).
it.each([
  { name: "a replacement", blocks: BLOCKS, held: [{ blockId: FIRST, text: "Accepted text." }],
    installed: [paragraph(FIRST, "Accepted text."), BLOCKS[1]!, BLOCKS[2]!] },
  { name: "an empty text", blocks: BLOCKS, held: [{ blockId: FIRST, text: "" }],
    installed: [paragraph(FIRST, ""), BLOCKS[1]!, BLOCKS[2]!] },
  { name: "a text with line feeds and empty parts", blocks: BLOCKS,
    held: [{ blockId: SECOND, text: "\nOne line.\n\nTwo lines.\n" }],
    installed: [BLOCKS[0]!, paragraph(SECOND, "One line."), paragraph(NEW[0]!, "Two lines."), BLOCKS[2]!] },
  { name: "a heading with a second part",
    blocks: [{ ...paragraph(FIRST, "Title"), block_kind: "heading" }, BLOCKS[1]!],
    held: [{ blockId: FIRST, text: "New title\nA paragraph." }],
    installed: [{ ...paragraph(FIRST, "New title"), block_kind: "heading" }, paragraph(NEW[0]!, "A paragraph."),
      BLOCKS[1]!] },
  { name: "a text with only line feeds", blocks: BLOCKS, held: [{ blockId: SECOND, text: "\n\n" }],
    installed: [BLOCKS[0]!, paragraph(SECOND, ""), BLOCKS[2]!] },
  { name: "a removal", blocks: BLOCKS, held: [{ blockId: SECOND, removal: true }],
    installed: [BLOCKS[0]!, BLOCKS[2]!] },
  { name: "a removal of each Block", blocks: BLOCKS,
    held: BLOCKS.map((block) => ({ blockId: block.manuscript_block_id, removal: true })),
    installed: [paragraph(FIRST, "")] },
  { name: "an empty text of an empty Block", blocks: [BLOCKS[0]!, paragraph(SECOND, ""), BLOCKS[2]!],
    held: [{ blockId: SECOND, text: "" }], installed: [BLOCKS[0]!, paragraph(SECOND, ""), BLOCKS[2]!] },
] as { name: string; blocks: ManuscriptParagraph[]; held: HeldBlock[]; installed: ManuscriptParagraph[] }[])(
  "shows the page of the installed state for $name, with the saved text in the document", async ({ blocks, held,
    installed }) => {
  const editor = await editorHost();
  await editor.show(blocks);
  await editor.show(blocks, held);
  const heldPage = editor.shown();
  // The document of the editor keeps the saved text under the shown text.
  const saved = editor.saved();
  await editor.show(installed, [], [], true);
  expect({ held: heldPage, saved }).toEqual({ held: editor.shown(), saved: blocks.map((block) => block.text) });
});

it("keeps the card of a second candidate of the same Block, and its place, from the held page to the installed page "
  + "of a candidate with two parts",
  async () => {
    const editor = await editorHost();
    // The new Block of the second part shows after the card of the first part, as the installed state has it.
    const held = { blockId: FIRST, text: "Accepted text.\nA new part." };
    await editor.show(BLOCKS, [held], [other]);
    const heldPage = editor.shown();
    await editor.show([paragraph(FIRST, "Accepted text."), paragraph(NEW[0]!, "A new part."), ...BLOCKS.slice(1)], [],
      [other], true);
    expect(heldPage).toEqual(editor.shown());
    expect(heldPage[1]?.text).toContain("Other text.");
  });

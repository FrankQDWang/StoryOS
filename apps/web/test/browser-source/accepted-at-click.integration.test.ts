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

let mounted: { root: Root; host: HTMLElement } | undefined;
afterEach(async () => {
  if (mounted === undefined) return;
  const { root, host } = mounted;
  await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
  host.remove();
  mounted = undefined;
});

/** An editor with the look of the writing page. */
async function editorHost() {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const host = document.createElement("div");
  host.className = "writing-workspace";
  host.append(styles);
  document.body.append(host);
  await new Promise((resolve) => { styles.onload = resolve; });
  const root = createRoot(host);
  mounted = { root, host };
  // The install of a new state starts a new editor (`editorKey` of `stage1-view.tsx`), so `installed` does too.
  let editors = 0;
  const show = (blocks: readonly ManuscriptParagraph[], heldBlocks: readonly HeldBlock[] = [],
    proposals: readonly BlockProposalProjection[] = [], installed = false) => withActEnvironment(async () => {
    if (installed) editors += 1;
    await act(async () => { root.render(createElement(ManuscriptEditor, { key: editors, blocks, editable: false,
      heldBlocks, proposals })); });
  });
  /** The top-level node of the Block `blockId` in the document. */
  const block = (blockId: string) => host.querySelectorAll<HTMLElement>("[data-manuscript-editor] > *")
    .item(BLOCKS.findIndex((item) => item.manuscript_block_id === blockId));
  /** The text and the place of each top-level node that the page shows. */
  const shown = () => [...host.querySelectorAll<HTMLElement>("[data-manuscript-editor] > *")]
    .filter((node) => node.getClientRects().length > 0).map((node) => {
      const { top, height } = node.getBoundingClientRect();
      return { text: node.innerText, top, height };
    });
  return { host, show, shown, block };
}

const other: BlockProposalProjection = { proposalId: OTHER, operationId: OTHER, revisionId: OTHER, blockId: FIRST,
  sourceRunId: OTHER, sourceDecisionId: OTHER, text: "Other text.", eligible: false, expectedHeads: [OTHER] };

it.each([
  { name: "a replacement", held: { blockId: FIRST, text: "Accepted text." }, installed: "Accepted text." },
  { name: "an empty text", held: { blockId: FIRST, text: "" }, installed: "" },
  { name: "a text with a line break", held: { blockId: SECOND, text: "One line.\nTwo lines." },
    installed: "One line.\nTwo lines." },
  { name: "a removal", held: { blockId: SECOND, removal: true as const }, installed: undefined },
] as { name: string; held: HeldBlock; installed: string | undefined }[])(
  "shows the page of the installed state for $name, with the saved text in the document", async ({ held,
    installed }) => {
  const editor = await editorHost();
  await editor.show(BLOCKS);
  const before = editor.shown();
  await editor.show(BLOCKS, [held]);
  const heldPage = editor.shown();
  // The document keeps the saved text of the Block under the shown text.
  const saved = editor.block(held.blockId).textContent;
  await editor.show(BLOCKS.flatMap((block) => block.manuscript_block_id !== held.blockId ? [block]
    : installed === undefined ? [] : [{ ...block, text: installed }]), [], [], true);
  expect({ held: heldPage, saved }).toEqual({ held: editor.shown(),
    saved: `${"removal" in held ? "" : held.text}${BLOCKS.find((block) =>
      block.manuscript_block_id === held.blockId)!.text}` });
  expect(heldPage).not.toEqual(before);
});

it("keeps the card of a second candidate of the same Block, and its place, from the held page to the installed page",
  async () => {
    const editor = await editorHost();
    const held = { blockId: FIRST, text: "Accepted text." };
    await editor.show(BLOCKS, [held], [other]);
    const heldPage = editor.shown();
    await editor.show([{ ...BLOCKS[0]!, text: held.text }, ...BLOCKS.slice(1)], [], [other], true);
    expect(heldPage).toEqual(editor.shown());
    expect(heldPage[1]?.text).toContain("Other text.");
  });

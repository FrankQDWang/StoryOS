import { afterEach, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import { ManuscriptEditor, type ManuscriptPlace } from "../../src/manuscript-editor.tsx";
import type { ProposalFocus } from "../../src/proposal-navigation.ts";
import { withActEnvironment } from "./proposal-display-harness.ts";

const BLOCKS = ["018f0000-0000-7001-8000-000000209221", "018f0000-0000-7001-8000-000000209222",
  "018f0000-0000-7001-8000-000000209223"];
const PROPOSAL = "018f0000-0000-7001-8000-000000209224";

let mounted: { root: Root; host: HTMLElement } | undefined;

afterEach(async () => {
  if (mounted !== undefined) {
    const { root, host } = mounted;
    await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
    host.remove();
    mounted = undefined;
  }
});

const inView = (target: Element | Range) => {
  const rect = target.getBoundingClientRect();
  // A scroll to the bottom edge can leave a part of a pixel below it.
  return Math.round(rect.top) >= 0 && Math.round(rect.bottom) <= innerHeight;
};

it("keeps the match of a search result in view when the Proposal focus of an earlier navigation renders again",
  async () => {
    // The Proposal is at the first Block, and the match is in the third Block, below a Block higher than the screen.
    const blocks = [{ manuscript_block_id: BLOCKS[0]!, text: "开头" },
      { manuscript_block_id: BLOCKS[1]!, text: "长".repeat(6000) },
      { manuscript_block_id: BLOCKS[2]!, text: "开头星辰结尾" }];
    const candidate: BlockProposalProjection = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL,
      blockId: BLOCKS[0]!, sourceRunId: PROPOSAL, sourceDecisionId: PROPOSAL, text: "开头，改写。", eligible: true,
      candidateEditable: true, expectedHeads: [PROPOSAL] };
    const focus: ProposalFocus = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL,
      blockId: BLOCKS[0]! };
    const place: ManuscriptPlace = { blockId: BLOCKS[2]!, start: 2, end: 4, text: "星辰" };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted = { root, host };
    const show = (proposals: BlockProposalProjection[], focusPlace?: ManuscriptPlace) =>
      withActEnvironment(async () => {
        await act(async () => {
          root.render(createElement(ManuscriptEditor, { blocks, editable: true, proposals, focusProposal: focus,
            focusPlace }));
        });
      });
    await show([candidate]);
    await expect.poll(() => inView(host.querySelector(".block-proposal")!)).toBe(true);
    await show([candidate], place);
    await expect.poll(() => getSelection()!.toString()).toBe("星辰");
    expect(inView(getSelection()!.getRangeAt(0))).toBe(true);

    // A new read of the open suggestions gives the same Proposal again.
    await show([{ ...candidate }]);

    expect({ selected: getSelection()!.toString(), inView: inView(getSelection()!.getRangeAt(0)) })
      .toEqual({ selected: "星辰", inView: true });
  });

it("gives the caret of an accepted removal when the editor accepts input, and not after an act of the author", async () => {
  const two = [{ manuscript_block_id: BLOCKS[0]!, text: "One." }, { manuscript_block_id: BLOCKS[2]!, text: "Two." }];
  // A second open Proposal shows its candidate after the mount, and its projection replaces the document.
  const second: BlockProposalProjection = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL,
    blockId: BLOCKS[2]!, sourceRunId: PROPOSAL, sourceDecisionId: PROPOSAL, text: "Two, again.", eligible: true,
    candidateEditable: true, expectedHeads: [PROPOSAL] };
  const rows = [
    { name: "a second open Proposal", blocks: two, caret: { blockId: BLOCKS[0]!, offset: 4 }, act: "none" },
    { name: "a second open Proposal after the start of input", blocks: two, caret: { blockId: BLOCKS[0]!, offset: 4 },
      act: "late" },
    { name: "the only Block", blocks: [{ manuscript_block_id: BLOCKS[1]!, text: "" }],
      caret: { blockId: BLOCKS[1]!, offset: 0 }, act: "none" },
    { name: "a new Chapter", blocks: two, caret: undefined, act: "none" },
    { name: "a pointer down", blocks: two, caret: { blockId: BLOCKS[0]!, offset: 4 }, act: "pointer" },
    { name: "a key in another control", blocks: two, caret: { blockId: BLOCKS[0]!, offset: 4 }, act: "key" },
  ] as const;
  const observed = [];
  for (const row of rows) {
    const host = document.createElement("div");
    const other = document.createElement("input");
    document.body.append(host, other);
    const root = createRoot(host);
    const show = (editable: boolean, proposals: BlockProposalProjection[]) => withActEnvironment(async () => {
      await act(async () => {
        root.render(createElement(ManuscriptEditor, { blocks: row.blocks, editable, proposals,
          acceptedCaret: row.caret }));
      });
    });
    try {
      await show(false, []);
      if (row.act !== "late") await show(false, [second]);
      else await show(true, []);
      if (row.act === "pointer") document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      if (row.act === "key") {
        other.focus();
        other.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
        other.blur();
      }
      await show(true, [second]);
      const editor = host.querySelector("[data-manuscript-editor]");
      const selection = getSelection()!;
      const focused = document.activeElement === editor;
      // The caret as the paragraph of the manuscript and the offset in it.
      const anchor = selection.anchorNode;
      const paragraph = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest("p");
      const index = Array.from(editor?.querySelectorAll(":scope > p") ?? []).indexOf(paragraph!);
      observed.push([row.name, focused, focused ? [index, selection.anchorOffset] : null]);
    } finally {
      await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
      host.remove();
      other.remove();
    }
  }
  expect(observed).toEqual([
    ["a second open Proposal", true, [0, 4]],
    ["a second open Proposal after the start of input", true, [0, 4]],
    ["the only Block", true, [0, 0]],
    ["a new Chapter", false, null],
    ["a pointer down", false, null],
    ["a key in another control", false, null],
  ]);
});

it("puts the caret and the focus mark of a location link to a removal on its target Block and its card", async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
  const blocks = [{ manuscript_block_id: BLOCKS[0]!, text: "One." }, { manuscript_block_id: BLOCKS[1]!, text: "Two." }];
  const removal: BlockProposalProjection = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL,
    blockId: BLOCKS[1]!, sourceRunId: PROPOSAL, sourceDecisionId: PROPOSAL, text: "", eligible: true,
    expectedHeads: [PROPOSAL], removal: true, explanation: "Why.", focused: true };
  const focus: ProposalFocus = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL, blockId: BLOCKS[1]! };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  try {
    await withActEnvironment(async () => {
      await act(async () => {
        root.render(createElement(ManuscriptEditor, { blocks, editable: true, proposals: [removal], focusProposal: focus }));
      });
    });
    const editor = host.querySelector("[data-manuscript-editor]")!;
    const card = host.querySelector<HTMLElement>(".block-proposal")!;
    await expect.poll(() => card.getAttribute("data-proposal-focused")).toBe("true");
    const selection = getSelection()!;
    const anchor = selection.anchorNode;
    const paragraph = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest("p");
    expect({ focused: document.activeElement === editor,
      at: [Array.from(editor.querySelectorAll(":scope > p")).indexOf(paragraph!), selection.anchorOffset],
      inCard: card.contains(anchor ?? null), mark: getComputedStyle(card, "::before").backgroundColor })
      .toEqual({ focused: true, at: [1, 0], inCard: false, mark: "rgb(93, 89, 81)" });
  } finally {
    styles.remove();
  }
});

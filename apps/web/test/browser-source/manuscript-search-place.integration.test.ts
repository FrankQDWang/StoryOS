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

it.each([{ elsewhere: false }, { elsewhere: true }])(
  "gives the focus at the first caret to an editor that starts read-only when it accepts input (another focus $elsewhere)",
  async ({ elsewhere }) => {
    const blocks = [{ manuscript_block_id: BLOCKS[0]!, text: "One." }, { manuscript_block_id: BLOCKS[2]!, text: "Two." }];
    const host = document.createElement("div");
    const other = document.createElement("input");
    document.body.append(host, other);
    const root = createRoot(host);
    mounted = { root, host };
    const show = (editable: boolean) => withActEnvironment(async () => {
      await act(async () => {
        root.render(createElement(ManuscriptEditor, { blocks, editable, initialSelection: { anchor: 5, head: 5 } }));
      });
    });
    try {
      await show(false);
      expect(document.activeElement).toBe(document.body);
      if (elsewhere) other.focus();
      await show(true);
      const editor = host.querySelector("[data-manuscript-editor]");
      const selection = getSelection()!;
      expect({ focused: document.activeElement === editor, other: document.activeElement === other,
        at: elsewhere ? null : [selection.anchorNode?.textContent, selection.anchorOffset] })
        .toEqual({ focused: !elsewhere, other: elsewhere, at: elsewhere ? null : ["One.", 4] });
    } finally {
      other.remove();
    }
  });

import { afterEach, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import { ManuscriptEditor, type ManuscriptPlace } from "../../src/manuscript-editor.tsx";
import type { ProposalFocus } from "../../src/proposal-navigation.ts";
import { baseColour } from "./base-colour.ts";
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

it("gives the next editor part the caret of the earlier one, but no focus that the author has elsewhere", async () => {
  const blocks = [{ manuscript_block_id: BLOCKS[0]!, text: "One." }, { manuscript_block_id: BLOCKS[2]!, text: "Two." }];
  const earlier = [blocks[0]!, { manuscript_block_id: BLOCKS[1]!, text: "Removed." }, blocks[1]!];
  // An open Proposal shows its candidate after the mount, and its projection replaces the document.
  const second: BlockProposalProjection = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL,
    blockId: BLOCKS[2]!, sourceRunId: PROPOSAL, sourceDecisionId: PROPOSAL, text: "Two, again.", eligible: true,
    candidateEditable: true, expectedHeads: [PROPOSAL] };
  const at = (owner: string, anchor: number, head = anchor) => ({ anchor: { owner, offset: anchor }, head: { owner, offset: head } });
  const observed = [];
  for (const { name, selected, focused = true, elsewhere = false } of [
    { name: "a caret in a Block", selected: at(BLOCKS[2]!, 2) },
    { name: "a selection", selected: at(BLOCKS[2]!, 1, 3) },
    { name: "a caret in a Block that left", selected: at(BLOCKS[1]!, 3) },
    { name: "an editor with no focus", selected: at(BLOCKS[2]!, 2), focused: false },
    { name: "a focus in another control", selected: at(BLOCKS[2]!, 2), elsewhere: true },
  ]) {
    const host = document.createElement("div");
    const other = document.createElement("input");
    document.body.append(host, other);
    const root = createRoot(host);
    if (elsewhere) other.focus();
    const keptCaret = { current: { selected, blocks: earlier.map((block) => block.manuscript_block_id), focused } };
    for (const proposals of [[], [second]]) {
      await withActEnvironment(async () => {
        await act(async () => { root.render(createElement(ManuscriptEditor, { blocks, editable: true, proposals, keptCaret })); });
      });
    }
    const selection = getSelection()!;
    const paragraph = selection.anchorNode?.parentElement?.closest("p")?.textContent;
    observed.push([name, document.activeElement === host.querySelector("[data-manuscript-editor]")
      ? [paragraph, selection.anchorOffset, selection.focusOffset] : document.activeElement === other]);
    await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
    host.remove();
    other.remove();
  }
  expect(observed).toEqual([["a caret in a Block", ["Two.", 2, 2]], ["a selection", ["Two.", 1, 3]],
    ["a caret in a Block that left", ["One.", 4, 4]], ["an editor with no focus", false], ["a focus in another control", true]]);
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
  // A replacement of another Proposal on the same Block: its card comes before the removal card.
  const replacement: BlockProposalProjection = { ...removal, proposalId: BLOCKS[2]!, operationId: BLOCKS[2]!,
    revisionId: BLOCKS[2]!, text: "Two, again.", candidateEditable: true, removal: false, explanation: "",
    focused: false };
  const focus: ProposalFocus = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL, blockId: BLOCKS[1]! };
  const observed = [];
  let muted = "";
  try {
    muted = baseColour("--muted");
    for (const [name, proposals] of [["the removal card", [removal]],
      ["a replacement card, then the removal card", [replacement, removal]]] as const) {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      try {
        await withActEnvironment(async () => {
          await act(async () => {
            root.render(createElement(ManuscriptEditor, { blocks, editable: true, proposals: [...proposals],
              focusProposal: focus }));
          });
        });
        const editor = host.querySelector("[data-manuscript-editor]")!;
        const card = host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${PROPOSAL}"]`)!;
        await expect.poll(() => card.getAttribute("data-proposal-focused")).toBe("true");
        const selection = getSelection()!;
        const anchor = selection.anchorNode;
        const paragraph = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest("p");
        observed.push([name, { focused: document.activeElement === editor,
          at: [Array.from(editor.querySelectorAll(":scope > p")).indexOf(paragraph!), selection.anchorOffset],
          inCard: anchor?.parentElement?.closest(".block-proposal") !== null
            || (anchor instanceof Element && anchor.closest(".block-proposal") !== null),
          mark: getComputedStyle(card, "::before").backgroundColor }]);
      } finally {
        await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
        host.remove();
      }
    }
  } finally {
    styles.remove();
  }
  const expected = { focused: true, at: [1, 0], inCard: false, mark: muted };
  expect(observed).toEqual([["the removal card", expected], ["a replacement card, then the removal card", expected]]);
});

it("keeps the caret of the earlier editor part after an earlier location link, and follows a new location link", async () => {
  // Blocks A and C stay after the removal of B, and an open replacement of C has the location focus of an earlier link.
  const blocks = [{ manuscript_block_id: BLOCKS[0]!, text: "One." }, { manuscript_block_id: BLOCKS[2]!, text: "Three." }];
  const replacement: BlockProposalProjection = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL,
    blockId: BLOCKS[2]!, sourceRunId: PROPOSAL, sourceDecisionId: PROPOSAL, text: "Three, again.", eligible: true,
    candidateEditable: true, expectedHeads: [PROPOSAL] };
  const earlier: ProposalFocus = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL, blockId: BLOCKS[2]! };
  const end = { owner: BLOCKS[0]!, offset: 4 };
  const keptCaret = { current: { selected: { anchor: end, head: end }, blocks: blocks.map((block) => block.manuscript_block_id), focused: true } };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  const show = (editable: boolean, focusProposal: ProposalFocus) => withActEnvironment(async () => {
    await act(async () => {
      root.render(createElement(ManuscriptEditor, { blocks, editable, proposals: [replacement], focusProposal,
        keptCaret }));
    });
  });
  const caret = () => {
    const selection = getSelection()!;
    const anchor = selection.anchorNode;
    const element = anchor instanceof Element ? anchor : anchor?.parentElement;
    return [element?.closest(".block-proposal") === null ? element?.closest("p")?.textContent : "candidate",
      selection.anchorOffset];
  };
  await show(true, earlier);
  await show(true, earlier);
  const afterReopen = caret();
  // A new location action on the same link.
  await show(true, { ...earlier });
  expect({ afterReopen, afterLink: caret() }).toEqual({ afterReopen: ["One.", 4], afterLink: ["candidate", 0] });
});

it("shows the landing mark one time for a place when the same view first accepts no input and then accepts input",
  async () => {
    const blocks = [{ manuscript_block_id: BLOCKS[0]!, text: "开头" },
      { manuscript_block_id: BLOCKS[2]!, text: "开头星辰结尾" }];
    const place: ManuscriptPlace = { blockId: BLOCKS[2]!, start: 2, end: 4, text: "星辰" };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted = { root, host };
    // Each start of the mark: a new round class of a Block.
    const starts: string[] = [];
    const rounds = new WeakMap<Element, string>();
    const watch = new MutationObserver((records) => {
      for (const record of records) {
        const block = record.target as Element;
        const round = [...block.classList].find((name) => /^landing-mark-\d$/.test(name));
        if (round === undefined || rounds.get(block) === round) continue;
        rounds.set(block, round);
        starts.push(block.textContent);
      }
    });
    watch.observe(host, { subtree: true, attributes: true, attributeFilter: ["class"] });
    const show = (editable: boolean, focusPlace: ManuscriptPlace) => withActEnvironment(async () => {
      await act(async () => {
        root.render(createElement(ManuscriptEditor, { blocks, editable, proposals: [], focusPlace }));
      });
    });
    await show(false, place);
    await expect.poll(() => starts.length).toBe(1);
    const view = host.querySelector("[contenteditable]");
    await show(true, place);
    await expect.poll(() => getSelection()!.toString()).toBe("星辰");
    const same = { view: host.querySelector("[contenteditable]") === view, starts: [...starts] };
    // A new place in the same view shows the mark again.
    await show(true, { ...place, start: 0, end: 2, text: "开头" });
    await expect.poll(() => getSelection()!.toString()).toBe("开头");
    await expect.poll(() => starts.length).toBe(2);
    watch.disconnect();

    expect(same).toEqual({ view: true, starts: ["开头星辰结尾"] });
  });

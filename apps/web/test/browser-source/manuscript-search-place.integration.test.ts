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

it("gives the caret of an accepted removal when the editor accepts input, and not after an act of the author", async () => {
  const two = [{ manuscript_block_id: BLOCKS[0]!, text: "One." }, { manuscript_block_id: BLOCKS[2]!, text: "Two." }];
  // A second open Proposal shows its candidate after the mount, and its projection replaces the document.
  const second: BlockProposalProjection = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL,
    blockId: BLOCKS[2]!, sourceRunId: PROPOSAL, sourceDecisionId: PROPOSAL, text: "Two, again.", eligible: true,
    candidateEditable: true, expectedHeads: [PROPOSAL] };
  const end = { blockId: BLOCKS[0]!, offset: 4 };
  type Act = "none" | "late" | "pointer" | "key" | "body key" | "focus";
  const rows: { name: string; blocks: typeof two; caret?: typeof end; act: Act; earlier?: Act }[] = [
    { name: "a second open Proposal", blocks: two, caret: end, act: "none" },
    { name: "a second open Proposal after the start of input", blocks: two, caret: end, act: "late" },
    { name: "the only Block", blocks: [{ manuscript_block_id: BLOCKS[1]!, text: "" }],
      caret: { blockId: BLOCKS[1]!, offset: 0 }, act: "none" },
    { name: "a key on the page body during the read-only time", blocks: two, caret: end, act: "body key" },
    { name: "a new Chapter", blocks: two, act: "none" },
    { name: "a pointer down", blocks: two, caret: end, act: "pointer" },
    { name: "a key in another control", blocks: two, caret: end, act: "key" },
    // #2354: the rule of the focus at the open of a Chapter (chapter-open-focus.ts).
    { name: "a move of the focus to another control by the page", blocks: two, caret: end, act: "focus" },
    // The same Chapter again in the same editor part, after an earlier editor took the caret or cancelled it.
    { name: "a later editor after the caret was taken", blocks: two, caret: end, earlier: "none", act: "none" },
    { name: "a later editor after a cancel", blocks: two, caret: end, earlier: "pointer", act: "none" },
  ];
  const mount = async (blocks: typeof two, holder: { current: typeof end | undefined }, act_: Act) => {
    const host = document.createElement("div");
    const other = document.createElement("input");
    document.body.append(host, other);
    const root = createRoot(host);
    const show = (editable: boolean, proposals: BlockProposalProjection[]) => withActEnvironment(async () => {
      await act(async () => {
        root.render(createElement(ManuscriptEditor, { blocks, editable, proposals, acceptedCaret: holder }));
      });
    });
    try {
      await show(false, []);
      if (act_ !== "late") await show(false, [second]);
      else await show(true, []);
      if (act_ === "pointer") document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      if (act_ === "body key") document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
      if (act_ === "key") {
        other.focus();
        other.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
        other.blur();
      }
      if (act_ === "focus") other.focus();
      await show(true, [second]);
      const editor = host.querySelector("[data-manuscript-editor]");
      const selection = getSelection()!;
      const focused = document.activeElement === editor;
      // The caret as the paragraph of the manuscript and the offset in it.
      const anchor = selection.anchorNode;
      const paragraph = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest("p");
      const index = Array.from(editor?.querySelectorAll(":scope > p") ?? []).indexOf(paragraph!);
      return [focused, focused ? [index, selection.anchorOffset] : null];
    } finally {
      await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
      host.remove();
      other.remove();
      (document.activeElement as HTMLElement | null)?.blur();
    }
  };
  const observed = [];
  for (const row of rows) {
    const holder = { current: row.caret };
    if (row.earlier !== undefined) await mount(row.blocks, holder, row.earlier);
    observed.push([row.name, ...await mount(row.blocks, holder, row.act)]);
  }
  expect(observed).toEqual([
    ["a second open Proposal", true, [0, 4]],
    ["a second open Proposal after the start of input", true, [0, 4]],
    ["the only Block", true, [0, 0]],
    ["a key on the page body during the read-only time", true, [0, 4]],
    ["a new Chapter", false, null],
    ["a pointer down", false, null],
    ["a key in another control", false, null],
    ["a move of the focus to another control by the page", false, null],
    ["a later editor after the caret was taken", false, null],
    ["a later editor after a cancel", false, null],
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

it("keeps the caret of an accepted removal after an earlier location link, and follows a new location link", async () => {
  // Blocks A and C stay after the removal of B, and an open replacement of C has the location focus of an earlier link.
  const blocks = [{ manuscript_block_id: BLOCKS[0]!, text: "One." }, { manuscript_block_id: BLOCKS[2]!, text: "Three." }];
  const replacement: BlockProposalProjection = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL,
    blockId: BLOCKS[2]!, sourceRunId: PROPOSAL, sourceDecisionId: PROPOSAL, text: "Three, again.", eligible: true,
    candidateEditable: true, expectedHeads: [PROPOSAL] };
  const earlier: ProposalFocus = { proposalId: PROPOSAL, operationId: PROPOSAL, revisionId: PROPOSAL, blockId: BLOCKS[2]! };
  const holder = { current: { blockId: BLOCKS[0]!, offset: 4 } as { blockId: string; offset: number } | undefined };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  const show = (editable: boolean, focusProposal: ProposalFocus) => withActEnvironment(async () => {
    await act(async () => {
      root.render(createElement(ManuscriptEditor, { blocks, editable, proposals: [replacement], focusProposal,
        acceptedCaret: holder }));
    });
  });
  const caret = () => {
    const selection = getSelection()!;
    const anchor = selection.anchorNode;
    const element = anchor instanceof Element ? anchor : anchor?.parentElement;
    return [element?.closest(".block-proposal") === null ? element?.closest("p")?.textContent : "candidate",
      selection.anchorOffset];
  };
  await show(false, earlier);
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

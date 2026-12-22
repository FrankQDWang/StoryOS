import { expect, it } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { ProposalLocator } from "../../src/block-proposal-display.tsx";
import { frameEnd } from "./frames.ts";
import { BLOCK_IDS, blocks, candidateOf, showEditor, unmountEditor } from "./manuscript-editor-harness.ts";
import { SECOND_BLOCK, openBlocksWorkspace, proposalTransport, renderTab, withActEnvironment, type Proposal }
  from "./proposal-display-harness.ts";
import { BLOCK } from "./scenario.ts";

// Issue 2534: the author-voice journey once read a candidate with no text right after a Run opened it.

const SECOND_OPERATION = "018f0000-0000-7001-8000-0000002534a1";
const EARLIER = ["Guard the narrator voice.", "Keep the second voice."];
const LATER = ["Guard the narrator voice again.", "Keep the second voice now."];
// A new candidate shows first with no decision controls, while the checks of the display wait, and then gets them. Only
// its attributes change, so its text goes into a new node, and the earlier node has no text.
const ELIGIBLE = [{ text: "", changed: ["data-proposal-eligibility: ineligible -> eligible",
  "aria-label: 候选文字，暂不可操作 -> 候选文字，尚未成为正文", "contenteditable: false -> undefined"] }];

/** Each sample of `sample` in each animation frame until `stop`. */
function eachFrame<T>(sample: () => T) {
  const samples: T[] = [];
  let sampling = true;
  const next = () => {
    if (!sampling) return;
    samples.push(sample());
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
  return { samples, stop: () => { sampling = false; } };
}

// A Run report gives the Proposal to the display: a new Proposal with two candidates ("opened"), or a new revision of
// the Proposal with a new text for each candidate ("revised"), as the workspace gives it (`stage1-view.tsx`). From the
// report to the end, each frame shows each candidate of the Proposal with its earlier text or its new text. A new
// candidate gets its decision controls in a later render, and its earlier text node goes out of the page empty. A text
// node that a revision takes out of the page keeps the earlier text.
it.each([
  ["shows the text of each new candidate in each frame, and its first text node leaves the page with no text when it gets "
    + "its controls", "opened"],
  ["shows the earlier or the new text of each revised candidate in each frame, and a text node that leaves the page keeps "
    + "the earlier text", "revised"],
] as const)("%s", async (_, kind) => {
  const test = await openBlocksWorkspace();
  const revisionOf = (index: number) => `018f0000-0000-7001-8000-0000002534b${index}`;
  const proposalAt = (index: number, texts: readonly string[]): Proposal => {
    const [first] = proposalFixture.proposal.operations;
    return { ...proposalFixture.proposal, chapter_id: test.workspace.session.base_snapshot.chapter_id,
      manuscript_block_id: BLOCK, candidate_text: texts[0]!, revision_id: revisionOf(index),
      base_authoritative_revision_id: test.workspace.openedProjection.authoritative_revision_id,
      operations: [{ ...first!, manuscript_block_id: BLOCK, candidate_text: texts[0]! },
        { ...first!, operation_id: SECOND_OPERATION, manuscript_block_id: SECOND_BLOCK, candidate_text: texts[1]! }] };
  };
  // The answers of the reads: the read of the Proposal gives `proposal`, and the list gives it when it is `listed`.
  const proposal: Proposal = proposalAt(1, EARLIER);
  let listed = kind === "revised";
  const transport = proposalTransport(test.workspace, proposal, { completeness: "complete",
    get proposals() { return listed ? [proposal] : []; } });
  const locator: ProposalLocator = { proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id };
  const props = { locators: kind === "revised" ? [locator] : [] as ProposalLocator[], refreshKey: 0,
    reportedAt: new Map<string, number>() };
  const operations = proposal.operations.map((operation) => operation.operation_id);
  const nodes = () => operations.map((operation) => document.querySelector(
    `.block-proposal[data-proposal-operation-id="${operation}"] .block-proposal-text`));
  const texts = () => nodes().map((node) => node?.textContent ?? null);
  // Each text node of a candidate that a frame showed, and the attributes of its candidate at the first frame with it.
  const seen = operations.map(() => new Map<Element, Record<string, string>>());
  const attributes = (node: Element) => Object.fromEntries([...node.parentElement!.attributes]
    .map((attribute) => [attribute.name, attribute.value]));
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [], transport.fetchImpl, undefined, () => ({
      get locators() { return props.locators; }, get refreshKey() { return props.refreshKey; },
      get reportedAt() { return props.reportedAt; } }));
    try {
      if (kind === "revised") await expect.poll(texts).toEqual(EARLIER);
      // The text nodes go in `seen` at each change of the page, also between two frames.
      const record = () => nodes().forEach((node, index) => {
        if (node !== null && !seen[index]!.has(node)) seen[index]!.set(node, attributes(node));
      });
      record();
      const changes = new MutationObserver(record);
      changes.observe(tab.host, { subtree: true, childList: true, attributes: true });
      const sampled = eachFrame(texts);
      const later = kind === "revised" ? LATER : EARLIER;
      Object.assign(proposal, proposalAt(2, later));
      listed = true;
      props.locators = [locator];
      props.refreshKey += 1;
      props.reportedAt = new Map([[proposal.proposal_id, props.refreshKey]]);
      await tab.rerender();
      await expect.poll(texts).toEqual(later);
      for (let frame = 0; frame < 30; frame++) await frameEnd();
      sampled.stop();
      changes.disconnect();
      const before = kind === "revised" ? EARLIER : [null, null];

      // For each text node that went out of the page: its text, and the attributes of its candidate that changed.
      const replaced = seen.map((map, index) => [...map].filter(([node]) => !node.isConnected).map(([node, before]) => {
        const after = attributes(nodes()[index]!);
        return { text: node.textContent, changed: Object.keys({ ...before, ...after })
          .filter((name) => before[name] !== after[name]).map((name) => `${name}: ${before[name]} -> ${after[name]}`) };
      }));

      // A revision draws the candidate again or changes its text in place, by the order of the renders.
      const revised = replaced.map((nodes, index) => nodes.length === 0 ? [] : [{ text: EARLIER[index]!,
        changed: [`data-proposal-revision-id: ${revisionOf(1)} -> ${revisionOf(2)}`] }]);

      expect({ frames: sampled.samples.length > 30, failures: tab.failures, replaced,
        other: sampled.samples.filter((sample) => sample.some((text, index) =>
          text !== before[index] && text !== later[index])) })
        .toEqual({ frames: true, failures: [], replaced: kind === "revised" ? revised : [ELIGIBLE, ELIGIBLE], other: [] });
    } finally {
      await tab.unmount();
      await test.close();
    }
  });
});

// The read of the journey takes the text node of a candidate in one step and reads it in a later step (Playwright
// `locator.evaluate`). When only the attributes of the candidate change, ProseMirror draws a new node for the candidate
// and moves its text into it (`recreateWrapper` of prosemirror-view). The earlier text node is then out of the page
// with no text, and a read of it gives "".
it("moves the text of a candidate into a new node when only its attributes change", async () => {
  const candidate = candidateOf(BLOCK_IDS[0]!, "Guard the narrator voice.");
  const view = await showEditor(blocks("Guard the voice."), { proposals: [candidate] });
  const node = () => view.editor.querySelector(".block-proposal .block-proposal-text")!;
  try {
    const earlier = node();
    await view.render({ proposals: [{ ...candidate, eligible: false }] });

    expect({ earlier: { shown: earlier.isConnected, children: earlier.childNodes.length },
      now: { same: node() === earlier, text: node().textContent } })
      .toEqual({ earlier: { shown: false, children: 0 }, now: { same: false, text: "Guard the narrator voice." } });
  } finally {
    await unmountEditor();
  }
});

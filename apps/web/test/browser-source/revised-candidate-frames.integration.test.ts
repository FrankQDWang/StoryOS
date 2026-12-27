import { expect, it } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { ProposalLocator } from "../../src/block-proposal-display.tsx";
import { frameEnd } from "./frames.ts";
import { SECOND_BLOCK, decisionControlsShown, openBlocksWorkspace, proposalTransport, renderTab, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";
import { BLOCK } from "./scenario.ts";

// Issue 2534: the author-voice journey once read a candidate with no text right after a Run opened it.

const SECOND_OPERATION = "018f0000-0000-7001-8000-0000002534a1";
const EARLIER = ["Guard the narrator voice.", "Keep the second voice."];
// A revision changes the text of one Operation. The other candidate keeps its text and gets the new revision.
const REVISED = ["Guard the narrator voice again.", EARLIER[1]!];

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
// the shown Proposal ("revised"), as the workspace gives it (`stage1-view.tsx`). From the report until the candidates
// show the new texts with their controls, and 30 frames more, each frame shows each candidate with a text.
it.each([
  ["shows the text of each new candidate in each frame", "opened"],
  ["shows the earlier or the new text of each candidate of a revision in each frame", "revised"],
] as const)("%s", async (_, kind) => {
  const test = await openBlocksWorkspace();
  const proposalAt = (revision: string, texts: readonly string[]): Proposal => {
    const [first] = proposalFixture.proposal.operations;
    return { ...proposalFixture.proposal, chapter_id: test.workspace.session.base_snapshot.chapter_id,
      manuscript_block_id: BLOCK, candidate_text: texts[0]!, revision_id: `018f0000-0000-7001-8000-0000002534b${revision}`,
      base_authoritative_revision_id: test.workspace.session.base_snapshot.authoritative_head_revision_id,
      operations: [{ ...first!, manuscript_block_id: BLOCK, candidate_text: texts[0]! },
        { ...first!, operation_id: SECOND_OPERATION, manuscript_block_id: SECOND_BLOCK, candidate_text: texts[1]! }] };
  };
  // The answers of the reads: the read of the Proposal gives `proposal`, and the list gives it when it is `listed`.
  const proposal: Proposal = proposalAt("1", EARLIER);
  let listed = kind === "revised";
  const transport = proposalTransport(test.workspace, proposal, { completeness: "complete",
    get proposals() { return listed ? [proposal] : []; } });
  const locator: ProposalLocator = { proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id };
  const props = { locators: kind === "revised" ? [locator] : [] as ProposalLocator[], refreshKey: 0,
    reportedAt: new Map<string, number>() };
  const cards = () => proposal.operations.map((operation) =>
    document.querySelector(`.block-proposal[data-proposal-operation-id="${operation.operation_id}"]`));
  const texts = () => cards().map((card) => card?.querySelector(".block-proposal-text")?.textContent ?? null);
  // The texts and the controls of the two candidates, which must hold together at the end.
  const shown = () => ({ texts: texts(), controls: cards().map(decisionControlsShown) });
  const [before, later] = kind === "revised" ? [EARLIER, REVISED] : [[null, null], EARLIER];
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [], transport.fetchImpl, undefined, () => ({
      get locators() { return props.locators; }, get refreshKey() { return props.refreshKey; },
      get reportedAt() { return props.reportedAt; } }));
    let sampled: ReturnType<typeof eachFrame<(string | null)[]>> | undefined;
    try {
      if (kind === "revised") await expect.poll(shown).toEqual({ texts: EARLIER, controls: [true, true] });
      sampled = eachFrame(texts);
      Object.assign(proposal, proposalAt("2", later));
      listed = true;
      props.locators = [locator];
      props.refreshKey += 1;
      props.reportedAt = new Map([[proposal.proposal_id, props.refreshKey]]);
      await tab.rerender();
      await expect.poll(shown).toEqual({ texts: later, controls: [true, true] });
      for (let frame = 0; frame < 30; frame++) await frameEnd();
      sampled.stop();

      expect({ frames: sampled.samples.length >= 30, failures: tab.failures,
        other: sampled.samples.filter((sample) => sample.some((text, index) =>
          text !== before[index] && text !== later[index])) })
        .toEqual({ frames: true, failures: [], other: [] });
    } finally {
      sampled?.stop();
      await tab.unmount();
      await test.close();
    }
  });
});

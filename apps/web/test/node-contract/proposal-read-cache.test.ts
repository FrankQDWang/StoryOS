import { expect, it } from "vitest";
import fixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json" with { type: "json" };
import type { BlockProposalInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { ProposalReadCache, type ProposalRead } from "../../src/proposal-read-cache.ts";

// The read of a decision and the reads of the display (#2541). The browser tests have the orders of the page.

const proposal = fixture.proposal as BlockProposalInspect;
const locator = { proposalId: proposal.proposal_id, runId: "", decisionId: "" };
const later = { ...proposal, revision_id: "018f0000-0000-7001-8000-0000002541b2" };

/** A cache whose display has a read of the Proposal, and the read of the display after a decision that reads `answer`. */
async function afterDecision(answer: Pick<ProposalRead, "proposal" | "failure">) {
  const answers = [{ locator, proposal }, { locator, ...answer }];
  const cache = new ProposalReadCache([], async () => answers.shift()!, () => {});
  const run = { full: [], refreshKey: 0, reportedAt: new Map<string, number>(), locators: [locator],
    heads: [`${proposal.proposal_id}@${proposal.revision_id}`] };
  await cache.readsFor(run);
  const { read, latest } = await cache.readForDecision(locator);
  const [display] = await cache.readsFor(run);
  return { read: read.proposal, latest: latest.proposal, display: display?.proposal };
}

it("gives the read of a decision to the display when the display has only the read from before it", async () => {
  expect(await afterDecision({ proposal: later })).toEqual({ read: later, latest: later, display: later });
});

it("keeps the read of the display when the read of a decision fails", async () => {
  expect(await afterDecision({ failure: "again" })).toMatchObject({ read: undefined, display: proposal });
});

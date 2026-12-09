import { expect, it } from "vitest";

import type { EditorReadyState } from "../../src/editor-types.ts";
import { acceptDisplayedBlockProposal, retryPendingDisplayedAcceptance } from "../../src/proposal-decision-flow.ts";
import { acceptCall, accepted, mounted, REFUSED, refusedByTheFake, rejected, server, type Answer }
  from "./decision-page-fake.ts";
import { decide, historyId } from "./journal-decision-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";

// #2186: after an HTTP error answer that proves nothing, the page shows what it shows after a send with no answer.
const id = (index: number) => `018f0000-0000-7001-8000-000000218${String(index).padStart(3, "0")}`;

/** The other open Proposal of the Chapter. The fake gives it in the list and in its read, and changes it never. */
function other(workspace: EditorReadyState): Proposal {
  const first = candidateFor(workspace);
  const text = "Other candidate.";
  return { ...first, proposal_id: id(101), revision_id: id(102), operation_id: id(103), candidate_text: text,
    operations: first.operations.map((operation) => ({ ...operation, operation_id: id(103), candidate_text: text })) };
}

const cards = (...proposals: Proposal[]) => proposals.map((proposal) => proposal.proposal_id).sort();
/** The number of different commands: the same command has the same key, nonce, and correlation ID. */
const identities = (commands: { key: string; nonce: string; correlation: string }[]) =>
  new Set(commands.map(({ key, nonce, correlation }) => `${key} ${nonce} ${correlation}`)).size;

it.each(["503", "lost, 403 site"])("Acceptance: after the HTTP error answers %s, shows the retry after the call and "
  + "after a reload, and the retry sends the same command and applies it", async (names) => {
  const answers = names.split(", ") as Answer[];
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const others = [other(test.workspace)];
  const transport = server(test.workspace, proposal, [...answers.map(accepted), accepted({ kind: "applied" })], others);
  const shown: [string, string][][] = [];
  const retry = (status: string) => ({ editable: "false", cards: cards(proposal, ...others),
    controls: [[proposal.proposal_id, "重试接受"]], statuses: [[proposal.proposal_id, status, ["重试接受"]]] });
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      await click("✓ 接受");
      await expect.poll(() => page(tab.host)).toEqual(retry("接受结果暂不可确认。请刷新检查，或重试同一操作。重试接受"));
      expect(tab.failures).toEqual([]);
    }, shown, others);
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host)).toEqual(retry("接受结果尚未确认。请重试同一操作。重试接受"));
      await click("重试接受");
      await expect.poll(() => page(tab.host).cards).toEqual(cards(...others));
      expect({ failures: tab.failures, shown }).toEqual({ failures: [],
        shown: [[[proposal.manuscript_block_id, proposal.operations[0]!.candidate_text]]] });
    }, shown, others);
    expect({ commands: transport.commands.length, identities: identities(transport.commands),
      challenges: transport.state.challenges, unexpected: transport.unexpected })
      .toEqual({ commands: answers.length + 1, identities: 1, challenges: 1, unexpected: [] });
  } finally {
    await test.close();
  }
});

it("Acceptance: after an HTTP error answer with no proof, a retry that gets `422 challenge_invalid` shows the sentence "
  + "and the decision controls of #2183, and the next click is a new attempt", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const others = [other(test.workspace)];
  const transport = server(test.workspace, proposal,
    [accepted("503"), accepted("422"), accepted({ kind: "applied" })], others);
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      await click("✓ 接受");
      await expect.poll(() => page(tab.host).controls).toEqual([[proposal.proposal_id, "重试接受"]]);
      await click("重试接受");
      await expect.poll(() => page(tab.host)).toEqual({ editable: "true", cards: cards(proposal, ...others),
        controls: cards(proposal, ...others).flatMap((card) => [[card, "✓ 接受"], [card, "× 拒绝"]]),
        statuses: [[proposal.proposal_id, "上次接受请求已被拒绝，候选文字仍保留。", []]] });
      await click("✓ 接受");
      await expect.poll(() => page(tab.host).cards).toEqual(cards(...others));
      const [first, second, third] = transport.commands;
      expect({ commands: transport.commands.length, challenges: transport.state.challenges,
        retry: second?.key === first?.key && second?.nonce === first?.nonce,
        fresh: third?.key !== first?.key && third?.nonce !== first?.nonce, unexpected: transport.unexpected,
        failures: tab.failures }).toEqual({ commands: 3, challenges: 2, retry: true, fresh: true, unexpected: [],
        failures: [] });
    }, [], others);
  } finally {
    await test.close();
  }
});

it("Acceptance: shows the retry for a stored `known_problem` of b277a50e after a reload (rule 4), and keeps the editor "
  + "read-only", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const others = [other(test.workspace)];
  await decide(test.workspace, 0, proposal.proposal_id, "known problem");
  const transport = server(test.workspace, proposal, [], others);
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab) => {
      await expect.poll(() => page(tab.host)).toEqual({ editable: "false", cards: cards(proposal, ...others),
        controls: [[proposal.proposal_id, "重试接受"]],
        statuses: [[proposal.proposal_id, "接受结果尚未确认。请重试同一操作。重试接受", ["重试接受"]]] });
      expect({ unexpected: transport.unexpected, failures: tab.failures }).toEqual({ unexpected: [], failures: [] });
    }, [], others);
  } finally {
    await test.close();
  }
});

it("Rejection: after an HTTP error answer with no proof, shows the retry after the call and after a reload, and the "
  + "retry sends the same command and resolves the Operation", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const others = [other(test.workspace)];
  const transport = server(test.workspace, proposal, [rejected("503"), rejected({ kind: "resolved" })], others);
  const retry = { editable: "false", cards: cards(proposal, ...others),
    controls: [[proposal.proposal_id, "重试拒绝"]],
    statuses: [[proposal.proposal_id, "拒绝结果尚未确认。请重试同一操作。重试拒绝", ["重试拒绝"]]] };
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("× 拒绝");
      await click("× 拒绝");
      await expect.poll(() => page(tab.host)).toEqual(retry);
      expect(tab.failures).toEqual([]);
    }, [], others);
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host)).toEqual(retry);
      await click("重试拒绝");
      await expect.poll(() => page(tab.host).cards).toEqual(cards(...others));
      expect(tab.failures).toEqual([]);
    }, [], others);
    expect({ commands: transport.commands.length, identities: identities(transport.commands),
      challenges: transport.state.challenges, resolution: transport.state.resolution, unexpected: transport.unexpected })
      .toEqual({ commands: 2, identities: 1, challenges: 1, resolution: "rejected", unexpected: [] });
  } finally {
    await test.close();
  }
});

// A pin: the rules of #2186 give no change here. A settled problem of the latest Acceptance record and an Acceptance
// with no confirmed result are true together when the Acceptance check of the page fails: then each read Proposal
// gets `pendingAcceptance` (block-proposal-display.tsx, the `catch` of the check). The Proposal has no flight, so the
// page has no retry for it. Here the check fails because the refresh of the Project for another applied Acceptance
// fails.
it("Acceptance: shows no retry for a settled `challenge_invalid` problem while the failed Acceptance check gives an "
  + "Acceptance with no confirmed result", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  // The fixture writes the flight of index 1 for this Revision and Operation, and the read has the Operation applied.
  const applied: Proposal = { ...other(test.workspace), proposal_id: id(104), revision_id: historyId(1, 1),
    operation_id: historyId(2, 1), operations: proposal.operations.map((operation) => ({ ...operation,
      operation_id: historyId(2, 1), resolution: "applied", reservation_state: "resolved" })) };
  const transport = server(test.workspace, proposal, [accepted("lost"), accepted("lost"), accepted("422")],
    [applied]);
  try {
    const call = acceptCall(test.workspace, proposal, transport.fetchImpl);
    await expect(acceptDisplayedBlockProposal(call)).rejects.toThrow();
    await expect(retryPendingDisplayedAcceptance(call)).rejects.toMatchObject({ status: 422 });
    await decide(test.workspace, 1, applied.proposal_id, "unsettled");
    const refreshes: boolean[] = [];
    await withActEnvironment(async () => {
      const tab = await renderTab(test.workspace, [proposal, applied].map((item) => ({ proposalId: item.proposal_id,
        runId: item.source.run_id, decisionId: item.source.decision_id })), transport.fetchImpl, async (settled) => {
        refreshes.push(settled);
        if (settled) throw new Error("The refresh of the Project failed");
      });
      try {
        await expect.poll(() => refreshes).toContain(true);
        // `pendingAcceptance` takes the decision controls from the card of the Proposal.
        await expect.poll(() => page(tab.host).controls.filter(([card]) => card === proposal.proposal_id))
          .toEqual([]);
        const shown = page(tab.host);
        expect({ controls: shown.controls.filter(([, text]) => text === "重试接受"),
          statuses: shown.statuses.filter(([card]) => card === proposal.proposal_id),
          unexpected: transport.unexpected, failures: tab.failures })
          .toEqual({ controls: [], statuses: [[proposal.proposal_id, "上次接受请求已被拒绝，候选文字仍保留。", []]],
            unexpected: [], failures: [] });
      } finally {
        await tab.unmount();
      }
    });
  } finally {
    await test.close();
  }
});

const OTHER_REFUSED: typeof REFUSED = [
  ["a command on the other Proposal", undefined, (fetchImpl, urls) => fetchImpl(`${urls.other}/acceptances`,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })],
  ["a POST of the read of the other Proposal", undefined, (fetchImpl, urls) => fetchImpl(urls.other!,
    { method: "POST" })],
];

it.each([...REFUSED, ...OTHER_REFUSED])("the fake refuses each request that the Server or a native `fetch` refuses: %s",
  (name, native, call) => refusedByTheFake(name, native, call, (workspace) => [other(workspace)]));

import { expect, it } from "vitest";

import { readAcceptanceJournal } from "../../src/acceptance-journal.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { requestResult } from "../../src/indexed-db-request.ts";
import { acceptDisplayedBlockProposal, rejectDisplayedBlockProposal, retryPendingDisplayedAcceptance }
  from "../../src/proposal-decision-flow.ts";
import { acceptCall, accepted, mounted, REFUSED, refusedByTheFake, rejectCall, rejected, server, type Answer }
  from "./decision-page-fake.ts";
import { decide, historyId, writeKnownProblemOfB277a50e } from "./journal-decision-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";

// #2186: after an HTTP error answer that proves nothing, the page shows what it shows after a send with no answer.
const id = (index: number) => `018f0000-0000-7001-8000-000000218${String(index).padStart(3, "0")}`;

/**
 * Another Proposal of the Chapter whose one Operation the Server applied: its Revision and its Operation are those of
 * the flight of index 1 of `decide`, and it has its own Validation Receipt. The open list does not have it, and its
 * read gives it.
 */
function appliedProposal(workspace: EditorReadyState): Proposal {
  const first = candidateFor(workspace);
  const text = "Other candidate.";
  return { ...first, proposal_id: id(104), revision_id: historyId(1, 1), operation_id: historyId(2, 1),
    operation_resolution: "applied", reservation_state: "resolved", candidate_text: text,
    validation_receipt: { ...first.validation_receipt, validation_receipt_id: historyId(7, 1) },
    operations: first.operations.map((operation) => ({ ...operation, operation_id: historyId(2, 1),
      candidate_text: text, resolution: "applied", reservation_state: "resolved" })) };
}

/** The number of different commands: the same command has the same key, nonce, and correlation ID. */
const identities = (commands: { key: string; nonce: string; correlation: string }[]) =>
  new Set(commands.map(({ key, nonce, correlation }) => `${key} ${nonce} ${correlation}`)).size;
const retryPage = (proposal: Proposal, label: string, status: string) => ({ editable: "false",
  cards: [proposal.proposal_id], controls: [[proposal.proposal_id, label]],
  statuses: [[proposal.proposal_id, `${status}${label}`, [label]]] });
const ACCEPTANCE_UNCONFIRMED = "接受结果尚未确认。请重试同一操作。";
const REJECTION_UNCONFIRMED = "拒绝结果尚未确认。请重试同一操作。";
/** The page after a retry that settled the decision: the card goes, and the editor is editable again. */
const SETTLED_PAGE = { editable: "true", cards: [], controls: [], statuses: [] };

it.each(["503", "lost, 403 site"])("Acceptance: after the HTTP error answers %s, shows the retry after the call and "
  + "after a reload, and the retry sends the same command and applies it", async (names) => {
  const answers = names.split(", ") as Answer[];
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [...answers.map(accepted), accepted({ kind: "applied" })]);
  const shown: [string, string][][] = [];
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      await click("✓ 接受");
      await expect.poll(() => page(tab.host))
        .toEqual(retryPage(proposal, "重试接受", "接受结果暂不可确认。请刷新检查，或重试同一操作。"));
      expect(tab.failures).toEqual([]);
    }, shown);
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host)).toEqual(retryPage(proposal, "重试接受", ACCEPTANCE_UNCONFIRMED));
      await click("重试接受");
      await expect.poll(() => page(tab.host)).toEqual(SETTLED_PAGE);
      expect({ failures: tab.failures, shown }).toEqual({ failures: [],
        shown: [[[proposal.manuscript_block_id, proposal.operations[0]!.candidate_text]]] });
    }, shown);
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
  const transport = server(test.workspace, proposal, [accepted("503"), accepted("422"), accepted({ kind: "applied" })]);
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      await click("✓ 接受");
      await expect.poll(() => page(tab.host).controls).toEqual([[proposal.proposal_id, "重试接受"]]);
      await click("重试接受");
      await expect.poll(() => page(tab.host)).toEqual({ editable: "true", cards: [proposal.proposal_id],
        controls: [[proposal.proposal_id, "✓ 接受"], [proposal.proposal_id, "× 拒绝"]],
        statuses: [[proposal.proposal_id, "上次接受请求已被拒绝，候选文字仍保留。", []]] });
      await click("✓ 接受");
      await expect.poll(() => page(tab.host)).toEqual(SETTLED_PAGE);
      const [first, second, third] = transport.commands;
      expect({ commands: transport.commands.length, challenges: transport.state.challenges,
        retry: second?.key === first?.key && second?.nonce === first?.nonce,
        fresh: third?.key !== first?.key && third?.nonce !== first?.nonce, unexpected: transport.unexpected,
        failures: tab.failures }).toEqual({ commands: 3, challenges: 2, retry: true, fresh: true, unexpected: [],
        failures: [] });
    });
  } finally {
    await test.close();
  }
});

it("Rejection: after an HTTP error answer with no proof, shows the retry after the call and after a reload, and the "
  + "retry sends the same command and resolves the Operation", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [rejected("503"), rejected({ kind: "resolved" })]);
  const retry = retryPage(proposal, "重试拒绝", REJECTION_UNCONFIRMED);
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("× 拒绝");
      await click("× 拒绝");
      await expect.poll(() => page(tab.host)).toEqual(retry);
      expect(tab.failures).toEqual([]);
    });
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host)).toEqual(retry);
      await click("重试拒绝");
      await expect.poll(() => page(tab.host)).toEqual(SETTLED_PAGE);
      expect(tab.failures).toEqual([]);
    });
    expect({ commands: transport.commands.length, identities: identities(transport.commands),
      challenges: transport.state.challenges, resolution: transport.state.resolution, unexpected: transport.unexpected })
      .toEqual({ commands: 2, identities: 1, challenges: 1, resolution: "rejected", unexpected: [] });
  } finally {
    await test.close();
  }
});

// Rule 4 on the page: the flight, the group, and the attempt rows of a decision as `b277a50e` stored them after an
// HTTP error answer with no proof. The call writes the flight with its nonce and attempt row, then the test writes the
// stored form of `b277a50e` over them.
const OLD_FORM = [
  ["Acceptance", "重试接受", ACCEPTANCE_UNCONFIRMED, accepted("503"), accepted({ kind: "applied" }), "applied",
    (workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) =>
      acceptDisplayedBlockProposal(acceptCall(workspace, proposal, fetchImpl))],
  ["Rejection", "重试拒绝", REJECTION_UNCONFIRMED, rejected("503"), rejected({ kind: "resolved" }), "rejected",
    (workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) =>
      rejectDisplayedBlockProposal(rejectCall(workspace, proposal, fetchImpl))],
] as const;

it.each(OLD_FORM)("%s: shows the retry for the stored form `known_problem` of b277a50e after a reload, and the retry "
  + "sends the stored command again (rule 4)", async (_, label, status, error, settles, resolution, call) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [error, settles]);
  try {
    await expect(call(test.workspace, proposal, transport.fetchImpl)).rejects.toMatchObject({ status: 503 });
    await writeKnownProblemOfB277a50e(test.workspace, { status: 503, code: "command_http_error",
      responseBody: JSON.stringify({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
        message: "The Project store is unavailable." }) });
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host)).toEqual(retryPage(proposal, label, status));
      await click(label);
      await expect.poll(() => page(tab.host)).toEqual(SETTLED_PAGE);
      expect(tab.failures).toEqual([]);
    });
    expect({ commands: transport.commands.length, identities: identities(transport.commands),
      challenges: transport.state.challenges, resolution: transport.state.resolution, unexpected: transport.unexpected })
      .toEqual({ commands: 2, identities: 1, challenges: 1, resolution, unexpected: [] });
  } finally {
    await test.close();
  }
});

// #2192: the load on which the reconciliation settles the refusal shows it on that load. The next load shows it too.
it("Acceptance: at a reload, the reconciliation settles the stored form `known_problem` of b277a50e as `refused`, and "
  + "that load shows the refusal", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted("503")]);
  try {
    await expect(acceptDisplayedBlockProposal(acceptCall(test.workspace, proposal, transport.fetchImpl)))
      .rejects.toMatchObject({ status: 503 });
    await writeKnownProblemOfB277a50e(test.workspace, { status: 503, code: "command_http_error",
      responseBody: JSON.stringify({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
        message: "The Project store is unavailable." }) });
    transport.state.refusal = true;
    const refusedPage = { editable: "true", cards: [proposal.proposal_id],
      controls: [[proposal.proposal_id, "✓ 接受"], [proposal.proposal_id, "× 拒绝"]],
      statuses: [[proposal.proposal_id, "上次接受请求已被拒绝，候选文字仍保留。", []]] };
    const project = `/api/v1/projects/${test.workspace.partition.project_scope.project_id}`;
    const loadRequests = [`GET ${project}/chapters/${test.workspace.session.base_snapshot.chapter_id}/open-proposals`,
      `GET ${project}/proposals/${proposal.proposal_id}`].sort();
    for (let load = 0; load < 2; load += 1) {
      const from = transport.requests.length;
      await mounted(test.workspace, proposal, transport.fetchImpl, async (tab) => {
        await expect.poll(async () => (await readAcceptanceJournal(test.workspace)).groups
          .map((group) => (group.settlement as { kind: string }).kind)).toEqual(["refused"]);
        await expect.poll(() => page(tab.host), { timeout: 5000 }).toEqual(refusedPage);
        expect({ requests: transport.requests.slice(from).sort(), failures: tab.failures })
          .toEqual({ requests: loadRequests, failures: [] });
      });
    }
    const journal = await readAcceptanceJournal(test.workspace);
    expect({ settlements: journal.groups.map((group) => (group.settlement as { kind: string }).kind),
      flights: (await requestResult(test.workspace.database.transaction("metadata", "readonly").objectStore("metadata")
        .getAll()) as Record<string, unknown>[]).filter((row) => typeof row.journal_submission_group_id === "string"),
      commands: transport.commands.length, unexpected: transport.unexpected })
      .toEqual({ settlements: ["refused"], flights: [], commands: 1, unexpected: [] });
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
  const applied = appliedProposal(test.workspace);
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

/** Sends each request of `fetchImpl` to the path of the other Proposal in place of the path of `proposal`. */
const toOther = (fetchImpl: typeof fetch, proposal: Proposal, other: Proposal): typeof fetch => (input, init) => {
  const url = (input instanceof Request ? input.url : String(input))
    .replace(`/proposals/${proposal.proposal_id}/`, `/proposals/${other.proposal_id}/`);
  return fetchImpl(input instanceof Request ? new Request(url, input) : url, init);
};

// The two rows for the other Proposal: the Acceptance flow of the Proposal with a good Challenge and a good command,
// sent to the path of the other Proposal, and a POST of the read of the other Proposal. A fake that served the command
// by its body, or the POST, would fail its row.
const OTHER_REFUSED: typeof REFUSED = [
  ["an Acceptance of the Proposal on the path of the other Proposal", undefined, (fetchImpl, _, workspace, proposal) =>
    acceptDisplayedBlockProposal(acceptCall(workspace, proposal,
      toOther(fetchImpl, proposal, appliedProposal(workspace))))],
  ["a POST of the read of the other Proposal", undefined, (fetchImpl, urls) => fetchImpl(urls.other!,
    { method: "POST" })],
];

it.each([...REFUSED, ...OTHER_REFUSED])("the fake refuses each request that the Server or a native `fetch` refuses: %s",
  (name, native, call) => refusedByTheFake(name, native, call, (workspace) => [appliedProposal(workspace)]));

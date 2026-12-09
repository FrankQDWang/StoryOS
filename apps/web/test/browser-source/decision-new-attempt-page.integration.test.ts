import { act } from "react";
import { expect, it } from "vitest";

import acceptanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/accept-proposal.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { acceptDisplayedBlockProposal, rejectDisplayedBlockProposal, retryPendingDisplayedAcceptance }
  from "../../src/proposal-decision-flow.ts";
import { acceptanceAnswer, rejectionAnswer } from "./decision-answer-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";
import { jsonResponse, withOpenProposalList } from "./scenario.ts";

// #2183: after an Acceptance or a Rejection that settled with no effect, the next click is a new attempt.
const PROBLEMS = { "422": [422, "challenge_invalid"], "401": [401, "authentication_required"],
  "403 site": [403, "request_site_refused"] } as const;
const problem = (answer: keyof typeof PROBLEMS) => new Response(JSON.stringify({ schema_id: "storyos.problem.v1",
  code: PROBLEMS[answer][1], message: `The ${PROBLEMS[answer][1]} problem.` }), { status: PROBLEMS[answer][0] });

/**
 * One answer of the Server to a decision command: `lost` is a fetch that rejects with a `TypeError`, a key of
 * `PROBLEMS` is that typed problem, and an effect is a settled answer with that effect.
 */
type Answer = "lost" | keyof typeof PROBLEMS | { kind: string; reason?: string };

/**
 * As the Server: the open Proposal list of the Chapter, the read of the Proposal, and the Challenge and the decision
 * commands of the Proposal. Each Challenge request gets a nonce of its own key. The commands take the answers of
 * `answers` in turn. After `resolve`, and after an answer `applied` or `resolved`, the read gives the Operation as
 * applied or rejected and the list no longer has the Proposal. Each other request goes to `unexpected`.
 */
function server(workspace: EditorReadyState, proposal: Proposal, answers: Answer[]) {
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const list = { proposals: [proposal], completeness: "complete" as const };
  const nonces = new Map<string, string>();
  const unexpected: string[] = [];
  const reads: string[] = [];
  const commands: { route: string; key: string; nonce: string; correlation: string }[] = [];
  const state: { resolution?: string; challenges: number } = { challenges: 0 };
  const read = () => state.resolution === undefined ? proposal : { ...proposal,
    operation_resolution: state.resolution, closure: "closed",
    operations: proposal.operations.map((operation) => ({ ...operation, resolution: state.resolution! })) };
  const fetchImpl = withOpenProposalList(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    if (method === "GET" && path === `${project}/proposals/${proposal.proposal_id}`) {
      reads.push(path);
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: read() });
    }
    if (method === "POST" && path === `${project}/anti-forgery-challenges`) {
      const { idempotency_key: key } = JSON.parse(String(init?.body)) as { idempotency_key: string };
      state.challenges += 1;
      const nonce = nonces.get(key) ?? String.fromCharCode(96 + nonces.size + 1).repeat(64);
      nonces.set(key, nonce);
      return jsonResponse({ nonce, expires_at: "2026-12-09T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    const route = /^\/proposals\/[^/]+\/(acceptances|rejections)$/.exec(path.slice(project.length))?.[1];
    if (method === "POST" && route !== undefined && path.includes(proposal.proposal_id)) {
      const headers = new Headers(init?.headers);
      const key = headers.get("idempotency-key") ?? "";
      const body = String(init?.body);
      const input = Object.values(JSON.parse(body) as Record<string, { correlation_id?: string }>)
        .find((value) => typeof value === "object");
      commands.push({ route, key, nonce: headers.get("x-storyos-anti-forgery") ?? "",
        correlation: input?.correlation_id ?? "" });
      if (nonces.get(key) !== headers.get("x-storyos-anti-forgery")) return problem("422");
      const answer = answers.shift();
      if (answer === "lost") throw new TypeError("Failed to fetch");
      if (answer === undefined) return problem("422");
      if (typeof answer === "string") return problem(answer);
      if (answer.kind === "applied" || answer.kind === "resolved") {
        state.resolution = answer.kind === "applied" ? "applied" : "rejected";
        list.proposals = [];
      }
      return jsonResponse(route === "acceptances"
        ? await acceptanceAnswer(body, key, workspace, proposal.proposal_id, answer)
        : await rejectionAnswer(body, key, workspace, proposal.proposal_id,
          answer.kind === "resolved" ? undefined : answer));
    }
    unexpected.push(`${method} ${path}`);
    throw new Error(`Unexpected request: ${method} ${path}`);
  }, workspace, list);
  return { fetchImpl, unexpected, commands, reads, state, list,
    /** The Server resolves the Operation: the read gives `resolution`, and the list no longer has the Proposal. */
    resolve(resolution: "applied" | "rejected") { state.resolution = resolution; list.proposals = []; } };
}

/** The mounted display of one Proposal, with a click on one of the controls of its card. */
async function mounted(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch,
  check: (tab: Awaited<ReturnType<typeof renderTab>>, click: (label: string) => Promise<void>) => Promise<void>) {
  await withActEnvironment(async () => {
    const tab = await renderTab(workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
      decisionId: proposal.source.decision_id }], fetchImpl);
    const click = async (label: string) => {
      const control = [...tab.host.querySelectorAll<HTMLButtonElement>(".block-proposal button")]
        .find((button) => button.textContent === label);
      if (control === undefined) throw new Error(`No control ${label}: ${JSON.stringify(page(tab.host))}`);
      await act(async () => { control.click(); });
    };
    try { await check(tab, click); } finally { await tab.unmount(); }
  });
}

const acceptCall = (workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) => ({
  baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace, proposalId: proposal.proposal_id,
  operationId: proposal.operations[0]!.operation_id, proposalRevisionId: proposal.revision_id,
  validationReceiptId: proposalFixture.proposal.validation_receipt.validation_receipt_id,
  authoritativeRevisionId: workspace.session.base_snapshot.authoritative_head_revision_id });

const rejectCall = (workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) => ({
  baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace, proposalId: proposal.proposal_id,
  operationId: proposal.operations[0]!.operation_id, proposalRevisionId: proposal.revision_id,
  targetRevisionId: workspace.session.base_snapshot.authoritative_head_revision_id });

const DECISIONS = [
  ["Acceptance", "✓ 接受", "上次接受请求已被拒绝，候选文字仍保留。", acceptanceFixture.effect, "applied"],
  ["Rejection", "× 拒绝", "此次拒绝未生效，请检查当前候选文字。", { kind: "resolved" }, "rejected"],
] as const;

it.each(DECISIONS)("keeps the decision controls of an %s whose first click gets `422 challenge_invalid`, and sends a "
  + "new attempt at the second click", async (_, label, sentence, effect, resolution) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, ["422", effect]);
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain(label);
      await click(label);
      await expect.poll(() => page(tab.host)).toEqual({ editable: "true", cards: [proposal.proposal_id],
        controls: [[proposal.proposal_id, "✓ 接受"], [proposal.proposal_id, "× 拒绝"]],
        statuses: [[proposal.proposal_id, sentence, []]] });
      await click(label);
      // The answer resolves the Operation on the Server, and the sentence of rule 4 goes.
      await expect.poll(() => transport.state.resolution).toBe(resolution);
      await expect.poll(() => page(tab.host).statuses).toEqual([]);
      const [first, second] = transport.commands;
      expect({ commands: transport.commands.length, challenges: transport.state.challenges,
        key: second?.key !== first?.key, nonce: second?.nonce !== first?.nonce,
        correlation: second?.correlation !== first?.correlation, unexpected: transport.unexpected,
        failures: tab.failures }).toEqual({ commands: 2, challenges: 2, key: true, nonce: true, correlation: true,
        unexpected: [], failures: [] });
    });
  } finally {
    await test.close();
  }
});

it("shows the Server state after a new attempt of an Acceptance that the Server admitted in fact: two sends with no "
  + "answer, a retry with `422 challenge_invalid`, then a click refused with `operation_not_pending`", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal,
    ["lost", "lost", "422", { kind: "refused", reason: "operation_not_pending" }]);
  try {
    const call = acceptCall(test.workspace, proposal, transport.fetchImpl);
    await expect(acceptDisplayedBlockProposal(call)).rejects.toThrow();
    await expect(retryPendingDisplayedAcceptance(call)).rejects.toMatchObject({ status: 422 });
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      // The first send was admitted: the Server has applied the Operation, and the new command has no second effect.
      transport.resolve("applied");
      await click("✓ 接受");
      await expect.poll(() => page(tab.host).cards).toEqual([]);
      expect({ editable: page(tab.host).editable, commands: transport.commands.length,
        unexpected: transport.unexpected, failures: tab.failures })
        .toEqual({ editable: "true", commands: 4, unexpected: [], failures: [] });
    });
  } finally {
    await test.close();
  }
});

it("sends one new command at a click on an Acceptance that settled with the effect `refused`", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal,
    [{ kind: "refused", reason: "stale_proposal_revision" }, { kind: "conflicted", reason: "changed_head" }]);
  try {
    await acceptDisplayedBlockProposal(acceptCall(test.workspace, proposal, transport.fetchImpl));
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      await click("✓ 接受");
      await expect.poll(() => transport.commands.length).toBe(2);
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toEqual(["✓ 接受", "× 拒绝"]);
      expect({ commands: transport.commands.length, challenges: transport.state.challenges,
        key: transport.commands[1]?.key !== transport.commands[0]?.key, unexpected: transport.unexpected,
        failures: tab.failures }).toEqual({ commands: 2, challenges: 2, key: true, unexpected: [], failures: [] });
    });
  } finally {
    await test.close();
  }
});

it.each(["401", "403 site"] as const)("keeps the decision controls of an Acceptance whose first click gets the typed "
  + "problem %s, and shows the Chinese sentence (rule 3)", async (answer) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [answer]);
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      await click("✓ 接受");
      await expect.poll(() => page(tab.host)).toEqual({ editable: "true", cards: [proposal.proposal_id],
        controls: [[proposal.proposal_id, "✓ 接受"], [proposal.proposal_id, "× 拒绝"]],
        statuses: [[proposal.proposal_id, "上次接受请求已被拒绝，候选文字仍保留。", []]] });
      expect({ commands: transport.commands.length, unexpected: transport.unexpected, failures: tab.failures })
        .toEqual({ commands: 1, unexpected: [], failures: [] });
    });
  } finally {
    await test.close();
  }
});

// Rule 4 for the two kinds on one Proposal: each sentence of rule 4 shows only while its record is the latest decision
// record of the Proposal. After a decision that resolved the Operation, the complete list no longer has the Proposal,
// and the page shows no settled status for it (block-proposal-display.tsx:871-874).
const ACCEPT = { kind: "Acceptance" } as const;
const REJECT = { kind: "Rejection" } as const;
type Decision = (typeof ACCEPT | typeof REJECT) & { answer: Answer };
const TWO_KINDS: [string, Decision, Decision, "applied" | "rejected" | undefined, string[]][] = [
  ["a Rejection with 422, then an applied Acceptance", { ...REJECT, answer: "422" },
    { ...ACCEPT, answer: acceptanceFixture.effect }, "applied", []],
  ["a Rejection with 422, then an Acceptance with 422", { ...REJECT, answer: "422" }, { ...ACCEPT, answer: "422" },
    undefined, ["上次接受请求已被拒绝，候选文字仍保留。"]],
  ["an Acceptance with 422, then a Rejection with 422", { ...ACCEPT, answer: "422" }, { ...REJECT, answer: "422" },
    undefined, ["此次拒绝未生效，请检查当前候选文字。"]],
  ["an Acceptance with 422, then a resolved Rejection", { ...ACCEPT, answer: "422" },
    { ...REJECT, answer: { kind: "resolved" } }, "rejected", []],
];

it.each(TWO_KINDS)("shows the status of the latest decision for %s", async (_, earlier, later, resolution, statuses) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [earlier.answer, later.answer]);
  try {
    for (const decision of [earlier, later]) {
      const sent = decision.kind === "Acceptance"
        ? acceptDisplayedBlockProposal(acceptCall(test.workspace, proposal, transport.fetchImpl))
        : rejectDisplayedBlockProposal(rejectCall(test.workspace, proposal, transport.fetchImpl));
      await sent.catch(() => undefined);
    }
    if (resolution !== undefined) transport.resolve(resolution);
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab) => {
      await expect.poll(() => transport.reads.length).toBeGreaterThan(0);
      await expect.poll(() => page(tab.host).statuses.map(([, text]) => text)).toEqual(statuses);
      expect({ commands: transport.commands.length, unexpected: transport.unexpected, failures: tab.failures })
        .toEqual({ commands: 2, unexpected: [], failures: [] });
    });
  } finally {
    await test.close();
  }
});

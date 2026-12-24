import { act } from "react";
import { expect, it, onTestFinished } from "vitest";
import "../support/short-poll.ts";
import { digestAcceptProposal, digestRejectProposalOperations, digestWithdrawProposal }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalEffect, AcceptProposalRequest, RejectProposalOperationsRequest, WithdrawProposalRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import rejectionFixture from "../../../../generated/golden-wire/storyos-public-release-1/reject-proposal-operations.json";
import withdrawalFixture from "../../../../generated/golden-wire/storyos-public-release-1/withdraw-proposal.json";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { rejected, server } from "./decision-page-fake.ts";
import { candidateFor, proposalTransport, renderTab, withActEnvironment, type Proposal }
  from "./proposal-display-harness.ts";
import { chapterRevision, jsonResponse, withOpenProposalList, type OpenProposalListAnswer } from "./scenario.ts";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { baseColour } from "./base-colour.ts";

const EARLIER_BASE = "018f0000-0000-7001-8000-000000000e01";
const CONDITION = "018f0000-0000-7001-8000-000000000e02";
const NOTE = "正文已变化。接受会用候选文字替换目标的当前文字。";
const MISSING_TARGET = "目标段落已不在本章中，接受未生效。拒绝会关闭此候选。";

type Sent = { path: string; body: string };

// The display of one Proposal with a controlled transport. Each request that is not a read is recorded.
async function display(workspace: EditorReadyState, proposal: Proposal, other?: typeof fetch) {
  const sent: Sent[] = [];
  const transport = proposalTransport(workspace, proposal, { proposals: [proposal], completeness: "complete" },
    async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      sent.push({ path, body: String(init?.body ?? "") });
      return other?.(input, init) ?? jsonResponse({ code: "service_unavailable" }, 503);
    });
  const locator = { proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id };
  const tab = await renderTab(workspace, [locator], transport.fetchImpl);
  const card = () => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`);
  const controls = () => ({
    accept: card()?.querySelectorAll("button[data-proposal-accept]").length,
    reject: card()?.querySelectorAll("button[data-proposal-reject]").length ?? 0,
    withdraw: card()?.querySelectorAll("button[data-proposal-withdraw]").length,
    replan: tab.host.querySelectorAll("[data-proposal-replan]").length,
    editable: card()?.getAttribute("contenteditable") !== "false",
    note: card()?.querySelector("[data-proposal-earlier-base]")?.textContent ?? null,
  });
  const status = () => tab.host.querySelector(`[data-proposal-decision="${proposal.proposal_id}"]`)?.textContent ?? null;
  return { tab, sent, card, controls, status };
}

// Answers each Acceptance with the next effect of the list.
function answerAcceptance(workspace: EditorReadyState, proposal: Proposal, effects: AcceptProposalEffect[]): typeof fetch {
  const next = [...effects];
  return async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/anti-forgery-challenges")) {
      return jsonResponse({ nonce: "b".repeat(64), expires_at: "2026-12-13T08:05:00.000Z" });
    }
    const effect = next.shift();
    if (!path.endsWith("/acceptances") || effect === undefined) return jsonResponse({ code: "service_unavailable" }, 503);
    const request = JSON.parse(String(init?.body)) as AcceptProposalRequest;
    const input_ = request.accept_proposal_input;
    return jsonResponse({ schema_id: "storyos.command.accept-proposal.response.v1",
      correlation_id: input_.correlation_id, project_scope: workspace.partition.project_scope,
      command_id: "018f0000-0000-7001-8000-000000000e05", author_command_admission_id: "018f0000-0000-7001-8000-000000000e06",
      receipt: { receipt_id: "018f0000-0000-7001-8000-000000000e07", project_scope: workspace.partition.project_scope,
        command_digest: await digestAcceptProposal(request, crypto),
        idempotency_key: new Headers(init?.headers).get("idempotency-key") ?? "",
        author_command_admission_id: "018f0000-0000-7001-8000-000000000e06", proposal_id: proposal.proposal_id,
        proposal_revision_id: input_.proposal_revision_id, validation_receipt_id: input_.validation_receipt_id,
        selected_operation_ids: input_.selected_operation_ids,
        prior_authoritative_revision_ids: [input_.expected_authoritative_revision_id],
        resulting_authoritative_revision_ids: [input_.expected_authoritative_revision_id],
        authoritative_commit_ids: [], condition_refs: [], result: effect.kind, created_at: "2026-10-18T08:00:00.000Z" },
      project: { project_id: workspace.partition.project_scope.project_id, title: "Project A",
        open: { kind: "current_chapter", current_chapter_id: workspace.session.base_snapshot.chapter_id } },
      effect });
  };
}

// Answers one Rejection that rejects the selected Operations and keeps the Proposal open.
function answerRejection(workspace: EditorReadyState, proposal: Proposal): typeof fetch {
  return async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/anti-forgery-challenges")) {
      return jsonResponse({ nonce: "b".repeat(64), expires_at: "2026-12-13T08:05:00.000Z" });
    }
    if (!path.endsWith("/rejections")) return jsonResponse({ code: "service_unavailable" }, 503);
    const request = JSON.parse(String(init?.body)) as RejectProposalOperationsRequest;
    const input_ = request.reject_proposal_operations_input;
    return jsonResponse({ ...rejectionFixture, correlation_id: input_.correlation_id,
      project_scope: workspace.partition.project_scope,
      effect: { ...rejectionFixture.effect, operation_ids: input_.selected_pending_operation_ids },
      receipt: { ...rejectionFixture.receipt, project_scope: workspace.partition.project_scope,
        command_digest: await digestRejectProposalOperations(request, crypto),
        idempotency_key: new Headers(init?.headers).get("idempotency-key") ?? "", proposal_id: proposal.proposal_id,
        proposal_revision_id: input_.proposal_revision_id,
        selected_pending_operation_ids: input_.selected_pending_operation_ids,
        expected_target_revisions: input_.expected_target_revisions } });
  };
}

/** A Proposal from an earlier Revision, in which its paragraph had another text. */
const onEarlierText = (proposal: Proposal): Proposal => ({ ...proposal, base_authoritative_revision_id: EARLIER_BASE,
  operations: proposal.operations.map((operation) => ({ ...operation, base_text: "Earlier text" })) });

function withCondition(proposal: Proposal, kind: "proposal_conflict" | "proposal_recovery_conflict"): Proposal {
  const ref = kind === "proposal_conflict" ? "proposal_conflict_ref" : "proposal_recovery_conflict_ref";
  return { ...onEarlierText(proposal), condition_refs: [CONDITION],
    source_condition: { kind, [ref]: CONDITION } } as Proposal;
}

it("shows Accept, Reject, and candidate editing and no Replan control for a Proposal with a Proposal Conflict condition", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = withCondition(candidateFor(test.workspace), "proposal_conflict");
  await withActEnvironment(async () => {
    const shown = await display(test.workspace, proposal);
    try {
      await expect.poll(() => shown.card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      expect({ ...shown.controls(), failures: shown.tab.failures }).toEqual({ accept: 1, reject: 1, withdraw: 0,
        replan: 0, editable: true, note: NOTE, failures: [] });
    } finally {
      await shown.tab.unmount(); await test.close();
    }
  });
});

it("accepts a Block Proposal on an earlier base with one click and keeps Accept and Reject after a deleted target refuses it", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = onEarlierText(candidateFor(test.workspace));
  const workspace = test.workspace;
  const accept = answerAcceptance(workspace, proposal, [{ kind: "refused", reason: "missing_target" }]);
  const confirmed: string[] = [];
  const previousConfirm = window.confirm;
  window.confirm = (message) => { confirmed.push(String(message)); return true; };
  await withActEnvironment(async () => {
    const shown = await display(workspace, proposal, accept);
    try {
      await expect.poll(() => shown.card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      expect(shown.controls()).toEqual({ accept: 1, reject: 1, withdraw: 0, replan: 0, editable: true, note: NOTE });
      await act(async () => { shown.card()?.querySelector<HTMLButtonElement>("button[data-proposal-accept]")?.click(); });
      await expect.poll(() => shown.sent.filter(({ path }) => path.endsWith("/acceptances")).length).toBe(1);
      await expect.poll(() => shown.controls().reject).toBe(1);
      expect({ confirmed, dialogs: document.querySelectorAll("dialog, [role=dialog], [role=alertdialog]").length,
        accept: shown.controls().accept, failures: shown.tab.failures })
        .toEqual({ confirmed: [], dialogs: 0, accept: 1, failures: [] });
    } finally {
      window.confirm = previousConfirm;
      await shown.tab.unmount(); await test.close();
    }
  });
});

it("shows the missing target text after a refused Acceptance and keeps Accept and Reject", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = { ...candidateFor(test.workspace), base_authoritative_revision_id: EARLIER_BASE };
  await withActEnvironment(async () => {
    const shown = await display(test.workspace, proposal,
      answerAcceptance(test.workspace, proposal, [{ kind: "refused", reason: "missing_target" }]));
    try {
      await expect.poll(() => shown.card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      expect(shown.status()).toBeNull();
      await act(async () => { shown.card()?.querySelector<HTMLButtonElement>("button[data-proposal-accept]")?.click(); });
      // The controls come back only after the journal check of the next decision generation.
      await expect.poll(() => ({ status: shown.status(), accept: shown.controls().accept,
        reject: shown.controls().reject, failures: shown.tab.failures }))
        .toEqual({ status: MISSING_TARGET, accept: 1, reject: 1, failures: [] });
    } finally {
      await shown.tab.unmount(); await test.close();
    }
  });
});

/** A recorded refusal of an earlier Acceptance because its Editor Session changed, as the Server gives it. */
const sessionRefusal = (workspace: EditorReadyState) => ({ kind: "present",
  refusal_id: "018f0000-0000-7001-8000-000000002389", correlation_id: "018f0000-0000-7001-8000-00000000238a",
  reason: "stale_writer", boundary: "command", command_schema: "storyos.command.accept-proposal.request.v1",
  refusal_profile_revision: "storyos.acceptance-refusal.fixed-fields.v1",
  client_contract_revision: workspace.partition.client_contract_revision,
  security_policy_revision: workspace.partition.security_policy_revision,
  limit_profile_revision: workspace.partition.limit_profile_revision,
  challenge_rate_policy_revision: "storyos.project-command-challenge-rate.fixed-window.v1",
  recorded_at: "2026-12-09T08:00:00.000Z" });

// #2389: the Server refuses an Acceptance whose Chapter is larger than the store holds. As after each refused click
// (ADR 0123 rule 4), the Proposal is as before the click, and its status gives the sentence of the full Chapter, also
// before the state of an earlier refusal of the same Proposal.
it.each([
  { earlier: "no earlier refusal", refusal: undefined },
  { earlier: "an earlier refusal", refusal: sessionRefusal },
])("shows the Proposal as before the click and the full Chapter text after an Acceptance that the size of the Chapter "
  + "refuses, with $earlier", async ({ refusal }) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = { ...candidateFor(test.workspace),
    ...(refusal === undefined ? {} : { latest_acceptance_refusal: refusal(test.workspace) }) } as Proposal;
  await withActEnvironment(async () => {
    const shown = await display(test.workspace, proposal,
      answerAcceptance(test.workspace, proposal, [{ kind: "refused", reason: "chapter_too_large" }]));
    try {
      await expect.poll(() => shown.card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      const before = { text: shown.card()?.textContent, controls: shown.controls() };
      await act(async () => { shown.card()?.querySelector<HTMLButtonElement>("button[data-proposal-accept]")?.click(); });
      await expect.poll(() => ({ status: shown.status(), text: shown.card()?.textContent, controls: shown.controls(),
        failures: shown.tab.failures, accepts: shown.sent.filter(({ path }) => path.endsWith("/acceptances")).length }))
        .toEqual({ status: "这一章已经太长，这次接受没有执行，候选文字仍保留。请把一部分内容放到新的一章。", ...before,
          failures: [], accepts: 1 });
    } finally {
      await shown.tab.unmount(); await test.close();
    }
  });
});

it("keeps the refusal text of a refused Acceptance through a reload until the next decision", async () => {
  const test = await openJournalAppendTestWorkspace();
  const workspace = test.workspace;
  const proposal = { ...candidateFor(workspace), base_authoritative_revision_id: EARLIER_BASE };
  try {
    await withActEnvironment(async () => {
      const first = await display(workspace, proposal,
        answerAcceptance(workspace, proposal, [{ kind: "refused", reason: "not_eligible" }]));
      try {
        await expect.poll(() => first.card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
        await act(async () => { first.card()?.querySelector<HTMLButtonElement>("button[data-proposal-accept]")?.click(); });
        // The controls come back only after the journal check of the next decision generation (#1505).
        await expect.poll(() => ({ status: first.status(), accept: first.controls().accept,
          reject: first.controls().reject }))
          .toEqual({ status: "此次接受已被拒绝，候选文字仍保留。", accept: 1, reject: 1 });
      } finally {
        await first.tab.unmount();
      }
      // A reload: the Local Edit Journal keeps the refused Acceptance, getProposal does not.
      const reloaded = await display(workspace, proposal, answerRejection(workspace, proposal));
      try {
        await expect.poll(() => ({ status: reloaded.status(), accept: reloaded.controls().accept,
          reject: reloaded.controls().reject }))
          .toEqual({ status: "上次接受已被拒绝，候选文字仍保留。", accept: 1, reject: 1 });
        // The next decision: a Rejection that keeps the Proposal open, as a Rejection of some Operations does.
        await act(async () => { reloaded.card()?.querySelector<HTMLButtonElement>("button[data-proposal-reject]")?.click(); });
        // Reject comes back only after the journal check of the next decision generation.
        await expect.poll(() => ({ rejections: reloaded.sent.filter(({ path }) => path.endsWith("/rejections")).length,
          reject: reloaded.controls().reject, status: reloaded.status() }))
          .toEqual({ rejections: 1, reject: 1, status: null });
      } finally {
        await reloaded.tab.unmount();
      }
      // A second reload: the later Rejection replaces the refused Acceptance in the Local Edit Journal.
      const again = await display(workspace, proposal);
      try {
        await expect.poll(() => again.controls().reject).toBe(1);
        expect({ status: again.status(), sent: again.sent,
          failures: [...first.tab.failures, ...reloaded.tab.failures, ...again.tab.failures] })
          .toEqual({ status: null, sent: [], failures: [] });
      } finally {
        await again.tab.unmount();
      }
    });
  } finally {
    await test.close();
  }
});

it("does not show the refusal text of an earlier Proposal Revision", async () => {
  const test = await openJournalAppendTestWorkspace();
  const workspace = test.workspace;
  const proposal = { ...candidateFor(workspace), base_authoritative_revision_id: EARLIER_BASE };
  try {
    await withActEnvironment(async () => {
      const first = await display(workspace, proposal,
        answerAcceptance(workspace, proposal, [{ kind: "refused", reason: "missing_target" }]));
      try {
        await expect.poll(() => first.card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
        await act(async () => { first.card()?.querySelector<HTMLButtonElement>("button[data-proposal-accept]")?.click(); });
        await expect.poll(() => first.status()).toBe(MISSING_TARGET);
      } finally {
        await first.tab.unmount();
      }
      // A reload after a candidate edit in another tab: getProposal gives a new Proposal Revision.
      const revised = { ...proposal, revision_id: "018f0000-0000-7001-8000-000000000e08" };
      const reloaded = await display(workspace, revised);
      try {
        // Reject needs the journal check, which also restores a refusal.
        await expect.poll(() => ({ revision: reloaded.card()?.getAttribute("data-proposal-revision-id"),
          reject: reloaded.controls().reject })).toEqual({ revision: revised.revision_id, reject: 1 });
        expect({ status: reloaded.status(), failures: [...first.tab.failures, ...reloaded.tab.failures] })
          .toEqual({ status: null, failures: [] });
      } finally {
        await reloaded.tab.unmount();
      }
    });
  } finally {
    await test.close();
  }
});

it("shows Reject and Withdraw and no Accept or candidate editing for a Proposal Recovery Conflict", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = withCondition(candidateFor(test.workspace), "proposal_recovery_conflict");
  await withActEnvironment(async () => {
    const shown = await display(test.workspace, proposal);
    try {
      await expect.poll(() => shown.controls().withdraw).toBe(1);
      await act(async () => {});
      expect({ ...shown.controls(), failures: shown.tab.failures }).toEqual({ accept: 0, reject: 1, withdraw: 1,
        replan: 0, editable: false, note: null, failures: [] });
    } finally {
      await shown.tab.unmount(); await test.close();
    }
  });
});

it("rejects an open Block Proposal whose target Block is not in the Chapter Head, with no Accept or candidate editing", async () => {
  const test = await openJournalAppendTestWorkspace();
  const workspace = test.workspace;
  const deleted = "018f0000-0000-7001-8000-000000000e09";
  const base = candidateFor(workspace);
  const open = { ...base, manuscript_block_id: deleted,
    operations: base.operations.map((operation) => ({ ...operation, manuscript_block_id: deleted })),
  } as Proposal;
  const server: { proposal: Proposal; list: OpenProposalListAnswer } = {
    proposal: open, list: { proposals: [open], completeness: "complete" } };
  const rejections: RejectProposalOperationsRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => withOpenProposalList(async (request, options) => {
    const path = new URL(request instanceof Request ? request.url : request).pathname;
    if (path.endsWith(`/proposals/${open.proposal_id}`)) {
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: server.proposal });
    }
    if (path.endsWith("/anti-forgery-challenges")) {
      return jsonResponse({ nonce: "b".repeat(64), expires_at: "2026-12-13T08:05:00.000Z" });
    }
    if (!path.endsWith("/rejections")) throw new Error(`No request handler: ${path}`);
    const body = JSON.parse(String(options?.body)) as RejectProposalOperationsRequest;
    rejections.push(body);
    const value = body.reject_proposal_operations_input;
    const operationIds = value.selected_pending_operation_ids;
    server.proposal = { ...open, operation_resolution: "rejected",
      operations: open.operations.map((operation) => ({ ...operation, resolution: "rejected" })) };
    server.list = { proposals: [], completeness: "complete" };
    return jsonResponse({ schema_id: "storyos.command.reject-proposal-operations.response.v1",
      correlation_id: value.correlation_id, project_scope: workspace.partition.project_scope,
      command_id: "018f0000-0000-7001-8000-000000000e0a", author_command_admission_id: "018f0000-0000-7001-8000-000000000e0b",
      receipt: { receipt_id: "018f0000-0000-7001-8000-000000000e0c", project_scope: workspace.partition.project_scope,
        command_digest: await digestRejectProposalOperations(body, crypto),
        idempotency_key: new Headers(options?.headers).get("idempotency-key") ?? "",
        author_command_admission_id: "018f0000-0000-7001-8000-000000000e0b", proposal_id: open.proposal_id,
        proposal_revision_id: value.proposal_revision_id, selected_pending_operation_ids: operationIds,
        expected_target_revisions: value.expected_target_revisions,
        prior_authoritative_revision_ids: value.expected_target_revisions,
        resulting_authoritative_revision_ids: value.expected_target_revisions, authoritative_commit_ids: [],
        result: "resolved", created_at: "2026-10-19T08:00:00.000Z" },
      project: { project_id: workspace.partition.project_scope.project_id, title: "Project A",
        open: { kind: "current_chapter", current_chapter_id: workspace.session.base_snapshot.chapter_id } },
      effect: { kind: "resolved", author_action_sequence: "1", undo_disposition: { kind: "not_undoable" },
        operation_ids: operationIds, prior_resolution: "pending", resulting_resolution: "rejected",
        rejection_reason: { kind: "author_declined", note: { kind: "omitted" } }, preserved_generation: "ready",
        preserved_validation: "valid", preserved_closure: "open", resolution_event_refs: [] } });
  }, workspace, server.list)(input, init);
  const locator = { proposalId: open.proposal_id, runId: open.source.run_id, decisionId: open.source.decision_id };
  await withActEnvironment(async () => {
    const tab = await renderTab(workspace, [locator], fetchImpl);
    const surface = () => tab.host.querySelector(`[data-proposal-unavailable="${open.proposal_id}"]`);
    try {
      await expect.poll(() => surface()?.querySelectorAll("button[data-proposal-reject]").length ?? 0).toBe(1);
      expect({ accept: tab.host.querySelectorAll("[data-proposal-accept]").length,
        candidate: tab.host.querySelectorAll(`.block-proposal[data-proposal-id="${open.proposal_id}"]`).length,
        editable: surface()?.querySelectorAll("[contenteditable=true]").length })
        .toEqual({ accept: 0, candidate: 0, editable: 0 });
      await act(async () => { surface()?.querySelector<HTMLButtonElement>("button[data-proposal-reject]")?.click(); });
      // The surface goes at the click (ADR 0123), so the test waits for the command.
      await expect.poll(() => ({ sent: rejections.length, surface: surface() })).toEqual({ sent: 1, surface: null });
      expect({ rejections: rejections.map(({ reject_proposal_operations_input: value }) =>
        [value.proposal_revision_id, value.selected_pending_operation_ids]), failures: tab.failures })
        .toEqual({ rejections: [[open.revision_id, [open.operations[0]!.operation_id]]], failures: [] });
    } finally {
      await tab.unmount(); await test.close();
    }
  });
});

// The commit and the Chapter revision of an applied Acceptance.
const ACCEPTANCE_COMMIT = "018f0000-0000-7001-8000-000000001971";
const ACCEPTED_REVISION = "018f0000-0000-7001-8000-000000001972";

// Answers one Withdrawal that closes the Proposal.
function answerWithdrawal(workspace: EditorReadyState, proposal: Proposal): typeof fetch {
  return async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/anti-forgery-challenges")) {
      return jsonResponse({ nonce: "b".repeat(64), expires_at: "2026-12-13T08:05:00.000Z" });
    }
    if (!path.endsWith("/withdrawals")) return jsonResponse({ code: "service_unavailable" }, 503);
    const request = JSON.parse(String(init?.body)) as WithdrawProposalRequest;
    const input_ = request.withdraw_proposal_input;
    const scope = workspace.partition.project_scope;
    return jsonResponse({ ...withdrawalFixture, correlation_id: input_.correlation_id, project_scope: scope,
      project: { project_id: scope.project_id, title: "Project A",
        open: { kind: "current_chapter", current_chapter_id: workspace.session.base_snapshot.chapter_id } },
      receipt: { ...withdrawalFixture.receipt, project_scope: scope, proposal_id: proposal.proposal_id,
        proposal_revision_id: input_.proposal_revision_id, command_digest: await digestWithdrawProposal(request, crypto),
        idempotency_key: new Headers(init?.headers).get("idempotency-key") ?? "",
        expected_target_revisions: input_.expected_target_revisions,
        prior_authoritative_revision_ids: input_.expected_target_revisions,
        resulting_authoritative_revision_ids: input_.expected_target_revisions } });
  };
}

/**
 * A Server of one Proposal for one decision. It serves only the open Proposal list of the Chapter, the read of the
 * Proposal, a Challenge, and the `decision` command of the Proposal, which `answer` answers. It records each other
 * request in `unexpected` and throws. After the decision, the Proposal read gives `decided` and the list read gives
 * `listAfter`. The fake holds the first list read and the first Proposal read after the decision until `release` of
 * the read. `answered(name)` is true when the page read the body of that read after the decision.
 */
function decisionServer(workspace: EditorReadyState, proposal: Proposal, decided: Proposal,
  decision: "acceptances" | "rejections" | "withdrawals", answer: typeof fetch, listAfter: OpenProposalListAnswer) {
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const list = `GET ${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
  const read = `GET ${project}/proposals/${proposal.proposal_id}`;
  const challenge = `POST ${project}/anti-forgery-challenges`;
  const command = `POST ${project}/proposals/${proposal.proposal_id}/${decision}`;
  const state = { proposal, list: { proposals: [proposal], completeness: "complete" } as OpenProposalListAnswer,
    hold: [] as string[], decided: false };
  const unexpected: string[] = [];
  const held: { name: string; resolve: () => void }[] = [];
  const answered = new Set<string>();
  const holdOnce = async (name: string) => {
    if (!state.hold.includes(name)) return false;
    state.hold = state.hold.filter((item) => item !== name);
    await new Promise<void>((resolve) => { held.push({ name, resolve }); });
    return true;
  };
  const refuse = (name: string) => {
    unexpected.push(name);
    throw new Error(`No request handler: ${name}`);
  };
  // Records the body read of a held read.
  const recorded = (name: string, after: boolean, response: Response) => {
    const text = response.text.bind(response);
    response.text = async () => {
      const body = await text();
      if (after) answered.add(name);
      return body;
    };
    return response;
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (name === list) {
      const after = await holdOnce(list);
      return recorded(list, after, await withOpenProposalList(async () => refuse(name), workspace,
        state.list)(input, init));
    }
    if (name === read) {
      const after = await holdOnce(read);
      return recorded(read, after, jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope,
        proposal: state.proposal }));
    }
    if (name !== challenge && name !== command) return refuse(name);
    const response = await answer(input, init);
    if (name === command && response.ok) {
      Object.assign(state, { proposal: decided, list: listAfter, hold: [list, read], decided: true });
    }
    return response;
  };
  return { fetchImpl, unexpected, decided: () => state.decided, held: () => held.length,
    answered: (name: string) => answered.has(name), list, read,
    release(name: string) {
      for (const entry of held.filter((item) => item.name === name)) {
        held.splice(held.indexOf(entry), 1);
        entry.resolve();
      }
    } };
}

const APPLIED: AcceptProposalEffect = { kind: "applied", author_action_sequence: "1",
  authoritative_commit_id: ACCEPTANCE_COMMIT, authoritative_revision: chapterRevision(ACCEPTED_REVISION,
    proposalFixture.proposal.candidate_text), project_activity_position: "1", target_resolution: "exact_base" };
const appliedProposal = (proposal: Proposal) => ({ ...proposal, operation_resolution: "applied",
  operations: proposal.operations.map((operation) => ({ ...operation, resolution: "applied" })) });
const withdrawnProposal = (proposal: Proposal) => ({ ...proposal, closure: "withdrawn" });
const NO_PROPOSAL: OpenProposalListAnswer = { proposals: [], completeness: "complete" };
// Clicks the control of the card once it shows.
const clickControl = (button: string) => async (card: () => HTMLElement | null) => {
  await expect.poll(() => card()?.querySelectorAll(`button[data-proposal-${button}]`).length).toBe(1);
  await act(async () => { card()?.querySelector<HTMLButtonElement>(`button[data-proposal-${button}]`)?.click(); });
};

it.each([
  { decision: "an applied Acceptance", command: "acceptances" as const, condition: undefined,
    decided: appliedProposal, listAfter: NO_PROPOSAL, reopenFails: false,
    answer: (workspace: EditorReadyState, proposal: Proposal) => answerAcceptance(workspace, proposal, [APPLIED]),
    decide: clickControl("accept") },
  { decision: "a resolved Withdrawal", command: "withdrawals" as const, condition: "proposal_recovery_conflict" as const,
    decided: withdrawnProposal, listAfter: NO_PROPOSAL, reopenFails: false, answer: answerWithdrawal,
    decide: clickControl("withdraw") },
  // A failed list read leaves the open suggestions unknown, so it does not end the rule.
  { decision: "a resolved Withdrawal with a failed list read after it", command: "withdrawals" as const,
    condition: "proposal_recovery_conflict" as const, decided: withdrawnProposal,
    listAfter: "failed" as OpenProposalListAnswer, reopenFails: false, answer: answerWithdrawal,
    decide: clickControl("withdraw") },
  // The first Acceptance and its one automatic resend get no response. The retry of the author applies it, and the
  // reopen after it fails.
  { decision: "an applied Acceptance retry with a failed reopen", command: "acceptances" as const,
    condition: undefined, decided: appliedProposal, listAfter: NO_PROPOSAL, reopenFails: true,
    answer: (workspace: EditorReadyState, proposal: Proposal): typeof fetch => {
      const applied = answerAcceptance(workspace, proposal, [APPLIED]);
      let sent = 0;
      return async (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        if (path.endsWith("/acceptances") && sent++ < 2) throw new TypeError("Failed to fetch");
        return applied(input, init);
      };
    },
    decide: async (card: () => HTMLElement | null, host: HTMLElement) => {
      await clickControl("accept")(card);
      const retry = () => host.querySelector<HTMLButtonElement>("[data-proposal-decision] button");
await expect.poll(() => ({ text: retry()?.textContent, disabled: retry()?.disabled }))
        .toEqual({ text: "重试接受", disabled: false });
      await act(async () => { retry()?.click(); });
    } },
])("shows no card after $decision of a display that stays until the reads after it answer", async ({ command,
  condition, decided, listAfter, reopenFails, answer, decide }) => {
  const test = await openJournalAppendTestWorkspace();
  const workspace = test.workspace;
  const base = candidateFor(workspace);
  const proposal = condition === undefined ? base : withCondition(base, condition);
  const server = decisionServer(workspace, proposal, decided(proposal) as Proposal, command,
    answer(workspace, proposal), listAfter);
  const locator = { proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id };
  await withActEnvironment(async () => {
    // The display has no reopen, as after a failed reopen.
    const tab = await renderTab(workspace, [locator], server.fetchImpl, async (settled) => {
      if (settled && reopenFails) throw new Error("The reopen failed.");
    });
    const card = () => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`);
    // The buttons of the card at each change of the page after the decision response, when the card has buttons (#1979).
    const shownAfter: number[] = [];
    const observer = new MutationObserver(() => {
      const buttons = card()?.querySelectorAll("button").length ?? 0;
      if (buttons > 0 && server.decided()) shownAfter.push(buttons);
    });
    // After the body read, the display uses the answer in promise callbacks only. One timer turn runs them.
    const answer_ = async (name: string) => {
      server.release(name);
      await expect.poll(() => server.answered(name)).toBe(true);
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
      return { card: card() !== null, shown: [...shownAfter] };
    };
    try {
      observer.observe(tab.host, { subtree: true, childList: true, attributes: true });
      await decide(card, tab.host);
      await expect.poll(server.held).toBe(2);
      const between = { card: card() !== null, shown: [...shownAfter] };
      // The Proposal read answers before the list read, which still has the Proposal.
      const afterRead = await answer_(server.read);
      const afterList = await answer_(server.list);
      expect({ between, afterRead, afterList, failures: tab.failures, unexpected: server.unexpected })
        .toEqual({ between: { card: false, shown: [] }, afterRead: { card: false, shown: [] },
          afterList: { card: false, shown: [] }, failures: [], unexpected: [] });
    } finally {
      observer.disconnect();
      await tab.unmount(); await test.close();
    }
  });
});

// U9 of #2105: the message to reload shows after an applied Acceptance whose reopen failed, also when the next list does
// not have the Proposal and the display has no read of it, and also while the list has the Proposal with an Operation
// that is not decided. It does not show for another effect.
const RELOAD = "接受结果已记录。请刷新查看当前正文。";
const SECOND_OPERATION = "018f0000-0000-7001-8000-000000000e0a";
/** `proposal` with a second Operation on the same Block. */
const twoOperations = (proposal: Proposal) => ({ ...proposal, operations: [proposal.operations[0]!,
  { ...proposal.operations[0]!, operation_id: SECOND_OPERATION }] }) as Proposal;
/** `proposal` after the Acceptance of its first Operation: the second Operation is not decided. */
const partlyApplied = (proposal: Proposal) => ({ ...proposal, operations: proposal.operations.map((operation, index) =>
  ({ ...operation, resolution: index === 0 ? "applied" : "pending" })) }) as Proposal;
const same = (item: Proposal) => item;
it.each([
  { acceptance: "a first Acceptance applied", effect: APPLIED, retry: false, open: same,
    decided: (item: Proposal) => appliedProposal(item) as Proposal, listed: false, shown: { card: false, status: RELOAD } },
  // The first Acceptance and its one automatic resend get no response, and the retry of the author applies it.
  { acceptance: "a retry applied", effect: APPLIED, retry: true, open: same,
    decided: (item: Proposal) => appliedProposal(item) as Proposal, listed: false, shown: { card: false, status: RELOAD } },
  { acceptance: "an Acceptance of one of two Operations applied", effect: APPLIED, retry: false, open: twoOperations,
    decided: partlyApplied, listed: true, shown: { card: true, status: RELOAD } },
  { acceptance: "a refused Acceptance", effect: { kind: "refused", reason: "not_eligible" } as AcceptProposalEffect,
    retry: false, open: same, decided: same, listed: true,
    shown: { card: true, status: "此次接受已被拒绝，候选文字仍保留。" } },
  // A failed reopen after a retry that is not applied goes to the handler of `main`: it opens the Project again.
  { acceptance: "a refused retry", effect: { kind: "refused", reason: "not_eligible" } as AcceptProposalEffect,
    retry: true, open: same, decided: same, listed: true, shown: { card: true, status: "此次接受已被拒绝，候选文字仍保留。" } },
])("shows the message to reload only for an applied Acceptance after $acceptance and a failed reopen", async ({
  acceptance, effect, retry, open, decided, listed, shown }) => {
  const test = await openJournalAppendTestWorkspace();
  const workspace = test.workspace;
  const proposal = open(candidateFor(workspace));
  const answer = answerAcceptance(workspace, proposal, [effect]);
  let sent = 0;
  const server = decisionServer(workspace, proposal, decided(proposal), "acceptances", async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (retry && path.endsWith("/acceptances") && sent++ < 2) throw new TypeError("Failed to fetch");
    return answer(input, init);
  }, listed ? { proposals: [decided(proposal)], completeness: "complete" } : NO_PROPOSAL);
  await withActEnvironment(async () => {
    const reopens: boolean[] = [];
    const tab = await renderTab(workspace, [], server.fetchImpl, async (settled) => {
      reopens.push(settled);
      if (settled) throw new Error("The reopen failed.");
    });
    const card = () => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`);
    const status = () => tab.host.querySelector(`[data-proposal-decision="${proposal.proposal_id}"]`)?.textContent;
    const retryButton = () => tab.host.querySelector<HTMLButtonElement>("[data-proposal-decision] button");
    try {
      await clickControl("accept")(card);
      if (retry) {
        await expect.poll(() => ({ text: retryButton()?.textContent, disabled: retryButton()?.disabled }))
          .toEqual({ text: "重试接受", disabled: false });
        await act(async () => { retryButton()?.click(); });
      }
      await expect.poll(server.held).toBe(2);
      server.release(server.read);
      server.release(server.list);
      await expect.poll(() => server.answered(server.list)).toBe(true);
      await expect.poll(() => ({ card: card() !== null, status: status() })).toEqual(shown);
      expect({ reopens, failures: tab.failures, unexpected: server.unexpected }).toEqual({
        reopens: retry ? [false, true, ...acceptance === "a refused retry" ? [false] : []] : [true], failures: [],
        unexpected: [] });
    } finally {
      await tab.unmount(); await test.close();
    }
  });
});

it.each([{ decision: "a resolved Rejection retry", command: "rejections", lost: 2, sentence: "已拒绝，正文保持不变。" },
  { decision: "a resolved first Rejection", command: "rejections", lost: 0, sentence: "已拒绝，正文保持不变。" },
  { decision: "a refused first Acceptance", command: "acceptances", lost: 0, sentence: "此次接受已被拒绝，候选文字仍保留。" },
] as const)("shows the sentence of $decision only while a complete list has the Proposal", async ({ command, lost,
  sentence }) => {
  const [test, requests] = [await openJournalAppendTestWorkspace(), [] as string[]];
  const proposal = candidateFor(test.workspace);
  const answer = command === "rejections" ? answerRejection(test.workspace, proposal)
    : answerAcceptance(test.workspace, proposal, [{ kind: "refused", reason: "not_eligible" }]);
  // #2105: the first `lost` sends get no response. After the decision, the list fails and the read gets 404.
  const server = decisionServer(test.workspace, proposal, proposal, command, async (input, init) =>
    requests.at(-1)!.endsWith(command) && requests.filter((name) => name.endsWith(command)).length <= lost
      ? Promise.reject(new TypeError("Failed to fetch")) : answer(input, init), "failed");
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push(`${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`);
    return server.decided() && requests.at(-1) === server.read ? jsonResponse({ schema_id: "storyos.problem.v1",
      code: "resource_unavailable", message: "The requested resource is unavailable." }, 404) : server.fetchImpl(input, init);
  };
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [{ proposalId: proposal.proposal_id, runId: "", decisionId: "" }], fetchImpl);
    const card = () => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`);
    const status = () => tab.host.querySelector(`[data-proposal-decision="${proposal.proposal_id}"]`)?.textContent;
    try {
      if (lost > 0) {
        await clickControl("reject")(card);
        await expect.poll(() => card()?.querySelector("button[data-proposal-reject]")?.textContent).toBe("重试拒绝");
      }
      const from = requests.length;
      await clickControl(command === "rejections" ? "reject" : "accept")(card);
      await expect.poll(() => [server.held(), status()]).toEqual([1, sentence]);
      server.release(server.list);
      await expect.poll(status).toBe(undefined);
      const project = server.read.slice(4, server.read.indexOf("/proposals"));
      expect(requests.slice(from)).toEqual([...lost > 0 ? [] : [`POST ${project}/anti-forgery-challenges`],
        `POST ${server.read.slice(4)}/${command}`, server.list, server.read]);
    } finally { await tab.unmount(); await test.close(); }
  });
});

const REMOVAL_EXPLANATION = "这一段重复了上一段的内容。";
const REMOVAL_NOTE = "正文已变化。接受会删除这一段的当前文字。";

// The Proposal of the test workspace with its one Operation as a removal of the Block (ADR 0116).
function removalFor(workspace: EditorReadyState): Proposal {
  const proposal = candidateFor(workspace);
  return { ...proposal, candidate_text: "", operations: proposal.operations.map((operation) =>
    ({ ...operation, operation_kind: "removal", candidate_text: "", explanation: REMOVAL_EXPLANATION })) } as Proposal;
}

// The removal card and the mark of its Block: the struck paragraphs, the text of the card, its controls, and the look.
function removalView(shown: Awaited<ReturnType<typeof display>>) {
  const editor = shown.tab.host.querySelector("[data-manuscript-editor]")!;
  const first = editor.querySelector(":scope > p")!;
  const candidate = shown.card()?.querySelector(".block-proposal-text");
  return { ...shown.controls(),
    look: { strike: getComputedStyle(first).textDecorationLine,
      grey: getComputedStyle(first).color !== getComputedStyle(editor).color,
      candidate: candidate === null || candidate === undefined ? null : getComputedStyle(candidate).display },
    struck: [...shown.tab.host.querySelectorAll("[data-manuscript-editor] > p.block-proposal-removal-target")]
      .map((paragraph) => paragraph.textContent),
    card: [...shown.card()?.querySelectorAll("p") ?? []].map((paragraph) => paragraph.textContent),
    buttons: [...shown.card()?.querySelectorAll("button") ?? []].map((button) => button.textContent),
    failures: shown.tab.failures };
}

it("shows a removal Operation as its struck Block and a card with the sentence, the explanation, Accept, and Reject", async () => {
  const test = await openJournalAppendTestWorkspace();
  const removal = removalFor(test.workspace);
  const replacement = candidateFor(test.workspace);
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
  const removalCard = { struck: ["Base"], card: ["", "建议删除这一段", REMOVAL_EXPLANATION],
    buttons: ["接受", "拒绝"], editable: false, note: null,
    look: { strike: "line-through", grey: true, candidate: "none" } };
  await withActEnvironment(async () => {
    try {
      for (const [name, proposal, expected] of [
        ["removal", removal, removalCard],
        // The note of an earlier base on a removal says that Accept removes the current text (ADR 0064).
        ["removal on an earlier base", onEarlierText(removal),
          { ...removalCard, card: [...removalCard.card, REMOVAL_NOTE], note: REMOVAL_NOTE }],
        // A replacement keeps its candidate, shows no explanation, and stays editable.
        ["replacement", replacement, { struck: [], card: [replacement.candidate_text], buttons: ["接受", "拒绝"],
          editable: true, note: null, look: { strike: "none", grey: false, candidate: "block" } }],
      ] as const) {
        const shown = await display(test.workspace, proposal);
        try {
          await expect.poll(() => shown.card()?.getAttribute("data-proposal-eligibility")).toBe("eligible");
          const { struck, card, buttons, editable, note, look, failures } = removalView(shown);
          expect([name, { struck, card, buttons, editable, note, look, failures }])
            .toEqual([name, { ...expected, failures: [] }]);
        } finally {
          await shown.tab.unmount();
        }
      }
    } finally {
      styles.remove(); await test.close();
    }
  });
});

it("keeps Reject of a removal whose target left the Chapter after the Acceptance of the other Operation", async () => {
  // With the style of the workspace, this Reject has the look of each decision button.
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve) => { styles.onload = resolve; });
  document.head.append(styles);
  await loaded;
  onTestFinished(() => styles.remove());
  const test = await openJournalAppendTestWorkspace();
  const base = candidateFor(test.workspace);
  const first = base.operations[0]!;
  const proposal = { ...base, operation_resolution: "applied", operations: [
    { ...first, resolution: "applied", reservation_state: "resolved" },
    { ...first, operation_id: "018f0000-0000-7001-8000-0000000221a1",
      manuscript_block_id: "018f0000-0000-7001-8000-0000000221a2", operation_kind: "removal", candidate_text: "",
      explanation: REMOVAL_EXPLANATION },
  ] } as Proposal;
  await withActEnvironment(async () => {
    const shown = await display(test.workspace, proposal);
    const surface = () => shown.tab.host.querySelector(`[data-proposal-unavailable="${proposal.proposal_id}"]`);
    try {
      await expect.poll(() => surface()?.querySelector("button[data-proposal-reject]")?.textContent).toBe("拒绝");
      const reject = getComputedStyle(surface()!.querySelector("button[data-proposal-reject]")!);
      expect({ text: surface()?.firstChild?.textContent, failures: shown.tab.failures,
        look: [reject.borderTopWidth, reject.backgroundColor, reject.columnGap, reject.color] })
        .toEqual({ text: "候选文字暂不可用，请检查当前章节和正文。", failures: [],
          look: ["0px", "rgba(0, 0, 0, 0)", "7px", baseColour("--muted")] });
    } finally {
      await shown.tab.unmount(); await test.close();
    }
  });
});

it("removes the strike-through and the card of a removal Operation after its Rejection", async () => {
  const test = await openJournalAppendTestWorkspace();
  const removal = removalFor(test.workspace);
  // The fake Server resolves and releases the rejected Operation, and the next read gives it.
  const transport = server(test.workspace, removal, [rejected({ kind: "resolved" })]);
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [{ proposalId: removal.proposal_id, runId: removal.source.run_id,
      decisionId: removal.source.decision_id }], transport.fetchImpl);
    const card = () => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${removal.proposal_id}"]`);
    const struck = () => [...tab.host.querySelectorAll("[data-manuscript-editor] > p.block-proposal-removal-target")]
      .map((paragraph) => paragraph.textContent);
    try {
      await expect.poll(() => card()?.querySelectorAll("button[data-proposal-reject]").length).toBe(1);
      expect(struck()).toEqual(["Base"]);
      await act(async () => { card()?.querySelector<HTMLButtonElement>("button[data-proposal-reject]")?.click(); });
      // The card goes at the click (ADR 0123), so the test waits for the command.
      await expect.poll(() => ({ sent: transport.commands.length, card: card() })).toEqual({ sent: 1, card: null });
      expect({ struck: struck(), commands: transport.commands.map(({ route }) => route),
        unexpected: transport.unexpected, failures: tab.failures })
        .toEqual({ struck: [], commands: ["rejections"], unexpected: [], failures: [] });
    } finally {
      await tab.unmount(); await test.close();
    }
  });
});

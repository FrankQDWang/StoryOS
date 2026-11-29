import { act } from "react";
import { expect, it } from "vitest";
import { digestAcceptProposal, digestRejectProposalOperations, digestWithdrawProposal }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalEffect, AcceptProposalRequest, RejectProposalOperationsRequest, WithdrawProposalRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import rejectionFixture from "../../../../generated/golden-wire/storyos-public-release-1/reject-proposal-operations.json";
import withdrawalFixture from "../../../../generated/golden-wire/storyos-public-release-1/withdraw-proposal.json";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, proposalTransport, renderTab, withActEnvironment, type Proposal }
  from "./proposal-display-harness.ts";
import { chapterRevision, jsonResponse, withOpenProposalList, type OpenProposalListAnswer } from "./scenario.ts";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";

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

function withCondition(proposal: Proposal, kind: "proposal_conflict" | "proposal_recovery_conflict"): Proposal {
  const ref = kind === "proposal_conflict" ? "proposal_conflict_ref" : "proposal_recovery_conflict_ref";
  return { ...proposal, base_authoritative_revision_id: EARLIER_BASE, condition_refs: [CONDITION],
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
  const proposal = { ...candidateFor(test.workspace), base_authoritative_revision_id: EARLIER_BASE };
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

it("shows no inline Proposal, with no candidate, control, status, or unavailable line", async () => {
  const test = await openJournalAppendTestWorkspace();
  const workspace = test.workspace;
  const block = workspace.openedProjection.blocks[0]!;
  const shown = candidateFor(workspace);
  const id = "018f0000-0000-7001-8000-000000000e10";
  const inline = { ...shown, proposal_id: id, kind: "inline_edit", candidate_text: "AS",
    operations: shown.operations.map((operation) => ({ ...operation, operation_id: id, candidate_text: "AS" })),
    anchors: [{ manuscript_block_id: block.manuscript_block_id, base_authoritative_revision_id: shown.base_authoritative_revision_id,
      manuscript_schema_version: 1, coordinate_profile: "prosemirror-token-utf16.v1", from: 0, to: 1,
      boundary_profile: "exclusive-authoritative-edges.v1", base_slice_digest: `sha256:${"0".repeat(64)}` }] } as Proposal;
  const inlineReads: string[] = [];
  // The display reads both Proposals before it shows the block Proposal.
  const transport = proposalTransport(workspace, shown, { proposals: [shown, inline], completeness: "complete" },
    async (input) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      if (!path.endsWith(`/proposals/${id}`)) return jsonResponse({ code: "service_unavailable" }, 503);
      inlineReads.push(id);
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: inline });
    });
  const locator = (proposal: Proposal) => ({ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id });
  await withActEnvironment(async () => {
    const tab = await renderTab(workspace, [locator(shown), locator(inline)], transport.fetchImpl);
    try {
      await expect.poll(() => tab.host.querySelector(`.block-proposal[data-proposal-id="${shown.proposal_id}"]`)
        ?.getAttribute("data-proposal-eligibility")).toBe("eligible");
      expect({ inlineReads: inlineReads.length > 0, card: tab.host.querySelector(`[data-proposal-id="${id}"]`),
        status: tab.host.querySelector(`[data-proposal-decision="${id}"]`),
        unavailable: tab.host.querySelector(`[data-proposal-unavailable="${id}"]`),
        controls: tab.host.querySelectorAll(`[data-proposal-accept="${id}"], [data-proposal-reject="${id}"]`).length,
        failures: tab.failures })
        .toEqual({ inlineReads: true, card: null, status: null, unavailable: null, controls: 0, failures: [] });
    } finally {
      await tab.unmount(); await test.close();
    }
  });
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
      await expect.poll(() => surface()).toBeNull();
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
 * request in `unexpected` and throws. After the decision, the Proposal read gives `decided` and the open Proposal list
 * has no Proposal. The fake holds the first list read and the first Proposal read after the decision until `release`
 * of the read. `answered()` is true when the page read the body of the Proposal read after the decision.
 */
function decisionServer(workspace: EditorReadyState, proposal: Proposal, decided: Proposal,
  decision: "acceptances" | "withdrawals", answer: typeof fetch) {
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const list = `GET ${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
  const read = `GET ${project}/proposals/${proposal.proposal_id}`;
  const challenge = `POST ${project}/anti-forgery-challenges`;
  const command = `POST ${project}/proposals/${proposal.proposal_id}/${decision}`;
  const state = { proposal, list: { proposals: [proposal], completeness: "complete" } as OpenProposalListAnswer,
    hold: [] as string[], decided: false };
  const unexpected: string[] = [];
  const held: { name: string; resolve: () => void }[] = [];
  let answered = false;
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
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (name === list) {
      await holdOnce(list);
      return withOpenProposalList(async () => refuse(name), workspace, state.list)(input, init);
    }
    if (name === read) {
      const after = await holdOnce(read);
      const response = jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope,
        proposal: state.proposal });
      const text = response.text.bind(response);
      response.text = async () => {
        const body = await text();
        if (after) answered = true;
        return body;
      };
      return response;
    }
    if (name !== challenge && name !== command) return refuse(name);
    const response = await answer(input, init);
    if (name === command && response.ok) {
      Object.assign(state, { proposal: decided, list: { proposals: [], completeness: "complete" },
        hold: [list, read], decided: true });
    }
    return response;
  };
  return { fetchImpl, unexpected, decided: () => state.decided, held: () => held.length, answered: () => answered,
    list, read,
    release(name: string) {
      for (const entry of held.filter((item) => item.name === name)) {
        held.splice(held.indexOf(entry), 1);
        entry.resolve();
      }
    } };
}

it.each([
  { decision: "an applied Acceptance", command: "acceptances" as const, button: "accept", condition: undefined,
    decided: (proposal: Proposal) => ({ ...proposal, operation_resolution: "applied",
      operations: proposal.operations.map((operation) => ({ ...operation, resolution: "applied" })) }),
    answer: (workspace: EditorReadyState, proposal: Proposal) => answerAcceptance(workspace, proposal, [{
      kind: "applied", author_action_sequence: "1", authoritative_commit_id: ACCEPTANCE_COMMIT,
      authoritative_revision: chapterRevision(ACCEPTED_REVISION, proposal.candidate_text,
        proposal.manuscript_block_id), project_activity_position: "1", target_resolution: "exact_base" }]) },
  { decision: "a resolved Withdrawal", command: "withdrawals" as const, button: "withdraw",
    condition: "proposal_recovery_conflict" as const,
    decided: (proposal: Proposal) => ({ ...proposal, closure: "withdrawn" }), answer: answerWithdrawal },
])("shows no card after $decision of a display that stays until the reads after it answer", async ({ command, button,
  condition, decided, answer }) => {
  const test = await openJournalAppendTestWorkspace();
  const workspace = test.workspace;
  const base = candidateFor(workspace);
  const proposal = condition === undefined ? base : withCondition(base, condition);
  const server = decisionServer(workspace, proposal, decided(proposal) as Proposal, command, answer(workspace, proposal));
  const locator = { proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id };
  await withActEnvironment(async () => {
    // The display has no reopen, as after a failed reopen.
    const tab = await renderTab(workspace, [locator], server.fetchImpl);
    const card = () => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${proposal.proposal_id}"]`);
    // The buttons of the card at each change of the page after the decision response, when the card has buttons (#1979).
    const shownAfter: number[] = [];
    const observer = new MutationObserver(() => {
      const buttons = card()?.querySelectorAll("button").length ?? 0;
      if (buttons > 0 && server.decided()) shownAfter.push(buttons);
    });
    try {
      await expect.poll(() => card()?.querySelectorAll(`button[data-proposal-${button}]`).length).toBe(1);
      observer.observe(tab.host, { subtree: true, childList: true, attributes: true });
      await act(async () => { card()?.querySelector<HTMLButtonElement>(`button[data-proposal-${button}]`)?.click(); });
      await expect.poll(server.held).toBe(2);
      const between = { card: card() !== null, shown: [...shownAfter] };
      // The Proposal read answers before the list read, which still has the Proposal.
      server.release(server.read);
      await expect.poll(server.answered).toBe(true);
      // After the body read, the display uses the answer in promise callbacks only. One timer turn runs them.
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
      const afterRead = { card: card() !== null, shown: [...shownAfter] };
      await act(async () => { server.release(server.list); });
      await expect.poll(card).toBeNull();
      expect({ between, afterRead, shownAfter, failures: tab.failures, unexpected: server.unexpected })
        .toEqual({ between: { card: false, shown: [] }, afterRead: { card: false, shown: [] }, shownAfter: [],
          failures: [], unexpected: [] });
    } finally {
      observer.disconnect();
      await tab.unmount(); await test.close();
    }
  });
});

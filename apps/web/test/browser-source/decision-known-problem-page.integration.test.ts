import { act } from "react";
import { expect, it } from "vitest";

import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { rejectDisplayedBlockProposal } from "../../src/proposal-decision-flow.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { decide } from "./journal-decision-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, renderTab, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";
import { jsonResponse, withOpenProposalList } from "./scenario.ts";

const id = (index: number) => `018f0000-0000-7001-8000-000000218${String(index).padStart(3, "0")}`;
const FORBIDDEN = JSON.stringify({ schema_id: "storyos.problem.v1", code: "forbidden", message: "Forbidden." });

/** Two open Proposals of the Chapter: the Proposal of the decision and one other. */
function proposals(workspace: EditorReadyState): [Proposal, Proposal] {
  const first = candidateFor(workspace);
  const text = "Other candidate.";
  return [first, { ...first, proposal_id: id(101), revision_id: id(102), operation_id: id(103), candidate_text: text,
    operations: first.operations.map((operation) => ({ ...operation, operation_id: id(103), candidate_text: text })) }];
}

/**
 * As the Server: the open Proposal list of the Chapter, the read of each Proposal, and the Challenge and the Rejection
 * of the first Proposal, which `command` answers. Each other request goes to `unexpected`. `requests` has each request
 * as its method and path.
 */
function server(workspace: EditorReadyState, shown: Proposal[], command?: () => Response) {
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const list = `${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
  const unexpected: string[] = [];
  const requests: string[] = [];
  const served = withOpenProposalList(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    const read = shown.find((proposal) => path === `${project}/proposals/${proposal.proposal_id}`);
    if (method === "GET" && read !== undefined) {
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: read });
    }
    if (method === "POST" && command !== undefined && path === `${project}/anti-forgery-challenges`) {
      return jsonResponse({ nonce: "c".repeat(64), expires_at: "2026-12-09T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (method === "POST" && command !== undefined && path === `${project}/proposals/${shown[0]!.proposal_id}/rejections`) {
      return command();
    }
    unexpected.push(`${method} ${path}`);
    throw new Error(`Unexpected request: ${method} ${path}`);
  }, workspace, { proposals: shown, completeness: "complete" });
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    requests.push(`${method} ${path}`);
    if (path.endsWith("/open-proposals") && !(method === "GET" && path === list)) {
      unexpected.push(`${method} ${path}`);
      throw new Error(`Unexpected request: ${method} ${path}`);
    }
    return served(input, init);
  };
  return { fetchImpl, unexpected, requests, list, project };
}

/** Each row of each store of the decisions, as text. */
async function journalRows(workspace: EditorReadyState): Promise<string> {
  const stores = ["metadata", "intents", "submission_groups", "transport_capsules", "transport_attempts"];
  const transaction = workspace.database.transaction(stores, "readonly");
  return JSON.stringify(await Promise.all(stores.map((store) => new Promise((resolve, reject) => {
    const request = transaction.objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("read failed"));
  }))));
}

/** What the page shows: the input of the editor, each card, the controls of the cards, and each status line. */
function page(host: HTMLElement) {
  return {
    editable: host.querySelector("[data-manuscript-editor]")?.getAttribute("contenteditable") ?? null,
    cards: [...host.querySelectorAll(".block-proposal[data-proposal-id]")].map((card) =>
      card.getAttribute("data-proposal-id")).sort(),
    controls: [...host.querySelectorAll(".block-proposal button")].map((button) =>
      [button.closest(".block-proposal")?.getAttribute("data-proposal-id"), button.textContent]),
    statuses: [...host.querySelectorAll("[data-proposal-decision]")].map((status) =>
      [status.getAttribute("data-proposal-decision"), status.textContent,
        [...status.querySelectorAll("button")].map((button) => button.textContent)]),
  };
}

it("shows the problem of an Acceptance with a known problem, with no retry and no decision control, and keeps the "
  + "editor read-only", async () => {
  const test = await openJournalAppendTestWorkspace();
  const shown = proposals(test.workspace);
  await decide(test.workspace, 0, shown[0].proposal_id, "known problem");
  const transport = server(test.workspace, shown);
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, shown.map((proposal) => ({ proposalId: proposal.proposal_id,
      runId: proposal.source.run_id, decisionId: proposal.source.decision_id })), transport.fetchImpl);
    try {
      const expected = { editable: "false", cards: shown.map((proposal) => proposal.proposal_id).sort(), controls: [],
        statuses: [[shown[0].proposal_id, "Acceptance command_http_error (HTTP 401): Authentication is required.", []]] };
      await expect.poll(() => page(tab.host)).toEqual(expected);
      expect({ unexpected: transport.unexpected, failures: tab.failures }).toEqual({ unexpected: [], failures: [] });
    } finally {
      await tab.unmount(); await test.close();
    }
  });
});

it("shows the retry of a Rejection with a known problem in its status line and on its card, keeps the editor "
  + "read-only, and sends no request and keeps the stored state at a retry", async () => {
  const test = await openJournalAppendTestWorkspace();
  const shown = proposals(test.workspace);
  const [proposal] = shown;
  const transport = server(test.workspace, shown, () => new Response(FORBIDDEN, { status: 403 }));
  await expect(rejectDisplayedBlockProposal({ baseUrl: location.origin, fetchImpl: transport.fetchImpl,
    cryptoImpl: crypto, workspace: test.workspace, proposalId: proposal.proposal_id,
    operationId: proposal.operations[0]!.operation_id, proposalRevisionId: proposal.revision_id,
    targetRevisionId: test.workspace.session.base_snapshot.authoritative_head_revision_id }))
    .rejects.toThrow("HTTP 403");
  const before = await journalRows(test.workspace);
  const retryOnly = server(test.workspace, shown);
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, shown.map((item) => ({ proposalId: item.proposal_id,
      runId: item.source.run_id, decisionId: item.source.decision_id })), retryOnly.fetchImpl);
    try {
      // The card of the Proposal also has its own retry control (block-proposal-decoration.ts:243-246).
      const expected = { editable: "false", cards: shown.map((item) => item.proposal_id).sort(),
        controls: [[proposal.proposal_id, "重试拒绝"]],
        statuses: [[proposal.proposal_id, "拒绝结果尚未确认。请重试同一操作。重试拒绝", ["重试拒绝"]]] };
      await expect.poll(() => page(tab.host)).toEqual(expected);
      const retry = () => tab.host.querySelector<HTMLButtonElement>(
        `[data-proposal-decision="${proposal.proposal_id}"] button`)!;
      const from = retryOnly.requests.length;
      await act(async () => { retry().click(); });
      await expect.poll(() => retry().disabled).toBe(false);
      await expect.poll(() => page(tab.host)).toEqual(expected);
      // The retry sends no command. Its refresh of the decisions reads the open Proposal list and each Proposal again.
      const reads = [`GET ${retryOnly.list}`, ...shown.map((item) => `GET ${retryOnly.project}/proposals/${item.proposal_id}`)];
      await expect.poll(() => retryOnly.requests.slice(from).sort()).toEqual(reads.sort());
      expect({ rows: await journalRows(test.workspace), unexpected: retryOnly.unexpected, failures: tab.failures })
        .toEqual({ rows: before, unexpected: [], failures: [] });
    } finally {
      await tab.unmount(); await test.close();
    }
  });
});

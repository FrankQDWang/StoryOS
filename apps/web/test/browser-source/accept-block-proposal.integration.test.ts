import { expect, it } from "vitest";

import { digestAcceptProposal } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { acceptDisplayedBlockProposal, retryPendingDisplayedAcceptance }
  from "../../src/proposal-decision-flow.ts";
import { acceptanceJournalProposals, readAcceptanceJournal }
  from "../../src/acceptance-journal.ts";
import { readJournalSnapshot, rebuildPendingProjection } from "../../src/local-edit-journal.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { jsonResponse } from "./scenario.ts";

it("retries the same protected Acceptance after an unknown delivery", async () => {
  const test = await openJournalAppendTestWorkspace();
  try {
    const { workspace } = test;
    const proposalId = "018f0000-0000-7001-8000-000000000101";
    const operationId = "018f0000-0000-7001-8000-000000000102";
    const proposalRevisionId = "018f0000-0000-7001-8000-000000000103";
    const validationReceiptId = "018f0000-0000-7001-8000-000000000104";
    const authoritativeRevisionId = workspace.session.base_snapshot.authoritative_head_revision_id;
    const sent: { body: string; key: string }[] = [];
    let denyNext = false;
    let corruptNext = false;
    let terminalNext = false;
    const ambiguousProposalId = "018f0000-0000-7001-8000-000000000113";
    let ambiguousPosts = 0;
    // The page sends an Acceptance of these Proposals, and nothing else.
    const routes = ["101", "110", "111", "112", "113"].map((last) => `POST /api/v1/projects/${
      workspace.partition.project_scope.project_id}/proposals/018f0000-0000-7001-8000-000000000${last}/acceptances`);
    const unexpected: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      if (!routes.includes(`${init?.method} ${path}`)) {
        unexpected.push(`${init?.method} ${path}`);
        throw new Error(`Unexpected request: ${path}`);
      }
      const headers = new Headers(init?.headers);
      const body = String(init?.body);
      const key = headers.get("idempotency-key") ?? "";
      sent.push({ body, key });
      if (path.split("/").at(-2) === ambiguousProposalId) {
        ambiguousPosts += 1;
        if (ambiguousPosts === 1) throw new TypeError("Connection lost");
        return jsonResponse({ schema_id: "storyos.problem.v1",
          code: "authentication_required", message: "Authentication is required." }, 401);
      }
      if (denyNext) return jsonResponse({ code: "forbidden" }, 403);
      if (terminalNext) return jsonResponse({ schema_id: "storyos.problem.v1",
        code: "challenge_invalid", message: "The Acceptance challenge is invalid." }, 422);
      if (corruptNext) {
        corruptNext = false;
        return new Response("invalid JSON", { status: 200 });
      }
      if (sent.length <= 2) throw new TypeError("Connection lost");
      const request = JSON.parse(body) as AcceptProposalRequest;
      const digest = await digestAcceptProposal(request, crypto);
      return jsonResponse({
        schema_id: "storyos.command.accept-proposal.response.v1",
        correlation_id: request.accept_proposal_input.correlation_id,
        project_scope: workspace.partition.project_scope,
        command_id: "018f0000-0000-7001-8000-000000000105",
        author_command_admission_id: "018f0000-0000-7001-8000-000000000106",
        receipt: {
          receipt_id: "018f0000-0000-7001-8000-000000000107",
          project_scope: workspace.partition.project_scope,
          command_digest: digest,
          idempotency_key: key,
          author_command_admission_id: "018f0000-0000-7001-8000-000000000106",
          proposal_id: path.split("/").at(-2) ?? "",
          proposal_revision_id: proposalRevisionId,
          validation_receipt_id: validationReceiptId,
          selected_operation_ids: [operationId],
          prior_authoritative_revision_ids: [authoritativeRevisionId],
          resulting_authoritative_revision_ids: [authoritativeRevisionId],
          authoritative_commit_ids: [],
          condition_refs: [],
          result: "conflicted",
          created_at: "2026-09-25T08:00:00.000Z",
        },
        project: { project_id: workspace.partition.project_scope.project_id,
          title: "Project A", open: { kind: "current_chapter",
            current_chapter_id: workspace.session.base_snapshot.chapter_id } },
        effect: { kind: "conflicted", reason: "changed_head" },
      });
    };
    const options = { baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace,
      proposalId, operationId, proposalRevisionId, validationReceiptId,
      authoritativeRevisionId };
    const first = acceptDisplayedBlockProposal(options);
    const competing = expect(acceptDisplayedBlockProposal({ ...options,
      operationId: "018f0000-0000-7001-8000-000000000109" }))
      .rejects.toThrow(/prior Acceptance decision is unresolved/);
    await expect(first).rejects.toThrow("Connection lost");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(sent[1]);
    const pending = await readAcceptanceJournal(workspace);
    expect(pending.groups[0]?.settlement).toEqual({ kind: "unsettled" });
    const crash = workspace.database.transaction("transport_attempts", "readwrite");
    const attempts = crash.objectStore("transport_attempts");
    const lastRequest = attempts.getAll();
    lastRequest.onsuccess = () => {
      const last = lastRequest.result.sort((left, right) =>
        left.attempt_ordinal - right.attempt_ordinal).at(-1) as Record<string, unknown>;
      attempts.put({ ...last, outcome: { kind: "in_flight" } });
    };
    await new Promise<void>((resolve, reject) => {
      crash.oncomplete = () => resolve();
      crash.onabort = () => reject(crash.error);
    });
    await competing;
    const pendingJournal = await readJournalSnapshot(workspace);
    expect(pendingJournal.explicitAcceptance?.records).toHaveLength(1);
    expect(pendingJournal.explicitAcceptance?.groups).toHaveLength(1);
    expect(pendingJournal.explicitAcceptance?.records[0]?.local_intent_sequence).toBe(1);
    expect(await rebuildPendingProjection(workspace))
      .toMatchObject({ save_state: "needs_attention", unsettled_intent_count: 1 });

    const response = await retryPendingDisplayedAcceptance({ baseUrl: location.origin,
      fetchImpl, cryptoImpl: crypto, workspace, proposalId });
    expect(response.effect).toEqual({ kind: "conflicted", reason: "changed_head" });
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual(sent[0]);
    const settled = await readAcceptanceJournal(workspace);
    expect(settled.groups[0]?.settlement).toEqual({ kind: "settled", response });
    // A click after the settled Acceptance is a new attempt with a new key and a new correlation ID (#2183).
    const again = await acceptDisplayedBlockProposal(options);
    expect({ sent: sent.length, key: sent[3]?.key !== sent[0]?.key,
      correlation: again.correlation_id !== response.correlation_id }).toEqual({ sent: 4, key: true, correlation: true });
    denyNext = true;
    await expect(acceptDisplayedBlockProposal({ ...options,
      proposalId: "018f0000-0000-7001-8000-000000000110" }))
      .rejects.toThrow(/HTTP 403/);
    // #2186: an HTTP error answer with no proof leaves the Acceptance `delivery_unknown`, and the next call sends the
    // same command again.
    expect((await readAcceptanceJournal(workspace)).groups.find((group) =>
      group.proposal_id === "018f0000-0000-7001-8000-000000000110")?.acceptance_delivery).toBe("delivery_unknown");
    await expect(acceptDisplayedBlockProposal({ ...options,
      proposalId: "018f0000-0000-7001-8000-000000000110" }))
      .rejects.toThrow(/HTTP 403/);
    expect(sent).toHaveLength(6);
    expect(sent[5]).toEqual(sent[4]);
    denyNext = false;
    corruptNext = true;
    const unreadableProposalId = "018f0000-0000-7001-8000-000000000111";
    const unreadable = await acceptDisplayedBlockProposal({ ...options,
      proposalId: unreadableProposalId });
    expect(unreadable.receipt.proposal_id).toBe(unreadableProposalId);
    expect(sent).toHaveLength(8);
    expect(sent[7]).toEqual(sent[6]);
    const recovered = await readAcceptanceJournal(workspace);
    const recoveredGroup = recovered.groups.find((group) =>
      group.proposal_id === unreadableProposalId);
    expect(recoveredGroup?.settlement).toEqual({ kind: "settled", response: unreadable });
    const recoveredGroupId = recoveredGroup?.journal_submission_group_id;
    if (typeof recoveredGroupId !== "string") throw new Error("Acceptance group is missing");
    const attemptRequest = workspace.database.transaction("transport_attempts", "readonly")
      .objectStore("transport_attempts").index("group")
      .getAll(recoveredGroupId);
    const recoveredAttempts = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
      attemptRequest.onsuccess = () => resolve(attemptRequest.result as Record<string, unknown>[]);
      attemptRequest.onerror = () => reject(attemptRequest.error);
    });
    const initialAttempt = recoveredAttempts.find((attempt) => attempt.attempt_ordinal === 1);
    expect(initialAttempt?.outcome).toMatchObject({ kind: "delivery_unknown",
      evidence: "response_unreadable" });
    terminalNext = true;
    const refusedProposalId = "018f0000-0000-7001-8000-000000000112";
    await expect(acceptDisplayedBlockProposal({ ...options, proposalId: refusedProposalId }))
      .rejects.toThrow(/HTTP 422/);
    const refusedJournal = await readAcceptanceJournal(workspace);
    expect(refusedJournal.groups.find((group) => group.proposal_id === refusedProposalId)?.settlement)
      .toEqual({ kind: "pre_admission_problem", problem: {
        status: 422, code: "challenge_invalid",
        message: "The Acceptance challenge is invalid.",
        responseBody: '{"schema_id":"storyos.problem.v1","code":"challenge_invalid","message":"The Acceptance challenge is invalid."}',
      } });
    expect((await acceptanceJournalProposals(workspace)).unresolvedIds)
      .not.toContain(refusedProposalId);
    await expect(acceptDisplayedBlockProposal({ ...options, proposalId: ambiguousProposalId }))
      .rejects.toThrow(/HTTP 401/);
    expect(ambiguousPosts).toBe(2);
    const ambiguousJournal = await readAcceptanceJournal(workspace);
    const ambiguousGroup = ambiguousJournal.groups.find((group) =>
      group.proposal_id === ambiguousProposalId);
    expect(ambiguousGroup?.settlement).toEqual({ kind: "unsettled" });
    expect(ambiguousGroup?.acceptance_delivery).toBe("delivery_unknown");
    expect((await acceptanceJournalProposals(workspace)).unresolvedIds)
      .toContain(ambiguousProposalId);
    expect(unexpected).toEqual([]);
  } finally {
    await test.close();
  }
});

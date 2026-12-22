import assert from "node:assert/strict";
import { expect } from "playwright/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext } from "playwright";

import {
  createProjectCommandChallenge, digestUpdateProjectAssistance, getAgentRun,
  getChapter, getProjectAssistance, getProposal, StoryOSProtocolError, updateProjectAssistance,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  ApplyAuthorEditRequest, CreateAgentRunRequest, CreateAgentRunResponse,
  RejectProposalOperationsResponse, UpdateProjectAssistanceRequest,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { verifyConflictedProposalRecovery } from "./production-conflict-recovery-command.ts";
import { verifyProductionFirstOwnerEdit } from "./production-first-owner-edit-command.ts";
import { queryStoryOSPostgres, runStoryOSWorker, sessionFetch, startStoryOSServer, stopStoryOSServer } from "./node-integration";
import { assertProjectReceipts } from "./project-receipts.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "../../src/client-identity.ts";
import { openEmptyProjectPage } from "./empty-project.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const USER = "018f0000-0000-7001-8000-000000000001";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MESSAGE = "Revise this passage: keep the voice.";
const CORRECTION = "Revise this passage: keep the voice, but use a quieter pace.";

export async function verifyProductionProseRequest(context: BrowserContext, scenario = "prose_request"): Promise<void> {
  const configured = process.env.STORYOS_DEV_SERVER;
  assert.ok(configured, "the packaged Server origin is required");
  let owned = scenario === "first_owner_edit" ? await startStoryOSServer({ repositoryRoot,
    serverBinary: join(repositoryRoot, "target", "release-package", "storyos-server"), sessions: { "session-a": USER } }) : undefined;
  const origin = owned?.baseUrl ?? new URL(configured).origin;
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  let releaseReloadRun = (): void => {};
  let releaseReloadProposals = (): void => {};
  try {
    assert.equal((await page.goto(origin))?.status(), 200);
    await page.locator('#app[data-boot-state="protected-ready"]').waitFor();
    await openEmptyProjectPage(page, origin, `${scenario === "first_owner_edit" ? "First owner edit" : "Prose request"} ${uuidV7()}`);
    await page.locator("[data-project-id]").waitFor();
    const projectId = await page.locator("[data-project-id]").getAttribute("data-project-id");
    assert.ok(projectId !== null && UUID.test(projectId), `Project id: ${projectId}`);
    // The deployment offers the fake destination, so a Project without a binding is available (ADR 0048).
    await page.locator('[data-assistant-availability="available"]').waitFor();
    assert.equal(await page.locator(".composer button.send-button").count(), 0);
    await page.locator("[data-add-chapter]").click();
    await page.locator("[data-create-volume-action]").click();
    await page.locator('input[name="volume-title"]').fill("Request Volume");
    await page.locator('input[name="volume-title"]').press("Enter");
    await page.locator("[data-add-chapter]").click();
    await page.locator('[data-chapter-placement="append"]').click();
    await page.locator('input[name="chapter-title"]').fill("Request Chapter");
    await page.locator('input[name="chapter-title"]').press("Enter");
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    assert.equal((await page.goto(`${origin}/projects/${projectId}`))?.status(), 200);
    const editor = page.locator('[data-manuscript-editor][contenteditable="true"]');
    await editor.waitFor();
    const chapterId = await page.locator('nav[aria-label="稿件目录"] button[data-chapter-id][aria-current="true"]')
      .getAttribute("data-chapter-id");
    assert.ok(chapterId !== null && UUID.test(chapterId));
    // A Project without a binding uses the destination that the deployment offers (ADR 0048).
    await page.locator('[data-assistant-availability="available"]').waitFor();
    const fetchImpl = sessionFetch(origin, "session-a");
    const options = { baseUrl: origin, projectId, fetchImpl };
    assert.equal((await getProjectAssistance(options)).assistance, null);
    const request: UpdateProjectAssistanceRequest = {
      command_schema: "storyos.command.update-project-assistance.request.v1",
      update_project_assistance_input: {
        availability: "available",
        expected_assistance_revision: "0",
        client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
        security_policy_revision: SECURITY_POLICY_REVISION,
        correlation_id: uuidV7(),
      },
    };
    const idempotencyKey = uuidV7();
    const challenge = await createProjectCommandChallenge({
      ...options,
      request: {
        method: "PUT",
        route_template: "/api/v1/projects/{project_id}/assistance",
        command_schema: request.command_schema,
        canonical_command_digest: await digestUpdateProjectAssistance(request),
        idempotency_key: idempotencyKey,
      },
    });
    const enabled = await updateProjectAssistance({
      ...options, request, idempotencyKey, antiForgery: challenge.nonce,
    });
    assert.equal(enabled.assistance.availability, "available");
    await page.locator('[name="assistant-message"]').waitFor();
    await editor.click();
    await page.keyboard.insertText("The lantern went dark.");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("The second door opened.");
    let chapterReadFailure: { cause: unknown } | undefined;
    await expect.poll(async () => {
      try {
        const chapter = await getChapter({ ...options, chapterId });
        return chapter.chapter.current_revision.blocks.map((block) => block.text).join("\n")
          === "The lantern went dark.\nThe second door opened.";
      } catch (cause: unknown) { chapterReadFailure = { cause }; return true; }
    }, { timeout: 10_000, intervals: [100] }).toBe(true);
    if (chapterReadFailure !== undefined) throw new Error("Chapter read failed", chapterReadFailure);
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    const before = await getChapter({ ...options, chapterId });
    assert.equal(before.project_scope.owner_user_id, USER);
    const [firstBlock, secondBlock] = before.chapter.current_revision.blocks;
    assert.ok(firstBlock && secondBlock);
    let posted = 0;
    let delivery: "lost" | "historical" | "refused" = "lost";
    let admitted: CreateAgentRunResponse | undefined;
    await page.route((url) => url.pathname.endsWith("/agent-runs"), async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      if (delivery === "refused") {
        await route.fulfill({ status: 404, contentType: "application/problem+json",
          body: JSON.stringify({ code: "conversation_not_found" }) });
        return;
      }
      posted += 1;
      const submitted = route.request().postDataJSON() as CreateAgentRunRequest;
      assert.deepEqual(submitted.create_agent_run_input.working_target,
        { kind: "current_chapter", chapter_id: chapterId });
      assert.deepEqual(submitted.create_agent_run_input.author_message,
        { text: posted === 1 ? MESSAGE : CORRECTION });
      const response = await route.fetch();
      assert.equal(response.status(), 202);
      admitted = await response.json() as CreateAgentRunResponse;
      if (delivery === "lost") {
        await route.abort("failed");
      } else {
        await route.fulfill({ status: 409, contentType: "application/problem+json",
          body: JSON.stringify({ code: "historical_acknowledgement_unavailable" }) });
      }
    });
    await page.locator('[name="assistant-message"]').fill(MESSAGE);
    await page.locator(".composer button.send-button").click();
    await page.locator('[data-assistant-dispatch="uncertain"]').waitFor();
    assert.ok(admitted !== undefined && admitted.effect.kind === "admitted");
    const runId = admitted.effect.run_id;
    const correlationId = admitted.correlation_id;
    const pendingRef = await page.evaluate((key) => sessionStorage.getItem(key),
      `prose_request:${USER}:${projectId}`);
    assert.ok(pendingRef);
    assert.equal(JSON.parse(pendingRef).correlationId, correlationId);
    assert.equal(await page.locator(".composer button.send-button").count(), 0);
    await page.reload();
    await page.locator('[data-assistant-run-id]').waitFor();
    await page.locator('[data-assistant-run-id="' + runId + '"]').waitFor();
    assert.equal(posted, 1, "reload must not resubmit the request");
    const queued = await getAgentRun({ ...options, runId });
    assert.equal(queued.run_id, runId);
    assert.equal(queued.conversation_id, admitted.conversation_id);
    assert.deepEqual(queued.project_scope, admitted.project_scope);
    assert.equal(queued.context.selected.find((item) =>
      item.source_class === "author_instruction")?.content, MESSAGE);
    assert.equal(queued.context.selected.find((item) =>
      item.source_class === "working_target")?.content, before.chapter.current_revision.body);
    assert.equal(queued.context.current_availability.working_target.kind, "current");
    const observeAuthorInput = () => {
      const initialize = () => { document.body.dataset.authorInputEvents = "0"; };
      if (document.body) initialize();
      else document.addEventListener("DOMContentLoaded", initialize, { once: true });
      document.addEventListener("beforeinput", (event) => {
        if (!(event.target instanceof HTMLElement)
          || event.target.closest("[data-manuscript-editor]") === null) return;
        document.body.dataset.authorInputEvents = String(
          Number(document.body.dataset.authorInputEvents) + 1);
      }, { capture: true });
    };
    await page.addInitScript(observeAuthorInput);
    await page.evaluate(observeAuthorInput);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const current = await getAgentRun({ ...options, runId });
      if (current.status === "completed") break;
      await runStoryOSWorker({
        repositoryRoot,
        workerBinary: join(repositoryRoot, "target", "release-package", "storyos-worker"),
        args: ["--once"],
      });
    }
    const completed = await getAgentRun({ ...options, runId });
    assert.equal(completed.status, "completed");
    assert.equal(completed.decision.kind, "prose_change");
    if (completed.decision.kind !== "prose_change"
      || completed.decision.opened_proposal.kind !== "present") throw new Error("Proposal not opened");
    const firstProposalId = completed.decision.opened_proposal.proposal_id;
    const firstProposal = (await getProposal({ ...options, proposalId: firstProposalId })).proposal;
    assert.equal(firstProposal.manuscript_block_id, firstBlock.manuscript_block_id);
    await page.reload();
    await page.locator('[data-assistant-dispatch="completed"]').waitFor();
    const firstCandidate = page.locator(`[data-proposal-id="${firstProposalId}"]`);
    await firstCandidate.waitFor();
    assert.equal(await firstCandidate.getAttribute("data-proposal-operation-id"),
      firstProposal.operations.find((operation) =>
        operation.manuscript_block_id === firstBlock.manuscript_block_id)?.operation_id);
    assert.equal(await firstCandidate.getAttribute("data-proposal-revision-id"), firstProposal.revision_id);
    assert.equal(await firstCandidate.getAttribute("data-proposal-source-run-id"), runId);
    assert.equal(await firstCandidate.getAttribute("data-proposal-source-decision-id"),
      completed.decision.decision_id);
    assert.equal(await firstCandidate.locator(".block-proposal-text").textContent(),
      firstProposal.candidate_text);
    await page.waitForFunction(({ proposalId, expected }) => {
      const candidate = document.querySelector(`[data-proposal-id="${proposalId}"]`);
      return candidate?.parentElement?.matches(".tiptap") === true
        && candidate.previousElementSibling?.textContent === expected;
    },
    { proposalId: firstProposalId, expected: firstBlock.text }, { polling: 100 });
    assert.equal(await page.locator("body").getAttribute("data-author-input-events"), "0");
    assert.equal(await page.locator("[data-assistant-run-id]").getAttribute("data-assistant-run-id"), runId);
    await page.reload();
    await page.locator('[data-assistant-dispatch="completed"]').waitFor();
    await page.locator(`[data-proposal-id="${firstProposalId}"]`).waitFor();
    assert.equal(posted, 1);
    const after = await getChapter({ ...options, chapterId });
    assert.deepEqual(after.chapter, before.chapter);
    assert.deepEqual(await page.locator("[data-manuscript-editor] > p").allTextContents(),
      ["The lantern went dark.", "The second door opened."]);
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    if (scenario === "conflicted_proposal") {
      await verifyConflictedProposalRecovery({ page, context, origin, projectId, chapterId,
        proposalId: firstProposalId, proposal: firstProposal, chapterRevisionId:
          before.chapter.current_revision.revision_id });
      await assertProjectReceipts([projectId], { projects: 1, receipts: { createProject: 1, createVolume: 1,
        createChapter: 1, applyAuthorEdit: 4, updateProjectAssistance: 1, createAgentRun: 1,
        acceptProposal: 1 }, authorActions: 7 });
      assert.deepEqual(errors, []);
      return;
    }
    if (scenario === "first_owner_edit") {
      await verifyProductionFirstOwnerEdit({ page, projectId, chapter: before, proposal: firstProposal,
        restart: async () => { await stopStoryOSServer(owned!.server);
          owned = await startStoryOSServer({ repositoryRoot, bind: new URL(origin).host,
            serverBinary: join(repositoryRoot, "target", "release-package", "storyos-server"), sessions: { "session-a": USER } }); } });
      assert.deepEqual(errors, []);
      return;
    }
    await queryStoryOSPostgres(`
      UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0
      WHERE owner_user_id = '${USER}'::uuid AND project_id = '${projectId}'::uuid
    `);
    delivery = "refused";
    await page.locator('[name="assistant-message"]').fill(CORRECTION);
    await page.locator(".composer button.send-button").click();
    await page.getByText("本次请求未被接收。请检查当前章节和写作助手状态。").waitFor();
    assert.equal(await page.locator("[data-assistant-run-id]").getAttribute("data-assistant-run-id"), runId);
    assert.equal(posted, 1, "safe refusal must not admit duplicate work");
    delivery = "historical";
    await page.locator('[name="assistant-message"]').fill(CORRECTION);
    await page.locator(".composer button.send-button").click();
    await page.getByText("原始回复无法恢复。请刷新后查看当前结果。").waitFor();
    assert.ok(admitted !== undefined && admitted.effect.kind === "admitted");
    const secondRunId = admitted.effect.run_id;
    assert.notEqual(secondRunId, runId);
    await page.reload();
    await page.locator('[data-assistant-run-id="' + secondRunId + '"]').waitFor();
    assert.equal(posted, 2, "historical acknowledgement recovery must not resubmit");
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const current = await getAgentRun({ ...options, runId: secondRunId });
      if (current.status === "completed") break;
      await runStoryOSWorker({
        repositoryRoot,
        workerBinary: join(repositoryRoot, "target", "release-package", "storyos-worker"),
        args: ["--once"],
      });
    }
    const second = await getAgentRun({ ...options, runId: secondRunId });
    assert.equal(second.conversation_id, completed.conversation_id,
      "ordinary follow-up must retain the Conversation after reload and lost acknowledgements");
    assert.equal(second.memory_settings_revision, completed.memory_settings_revision);
    assert.equal(second.context.selected.find((item) =>
      item.source_class === "author_instruction")?.content, CORRECTION);
    assert.equal(second.context.selected.find((item) =>
      item.source_class === "working_target")?.content, before.chapter.current_revision.body);
    assert.ok(completed.decision.kind === "prose_change" && completed.decision.continuation.kind === "present");
    // The first RunStep continues from the decision of the prior Run. The default read shows the closing RunStep
    // (ADR 0091).
    const secondStep = await firstRunStep(options, secondRunId);
    assert.ok(secondStep.model_attempt.kind === "present");
    assert.equal(secondStep.model_attempt.input_mapping, "incremental");
    assert.deepEqual(secondStep.model_attempt.prior_continuation, completed.decision.continuation);
    assert.deepEqual(await page.locator(".assistant-author-message").allTextContents(), [MESSAGE, CORRECTION]);
    if (second.decision.kind !== "prose_change"
      || second.decision.opened_proposal.kind !== "present") throw new Error("Second Proposal not opened");
    const secondProposalId = second.decision.opened_proposal.proposal_id;
    const secondProposal = (await getProposal({ ...options, proposalId: secondProposalId })).proposal;
    assert.notEqual(secondProposalId, firstProposalId);
    assert.equal(secondProposal.manuscript_block_id, secondBlock.manuscript_block_id);
    await page.reload();
    await page.locator(`[data-proposal-id="${secondProposalId}"]`).waitFor();
    assert.equal(await page.locator("[data-proposal-id]").count(), 2);
    // A later projection can replace the card element in the same place, so a read of an element that a locator
    // found before gives a detached element. Each poll finds the current card.
    await page.waitForFunction(({ proposalId, expected }) => {
      const candidate = document.querySelector(`[data-proposal-id="${proposalId}"]`);
      return candidate?.parentElement?.matches(".tiptap") === true
        && candidate.previousElementSibling?.textContent === expected;
    },
    { proposalId: secondProposalId, expected: secondBlock.text }, { polling: 100 });
    const heldReloadRun = new Promise<void>((resolve) => { releaseReloadRun = resolve; });
    const heldReloadProposals = new Promise<void>((resolve) => { releaseReloadProposals = resolve; });
    let reloadProposalReads = 0;
    const reloadRunQuery = (url: URL) => url.pathname.endsWith(`/agent-runs/${secondRunId}`);
    const reloadProposalQueries = (url: URL) => url.pathname.endsWith(`/proposals/${firstProposalId}`)
      || url.pathname.endsWith(`/proposals/${secondProposalId}`);
    await page.route(reloadRunQuery, async (route) => {
      const response = await route.fetch();
      await heldReloadRun;
      await route.fulfill({ response });
    });
    await page.route(reloadProposalQueries, async (route) => {
      reloadProposalReads += 1;
      if (reloadProposalReads > 2) {
        await heldReloadProposals;
      }
      await route.continue();
    });
    await page.reload();
    await page.locator("[data-proposal-id]").first().waitFor();
    const reloadRefresh = page.waitForRequest((request) => reloadProposalQueries(new URL(request.url())));
    releaseReloadRun();
    await reloadRefresh;
    releaseReloadProposals();
    await expect.poll(async () => (await page.locator("[data-proposal-id]").evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-proposal-id")))).sort())
      .toEqual([firstProposalId, secondProposalId].sort());
    await page.unroute(reloadRunQuery);
    await page.unroute(reloadProposalQueries);
    assert.equal(await page.locator(`[data-proposal-id="${secondProposalId}"]`)
      .getAttribute("data-proposal-revision-id"), secondProposal.revision_id);
    assert.equal(await page.locator(`[data-proposal-id="${secondProposalId}"]`)
      .getAttribute("data-proposal-source-run-id"), secondRunId);
    let candidatePosts = 0;
    let candidateRequest: ApplyAuthorEditRequest | undefined;
    let noteCandidatePosted = (): void => {};
    const candidatePosted = new Promise<void>((resolve) => { noteCandidatePosted = resolve; });
    let releaseCandidateResponse = (): void => {};
    const heldCandidateResponse = new Promise<void>((resolve) => {
      releaseCandidateResponse = resolve;
    });
    let noteCandidateResponseDone = (): void => {};
    const candidateResponseDone = new Promise<void>((resolve) => {
      noteCandidateResponseDone = resolve;
    });
    await page.route((url) => url.pathname.endsWith("/manuscript/author-edits"), async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      candidatePosts += 1;
      candidateRequest ??= route.request().postDataJSON() as ApplyAuthorEditRequest;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      noteCandidatePosted();
      await heldCandidateResponse;
      await route.abort("failed");
      noteCandidateResponseDone();
    });
    // Before the reload, the outcome stays unknown. The input during the request follows the group in the Journal,
    // so the reload keeps it and sends it after the group settles.
    const outcomeRoute = (url: URL) => url.pathname.includes("/manuscript/author-edit-outcomes/");
    await page.route(outcomeRoute, () => new Promise<void>(() => {}));
    const revisedText = `${firstProposal.candidate_text} Keep this line.`;
    const candidateText = page.locator(`[data-proposal-id="${firstProposalId}"] .block-proposal-text`);
    // The candidate takes input only after it gets its controls, and that render draws its text in a new node
    // (issue 2534).
    await expect(page.locator(`[data-proposal-id="${firstProposalId}"]`))
      .toHaveAttribute("data-proposal-eligibility", "eligible");
    await candidateText.click();
    await candidateText.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await page.keyboard.insertText(" Keep this line.");
    await page.locator('[data-save-state="saving"]').waitFor();
    await candidatePosted;
    try {
      await candidateText.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        range.collapse(false);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      });
      // The author types in the same candidate while its edit is in progress.
      await page.keyboard.insertText(" This must wait.");
      assert.equal(await candidateText.textContent(), `${revisedText} This must wait.`);
    } finally {
      releaseCandidateResponse();
    }
    await candidateResponseDone;
    await page.unroute(outcomeRoute);
    await page.reload();
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    assert.equal(candidatePosts, 2, "candidate recovery must reuse the frozen command and send the follower once");
    assert.deepEqual(candidateRequest?.proposal_target, {
      proposal_id: firstProposalId,
      operation_id: firstProposal.operations.find((operation) =>
        operation.manuscript_block_id === firstBlock.manuscript_block_id)?.operation_id,
      revision_id: firstProposal.revision_id,
      manuscript_block_id: firstBlock.manuscript_block_id,
    });
    assert.deepEqual(candidateRequest?.expected_proposal_head_revision_ids,
      [firstProposal.revision_id, secondProposal.revision_id].sort());
    assert.equal(candidateRequest?.observed_ownership_partition, "mixed");
    assert.equal(candidateRequest?.author_edit_units[0]?.normalized_primitives[0]?.kind,
      "replace_selection");
    const revised = (await getProposal({ ...options, proposalId: firstProposalId })).proposal;
    assert.equal(revised.candidate_text, `${revisedText} This must wait.`);
    assert.notEqual(revised.revision_id, firstProposal.revision_id);
    await page.locator(`[data-proposal-id="${firstProposalId}"]`)
      .getAttribute("data-proposal-revision-id").then((revisionId) =>
        assert.equal(revisionId, revised.revision_id));
    assert.equal((await getProposal({ ...options, proposalId: secondProposalId })).proposal
      .revision_id, secondProposal.revision_id);
    assert.deepEqual((await getChapter({ ...options, chapterId })).chapter, before.chapter);
    // Earlier commands consume the fixture challenge budget before Undo.
    await queryStoryOSPostgres(`
      UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0
      WHERE owner_user_id = '${USER}'::uuid AND project_id = '${projectId}'::uuid
    `);
    await candidateText.click();
    assert.equal(await editor.evaluate((element) => document.activeElement === element), true);
    // The input during the request is its own undo group, so the first Undo removes only that input.
    const followerUndo = page.waitForResponse((response) =>
      response.url().endsWith("/author-actions/undo")
        && response.request().method() === "POST");
    await page.keyboard.press("ControlOrMeta+Z");
    assert.equal((await followerUndo).status(), 200);
    const unfollowed = (await getProposal({ ...options, proposalId: firstProposalId })).proposal;
    assert.equal(unfollowed.candidate_text, revisedText);
    await page.waitForFunction(({ proposalId, revisionId }) =>
      document.querySelector(`[data-proposal-id="${proposalId}"]`)
        ?.getAttribute("data-proposal-revision-id") === revisionId,
    { proposalId: firstProposalId, revisionId: unfollowed.revision_id });
    const undoResponse = page.waitForResponse((response) =>
      response.url().endsWith("/author-actions/undo")
        && response.request().method() === "POST");
    await page.keyboard.press("ControlOrMeta+Z");
    assert.equal((await undoResponse).status(), 200);
    const restored = (await getProposal({ ...options, proposalId: firstProposalId })).proposal;
    assert.equal(restored.candidate_text, firstProposal.candidate_text);
    assert.notEqual(restored.revision_id, revised.revision_id);
    assert.notEqual(restored.revision_id, firstProposal.revision_id);
    assert.equal(restored.validation, "valid");
    assert.equal(restored.validation_receipt.kind, "present");
    assert.equal(revised.validation_receipt.kind, "present");
    if (restored.validation_receipt.kind !== "present"
      || revised.validation_receipt.kind !== "present") {
      throw new Error("Candidate Undo requires fresh validation");
    }
    assert.notEqual(restored.validation_receipt.validation_receipt_id,
      revised.validation_receipt.validation_receipt_id);
    await page.waitForFunction(({ proposalId, revisionId }) =>
      document.querySelector(`[data-proposal-id="${proposalId}"]`)
        ?.getAttribute("data-proposal-revision-id") === revisionId,
    { proposalId: firstProposalId, revisionId: restored.revision_id });
    assert.equal((await getProposal({ ...options, proposalId: secondProposalId })).proposal
      .revision_id, secondProposal.revision_id);
    assert.deepEqual((await getChapter({ ...options, chapterId })).chapter, before.chapter);
    await page.screenshot({ path: join(repositoryRoot, "target", "issue-787-block-proposals.png"),
      fullPage: true });
    const missingBlockId = uuidV7();
    let readMode: "invalid" | "missing" = "invalid";
    await page.route((url) => url.pathname.endsWith(`/proposals/${firstProposalId}`),
      async (route) => {
        const response = await route.fetch();
        const body = await response.json() as Awaited<ReturnType<typeof getProposal>>;
        if (readMode === "invalid") {
          body.proposal.validation = "invalid";
        } else {
          body.proposal.manuscript_block_id = missingBlockId;
          body.proposal.operations = body.proposal.operations.map((operation) => ({
            ...operation, manuscript_block_id: missingBlockId,
          }));
        }
        await route.fulfill({ response, body: JSON.stringify(body) });
      });
    await page.reload();
    const ineligible = page.locator(`[data-proposal-id="${firstProposalId}"]`);
    await page.locator(`[data-proposal-id="${firstProposalId}"][data-proposal-eligibility="ineligible"]`)
      .waitFor();
    assert.ok((await ineligible.textContent())?.includes(firstProposal.candidate_text));
    assert.equal(await ineligible.getAttribute("data-proposal-revision-id"), restored.revision_id);
    readMode = "missing";
    await page.reload();
    await page.locator(`[data-proposal-unavailable="${firstProposalId}"]`).waitFor();
    assert.equal(await page.locator(`[data-proposal-id="${firstProposalId}"]`).count(), 0);
    assert.equal(await page.locator(`[data-proposal-id="${secondProposalId}"]`).count(), 1);
    assert.deepEqual((await getChapter({ ...options, chapterId })).chapter, before.chapter);
    await page.unrouteAll({ behavior: "wait" });
    await page.reload();
    const ready = page.locator(`[data-proposal-id="${firstProposalId}"][data-proposal-eligibility="eligible"]`);
    await ready.waitFor();
    const secondReady = page.locator(`[data-proposal-id="${secondProposalId}"][data-proposal-eligibility="eligible"]`);
    await secondReady.waitFor();
    await page.route((url) => url.pathname.endsWith(`/proposals/${secondProposalId}/acceptances`),
      async (route) => {
        await route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({
          schema_id: "storyos.problem.v1", code: "challenge_invalid",
          message: "The Acceptance challenge is invalid.",
        }) });
      });
    await secondReady.locator("button[data-proposal-accept]").click();
    await page.locator(`[data-proposal-decision="${secondProposalId}"]`).getByText(
      "上次接受请求已被拒绝，候选文字仍保留。",
    ).waitFor();
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    await page.unrouteAll({ behavior: "wait" });
    let rejectionPosts = 0;
    let rejectionRequest: string | undefined;
    let rejectionKey: string | undefined;
    let rejectionNonce: string | undefined;
    let rejectionResult: RejectProposalOperationsResponse | undefined;
    await page.route((url) => url.pathname.endsWith(`/proposals/${secondProposalId}/rejections`),
      async (route) => {
        rejectionPosts += 1;
        const request = route.request();
        const headers = await request.allHeaders();
        if (rejectionPosts === 1) {
          rejectionRequest = request.postData() ?? undefined;
          rejectionKey = headers["idempotency-key"];
          rejectionNonce = headers["x-storyos-anti-forgery"];
        } else {
          assert.equal(request.postData(), rejectionRequest);
          assert.equal(headers["idempotency-key"], rejectionKey);
          assert.equal(headers["x-storyos-anti-forgery"], rejectionNonce);
        }
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        const result = await response.json() as RejectProposalOperationsResponse;
        if (rejectionResult === undefined) rejectionResult = result;
        else assert.deepEqual(result, rejectionResult);
        if (rejectionPosts <= 2) await route.abort("failed");
        else await route.fulfill({ response });
      });
    await page.locator(`[data-proposal-id="${secondProposalId}"] button[data-proposal-reject]`)
      .click();
    await page.locator(`[data-proposal-decision="${secondProposalId}"]`)
      .getByText("拒绝结果尚未确认。请重试同一操作。").waitFor();
    assert.equal(rejectionPosts, 2);
    assert.ok(rejectionResult !== undefined);
    assert.equal(rejectionResult.effect.kind, "resolved");
    if (rejectionResult.effect.kind !== "resolved") throw new Error("Rejection did not resolve");
    assert.deepEqual(rejectionResult.receipt.selected_pending_operation_ids,
      [secondProposal.operation_id]);
    assert.deepEqual(rejectionResult.receipt.prior_authoritative_revision_ids,
      [before.chapter.current_revision.revision_id]);
    assert.deepEqual(rejectionResult.receipt.resulting_authoritative_revision_ids,
      [before.chapter.current_revision.revision_id]);
    assert.deepEqual(rejectionResult.receipt.authoritative_commit_ids, []);
    assert.equal(rejectionResult.effect.resulting_resolution, "rejected");
    assert.ok(rejectionResult.effect.author_action_sequence);
    assert.equal(rejectionResult.effect.resolution_event_refs.length, 1);
    const rejected = (await getProposal({ ...options, proposalId: secondProposalId })).proposal;
    assert.equal(rejected.operation_resolution, "rejected");
    assert.equal(rejected.revision_id, secondProposal.revision_id);
    assert.equal(rejected.candidate_text, secondProposal.candidate_text);
    assert.equal((await getProposal({ ...options, proposalId: firstProposalId })).proposal
      .operation_resolution, "pending");
    assert.deepEqual((await getChapter({ ...options, chapterId })).chapter, before.chapter);
    await page.reload();
    await page.locator(`[data-proposal-decision="${secondProposalId}"] button`)
      .getByText("重试拒绝").click();
    await page.getByRole('button', { name: '重试拒绝', exact: true }).waitFor({ state: 'hidden' });
    assert.equal((await getProposal({ ...options, proposalId: secondProposalId })).proposal.operation_resolution, 'rejected');
    assert.equal(rejectionPosts, 3);
    await page.reload();
    await page.getByRole('button', { name: '重试拒绝', exact: true }).waitFor({ state: 'hidden' });
    assert.equal((await getProposal({ ...options, proposalId: secondProposalId })).proposal.operation_resolution, 'rejected');
    assert.equal(await page.locator(`[data-proposal-id="${secondProposalId}"] button[data-proposal-reject]`)
      .count(), 0);
    assert.equal(rejectionPosts, 3);
    assert.deepEqual((await getChapter({ ...options, chapterId })).chapter, before.chapter);
    await page.unrouteAll({ behavior: "wait" });
    let acceptancePosts = 0;
    let firstAcceptanceRequest: string | undefined;
    let firstAcceptanceKey: string | undefined;
    let firstAcceptanceNonce: string | undefined;
    let appliedAcknowledgement: Record<string, unknown> | undefined;
    await page.route((url) => url.pathname.endsWith(`/proposals/${firstProposalId}/acceptances`),
      async (route) => {
        acceptancePosts += 1;
        const request = route.request();
        const headers = await request.allHeaders();
        if (acceptancePosts === 1) {
          firstAcceptanceRequest = request.postData() ?? undefined;
          firstAcceptanceKey = headers["idempotency-key"];
          firstAcceptanceNonce = headers["x-storyos-anti-forgery"];
        } else {
          assert.equal(request.postData(), firstAcceptanceRequest);
          assert.equal(headers["idempotency-key"], firstAcceptanceKey);
          assert.equal(headers["x-storyos-anti-forgery"], firstAcceptanceNonce);
        }
        if (acceptancePosts <= 2) {
          await route.abort("failed");
          return;
        }
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        const body = await response.json() as Record<string, unknown>;
        const acknowledgement = { ...body };
        delete acknowledgement.editor_session_state;
        if (acceptancePosts === 3) {
          appliedAcknowledgement = acknowledgement;
          await route.abort("failed");
          return;
        }
        // ADR 0106: an exact retry gives the acknowledgement of the first run with no Editor Session state.
        assert.equal(Object.hasOwn(body, "editor_session_state"), false);
        assert.deepEqual(acknowledgement, appliedAcknowledgement);
        if (acceptancePosts === 4) await route.abort("failed");
        else await route.fulfill({ response });
      });
    await ready.locator("button[data-proposal-accept]").click();
    await page.locator(`[data-proposal-decision="${firstProposalId}"]`).getByText(
      "接受结果暂不可确认。请刷新检查，或重试同一操作。",
    ).waitFor();
    assert.equal(acceptancePosts, 2);
    assert.equal((await getProposal({ ...options, proposalId: firstProposalId })).proposal
      .operation_resolution, "pending");
    await page.locator(`[data-proposal-id="${firstProposalId}"][data-proposal-eligibility="ineligible"]`)
      .getByText("重试接受").waitFor();
    assert.equal(await page.locator(".tiptap").getAttribute("contenteditable"), "false");
    await page.route((url) => url.pathname.endsWith(`/proposals/${firstProposalId}`),
      async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.proposal.base_authoritative_revision_id = uuidV7();
        await route.fulfill({ response, body: JSON.stringify(body) });
      });
    await page.reload();
    await page.locator('[data-unsettled-intent-count="1"]').waitFor();
    const retry = page.locator(`[data-proposal-decision="${firstProposalId}"]`).getByRole("button", { name: "重试接受", exact: true });
    await retry.waitFor();
    assert.equal(await page.locator(".tiptap").getAttribute("contenteditable"), "false");
    await page.locator(`[data-proposal-decision="${firstProposalId}"] button`).click();
    await page.locator(`[data-proposal-decision="${firstProposalId}"]`).getByText(
      "正文已变化；此次接受结果尚未确认。请重试同一操作。",
    ).waitFor();
    assert.equal(acceptancePosts, 4);
    await page.waitForFunction((expected) =>
      document.querySelector(".tiptap > p")?.textContent === expected,
    restored.candidate_text, { polling: 100 });
    assert.equal(await page.locator(".tiptap > p").first().textContent(), restored.candidate_text);
    await page.reload();
    await page.locator(`[data-proposal-decision="${firstProposalId}"] button`).getByText("重试接受")
      .waitFor();
    await page.locator(`[data-proposal-decision="${firstProposalId}"] button`).click();
    await page.getByRole('button', { name: '重试接受', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(acceptancePosts, 5);
    const applied = (await getProposal({ ...options, proposalId: firstProposalId })).proposal;
    assert.equal(applied.operation_resolution, "applied");
    const acceptedChapter = await getChapter({ ...options, chapterId });
    assert.equal(acceptedChapter.chapter.current_revision.blocks[0]?.text, restored.candidate_text);
    assert.equal(acceptedChapter.chapter.current_revision.blocks[1]?.text, secondBlock.text);
    await page.waitForFunction((expected) =>
      document.querySelector(".tiptap > p")?.textContent === expected,
    restored.candidate_text, { polling: 100 });
    assert.equal(await page.locator(".tiptap > p").first().textContent(), restored.candidate_text);
    assert.equal((await getProposal({ ...options, proposalId: secondProposalId })).proposal
      .operation_resolution, "rejected");
    await page.reload();
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    assert.equal((await getProposal({ ...options, proposalId: firstProposalId })).proposal.operation_resolution, 'applied');
    assert.equal(acceptancePosts, 5);
    assert.deepEqual((await getChapter({ ...options, chapterId })).chapter, acceptedChapter.chapter);
    await page.screenshot({ path: join(repositoryRoot, "target", "issue-851-follow-up.png"), fullPage: true });
    await page.locator("[data-assistant-new-conversation]").click();
    await page.reload();
    // The new Conversation is empty until the next send.
    await page.locator('[data-assistant-availability="available"]').waitFor();
    await expect(page.locator("[data-assistant-current-run]")).toHaveCount(0);
    const newResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/agent-runs") && response.request().method() === "POST");
    await page.locator('[name="assistant-message"]').fill("Help with this passage.");
    await page.locator(".composer button.send-button").click();
    const newAcknowledgement = await (await newResponse).json() as CreateAgentRunResponse;
    assert.notEqual(newAcknowledgement.conversation_id, completed.conversation_id);
    assert.equal(newAcknowledgement.project_agent_id, completed.project_agent_id);
    const newRunId = newAcknowledgement.effect.run_id;
    await page.locator(`[data-assistant-run-id="${newRunId}"]`).waitFor();
    assert.equal(await page.locator("[data-assistant-new-conversation]").isDisabled(), true);
    await page.reload();
    await page.locator(`[data-assistant-run-id="${newRunId}"]`).waitFor();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if ((await getAgentRun({ ...options, runId: newRunId })).status === "completed") break;
      await runStoryOSWorker({ repositoryRoot,
        workerBinary: join(repositoryRoot, "target", "release-package", "storyos-worker"), args: ["--once"] });
    }
    const separate = await getAgentRun({ ...options, runId: newRunId });
    assert.equal(separate.conversation_id, newAcknowledgement.conversation_id);
    await assert.rejects(() => getAgentRun({ ...options, projectId: uuidV7(), runId: newRunId }),
      (error) => error instanceof StoryOSProtocolError && error.status === 404);
    // The first RunStep of a new Conversation has no prior response (ADR 0091).
    const separateStep = await firstRunStep(options, newRunId);
    assert.ok(separateStep.model_attempt.kind === "present");
    assert.equal(separateStep.model_attempt.input_mapping, "none");
    assert.deepEqual(separateStep.model_attempt.prior_continuation, { kind: "absent" });
    assert.equal(separate.context.selected.find((item) =>
      item.source_class === "working_target")?.content, acceptedChapter.chapter.current_revision.body);
    await page.reload();
    await page.reload();
    await page.locator('[data-assistant-dispatch="completed"]').waitFor();
    assert.deepEqual(await page.locator(".assistant-author-message").allTextContents(),
      ["Help with this passage."]);
    assert.deepEqual((await getChapter({ ...options, chapterId })).chapter, acceptedChapter.chapter);
    await page.screenshot({ path: join(repositoryRoot, "target", "issue-851-new-conversation.png"), fullPage: true });
    const freshChapter = acceptedChapter;
    const followUpResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/agent-runs") && response.request().method() === "POST");
    const followUp = "Keep the voice in this current passage.";
    await page.locator('[name="assistant-message"]').fill(followUp);
    await page.locator(".composer button.send-button").click();
    const followUpAcknowledgement = await (await followUpResponse).json() as CreateAgentRunResponse;
    assert.equal(followUpAcknowledgement.conversation_id, separate.conversation_id);
    const followUpRunId = followUpAcknowledgement.effect.run_id;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if ((await getAgentRun({ ...options, runId: followUpRunId })).status === "completed") break;
      await runStoryOSWorker({ repositoryRoot,
        workerBinary: join(repositoryRoot, "target", "release-package", "storyos-worker"), args: ["--once"] });
    }
    const plainFollowUp = await getAgentRun({ ...options, runId: followUpRunId });
    assert.ok(separate.decision.kind === "advisory" && separate.decision.continuation.kind === "present");
    const followUpStep = await firstRunStep(options, followUpRunId);
    assert.ok(followUpStep.model_attempt.kind === "present");
    assert.deepEqual(followUpStep.model_attempt.prior_continuation, separate.decision.continuation);
    assert.equal(plainFollowUp.context.selected.find((item) =>
      item.source_class === "author_instruction")?.content, followUp);
    assert.equal(plainFollowUp.context.selected.find((item) =>
      item.source_class === "working_target")?.content, freshChapter.chapter.current_revision.body);
    await page.reload();
    await page.locator('[data-assistant-dispatch="completed"]').waitFor();
    assert.deepEqual(await page.locator(".assistant-author-message").allTextContents(),
      ["Help with this passage.", followUp]);
    assert.deepEqual((await getChapter({ ...options, chapterId })).chapter, freshChapter.chapter);
    await page.screenshot({ path: join(repositoryRoot, "target", "issue-851-plain-follow-up.png"), fullPage: true });
    await assertProjectReceipts([projectId], { projects: 1, receipts: { createProject: 1, createVolume: 1,
      createChapter: 1, applyAuthorEdit: 5, undoLatestAuthorAction: 2, updateProjectAssistance: 1,
      createAgentRun: 4, acceptProposal: 1, rejectProposalOperations: 1 }, authorActions: 11 });
    assert.deepEqual(errors, []);
  } finally {
    releaseReloadRun();
    releaseReloadProposals();
    if (owned !== undefined) await stopStoryOSServer(owned.server);
    await page.close();
    await context.clearCookies({ name: "storyos_session" });
  }
}

/** Reads the AgentRun at the Model Attempt of its first RunStep. */
async function firstRunStep(options: Omit<Parameters<typeof getAgentRun>[0], "runId">, runId: string) {
  return getAgentRun({ ...options, runId, modelAttemptId: await queryStoryOSPostgres(`
    SELECT model_attempt_id::text FROM storyos.model_attempts WHERE run_id = '${runId}'::uuid
       AND attempt_role = 'decision' ORDER BY decision_position LIMIT 1;`) });
}

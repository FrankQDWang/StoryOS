import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "playwright/test";
import type { BrowserContext } from "playwright";
import { acceptProposal, digestAcceptProposal, createProjectCommandChallenge, digestUpdateProjectAssistance, getAgentRun,
  getChapter, getProposal, updateProjectAssistance } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateAgentRunRequest, CreateAgentRunResponse, AcceptProposalRequest, UpdateProjectAssistanceRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { queryStoryOSPostgres, runStoryOSWorker, sessionFetch } from "./node-integration.ts";
import { assertProjectReceipts } from "./project-receipts.ts";
import { SECURITY_POLICY_REVISION, uuidV7 as id } from "../../src/client-identity.ts";
import { openEmptyProjectPage } from "./empty-project.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));

export async function verifyProductionMultiProposal(context: BrowserContext, origin: string) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1487, height: 1058 });
  page.setDefaultTimeout(10_000);
  let phase = "setup";
  try {
    await page.goto(origin);
    await openEmptyProjectPage(page, origin, `Multi-location ${id()}`);
    const projectId = await page.locator('.project-heading[data-project-id]').getAttribute('data-project-id');
    assert.ok(projectId);
    const options = { baseUrl: origin, projectId, fetchImpl: sessionFetch(origin, "session-a") };
    let editorSessionId = "";
    page.on("request", request => {
      if (request.method() === "POST" && request.url().endsWith("/author-edits"))
        editorSessionId = request.postDataJSON().editor_session_id;
    });
    const request: UpdateProjectAssistanceRequest = { command_schema: "storyos.command.update-project-assistance.request.v1",
      update_project_assistance_input: { availability: "available", expected_assistance_revision: "0",
        client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
        security_policy_revision: SECURITY_POLICY_REVISION, correlation_id: id() } };
    const key = id();
    const challenge = await createProjectCommandChallenge({ ...options, request: { method: "PUT",
      route_template: "/api/v1/projects/{project_id}/assistance", command_schema: request.command_schema,
      canonical_command_digest: await digestUpdateProjectAssistance(request), idempotency_key: key } });
    await updateProjectAssistance({ ...options, request, idempotencyKey: key, antiForgery: challenge.nonce });
    await page.locator('[data-add-chapter]').click();
    await page.locator('[data-create-volume-action]').click();
    await page.locator('input[name="volume-title"]').fill("Volume");
    await page.locator('input[name="volume-title"]').press('Enter');
    const chapters: string[] = [];
    for (const [title, lines] of [
      ["Chapter A", ["Keep the narrator voice in this passage.", "Keep the second block voice in this passage."]],
      ["Chapter B", ["A different boat reached the shore."]],
    ] as const) {
      await page.locator('[data-add-chapter]').click();
      await page.locator('[data-chapter-placement="append"]').click();
      await page.locator('input[name="chapter-title"]').fill(title);
      await page.locator('input[name="chapter-title"]').press('Enter');
      const row = page.locator('li[data-chapter-id]').filter({hasText:title});
      await row.waitFor();
      const chapterId = await row.getAttribute('data-chapter-id');
      assert.ok(chapterId); chapters.push(chapterId);
      await row.locator('button[data-chapter-id]').click();
      const editor = page.locator('[data-manuscript-editor][contenteditable="true"]');
      await editor.waitFor();
      await expect(page.locator('.editor-panel h2')).toHaveText(title);
      await editor.click();
      for (const [index, text] of lines.entries()) {
        if (index) await page.keyboard.press('Enter');
        await page.keyboard.insertText(text);
      }
      await expect.poll(async () => (await getChapter({...options,chapterId})).chapter.current_revision.blocks.map(b=>b.text)).toEqual([...lines]);
      await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    }
    await page.goto(`${origin}/projects/${projectId}`);
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    let admitted: CreateAgentRunResponse | undefined;
    let requestTarget: CreateAgentRunRequest["create_agent_run_input"]["working_target"] | undefined;
    await page.route(url=>url.pathname.endsWith('/agent-runs'),async route=>{
      if(route.request().method()!=="POST")return route.continue();
      requestTarget = (route.request().postDataJSON() as CreateAgentRunRequest).create_agent_run_input.working_target;
      const response=await route.fetch(); admitted=await response.json() as CreateAgentRunResponse;
      await route.fulfill({response});
    });
    const completeRun = async (message: string) => {
      admitted = undefined;
      await queryStoryOSPostgres(`UPDATE storyos.project_command_challenge_rate_windows SET issued_count=0 WHERE project_id='${projectId}'::uuid`);
      await page.locator('[data-assistant-availability="available"]').waitFor();
      await page.locator('[name="assistant-message"]').fill(message);
      await page.locator('.composer button.send-button').click();
      await expect.poll(() => admitted?.effect.kind).toBe('admitted');
      const result = admitted as CreateAgentRunResponse | undefined;
      assert.ok(result?.effect.kind === 'admitted');
      const runId = result.effect.run_id;
      for (let attempt = 0; attempt < 8; attempt++) {
        if ((await getAgentRun({ ...options, runId })).status === 'completed') break;
        await runStoryOSWorker({ repositoryRoot, workerBinary: join(repositoryRoot, 'target/release-package/storyos-worker'), args: ['--once'] });
      }
      const completed = await getAgentRun({ ...options, runId });
      assert.equal(completed.status, 'completed');
      assert.ok(completed.decision.kind === 'prose_change', JSON.stringify(completed.decision));
      await expect(page.locator('[data-assistant-run-status]')).toHaveCount(0);
      return completed;
    };
    const requestMessage = 'Rewrite the first 2 paragraphs of chapter 1 and the first paragraph of chapter 2';
    const run = await completeRun(requestMessage);
    assert.ok(run.decision.kind === 'prose_change');
    assert.equal(run.decision.locations?.length,3);
    await expect(page.locator('[data-proposal-location]')).toHaveCount(3);
    for(const location of run.decision.locations ?? []) {
      assert.ok(location.outcome.kind!=='refused');
      const link=page.locator(`[data-proposal-location="${location.outcome.operation_id}"]`);
      await expect(link).toContainText(location.explanation);
      await link.click();
      await expect(page.locator('[data-manuscript-editor]')).toHaveAttribute('contenteditable','true');
      const candidate=page.locator(`[data-proposal-id="${location.outcome.proposal_id}"][data-proposal-operation-id="${location.outcome.operation_id}"]`);
      await expect(candidate).toHaveAttribute('data-proposal-focused','true');
      await expect(candidate.locator('.block-proposal-text')).toHaveText(location.candidate_text);
      if (location === run.decision.locations?.[0]) await page.screenshot({
        path: join(repositoryRoot, 'target/382-approved-pending.png') });
    }
    // The request rule fixes the set of locations, not their order (ADR 0117), so the journey finds each location by
    // its Chapter and Block: the first two Blocks of Chapter A, then the first Block of Chapter B.
    const blocksOf = async (chapterId: string) => (await getChapter({ ...options, chapterId })).chapter.current_revision
      .blocks.map((block) => block.manuscript_block_id);
    const runLocations = run.decision.kind === 'prose_change' ? run.decision.locations ?? [] : [];
    const at = (chapterId: string, blockId: string | undefined, all = runLocations) => {
      const found = all.find((location) => location.chapter_id === chapterId
        && location.manuscript_block_id === blockId);
      assert.ok(found, `no location for ${chapterId} ${blockId}`);
      return found;
    };
    const [aBlocks, bBlocks] = [await blocksOf(chapters[0]!), await blocksOf(chapters[1]!)];
    const locations = [at(chapters[0]!, aBlocks[0]), at(chapters[0]!, aBlocks[1]), at(chapters[1]!, bBlocks[0])];
    const first = locations[0]!;
    const secondary = locations[1]!;
    assert.ok(first.outcome.kind !== 'refused' && secondary.outcome.kind !== 'refused');
    const firstOutcome = first.outcome;
    const secondaryOutcome = secondary.outcome;
    const proposalId = secondaryOutcome.proposal_id;
    const proposalRoute = (url: URL) => url.pathname.endsWith(`/proposals/${proposalId}`);
    for (const fault of ['stale', 'deleted', 'wrong_scope']) {
      phase = fault;
      let observedFault = false;
      let switched = false;
      const currentRoute = (url: URL) => url.pathname.endsWith('/current-chapter');
      if (fault === 'stale') await page.route(currentRoute, async route => {
        const response = await route.fetch(); switched = true; await route.fulfill({ response });
      });
      await page.route(proposalRoute, async route => {
        const response = await route.fetch();
        const body = await response.json();
        if (fault === 'stale' && !switched) return route.fulfill({ response });
        if (fault === 'stale') body.proposal.revision_id = id();
        if (fault === 'wrong_scope') body.project_scope.project_id = id();
        await route.fulfill(fault === 'deleted' ? { status: 404, json: { code: 'not_found' } } : { response, json: body });
        observedFault = true;
      });
      await page.locator(`[data-proposal-location="${firstOutcome.operation_id}"]`).click();
      await expect(page.locator('.editor-panel [role="alert"]')).toBeVisible();
      await expect.poll(() => observedFault).toBe(true);
      await expect(page.locator('.editor-panel h2')).toHaveText(fault === 'stale' ? 'Chapter A' : 'Chapter B');
      await expect(page.locator('[data-manuscript-editor]')).toHaveAttribute('contenteditable', 'true');
      await page.unroute(proposalRoute);
      if (fault === 'stale') await page.unroute(currentRoute);
      await page.locator('[data-proposal-return]').click();
      await expect(page.locator('.editor-panel h2')).toHaveText('Chapter B');
      await expect(page.locator('.editor-panel [role="alert"]')).toHaveCount(0);
    }
    let releaseHeld!: () => void;
    let observedHeld!: () => void;
    const held = new Promise<void>(resolve => { releaseHeld = resolve; });
    const observed = new Promise<void>(resolve => { observedHeld = resolve; });
    let navigationReads = 0;
    // Hold read 1, the Proposal read of the first navigation, so it switches no Chapter before the next click. Read 2
    // is the reread of the Proposal display after read 1, and the first navigation does not wait for it (#1910).
    await page.route(proposalRoute, async route => {
      const response = await route.fetch();
      if (++navigationReads === 1) { observedHeld(); await held; }
      await route.fulfill({ response });
    });
    await page.locator(`[data-proposal-location="${firstOutcome.operation_id}"]`).click();
    await observed;
    assert.ok(locations[2]!.outcome.kind !== 'refused');
    // The second click stops the first navigation before it shows Chapter A, so the heading stays Chapter B and
    // gives no wait. The focus comes after the switch of the second navigation and one more open (#1892).
    const switchedToB = page.waitForResponse((response) => response.request().method() === 'PUT'
      && new URL(response.url()).pathname.endsWith('/current-chapter')
      && response.request().postDataJSON().set_current_chapter_input.chapter_id === chapters[1]);
    await page.locator(`[data-proposal-location="${locations[2]!.outcome.operation_id}"]`).click();
    releaseHeld(); await page.unroute(proposalRoute, undefined);
    assert.ok((await switchedToB).ok());
    await expect(page.locator('.editor-panel h2')).toHaveText('Chapter B');
    await expect(page.locator(`[data-proposal-operation-id="${locations[2]!.outcome.operation_id}"]`)).toHaveAttribute('data-proposal-focused', 'true');
    await queryStoryOSPostgres(`UPDATE storyos.project_command_challenge_rate_windows SET issued_count=0 WHERE project_id='${projectId}'::uuid`);
    phase = "candidate-edit";
    const before = (await getProposal({ ...options, proposalId })).proposal;
    const retainedHistory = async (revisionId = before.revision_id) => JSON.parse(await queryStoryOSPostgres(`SELECT jsonb_build_object(
      'revision', (SELECT to_jsonb(record) FROM storyos.proposal_revisions AS record
        WHERE project_id='${projectId}'::uuid AND revision_id='${revisionId}'::uuid),
      'validation', (SELECT to_jsonb(record) FROM storyos.validation_receipts AS record
        WHERE project_id='${projectId}'::uuid AND proposal_revision_id='${revisionId}'::uuid))::text`));
    const originalHistory = await retainedHistory();
    await page.locator(`[data-proposal-location="${secondaryOutcome.operation_id}"]`).click();
    const candidate = () => page.locator(`[data-proposal-id="${proposalId}"][data-proposal-operation-id="${secondaryOutcome.operation_id}"]`);
    await expect(candidate()).toHaveAttribute('data-proposal-focused', 'true');
    await expect.poll(() => page.evaluate(() => window.getSelection()?.anchorNode?.parentElement
      ?.closest('[data-proposal-operation-id]')?.getAttribute('data-proposal-operation-id'))).toBe(secondaryOutcome.operation_id);
    await page.keyboard.press('End');
    // Hold the first candidate Author Edit, so the author types more while it is in progress (#946).
    let releaseEdit!: () => void;
    let observedEdit!: () => void;
    const editHeld = new Promise<void>(resolve => { releaseEdit = resolve; });
    const editObserved = new Promise<void>(resolve => { observedEdit = resolve; });
    const editRoute = (url: URL) => url.pathname.endsWith(`/projects/${projectId}/manuscript/author-edits`);
    let editPosts = 0;
    await page.route(editRoute, async route => {
      if (route.request().method() === 'POST' && ++editPosts === 1) { observedEdit(); await editHeld; }
      await route.continue();
    });
    await page.keyboard.insertText(' Manual candidate edit.');
    await editObserved;
    await page.keyboard.insertText(' More.');
    releaseEdit();
    const manualText = `${secondary.candidate_text} Manual candidate edit. More.`;
    await expect(candidate().locator('.block-proposal-text')).toHaveText(manualText);
    await expect.poll(async () => (await getProposal({ ...options, proposalId })).proposal.operations
      .find(operation => operation.operation_id === secondaryOutcome.operation_id)?.candidate_text)
      .toBe(manualText);
    await page.unroute(editRoute, undefined);
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    phase = "undo-secondary-edit";
    // Root Undo of a secondary candidate edit restores that Operation (#971).
    const saved = (await getProposal({ ...options, proposalId })).proposal;
    const savedHistory = await retainedHistory(saved.revision_id);
    await page.keyboard.insertText(' Undo me.');
    await expect.poll(async () => (await getProposal({ ...options, proposalId })).proposal.operations
      .find(operation => operation.operation_id === secondaryOutcome.operation_id)?.candidate_text)
      .toBe(`${manualText} Undo me.`);
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    const undone = (await getProposal({ ...options, proposalId })).proposal;
    // After a reload the page has no step of its own, so the key is Author Undo (#2577).
    await page.reload();
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    await expect(candidate()).toHaveAttribute('data-proposal-eligibility', 'eligible');
    const undoResponse = page.waitForResponse(response => response.url().endsWith('/author-actions/undo')
      && response.request().method() === 'POST');
    await page.keyboard.press('ControlOrMeta+Z');
    assert.equal((await undoResponse).status(), 200);
    const restored = (await getProposal({ ...options, proposalId })).proposal;
    assert.deepEqual(restored.operations, saved.operations);
    assert.ok(![saved.revision_id, undone.revision_id].includes(restored.revision_id));
    assert.equal(restored.validation, 'valid');
    assert.ok(restored.validation_receipt.kind === 'present' && undone.validation_receipt.kind === 'present');
    assert.notEqual(restored.validation_receipt.validation_receipt_id, undone.validation_receipt.validation_receipt_id);
    assert.deepEqual(await retainedHistory(saved.revision_id), savedHistory);
    await expect(candidate()).toHaveAttribute('data-proposal-revision-id', restored.revision_id);
    await expect(candidate().locator('.block-proposal-text')).toHaveText(manualText);
    await page.reload();
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    await expect(candidate().locator('.block-proposal-text')).toHaveText(manualText);
    // After a reload the open Proposal list gives the Proposals, so the candidate settles after the editor opens.
    await expect(candidate()).toHaveAttribute('data-proposal-eligibility', 'eligible');
    // The author selects all of the candidate text and adds it to the message (ADR 0062).
    // After the reload, the Run read starts a second Proposal read that renders the candidate again (#1505).
    // The editor state keeps the selection through that render. A DOM selection on an old element does not.
    await page.evaluate(({ proposalId, operationId }) => {
      const editor = document.querySelector<HTMLElement & { editor?: import('@tiptap/core').Editor }>(
        '[data-manuscript-editor]')?.editor;
      const ranges: { from: number; to: number }[] = [];
      editor?.state.doc.descendants((node, position) => {
        if (node.type.name === 'blockProposal' && node.attrs.proposalId === proposalId
          && node.attrs.operationId === operationId) ranges.push({ from: position + 1, to: position + 1 + node.content.size });
      });
      const range = ranges[0];
      if (editor === undefined || range === undefined) throw new Error('The candidate is not in the editor');
      // Only a selection after a key or a press of the author opens the card.
      editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
      editor.commands.setTextSelection(range);
      editor.view.focus();
    }, { proposalId, operationId: secondaryOutcome.operation_id });
    await page.locator('[data-add-selection-reference]').click();
    await expect(page.locator('[data-selection-reference-label$="的修改建议）"]')).toHaveCount(1);
    assert.deepEqual((await getProposal({ ...options, proposalId })).proposal, restored);
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    const manual = (await getProposal({ ...options, proposalId })).proposal;
    assert.notEqual(manual.revision_id, before.revision_id);
    assert.equal(manual.operations.find(operation => operation.operation_id === firstOutcome.operation_id)?.candidate_text,
      before.operations.find(operation => operation.operation_id === firstOutcome.operation_id)?.candidate_text);
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    const revised = await completeRun('Make the selected candidate calmer and preserve its meaning');
    assert.deepEqual(requestTarget, { kind: 'selection_references', source_chapter_id: secondary.chapter_id, references: [{
      kind: 'proposal_candidate_text', chapter_id: secondary.chapter_id, proposal_id: proposalId,
      operation_id: secondaryOutcome.operation_id, revision_id: manual.revision_id,
      coordinate_profile: 'storyos.editor.utf16-code-unit.v1', start_offset: 0,
      end_offset: manual.operations.find(operation => operation.operation_id === secondaryOutcome.operation_id)!
        .candidate_text.length }] });
    assert.ok(revised.decision.kind === 'prose_change');
    assert.ok(revised.decision.locations?.[0]?.outcome.kind === 'revised');
    const ai = (await getProposal({ ...options, proposalId })).proposal;
    assert.notEqual(ai.revision_id, manual.revision_id);
    await expect(candidate()).toHaveAttribute('data-proposal-revision-id', ai.revision_id);
    const primary = page.locator(`[data-proposal-id="${proposalId}"][data-proposal-operation-id="${firstOutcome.operation_id}"]`);
    phase = "accept-primary";
    const previousEditor = await page.locator('[data-manuscript-editor]').elementHandle();
    await primary.locator('[data-proposal-accept]:not([data-proposal-all])').click();
    await expect.poll(async () => (await getProposal({ ...options, proposalId })).proposal.operations
      .find(operation => operation.operation_id === firstOutcome.operation_id)?.resolution).toBe('applied');
    await expect(primary).toHaveCount(0);
    await expect.poll(() => previousEditor!.evaluate((element) => element.isConnected)).toBe(false);
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    await expect(candidate().locator('[data-proposal-accept]')).toBeVisible();
    const authorBlock = page.locator(`[data-manuscript-editor] > p[data-id="${first.manuscript_block_id}"]`);
    await expect(authorBlock).toHaveText(ai.operations.find(operation => operation.operation_id === firstOutcome.operation_id)!.candidate_text);
    await authorBlock.click();
    await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-manuscript-editor'))).toBe(true);
    await page.keyboard.press('End');
    await page.keyboard.insertText(' Author continues writing.');
    await expect.poll(async () => (await getChapter({ ...options, chapterId: first.chapter_id })).chapter.current_revision.blocks
      .find(block => block.manuscript_block_id === first.manuscript_block_id)?.text)
      .toContain('Author continues writing.');
    phase = "split-secondary";
    // The author starts a second paragraph in the secondary candidate. Enter in a candidate adds a line feed, and the
    // candidate stays one candidate of its block until the Acceptance splits it (ADR 0106).
    const unsplit = (await getProposal({ ...options, proposalId })).proposal.operations
      .find(operation => operation.operation_id === secondaryOutcome.operation_id)!.candidate_text;
    // A selection, or the caret when `from` is `to`, at offsets of the secondary candidate text.
    const selectInCandidate = (from: number, to: number) => page.evaluate(({ proposalId, operationId, from, to }) => {
      const editor = document.querySelector<HTMLElement & { editor?: import('@tiptap/core').Editor }>(
        '[data-manuscript-editor]')?.editor;
      let start: number | undefined;
      editor?.state.doc.descendants((node, position) => {
        if (node.type.name === 'blockProposal' && node.attrs.proposalId === proposalId
          && node.attrs.operationId === operationId) start = position + 1;
      });
      if (editor === undefined || start === undefined) throw new Error('The candidate is not in the editor');
      editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
      editor.commands.setTextSelection({ from: start + from, to: start + to });
      editor.view.focus();
    }, { proposalId, operationId: secondaryOutcome.operation_id, from, to });
    // The caret at an offset of the candidate text.
    const caretInCandidate = (offset: number) => selectInCandidate(offset, offset);
    const savedCandidate = (text: string) => expect.poll(async () => (await getProposal({ ...options, proposalId }))
      .proposal.operations.find(operation => operation.operation_id === secondaryOutcome.operation_id)?.candidate_text,
    { timeout: 10_000 }).toBe(text);
    // The Chapter read can answer before the client installs the saved base, and the candidate shows only after that.
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    await expect(candidate()).toHaveAttribute('data-proposal-eligibility', 'eligible');
    await caretInCandidate(unsplit.length);
    // The author presses Enter at the end of the candidate and types at once, while the candidate edit of Enter is in
    // progress. The input stays in the candidate, and the editor accepts more input (#1944).
    let releaseEnter!: () => void;
    let observedEnter!: () => void;
    const enterHeld = new Promise<void>(resolve => { releaseEnter = resolve; });
    const enterObserved = new Promise<void>(resolve => { observedEnter = resolve; });
    let enterPosts = 0;
    await page.route(editRoute, async route => {
      if (route.request().method() === 'POST' && ++enterPosts === 1) { observedEnter(); await enterHeld; }
      await route.continue();
    });
    await page.keyboard.press('Enter');
    await enterObserved;
    await page.keyboard.insertText('A second');
    releaseEnter();
    await page.keyboard.insertText(' paragraph.');
    const splitText = `${unsplit}\nA second paragraph.`;
    await savedCandidate(splitText);
    await page.unroute(editRoute, undefined);
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    // A new load shows the stored candidate text with all typed text.
    await page.reload();
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    await expect(candidate()).toHaveAttribute('data-proposal-eligibility', 'eligible');
    await expect(candidate()).toHaveCount(1);
    assert.equal(await candidate().locator('.block-proposal-text').textContent(), splitText);
    // The author adds a part of each paragraph of the candidate to the message.
    for (const [from, to] of [[0, 4], [unsplit.length + 1, splitText.length]] as const) {
      await selectInCandidate(from, to);
      await page.locator('[data-add-selection-reference]').click();
    }
    await expect(page.locator('[data-selection-reference-label]')).toHaveCount(2);
    // The Chapter Head moved after the Proposal opened, so the Acceptance replaces the secondary Block text (ADR 0064).
    const pending = (await getProposal({ ...options, proposalId })).proposal.operations
      .find(operation => operation.operation_id === secondaryOutcome.operation_id)!;
    assert.equal(pending.resolution, 'pending');
    await candidate().locator('[data-proposal-accept]').click();
    await expect.poll(async () => (await getProposal({ ...options, proposalId })).proposal.operations
      .find(operation => operation.operation_id === secondaryOutcome.operation_id)?.resolution).toBe('applied');
    await expect(candidate()).toHaveCount(0);
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    // The line feed of the accepted candidate starts a new block after the target block.
    const secondaryBlock = page.locator(`[data-manuscript-editor] > p[data-id="${secondary.manuscript_block_id}"]`);
    await expect(secondaryBlock).toHaveText(unsplit);
    const addedBlock = secondaryBlock.locator('xpath=following-sibling::p[1]');
    await expect(addedBlock).toHaveText('A second paragraph.');
    const addedId = await addedBlock.getAttribute('data-id');
    assert.ok(addedId !== null && addedId !== secondary.manuscript_block_id);
    // A later selection of a part of the new paragraph gives a reference to the new block (ticket item 5).
    await page.evaluate((blockId) => {
      const editor = document.querySelector<HTMLElement & { editor?: import('@tiptap/core').Editor }>(
        '[data-manuscript-editor]')?.editor;
      let from: number | undefined;
      editor?.state.doc.descendants((node, position) => {
        if (node.attrs.id === blockId) from = position + 1;
      });
      if (editor === undefined || from === undefined) throw new Error('The new block is not in the editor');
      editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
      editor.commands.setTextSelection({ from, to: from + 'A second'.length });
      editor.view.focus();
    }, addedId);
    await page.locator('[data-add-selection-reference]').click();
    // The editor of the accepted Revision also made each earlier reference to the candidate Chapter text of the block
    // that shows its paragraph.
    await expect(page.locator('[data-selection-reference-label]')).toHaveCount(3);
    assert.deepEqual(await page.evaluate((projectId) => {
      const key = Object.keys(sessionStorage).find((name) => name.startsWith('selection_references:')
        && name.endsWith(`:${projectId}`));
      const draft = JSON.parse(sessionStorage.getItem(key ?? '') ?? '{"entries":[]}') as
        { entries: { reference: { kind: string; start?: { manuscript_block_id: string; offset: number };
          end?: { manuscript_block_id: string; offset: number } } }[] };
      return draft.entries.map(({ reference }) => [reference.kind, reference.start?.manuscript_block_id,
        reference.start?.offset, reference.end?.manuscript_block_id, reference.end?.offset]);
    }, projectId), [['chapter_text', secondary.manuscript_block_id, 0, secondary.manuscript_block_id, 4],
      ['chapter_text', addedId, 0, addedId, 'A second paragraph.'.length],
      ['chapter_text', addedId, 0, addedId, 'A second'.length]]);
    // The later request of the journey works on the whole Chapter, so the author removes the references again.
    for (const left of [2, 1, 0]) {
      await page.locator('[data-selection-reference-label] [data-remove-selection-reference]').first().click();
      await expect(page.locator('[data-selection-reference-label]')).toHaveCount(left);
    }
    await expect(authorBlock).toContainText('Author continues writing.');
    assert.deepEqual(await retainedHistory(), originalHistory);
    await page.locator(`[data-assistant-history-run="${run.run_id}"]`).waitFor();
    const third = locations[2]!;
    assert.ok(third.outcome.kind !== 'refused');
    await page.locator(`[data-proposal-location="${third.outcome.operation_id}"]`).click();
    const thirdOutcome = third.outcome;
    const thirdCandidate = page.locator(`[data-proposal-id="${thirdOutcome.proposal_id}"]`);
    await expect(thirdCandidate).toHaveAttribute('data-proposal-focused', 'true');
    await thirdCandidate.locator('[data-proposal-reject]').click();
    await expect.poll(async () => (await getProposal({ ...options, proposalId: thirdOutcome.proposal_id })).proposal.operations
      .find(operation => operation.operation_id === thirdOutcome.operation_id)?.resolution).toBe('rejected');
    phase = "return";
    await queryStoryOSPostgres(`UPDATE storyos.project_command_challenge_rate_windows SET issued_count=0 WHERE project_id='${projectId}'::uuid`);
    await page.locator(`[data-assistant-current-run] [data-proposal-return]`).click();
    await expect(page.locator('.editor-panel h2')).toHaveText('Chapter A');
    await page.locator(`[data-assistant-history-run="${run.run_id}"] [data-proposal-return]`).click();
    await expect(page.locator('.editor-panel h2')).toHaveText('Chapter B');
    await page.locator('[data-manuscript-editor][contenteditable="true"]').waitFor();
    phase = "whole-request";
    const wholeRun = await completeRun(requestMessage);
    assert.ok(wholeRun.decision.kind === 'prose_change');
    // Find the two locations of Chapter A by their Blocks, as for the first Run.
    const wholeLocations = wholeRun.decision.locations ?? [];
    const wholeBlocks = await blocksOf(chapters[0]!);
    const whole = at(chapters[0]!, wholeBlocks[0], wholeLocations);
    assert.ok(whole.outcome.kind !== 'refused');
    const wholeOutcome = whole.outcome;
    await page.locator(`[data-proposal-location="${wholeOutcome.operation_id}"]`).click();
    const wholeCandidate = page.locator(`[data-proposal-id="${wholeOutcome.proposal_id}"]`).first();
    await expect(wholeCandidate.locator('[data-proposal-accept]')).toBeVisible();
    await page.screenshot({path:join(repositoryRoot,'target/382-multi-pending.png')});
    phase = "accept-secondary-edit";
    // Acceptance of a manually edited secondary candidate applies the edited text (#886).
    const wholeSecondary = at(chapters[0]!, wholeBlocks[1], wholeLocations);
    assert.ok(wholeSecondary.outcome.kind !== 'refused');
    assert.equal(wholeSecondary.outcome.proposal_id, wholeOutcome.proposal_id);
    const wholeSecondaryOutcome = wholeSecondary.outcome;
    const wholeBefore = (await getProposal({ ...options, proposalId: wholeOutcome.proposal_id })).proposal;
    const wholeHistory = await retainedHistory(wholeBefore.revision_id);
    await page.locator(`[data-proposal-location="${wholeSecondaryOutcome.operation_id}"]`).click();
    const wholeSecondaryCandidate = page.locator(`[data-proposal-id="${wholeOutcome.proposal_id}"][data-proposal-operation-id="${wholeSecondaryOutcome.operation_id}"]`);
    await expect(wholeSecondaryCandidate).toHaveAttribute('data-proposal-focused', 'true');
    await expect.poll(() => page.evaluate(() => window.getSelection()?.anchorNode?.parentElement
      ?.closest('[data-proposal-operation-id]')?.getAttribute('data-proposal-operation-id'))).toBe(wholeSecondaryOutcome.operation_id);
    await page.keyboard.press('End');
    await page.keyboard.insertText(' Accepted manual edit.');
    const acceptedText = `${wholeSecondary.candidate_text} Accepted manual edit.`;
    await expect.poll(async () => (await getProposal({ ...options, proposalId: wholeOutcome.proposal_id })).proposal.operations
      .find(operation => operation.operation_id === wholeSecondaryOutcome.operation_id)?.candidate_text).toBe(acceptedText);
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    const bodies: string[] = [];
    const keys: string[] = [];
    const proposal = (await getProposal({ ...options, proposalId: wholeOutcome.proposal_id })).proposal;
    assert.notEqual(proposal.revision_id, wholeBefore.revision_id);
    assert.ok(proposal.validation_receipt.kind === 'present');
    assert.ok(editorSessionId);
    const frozen: AcceptProposalRequest = { command_schema: 'storyos.command.accept-proposal.request.v1',
      accept_proposal_input: { proposal_revision_id: proposal.revision_id,
        validation_receipt_id: proposal.validation_receipt.validation_receipt_id,
        selected_operation_ids: proposal.operations.map(operation => operation.operation_id).sort(),
        expected_authoritative_revision_id: proposal.base_authoritative_revision_id,
        editor_session_id: editorSessionId,
        client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
        security_policy_revision: SECURITY_POLICY_REVISION, correlation_id: id() } };
    const frozenKey = id();
    const deliver = async () => {
      const challenge = await createProjectCommandChallenge({ ...options, request: { method: 'POST',
        route_template: '/api/v1/projects/{project_id}/proposals/{proposal_id}/acceptances',
        command_schema: frozen.command_schema, canonical_command_digest: await digestAcceptProposal(frozen),
        idempotency_key: frozenKey } });
      return acceptProposal({ ...options, proposalId: proposal.proposal_id, request: frozen,
        idempotencyKey: frozenKey, antiForgery: challenge.nonce, fetchImpl: async (url, init) => {
          bodies.push(init!.body as string); keys.push(new Headers(init!.headers).get('idempotency-key')!);
          const response = await options.fetchImpl(url, init);
          assert.equal(response.status, 200);
          if (bodies.length <= 2) throw new TypeError('Controlled post-commit response loss');
          return response;
        } });
    };
    await assert.rejects(deliver, /Controlled post-commit response loss/);
    await assert.rejects(deliver, /Controlled post-commit response loss/);
    assert.equal(bodies.length, 2);
    assert.equal(frozen.accept_proposal_input.selected_operation_ids.length, 2);
    await page.reload();
    await expect(page.locator('[data-proposal-return]').last()).toBeVisible();
    assert.equal(bodies.length, 2);
    const receipt = await deliver();
    assert.equal(receipt.effect.kind, 'applied');
    assert.deepEqual(bodies, [bodies[0], bodies[0], bodies[0]]);
    assert.deepEqual(keys, [keys[0], keys[0], keys[0]]);
    await expect.poll(async () => (await getProposal({ ...options, proposalId: wholeOutcome.proposal_id })).proposal.operations
      .map(operation => operation.resolution)).toEqual(['applied', 'applied']);
    const acceptedBlocks = (await getChapter({ ...options, chapterId: whole.chapter_id })).chapter.current_revision.blocks;
    assert.deepEqual([whole, wholeSecondary].map(location => acceptedBlocks
      .find(block => block.manuscript_block_id === location.manuscript_block_id)?.text),
      [proposal.operations.find(operation => operation.operation_id === wholeOutcome.operation_id)?.candidate_text, acceptedText]);
    assert.deepEqual(await retainedHistory(wholeBefore.revision_id), wholeHistory);
    await page.screenshot({ path: join(repositoryRoot, 'target/382-multi-settled.png') });
    assert.deepEqual(chapters.sort(),[...new Set(run.decision.locations?.map(l=>l.chapter_id))].sort());
    await assertProjectReceipts([projectId], { projects: 1, kinds: "listed", receipts: { updateProjectAssistance: 1,
      createAgentRun: 3, acceptProposal: 3, rejectProposalOperations: 1 } });
  } catch (error) {
    await writeFile(join(repositoryRoot, 'target/382-ui-stop.json'), JSON.stringify({ phase, error: String(error), observed: await page.evaluate(() => {
      const surface = document.querySelector('[data-manuscript-editor]') as HTMLElement & { editor?: import('@tiptap/core').Editor };
      const editor = surface?.editor;
      const candidates: unknown[] = [];
      editor?.state.doc.descendants((node, position) => {
        if (node.type.name === 'blockProposal') candidates.push({ position, attrs: node.attrs });
      });
      return { requests: Object.entries(sessionStorage).filter(([key]) => key.startsWith('prose_request:')),
      selection: editor?.state.selection.toJSON(), candidates,
      attached: editor?.view.dom.isConnected, destroyed: editor?.isDestroyed,
      active: document.activeElement?.outerHTML,
      anchor: window.getSelection()?.anchorNode?.parentElement?.outerHTML,
      offset: window.getSelection()?.anchorOffset,
      focus: window.getSelection()?.focusNode?.parentElement?.outerHTML,
      editor: document.querySelector('[data-manuscript-editor]')?.outerHTML,
    }; }) }, null, 2));
    await page.screenshot({ path: join(repositoryRoot, 'target/382-ui-stop.png') });
    throw error;
  } finally { await page.close(); }
}

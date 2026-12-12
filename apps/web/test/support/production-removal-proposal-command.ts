import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "playwright/test";
import type { BrowserContext, Page } from "playwright";
import { createProjectCommandChallenge, digestUpdateProjectAssistance, getAgentRun, getChapter, updateProjectAssistance }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateAgentRunResponse, UpdateProjectAssistanceRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { SECURITY_POLICY_REVISION, uuidV7 as id } from "../../src/client-identity.ts";
import { openEmptyProjectPage } from "./empty-project.ts";
import { queryStoryOSPostgres, runStoryOSWorker, sessionFetch } from "./node-integration.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const EDITABLE = '[data-manuscript-editor][contenteditable="true"]';
const SAVED = '[data-save-state="saved"][data-unsettled-intent-count="0"]';
const OPENING = "Opening paragraph.";
const FIRST = "First paragraph stays.";
const SECOND = "Second paragraph goes.";

/** The text of each Block of the editor of `page`. */
function shownBlocks(page: Page): Promise<string[]> {
  return page.locator("[data-manuscript-editor] > p").allTextContents();
}

/**
 * A removal Operation through the production host (ADR 0116): its Block shows struck with a card, an Acceptance
 * removes the Block, Author Undo brings the Block and the card back, the first key after an Acceptance sends only its
 * own Author Edit at the caret of a Block Join, and a second page gets the Chapter without the Block at its next save
 * of another Block (ADR 0107).
 */
export async function verifyProductionRemovalProposal(context: BrowserContext, origin: string) {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(origin);
  const projectId = await openEmptyProjectPage(page, origin, `Removal ${id()}`);
  const options = { baseUrl: origin, projectId, fetchImpl: sessionFetch(origin, "session-a") };
  const request: UpdateProjectAssistanceRequest = { command_schema: "storyos.command.update-project-assistance.request.v1",
    update_project_assistance_input: { availability: "available", expected_assistance_revision: "0",
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION, correlation_id: id() } };
  const key = id();
  const challenge = await createProjectCommandChallenge({ ...options, request: { method: "PUT",
    route_template: "/api/v1/projects/{project_id}/assistance", command_schema: request.command_schema,
    canonical_command_digest: await digestUpdateProjectAssistance(request), idempotency_key: key } });
  await updateProjectAssistance({ ...options, request, idempotencyKey: key, antiForgery: challenge.nonce });
  await page.locator("[data-add-chapter]").click();
  await page.locator("[data-create-volume-action]").click();
  await page.locator('input[name="volume-title"]').fill("Volume");
  await page.locator('input[name="volume-title"]').press("Enter");
  await page.locator("[data-add-chapter]").click();
  await page.locator('[data-chapter-placement="append"]').click();
  await page.locator('input[name="chapter-title"]').fill("Chapter A");
  await page.locator('input[name="chapter-title"]').press("Enter");
  const chapterId = await page.locator("li[data-chapter-id]").filter({ hasText: "Chapter A" }).getAttribute("data-chapter-id");
  assert.ok(chapterId);
  const chapterBlocks = async () => (await getChapter({ ...options, chapterId })).chapter.current_revision.blocks
    .map((block) => block.text);
  await page.locator(EDITABLE).click();
  await page.keyboard.insertText(OPENING);
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(FIRST);
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(SECOND);
  await expect.poll(chapterBlocks).toEqual([OPENING, FIRST, SECOND]);
  await page.locator(SAVED).waitFor();

  let admitted: CreateAgentRunResponse | undefined;
  await page.route((url) => url.pathname.endsWith("/agent-runs"), async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    admitted = await response.json() as CreateAgentRunResponse;
    await route.fulfill({ response });
  });
  await page.locator('[data-assistant-availability="available"]').waitFor();
  // A paragraph number is context and does not narrow the targets (ADR 0117), so the fake model names the Block.
  const third = (await getChapter({ ...options, chapterId })).chapter.current_revision.blocks[2]!.manuscript_block_id;
  await page.locator('[name="assistant-message"]').fill(`Remove paragraph 3 of this chapter SCRIPT:remove_block ${third}`);
  await page.locator(".composer button.send-button").click();
  await expect.poll(() => admitted?.effect.kind).toBe("admitted");
  assert.ok(admitted?.effect.kind === "admitted");
  const runId = admitted.effect.run_id;
  for (let attempt = 0; attempt < 8 && (await getAgentRun({ ...options, runId })).status !== "completed"; attempt++) {
    await runStoryOSWorker({ repositoryRoot, workerBinary: join(repositoryRoot, "target/release-package/storyos-worker"),
      args: ["--once"] });
  }
  const run = await getAgentRun({ ...options, runId });
  assert.ok(run.decision.kind === "prose_change", JSON.stringify(run.decision));
  const location = run.decision.locations?.[0];
  assert.ok(run.decision.locations?.length === 1 && location !== undefined && location.outcome.kind !== "refused");
  assert.equal(location.candidate_text, "");

  // A second page of the same author, open on the Chapter before the Acceptances.
  const second = await context.newPage();
  second.setDefaultTimeout(10_000);
  await second.goto(`${origin}/projects/${projectId}`);
  await second.locator(EDITABLE).waitFor();
  await page.bringToFront();

  const card = page.locator(".block-proposal-removal");
  const struck = page.locator("[data-manuscript-editor] > p.block-proposal-removal-target");
  const open = async () => {
    await expect(card).toHaveCount(1);
    await expect(card.locator(".block-proposal-removal-sentence")).toHaveText("建议删除这一段");
    await expect(card.locator(".block-proposal-explanation")).toHaveText(location.explanation);
    await expect(card).toHaveAttribute("contenteditable", "false");
    await expect(card.locator("button")).toHaveText(["✓ 接受", "× 拒绝"]);
    await expect(struck).toHaveText([SECOND]);
    expect(await shownBlocks(page)).toEqual([OPENING, FIRST, SECOND]);
    // The look at the browser: the struck Block is grey, and the card has no candidate area.
    await expect(struck).toHaveCSS("text-decoration-line", "line-through");
    const color = (paragraph: Element) => getComputedStyle(paragraph).color;
    const kept = page.locator("[data-manuscript-editor] > p").first();
    expect(await struck.evaluate(color)).not.toBe(await kept.evaluate(color));
    await expect(card.locator(".block-proposal-text")).toBeHidden();
  };
  const accept = async (record?: () => void) => {
    await queryStoryOSPostgres(`UPDATE storyos.project_command_challenge_rate_windows SET issued_count=0
      WHERE project_id='${projectId}'::uuid`);
    record?.();
    const accepted = page.waitForResponse((response) => response.request().method() === "POST"
      && response.url().endsWith("/acceptances"));
    await card.locator("button[data-proposal-accept]").click();
    assert.equal((await accepted).status(), 200);
    await expect(card).toHaveCount(0);
    await expect.poll(() => shownBlocks(page)).toEqual([OPENING, FIRST]);
    await expect(struck).toHaveCount(0);
    await expect.poll(chapterBlocks).toEqual([OPENING, FIRST]);
  };

  await open();
  await accept();
  // Author Undo brings the Block and the card back.
  await queryStoryOSPostgres(`UPDATE storyos.project_command_challenge_rate_windows SET issued_count=0
    WHERE project_id='${projectId}'::uuid`);
  await page.locator(EDITABLE).focus();
  const undone = page.waitForResponse((response) => response.request().method() === "POST"
    && response.url().endsWith("/author-actions/undo"));
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal((await undone).status(), 200);
  await expect.poll(chapterBlocks).toEqual([OPENING, FIRST, SECOND]);
  await open();

  // From the click of the second Acceptance through the first key, which sends its own Author Edit at the caret.
  const sent: string[] = [];
  await accept(() => page.on("request", (sentRequest) => {
    sent.push(`${sentRequest.method()} ${new URL(sentRequest.url()).pathname.replace(projectId, "{project}")
      .replace(chapterId, "{chapter}").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "{id}")}`);
  }));
  await page.waitForLoadState("networkidle");
  const accepted = sent.length;
  await page.keyboard.insertText(" More.");
  await expect.poll(() => shownBlocks(page)).toEqual([OPENING, `${FIRST} More.`]);
  await page.locator(SAVED).waitFor();
  await expect.poll(chapterBlocks).toEqual([OPENING, `${FIRST} More.`]);
  const project = "/api/v1/projects/{project}";
  const edit = sent.indexOf(`POST ${project}/manuscript/author-edits`);
  // The reads of the reopen run in parallel, so their order is free.
  expect({ decision: sent.slice(0, 2), reopen: sent.slice(2, accepted).sort(), key: sent.slice(accepted, edit + 1) })
    .toEqual({ decision: [`POST ${project}/anti-forgery-challenges`, `POST ${project}/proposals/{id}/acceptances`],
      reopen: [`GET ${project}/activity`, `GET ${project}/chapters/{chapter}/open-proposals`,
        `GET ${project}/manuscript/statistics`, `GET ${project}/manuscript/tree`, `GET ${project}/proposals/{id}`],
      key: [`POST ${project}/anti-forgery-challenges`, `POST ${project}/manuscript/author-edits`] });

  // The second page saves another Block on its earlier base and catches up with the Chapter without the removed Block,
  // with no sentence. A save of the Block that page 1 changed would set that Block (ADR 0107).
  await second.bringToFront();
  await second.locator(EDITABLE).focus();
  await second.locator(EDITABLE).evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await second.keyboard.insertText("Now. ");
  await second.waitForFunction((expected) => {
    const shown = [...document.querySelectorAll("[data-manuscript-editor] > p")].map((block) => block.textContent);
    return document.querySelector('[data-save-state="saved"][data-unsettled-intent-count="0"]') !== null
      && JSON.stringify(shown) === expected;
  }, JSON.stringify([`Now. ${OPENING}`, `${FIRST} More.`]));
  await expect(second.locator('.editor-panel [role="alert"]')).toHaveCount(0);
  await expect(second.locator(".block-proposal")).toHaveCount(0);
  await expect.poll(chapterBlocks).toEqual([`Now. ${OPENING}`, `${FIRST} More.`]);
  await second.close();
  await page.close();
}

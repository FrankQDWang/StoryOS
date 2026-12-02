import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "playwright";
import { expect } from "playwright/test";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { USER_A, drainLeftoverWork, prepare, settleRun } from "./acceptance.ts";
import { queryStoryOSPostgres, startStoryOSServer, stopStoryOSServer } from "./node-integration.ts";
import { send } from "./production-skill-journey-command.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const PARAGRAPH = "“船到了。”林舟说。";
const MESSAGE = "这一段怎么写得更安静？";

/** The `reasoning` member of the wire payload of the first decision Model Attempt of the Run. */
async function sentReasoning(runId: string): Promise<unknown> {
  return JSON.parse(await queryStoryOSPostgres(`
    SELECT coalesce(((payload #>> '{wire,serialized_payload}')::jsonb -> 'reasoning')::text, 'null')
      FROM storyos.model_attempts
     WHERE run_id = '${runId}'::uuid AND attempt_role = 'decision' AND decision_position = 0`));
}

/** Sends the message as a new Run, settles the Run, and gives the `reasoning` member of its first wire payload. */
async function sendAndSettle(page: Page, baseUrl: string, setup: Awaited<ReturnType<typeof prepare>>) {
  await page.locator('textarea[name="assistant-message"]').fill(MESSAGE);
  const sent = await send(page);
  assert.equal(sent.status, 202);
  assert.ok(sent.body.effect.kind === "admitted");
  const run = await settleRun(baseUrl, setup, sent.body.effect.run_id);
  assert.equal(run.status, "completed");
  return sentReasoning(run.run_id);
}

/**
 * ADR 0110 section 4 against the fake model: the choice button shows the default effort, a Run with no choice sends
 * it, a Run after the choice `低` sends `low`, and the choice stays after a reload.
 */
export async function verifyProductionEffortJourney(context: BrowserContext): Promise<void> {
  const started: (() => Promise<unknown>)[] = [];
  try {
    const server = await startStoryOSServer({ repositoryRoot, sessions: { "session-a": USER_A },
      serverBinary: join(repositoryRoot, "target/release-package/storyos-server") });
    started.push(() => stopStoryOSServer(server.server));
    const page = await context.newPage();
    started.push(() => page.close());
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(10_000);
    await page.setViewportSize({ width: 1487, height: 1058 });
    // Each `settleOnce` claims the oldest queued Run, so the Runs that earlier journeys left settle first.
    await drainLeftoverWork();
    const setup = await prepare(server.baseUrl, "018f0000-0000-7001-8000-000000e05a00", "Effort journey", "e05a1");
    await page.goto(`${server.baseUrl}/projects/${setup.projectId}`);
    await page.locator(`button[data-chapter-id="${setup.chapterId}"]`).click();
    await page.locator('[data-manuscript-editor][contenteditable="true"]').click();
    await page.keyboard.insertText(PARAGRAPH);
    await expect.poll(async () => (await getChapter({ baseUrl: server.baseUrl, projectId: setup.projectId,
      fetchImpl: setup.fetchImpl, chapterId: setup.chapterId })).chapter.current_revision.blocks
      .map((block) => block.text)).toEqual([PARAGRAPH]);
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    await page.locator('[data-assistant-availability="available"]').waitFor();
    const choice = page.locator("[data-model-choice]");

    await expect(choice).toHaveText("StoryOS fake model · 中");
    assert.deepEqual(await sendAndSettle(page, server.baseUrl, setup), { effort: "medium" });

    await choice.click();
    await page.locator('[data-choice-menu] [data-effort-option="low"]').click();
    await expect(choice).toHaveText("StoryOS fake model · 低");
    assert.deepEqual(await sendAndSettle(page, server.baseUrl, setup), { effort: "low" });

    await page.reload();
    await page.locator('[data-assistant-availability="available"]').waitFor();
    await expect(choice).toHaveText("StoryOS fake model · 低");
    assert.deepEqual(errors, []);
  } finally {
    for (const close of started.reverse()) await close();
  }
}

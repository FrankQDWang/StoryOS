import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext } from "playwright";
import { expect } from "playwright/test";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { proposalSentence } from "../../src/assistant-run-outcome.ts";
import { USER_A, drainLeftoverWork, prepare, runWorker, settleRun } from "./acceptance.ts";
import { startStoryOSServer, stopStoryOSServer } from "./node-integration.ts";
import { send } from "./production-project-conversations-command.ts";
import { assertProjectReceipts } from "./project-receipts.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const PARAGRAPH = "The lantern went dark.";
// The fake destination commits a partial answer and a partial change first for this script (SD-01).
const MESSAGE = "Revise this passage: keep the voice. SCRIPT:stream_preview";

/**
 * ADR 0109: the Worker holds a Run after it committed the partial items of its first request. The panel
 * shows the Work Note and the answer text that the model writes and the change text in its live line, and the stored text of the Chapter
 * does not change. After the release, the panel shows the results of the Run as before, and no Run Preview. The
 * component tests prove the read interval and the texts between requests.
 */
export async function verifyProductionRunPreviewJourney(context: BrowserContext): Promise<void> {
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
    const setup = await prepare(server.baseUrl, "018f0000-0000-7001-8000-000000b10900", "Run preview journey", "b1091");
    const readChapter = async () => (await getChapter({ baseUrl: server.baseUrl, projectId: setup.projectId,
      fetchImpl: setup.fetchImpl, chapterId: setup.chapterId })).chapter.current_revision;
    await page.goto(`${server.baseUrl}/projects/${setup.projectId}`);
    await page.locator(`button[data-chapter-id="${setup.chapterId}"]`).click();
    await page.locator('[data-manuscript-editor][contenteditable="true"]').click();
    await page.keyboard.insertText(PARAGRAPH);
    await expect.poll(async () => (await readChapter()).blocks.map((block) => block.text)).toEqual([PARAGRAPH]);
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    await page.locator('[data-assistant-availability="available"]').waitFor();
    const before = await readChapter();

    const { runId } = await send(page, MESSAGE);
    const holds = mkdtempSync(join(tmpdir(), "storyos-run-preview-"));
    started.push(async () => rmSync(holds, { recursive: true, force: true }));
    const hold = join(holds, "stream");
    writeFileSync(hold, "hold");
    // The Worker waits while the hold file exists, after each commit of the stream.
    const worker = runWorker(["--once"], { extraEnv: { STORYOS_TEST_FAKE_STREAM_HOLD_PATH: hold } });
    void worker.catch(() => undefined);
    // After a failed step, the Worker ends before the Server stops and before the next journey uses the database.
    started.push(async () => {
      rmSync(hold, { force: true });
      await worker.catch(() => undefined);
    });
    const current = page.locator("[data-assistant-current-run]");
    // The first call is `propose_edit`, so the message beside the calls is the started Work Note (ADR 0172). The answer
    // text of the preview is only the started answer of the `finish` call, the first half of the advice of the fake
    // (ADR 0111).
    await expect(current.locator("[data-work-note]")).toHaveText(["I revise the passage and"]);
    await expect(current.locator(".assistant-run-preview-answer > *"))
      .toHaveText(["This passage is inspectable Host-fake"]);
    await expect(current.locator("[data-run-preview-notice]")).toHaveText("正在写修改建议…");
    await expect(current.locator("[data-run-preview-changes]")).toBeHidden();
    await current.locator("[data-run-preview-notice]").click();
    await expect(current.locator("[data-run-preview-changes]")).toBeVisible();
    await expect(current.locator("[data-run-preview-change]")).toHaveText(["Guard the narrator v"]);
    await expect(current.locator("[data-run-preview-changes] :is(button, a)")).toHaveCount(0);
    const held = await readChapter();

    rmSync(hold, { force: true });
    await worker;
    const run = await settleRun(server.baseUrl, setup, runId);
    assert.equal(run.status, "completed");
    const results = (run.results ?? []).map((result) => {
      assert.ok(result.kind === "proposal" || result.kind === "answer", result.kind);
      return result.kind === "proposal" ? proposalSentence(result.locations) : result.text;
    });
    assert.ok(results.length > 0);
    await page.locator(`[data-assistant-run-id="${runId}"][data-assistant-dispatch="completed"]`).waitFor();
    await expect(current.locator("[data-assistant-result]")).toHaveText(results);
    await expect(current.locator(".assistant-run-preview-answer, [data-run-preview-changes]")).toHaveCount(0);
    await expect(current.locator("[data-assistant-run-status]")).toHaveCount(0);
    // The change is a step of the work that stays above the results (issue 2547), with its Work Note before it.
    await expect(current.locator("[data-assistant-steps]")).toHaveText(/^用时 .+ · 做了 1 步$/u);
    await current.locator("[data-assistant-steps]").click();
    await expect(current.locator("[data-assistant-tool-uses] > li"))
      .toHaveText(["I revise the passage and keep the narrator voice.", "写了修改建议"]);
    assert.deepEqual(held, before);
    assert.deepEqual(errors, []);

    await assertProjectReceipts([setup.projectId], { projects: 1, receipts: { createProject: 1, updateProjectAssistance: 1,
      createVolume: 1, createChapter: 1, applyAuthorEdit: 1, createAgentRun: 1 } });
  } finally {
    for (const close of started.reverse()) await close();
  }
}

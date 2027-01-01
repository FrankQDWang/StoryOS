import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext } from "playwright";
import { expect } from "playwright/test";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { CANCELLED_SENTENCE, proposalSentence } from "../../src/assistant-run-outcome.ts";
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
 * shows the text that the model writes as the Work Note and the change text in its live line, and the stored text of the
 * Chapter does not change. After the release, the Run ends, and the text is the answer (ADR 0174). Two more Runs get a
 * steering input and 停止 while the Worker holds their text: it stays at its place, also after a reload and in 历史对话
 * (ADR 0177). The component tests prove the read interval and the texts between requests.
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
    /** Starts a Worker that waits while the hold file exists, after each commit of the stream. */
    const holdStream = () => {
      writeFileSync(hold, "hold");
      const worker = runWorker(["--once"], { extraEnv: { STORYOS_TEST_FAKE_STREAM_HOLD_PATH: hold } });
      void worker.catch(() => undefined);
      const release = () => {
        rmSync(hold, { force: true });
        return worker;
      };
      // After a failed step, the Worker ends before the Server stops and before the next journey uses the database.
      started.push(() => release().catch(() => undefined));
      return release;
    };
    const release = holdStream();
    const current = page.locator("[data-assistant-current-run]");
    // The text beside the calls is the started Work Note, also when it becomes the answer: the first half of the advice
    // of the fake.
    await expect(current.locator("[data-work-note]")).toHaveText(["This passage is inspectable Host-fake"]);
    await expect(current.locator("[data-assistant-result]")).toHaveCount(0);
    await expect(current.locator("[data-run-preview-notice]")).toHaveText("正在写修改建议…");
    await expect(current.locator("[data-run-preview-changes]")).toBeHidden();
    await current.locator("[data-run-preview-notice]").click();
    await expect(current.locator("[data-run-preview-changes]")).toBeVisible();
    await expect(current.locator("[data-run-preview-change]")).toHaveText(["Guard the narrator v"]);
    await expect(current.locator("[data-run-preview-changes] :is(button, a)")).toHaveCount(0);
    const held = await readChapter();

    await release();
    const run = await settleRun(server.baseUrl, setup, runId);
    assert.equal(run.status, "completed");
    const results = (run.results ?? []).map((result) => {
      assert.ok(result.kind === "proposal" || result.kind === "answer", result.kind);
      return result.kind === "proposal" ? proposalSentence(result.locations) : result.text;
    });
    assert.ok(results.length > 0);
    await page.locator(`[data-assistant-run-id="${runId}"][data-assistant-dispatch="completed"]`).waitFor();
    await expect(current.locator("[data-assistant-result]")).toHaveText(results);
    await expect(current.locator("[data-work-note], [data-run-preview-changes]")).toHaveCount(0);
    await expect(current.locator("[data-assistant-run-status]")).toHaveCount(0);
    // The change is a step of the work that stays above the results (issue 2547). The answer is no Work Note.
    await expect(current.locator("[data-assistant-steps]")).toHaveText(/^用时 .+ · 写了修改建议$/u);
    await current.locator("[data-assistant-steps]").click();
    await expect(current.locator("[data-assistant-tool-uses] > li"))
      .toHaveText(["写了修改建议"]);
    assert.deepEqual(held, before);

    // The author sends a steering input while the text of the second Run grows. Its first text stays above the input.
    // The fake gives no half text to a request with the outputs of the earlier Run, so the Worker holds the whole text.
    const GROWN = "This passage is inspectable Host-fake advice. It is not Authoritative State.";
    const shownParts = (selector: string) => page.locator(`${selector} :is(.text-blocks, .assistant-result, [data-steering-input])`)
      .evaluateAll((elements) => elements.filter((element) => element.closest(".assistant-steps") === null)
        .map((element) => element.textContent ?? ""));
    const CURRENT = "[data-assistant-current-run]";
    const steered = await send(page, MESSAGE);
    const releaseSteered = holdStream();
    await expect(current.locator("[data-work-note]")).toHaveText([GROWN]);
    await page.locator('textarea[name="assistant-message"]').fill("Keep it short.");
    await page.locator(".composer .send-button").click();
    await expect.poll(() => shownParts(CURRENT)).toEqual([GROWN, "Keep it short."]);
    await releaseSteered();
    await settleRun(server.baseUrl, setup, steered.runId);
    await page.locator(`[data-assistant-run-id="${steered.runId}"][data-assistant-dispatch="completed"]`).waitFor();
    const steeredParts = await shownParts(CURRENT);
    const bubble = steeredParts.indexOf("Keep it short.");
    assert.ok(steeredParts.slice(0, bubble).some((text) => text.startsWith(GROWN)), steeredParts.join(" | "));
    await page.reload();
    await expect.poll(() => shownParts(CURRENT)).toEqual(steeredParts);

    // 停止 cuts the text of the third Run.
    const stopped = await send(page, MESSAGE);
    const releaseStopped = holdStream();
    await expect(current.locator("[data-work-note]")).toHaveText([GROWN]);
    await page.getByRole("button", { name: "停止", exact: true }).click();
    const stoppedParts = [GROWN, CANCELLED_SENTENCE];
    await expect.poll(() => shownParts(CURRENT)).toEqual(stoppedParts);
    await releaseStopped();
    await page.reload();
    await expect.poll(() => shownParts(CURRENT)).toEqual(stoppedParts);
    assert.deepEqual(await shownParts(`[data-assistant-history-run="${steered.runId}"]`), steeredParts);
    await page.locator("[data-assistant-new-conversation]").click();
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await page.locator("[data-assistant-conversation-history]").click();
    await page.locator(`[data-assistant-conversation-entry="${stopped.conversationId}"]`).click();
    await expect.poll(() => shownParts(CURRENT)).toEqual(stoppedParts);
    assert.deepEqual(await shownParts(`[data-assistant-history-run="${steered.runId}"]`), steeredParts);
    assert.equal(stopped.conversationId, steered.conversationId);
    assert.deepEqual(errors, []);

    await assertProjectReceipts([setup.projectId], { projects: 1, receipts: { createProject: 1, updateProjectAssistance: 1,
      createVolume: 1, createChapter: 1, applyAuthorEdit: 1, createAgentRun: 3, steerAgentRun: 1, cancelAgentRun: 1 } });
  } finally {
    for (const close of started.reverse()) await close();
  }
}

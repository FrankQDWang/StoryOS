import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext } from "playwright";
import { expect } from "playwright/test";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { USER_A, drainLeftoverWork, prepare, settleRun } from "./acceptance.ts";
import { startStoryOSServer, stopStoryOSServer } from "./node-integration.ts";
import { send } from "./production-project-conversations-command.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));

/**
 * ADR 0170: the assistant suggests a replacement in the whole manuscript with one card. The author puts one place on the
 * other side in the drawer, replaces, takes it back with 撤销, and the card and its choice are there after a reload.
 */
export async function verifyProductionReplacementJourney(context: BrowserContext): Promise<void> {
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
    await drainLeftoverWork();
    const setup = await prepare(server.baseUrl, "018f0000-0000-7001-8000-000000274400", "Replacement journey", "2744a");
    await page.goto(`${server.baseUrl}/projects/${setup.projectId}`);
    await page.locator(`button[data-chapter-id="${setup.chapterId}"]`).click();
    await page.locator('[data-assistant-availability="available"]').waitFor();
    const editor = page.locator(".ProseMirror");
    await editor.click();
    await page.keyboard.insertText("林舟推开门。小舟说，小舟靠岸了。");
    const saved = page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]');
    const text = async () => (await getChapter({ baseUrl: server.baseUrl, ...setup })).chapter.current_revision;
    await expect.poll(async () => (await text()).body).toBe("林舟推开门。小舟说，小舟靠岸了。");
    await saved.waitFor();
    const block = (await text()).blocks[0]!.manuscript_block_id;

    const { runId } = await send(page, `SCRIPT:propose_replacement ${JSON.stringify({ summary: "全书找到两种叫法。", note: null, pairs: [
      { text: "林舟", replacement: "林晚", places: null },
      { text: "小舟", replacement: "小晚", places: { change: [{ block_id: block, match: 1 }], keep: [{ block_id: block, match: 2, reason: "说的是船" }], unsure: [] } },
    ] })}`);
    assert.equal((await settleRun(server.baseUrl, setup, runId)).status, "completed");
    const card = page.locator("[data-replacement-card]");
    await expect(card.locator("li")).toHaveText(["林舟林晚1 处", "小舟小晚1 处"]);
    await expect(card.locator("p")).toHaveText("1 章，要换 2 处。1 处不换。");

    await card.locator("[data-replacement-each]").click();
    const drawer = page.locator('[data-manuscript-drawer="assistant"]');
    await drawer.locator('[data-replacement-part="keep"]').getByRole("button", { name: "换", exact: true }).click();
    await expect(drawer.locator("footer")).toHaveText("要换 3 处替换 3 处");
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await card.locator("[data-replacement-press]").click();
    await expect(card.locator("p")).toHaveText("已替换 3 处。");
    await expect(editor).toHaveText("林晚推开门。小晚说，小晚靠岸了。");
    await expect.poll(async () => (await text()).body).toBe("林晚推开门。小晚说，小晚靠岸了。");
    await card.locator("[data-replacement-undo]").click();
    await expect(card.locator("p")).toHaveText("1 章，要换 3 处。");
    await expect.poll(async () => (await text()).body).toBe("林舟推开门。小舟说，小舟靠岸了。");
    await saved.waitFor();

    await page.reload();
    await expect(card.locator("p")).toHaveText("1 章，要换 3 处。");
    await card.locator("[data-replacement-refuse]").click();
    await expect(card.locator("p")).toHaveText("没有替换。");
    await expect(card.locator("button")).toHaveCount(0);
    assert.deepEqual(errors, []);
  } finally {
    for (const close of started.reverse()) await close();
  }
}

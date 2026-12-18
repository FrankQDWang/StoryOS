// The Web Client case of the live run of #2369: one Run of the author in the Web Client of the local release package
// with the real model, in the Project of the run. The memory line shows below the answer, and a press on the used
// entry opens the settings card with the landing mark on its sentence. Two pictures at 1440 x 860.
//
// STORYOS_LIVE_ROOT=<checkout> node web-case.ts <Server URL> <output directory>
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.env.STORYOS_LIVE_ROOT ?? "";
assert.ok(root, "STORYOS_LIVE_ROOT is necessary");
const { chromium } = await import(`${root}/apps/web/node_modules/playwright/index.mjs`);
const [baseUrl = "", outDir = ""] = process.argv.slice(2);
const { projectId } = JSON.parse(readFileSync(join(outDir, "project.json"), "utf8")) as { projectId: string };
// A rehearsal on the Host fake gives its own script line as the question.
const QUESTION = process.env.STORYOS_LIVE_QUESTION ?? "第五章那封信，写信的人到底是谁？我有点记不清了。";
const log: string[] = [];
const note = (line: string) => { log.push(`${new Date().toISOString()} ${line}`); console.log(line); };

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 860 } });
  await context.addCookies([{ name: "storyos_session", value: "session-a", url: `${baseUrl}/`, httpOnly: true,
    sameSite: "Strict" }]);
  const page = await context.newPage();
  await page.goto(`${baseUrl}/projects/${projectId}`);
  const composer = page.locator('textarea[name="assistant-message"]');
  await composer.waitFor({ timeout: 60_000 });
  await page.locator('[data-assistant-availability="available"]').waitFor({ timeout: 60_000 });
  await composer.fill(QUESTION);
  await composer.press("Enter");
  note("message sent");
  const turn = page.locator("[data-assistant-current-run]");
  const line = turn.locator(".memory-line-sum");
  await line.waitFor({ timeout: 10 * 60_000 });
  const lineText = await line.textContent();
  note(`memory line: ${lineText}`);
  await page.screenshot({ path: join(outDir, "web-1-memory-line-1440.png") });
  const count = turn.locator("[data-memory-line-count]");
  if (await count.count() > 0) await count.click();
  const link = turn.locator("button[data-memory-line-entry]").first();
  await link.click();
  const mark = page.locator("[data-landing-sentence]");
  await mark.waitFor({ timeout: 30_000 });
  const marked = await mark.textContent();
  note(`marked sentence: ${marked}`);
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(outDir, "web-2-marked-sentence-1440.png") });
  writeFileSync(join(outDir, "web-case.json"), `${JSON.stringify({ question: QUESTION, line: lineText, marked,
    run_id: await page.locator("#writing-assistant-panel").getAttribute("data-assistant-run-id") }, null, 2)}\n`);
} finally {
  writeFileSync(join(outDir, "web-case.log"), `${log.join("\n")}\n`);
  await browser.close();
}

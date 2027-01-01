import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext } from "playwright";
import { expect } from "playwright/test";

import { USER_A, prepare } from "./acceptance.ts";
import { startStoryOSServer, stopStoryOSServer } from "./node-integration.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const TITLE = "First frame of the colours";

/** The look that a frame shows, the ground of the page in the built style sheet, the font, and the text size. */
const SAMPLE = `JSON.stringify([document.documentElement.dataset.look, getComputedStyle(document.body).backgroundColor,
  document.documentElement.dataset.font, document.documentElement.dataset.textSize])`;

/**
 * The first frame of a page load has the look that the author chose, or the one of the system, and the font and the text
 * size, before a Project opens: on the home page with its list and the form of a new Project, and on the page with no
 * answer of the Server. In a Project, a font of the Server loads only after its choice, and under the policy of the page.
 */
export async function verifyProductionFirstFrame(context: BrowserContext): Promise<void> {
  const { server, baseUrl } = await startStoryOSServer({ repositoryRoot, sessions: { "session-a": USER_A },
    serverBinary: join(repositoryRoot, "target/release-package/storyos-server") });
  try {
    const { projectId } = await prepare(baseUrl, "018f0000-0000-7001-8000-000000275400", TITLE, "2754a");
    const load = async (answers: boolean, system: "light" | "dark", kept: string | undefined) => {
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(10_000);
        await page.emulateMedia({ colorScheme: system });
        // Without the block of the first frame, a frame comes in this time. No event tells that no frame comes.
        await page.route("**/assets/appearance-*.js", async (route) => {
          await new Promise((resolve) => { setTimeout(resolve, 200); });
          await route.continue();
        });
        if (!answers) await page.route("**/api/**", (route) => route.abort("failed"));
        await page.addInitScript((choice) => {
          if (choice === undefined) localStorage.removeItem("colours");
          else localStorage.setItem("colours", choice);
          localStorage.setItem("font", "kai");
          localStorage.setItem("text-size", "larger");
        }, kept);
        await page.addInitScript(`requestAnimationFrame(() => { document.documentElement.dataset.firstFrame = ${SAMPLE}; });`);
        await page.goto(baseUrl);
        if (answers) {
          await expect(page.locator(".project-list")).toContainText(TITLE);
          await expect(page.locator(".project-create")).toBeVisible();
        } else await expect(page.getByRole("heading", { name: "StoryOS 无法安全启动" })).toBeVisible();
        const first = page.locator("html[data-first-frame]");
        await first.waitFor();
        const frames = [await first.getAttribute("data-first-frame"), await page.evaluate<string>(SAMPLE)];
        assert.equal(frames[0], frames[1]);
        const [look, ground, ...text] = JSON.parse(frames[1]!) as string[];
        assert.deepEqual(text, ["kai", "larger"]);
        return [look, ground];
      } finally {
        await page.close();
      }
    };
    for (const answers of [true, false]) {
      const [night, day, system] = [await load(answers, "light", "moon paper moon"),
        await load(answers, "dark", "folio folio ink"), await load(answers, "dark", "auto paper moon")];
      assert.deepEqual([night[0], day[0], system], ["moon", "folio", night]);
      assert.notEqual(night[1], day[1]);
    }
    await showTheDropUntilThePage(context, `${baseUrl}/projects/${projectId}`);
    await chooseFontOfTheServer(context, `${baseUrl}/projects/${projectId}`);
  } finally {
    await stopStoryOSServer(server);
  }
}

/** A page load shows the drop with no word, until the page is there. */
async function showTheDropUntilThePage(context: BrowserContext, address: string): Promise<void> {
  const page = await context.newPage();
  try {
    page.setDefaultTimeout(10_000);
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/**", async (route) => { await held; await route.continue(); });
    const asked = page.waitForRequest("**/api/**");
    await page.goto(address);
    await asked;
    const drop = page.getByRole("img", { name: "正在打开" });
    await expect(drop).toBeVisible();
    assert.equal((await page.locator("body").innerText()).trim(), "");
    release();
    await page.locator(".editor-panel h2").waitFor();
    await expect(drop).toBeHidden();
  } finally {
    await page.close();
  }
}

async function chooseFontOfTheServer(context: BrowserContext, address: string): Promise<void> {
  const page = await context.newPage();
  try {
    page.setDefaultTimeout(10_000);
    const fonts: string[] = [];
    const refused: string[] = [];
    page.on("request", (request) => { if (/\.woff2$|\/wenkai-/u.test(request.url())) fonts.push(request.url()); });
    page.on("console", (message) => { if (message.text().includes("Content Security Policy")) refused.push(message.text()); });
    await page.goto(address);
    const title = page.locator(".editor-panel h2");
    await title.waitFor();
    await page.locator("[data-look-switch]").click();
    await expect(page.locator('[data-choice="wenkai"]')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    assert.deepEqual(fonts, []);
    const piece = page.waitForResponse((response) => response.url().endsWith(".woff2"));
    await page.locator('[data-choice="wenkai"]').click();
    const answer = await piece;
    assert.deepEqual([answer.status(), answer.headers()["content-type"], new URL(answer.url()).origin],
      [200, "font/woff2", new URL(address).origin]);
    // The browser shows the title with a piece of the font, and not with the next font of the value.
    await expect.poll(() => page.evaluate(() => [...document.fonts].some((face) => face.family.includes("storyos-wenkai")
      && face.status === "loaded"))).toBe(true);
    assert.deepEqual(refused, []);
  } finally {
    await page.close();
  }
}

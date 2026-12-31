import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext } from "playwright";
import { expect } from "playwright/test";

import { USER_A, prepare } from "./acceptance.ts";
import { startStoryOSServer, stopStoryOSServer } from "./node-integration.ts";
import { shownColours } from "./shown-colours.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const TITLE = "First frame of the colours";

/** The set that a frame shows, and the ground of the page in the built style sheet. */
const SAMPLE = `JSON.stringify([(${shownColours})(), getComputedStyle(document.body).backgroundColor])`;

/**
 * The first frame of a page load has the colours that the author chose, or the ones of the system, before a Project
 * opens: on the home page with its list and the form of a new Project, and on the page with no answer of the Server.
 */
export async function verifyProductionFirstFrame(context: BrowserContext): Promise<void> {
  const { server, baseUrl } = await startStoryOSServer({ repositoryRoot, sessions: { "session-a": USER_A },
    serverBinary: join(repositoryRoot, "target/release-package/storyos-server") });
  try {
    await prepare(baseUrl, "018f0000-0000-7001-8000-000000275400", TITLE, "2754a");
    const load = async (answers: boolean, system: "light" | "dark", kept: "light" | "dark" | undefined) => {
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(10_000);
        await page.emulateMedia({ colorScheme: system });
        // Without the block of the first frame, a frame comes in this time. No event tells that no frame comes.
        await page.route("**/assets/colours-*.js", async (route) => {
          await new Promise((resolve) => { setTimeout(resolve, 200); });
          await route.continue();
        });
        if (!answers) await page.route("**/api/**", (route) => route.abort("failed"));
        await page.addInitScript((choice) => {
          if (choice === undefined) localStorage.removeItem("colours");
          else localStorage.setItem("colours", choice);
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
        return JSON.parse(frames[1]!) as [set: string, ground: string];
      } finally {
        await page.close();
      }
    };
    for (const answers of [true, false]) {
      const [dark, light, system] = [await load(answers, "light", "dark"), await load(answers, "dark", "light"),
        await load(answers, "dark", undefined)];
      assert.deepEqual([dark[0], light[0], system], ["dark", "light", dark]);
      assert.notEqual(dark[1], light[1]);
    }
  } finally {
    await stopStoryOSServer(server);
  }
}

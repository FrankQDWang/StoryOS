import assert from "node:assert/strict";
import type { BrowserContext, Cookie, Page } from "playwright";
import { expect } from "playwright/test";

import { manuscriptBody as visibleChapterBody } from "./manuscript-surface.ts";
import { queryStoryOSPostgres as queryPostgres } from "./node-integration";
import { assertProjectReceipts } from "./project-receipts.ts";
import { openEmptyProjectPage } from "./empty-project.ts";

const USER = "018f0000-0000-7001-8000-000000000001";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MANUSCRIPT_EDITOR = "[data-manuscript-editor]";
const MANUSCRIPT_EDITABLE = "[data-manuscript-editor][contenteditable='true']";

async function sessionId(page: Page, projectId: string): Promise<string> {
  const value = await page.evaluate((key) => localStorage.getItem(key),
    `active_session:${USER}:${projectId}`);
  assert.ok(value !== null && UUID.test(value), "the production Editor Session must exist");
  return value;
}

async function manuscriptBody(page: Page): Promise<string> {
  return page.locator(MANUSCRIPT_EDITOR).evaluate(visibleChapterBody);
}

async function clientSessionCookie(
  context: BrowserContext, origin: string,
): Promise<Cookie | undefined> {
  const matches = (await context.cookies(`${origin}/`))
    .filter((cookie) => cookie.name === "storyos_session");
  assert.ok(matches.length <= 1, "the browser holds at most one storyos_session cookie");
  return matches[0];
}

function assertIssuedSessionCookie(cookie: Cookie | undefined): void {
  assert.ok(cookie, "the printed-origin HTML GET must issue storyos_session");
  assert.deepEqual({
    httpOnly: cookie.httpOnly,
    name: cookie.name,
    path: cookie.path,
    sameSite: cookie.sameSite,
    secure: cookie.secure,
    value: cookie.value,
  }, {
    httpOnly: true,
    name: "storyos_session",
    path: "/",
    sameSite: "Strict",
    secure: false,
    value: "session-a",
  });
}

async function replaceAndSave(page: Page, text: string): Promise<void> {
  const settled = page.waitForResponse((response) =>
    response.url().endsWith("/manuscript/author-edits") && response.request().method() === "POST");
  const editor = page.locator(MANUSCRIPT_EDITABLE);
  await editor.click();
  await editor.press("ControlOrMeta+A");
  await page.keyboard.insertText(text);
  assert.equal((await settled).status(), 200);
  await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
  assert.equal(await manuscriptBody(page), text);
}

/** Focuses the editor with no click, moves the caret with `key`, types `text`, and waits for its automatic save. */
async function typeAndSave(page: Page, place: "start" | "end", text: string): Promise<void> {
  const settled = page.waitForResponse((response) =>
    response.url().endsWith("/manuscript/author-edits") && response.request().method() === "POST");
  const editor = page.locator(MANUSCRIPT_EDITABLE);
  await editor.focus();
  // A DOM selection puts the caret at the start or the end of the text, with no key that differs by platform. An editor that
  // opened just now can put its own caret back, so the caret must stay for two frames.
  await expect.poll(() => editor.evaluate(async (element, atStart) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(atStart);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    for (let frame = 0; frame < 2; frame += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
    const block = atStart ? element.firstElementChild : element.lastElementChild;
    const before = document.createRange();
    before.selectNodeContents(element);
    before.setEnd(selection.anchorNode!, selection.anchorOffset);
    return before.toString() === (atStart ? "" : element.textContent) && block !== null
      && (selection.anchorNode === element || block.contains(selection.anchorNode));
  }, place === "start")).toBe(true);
  const [first, ...rest] = text.split("\n");
  if (first) await page.keyboard.insertText(first);
  for (const line of rest) {
    await page.keyboard.press("Enter");
    if (line) await page.keyboard.insertText(line);
  }
  const response = await settled;
  assert.equal(response.status(), 200);
  const body: unknown = await response.json();
  assert.ok(typeof body === "object" && body !== null);
  assert.equal(Reflect.get(Reflect.get(body, "effect") ?? {}, "kind"), "authoritative_applied",
    "the automatic save must apply on the Server");
  await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
}

/** Clicks 在这里编辑 in a read-only page, and waits until the page edits (ADR 0166). */
async function editHere(page: Page): Promise<void> {
  await page.locator("[data-edit-here]").click();
  await page.locator(MANUSCRIPT_EDITABLE).waitFor();
  assert.equal(await page.locator("[data-read-only-line]").count(), 0);
}

export async function verifyProductionHostJourney(sharedContext: BrowserContext): Promise<void> {
  const configured = process.env.STORYOS_DEV_SERVER;
  assert.ok(configured, "run the production journey through the Project Scope verification entry");
  const server = new URL(configured);
  assert.ok(server.protocol === "http:" && server.hostname === "127.0.0.1"
    && server.port && server.pathname === "/" && !server.search && !server.hash
    && !server.username && !server.password, "the production fixture needs an exact loopback origin");
  const origin = server.origin;
  const browser = sharedContext.browser();
  assert.ok(browser, "the production cold-start journey needs an owned browser context");
  const context = await browser.newContext();
  const pages: Page[] = [];
  try {
    for (let index = 0; index < 3; index += 1) pages.push(await context.newPage());
    const [writer, observer, embedding] = pages;
    assert.ok(writer && observer && embedding);
    const errors: string[] = [];
    const requests: URL[] = [];
    for (const page of pages) {
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (request) => requests.push(new URL(request.url())));
    }
    assert.equal(await clientSessionCookie(context, origin), undefined);
    assert.equal((await writer.goto(`${origin}/`))?.status(), 200);
    assertIssuedSessionCookie(await clientSessionCookie(context, origin));
    await writer.locator('#app[data-boot-state="protected-ready"]').waitFor();
    assert.equal(await writer.evaluate(() => {
      try { document.createElement("div").innerHTML = "<p>blocked</p>"; return false; }
      catch (error) { return error instanceof TypeError; }
    }), true, "Chrome must enforce Trusted Types without a default policy");
    const blockedEmbedding = embedding.waitForEvent("console", {
      predicate: (message) => message.text().includes("frame-ancestors"),
    });
    await embedding.setContent(`<iframe src="${origin}/" title="blocked production frame"></iframe>`);
    await blockedEmbedding;
    assert.equal(await embedding.frameLocator("iframe").locator("#app").count(), 0);

    await openEmptyProjectPage(writer, origin, "Production host acceptance");
    const projectId = await writer.locator("[data-project-id]").getAttribute("data-project-id");
    assert.ok(projectId !== null && UUID.test(projectId));
    await writer.locator("[data-add-chapter]").click();
    await writer.locator("[data-create-volume-action]").click();
    await writer.locator('input[name="volume-title"]').fill("Production Volume");
    await writer.locator('input[name="volume-title"]').press("Enter");
    await writer.locator("[data-add-chapter]").click();
    await writer.locator('[data-chapter-placement="append"]').click();
    await writer.locator('input[name="chapter-title"]').fill("Production Chapter");
    await writer.locator('input[name="chapter-title"]').press("Enter");
    // A new Chapter takes letters before the Server has it, and a load needs it there. This line shows after its open.
    await writer.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    const projectUrl = `${origin}/projects/${projectId}`;
    assert.equal((await writer.goto(projectUrl))?.status(), 200);
    await writer.locator(MANUSCRIPT_EDITABLE).waitFor();
    const writerId = await sessionId(writer, projectId);
    await replaceAndSave(writer, "Saved through the production host.");
    await writer.locator('[data-activity-replay-generation="1"]').waitFor({ state: "attached" });
    await writer.reload();
    await writer.locator(MANUSCRIPT_EDITABLE).waitFor();
    assert.equal(await manuscriptBody(writer), "Saved through the production host.");
    assert.equal(await sessionId(writer, projectId), writerId);
    await writer.locator('[data-activity-replay-generation="1"]').waitFor({ state: "attached" });
    await queryPostgres(`
      INSERT INTO storyos.replay_generations (owner_user_id, project_id, replay_generation)
      VALUES ('${USER}'::uuid, '${projectId}'::uuid, 2)
      ON CONFLICT DO NOTHING;
      INSERT INTO storyos.replay_floors
        (owner_user_id, project_id, replay_generation, floor_position)
      VALUES ('${USER}'::uuid, '${projectId}'::uuid, 2, 0)
      ON CONFLICT DO NOTHING`);
    await replaceAndSave(writer, "Saved after replay generation two.");
    await writer.locator(
      '[data-activity-resync="applied"][data-activity-replay-generation="2"]',
    ).waitFor({ state: "attached" });
    assert.equal(await manuscriptBody(writer), "Saved after replay generation two.");

    // Page 1 adds a second block before page 2 opens the Project.
    await typeAndSave(writer, "end", "\nThe second block of page one.");
    assert.equal(await manuscriptBody(writer),
      "Saved after replay generation two.\nThe second block of page one.");

    // ADR 0166: page 2 opens the same Project and only shows it, until the author clicks 在这里编辑.
    assert.equal((await observer.goto(projectUrl))?.status(), 200);
    await observer.locator("[data-read-only-line]").waitFor();
    assert.equal(await observer.locator(MANUSCRIPT_EDITABLE).count(), 0);
    assert.equal(await manuscriptBody(observer), await manuscriptBody(writer));
    await editHere(observer);
    assert.equal(await sessionId(observer, projectId), writerId);
    await writer.locator("[data-read-only-line]").waitFor();
    assert.equal(await writer.locator(MANUSCRIPT_EDITABLE).count(), 0);
    await typeAndSave(observer, "start", "Page two: ");
    const afterPageTwo = "Page two: Saved after replay generation two.\nThe second block of page one.";
    // A reload of the page that edits keeps the edit, also while page 1 waits for it, and it never shows the line.
    await observer.addInitScript(() => {
      new MutationObserver(() => {
        if (document.querySelector("[data-read-only-line]") !== null) document.documentElement.dataset.sawLine = "";
      }).observe(document, { childList: true, subtree: true });
    });
    await observer.reload();
    await observer.locator(MANUSCRIPT_EDITABLE).waitFor();
    assert.equal(await observer.locator("html[data-saw-line]").count(), 0);
    assert.equal(await manuscriptBody(observer), afterPageTwo);

    // Page 1 takes the edit back while a save of page 2 did not arrive. It reads that text from the Journal and saves it.
    const count = async (result: string) => Number(await queryPostgres(`SELECT count(*)::text
      FROM storyos.domain_receipts WHERE project_id = '${projectId}'::uuid AND command_kind = 'applyAuthorEdit'
      AND result_kind ${result}`));
    const before = await count("= 'authoritative_applied'");
    const held = new Promise<() => Promise<void>>((resolve) => {
      void observer.route("**/manuscript/author-edits", (route) => { resolve(() => route.continue()); }, { times: 1 });
    });
    await observer.locator(MANUSCRIPT_EDITABLE).focus();
    await observer.keyboard.insertText("New. ");
    const land = await held;
    const typed = await manuscriptBody(observer);
    assert.ok(typed.includes("New. ") && typed.replace("New. ", "") === afterPageTwo);
    await editHere(writer);
    await writer.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    assert.equal(await manuscriptBody(writer), typed);
    await observer.locator("[data-read-only-line]").waitFor();
    // The request of page 2 arrives late, and the Server does not save the text again.
    const landed = observer.waitForResponse((response) => response.url().endsWith("/manuscript/author-edits"));
    await land();
    assert.equal((await landed).status(), 200);
    assert.equal(await count("= 'authoritative_applied'"), before + 1);
    await typeAndSave(writer, "end", " Page one again.");

    // Page 1 closes, and page 2 edits with no act of the author.
    await writer.close();
    await observer.locator(MANUSCRIPT_EDITABLE).waitFor();
    assert.equal(await manuscriptBody(observer), `${typed} Page one again.`);
    await typeAndSave(observer, "start", "Two: ");
    await observer.reload();
    await observer.locator(MANUSCRIPT_EDITABLE).waitFor();
    assert.equal(await manuscriptBody(observer), `Two: ${typed} Page one again.`);

    // Page 2 goes back to the list, and page 3 edits. The click of page 2 on the Project does not take the edit.
    const listed = observer.locator(`button[data-open][data-project-id="${projectId}"]`);
    await observer.goto(`${origin}/`);
    await listed.click();
    await observer.locator(MANUSCRIPT_EDITABLE).waitFor();
    await Promise.all([observer.waitForEvent("load"), observer.goBack()]);
    const third = await context.newPage();
    assert.equal((await third.goto(projectUrl))?.status(), 200);
    await third.locator(MANUSCRIPT_EDITABLE).waitFor();
    await listed.click();
    await observer.locator("[data-read-only-line]").waitFor();
    assert.equal(await third.locator("[data-read-only-line]").count(), 0);
    // The editor can send a typed line feed and the text after it in one or two Author Edits, so the count of that
    // kind comes from the store. Each applied Author Edit, the Volume, and the Chapter is one author action.
    const [applied, conflicted] = [await count("= 'authoritative_applied'"), await count("= 'conflicted'")];
    assert.ok(applied >= 6 && conflicted === 0);
    await assertProjectReceipts([projectId], { projects: 1, receipts: { createProject: 1, createVolume: 1,
      createChapter: 1, applyAuthorEdit: applied + conflicted }, authorActions: applied + 2 });
    assert.deepEqual(errors, []);
    assert.ok(requests.length > 0 && requests.every((url) => url.origin === origin));
    assert.ok(requests.some((url) => url.pathname.startsWith("/assets/")));
    assert.ok(requests.every((url) => !url.pathname.startsWith("/@vite/")));
  } finally {
    await context.close();
  }
}

/**
 * Two browsers of one author (ADR 0166). Page 1 has unsent text on Chapter A, and page 2 writes on A and then selects
 * Chapter B. A new load of page 1 opens B, shows its text in 本地恢复内容, and does not
 * set Chapter A current.
 *
 * With `held` "response" (#1972), the Server applies the Author Edit of page 1, page 1 gets no response, and page 1
 * leaves its document, so the group has an unknown result. The new load of page 1 sends the same request again first, settles the
 * group, and opens Chapter B with no row. Page 1 then selects Chapter A, which has the text, and types on it.
 */
export async function verifyProductionChapterSwitchLoad(sharedContext: BrowserContext,
  held: "clock" | "response" = "clock"): Promise<void> {
  const configured = process.env.STORYOS_DEV_SERVER;
  assert.ok(configured, "run the production journey through the Project Scope verification entry");
  const origin = new URL(configured).origin;
  const browser = sharedContext.browser();
  assert.ok(browser, "the production journey needs an owned browser context");
  // Page 1 has its own browser context, so the paused clock that keeps its text unsent stops no timer of page 2.
  const context = await browser.newContext();
  const late = await browser.newContext();
  try {
    await late.clock.install();
    const observer = await context.newPage();
    const writer = await late.newPage();
    const errors: string[] = [];
    for (const page of [observer, writer]) {
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (error) => errors.push(error.message));
    }
    assert.equal((await observer.goto(`${origin}/`))?.status(), 200);
    await observer.locator('#app[data-boot-state="protected-ready"]').waitFor();
    await openEmptyProjectPage(observer, origin, "Chapter switch at a load");
    const projectId = await observer.locator("[data-project-id]").getAttribute("data-project-id");
    assert.ok(projectId !== null && UUID.test(projectId));
    await observer.locator("[data-add-chapter]").click();
    await observer.locator("[data-create-volume-action]").click();
    await observer.locator('input[name="volume-title"]').fill("Switch Volume");
    await observer.locator('input[name="volume-title"]').press("Enter");
    const addChapter = async (title: string) => {
      await observer.locator("[data-add-chapter]").click();
      await observer.locator('[data-chapter-placement="append"]').click();
      await observer.locator('input[name="chapter-title"]').fill(title);
      await observer.locator('input[name="chapter-title"]').press("Enter");
    };
    await addChapter("Chapter A");
    await observer.locator(MANUSCRIPT_EDITABLE).waitFor();
    await typeAndSave(observer, "end", "The first block.\nThe second block.");

    assert.equal((await writer.goto(`${origin}/projects/${projectId}`))?.status(), 200);
    await writer.locator(MANUSCRIPT_EDITABLE).waitFor();
    assert.equal(await manuscriptBody(writer), "The first block.\nThe second block.");
    // The pause moves the clock of page 1 only a little, so page 1 sees no time of the Server as late.
    if (held === "clock") await late.clock.pauseAt(Date.now() + 100);
    // With "response", the Author Edit goes to the Server and its response does not come back to page 1.
    let resolveHeld = () => {};
    const requestHeld = new Promise<void>((resolve) => { resolveHeld = resolve; });
    if (held === "response") {
      await writer.route("**/manuscript/author-edits", async (route) => {
        assert.equal((await route.fetch()).status(), 200);
        resolveHeld();
      });
    }
    await writer.locator(MANUSCRIPT_EDITABLE).focus();
    await writer.locator(MANUSCRIPT_EDITABLE).evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    // Page 1 types on the second block, and page 2 types on the first block (only with the clock pause).
    await writer.keyboard.insertText(" Unsent on page one.");
    await writer.locator('[data-save-state="saving"][data-unsettled-intent-count="1"]').waitFor();
    if (held === "response") {
      await requestHeld;
      // Page 1 leaves its document while its request has no response.
      await writer.unrouteAll({ behavior: "ignoreErrors" });
      await writer.goto("about:blank");
    }

    if (held === "clock") await typeAndSave(observer, "start", "Later: ");
    // The new Chapter opens at once, so its creation makes it the Current Chapter (#1991).
    const selected = observer.waitForResponse((response) =>
      response.url().endsWith("/current-chapter") && response.request().method() === "PUT");
    await addChapter("Chapter B");
    assert.equal((await selected).status(), 200);

    // The commands of page 1 after this point.
    const commands: string[] = [];
    writer.on("request", (request) => {
      if (request.method() !== "GET") commands.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    if (held === "clock") await writer.reload();
    else assert.equal((await writer.goto(`${origin}/projects/${projectId}`))?.status(), 200);
    if (held === "clock") await late.clock.resume();
    // The load opens the Chapter that page 2 set current.
    await writer.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    assert.equal(await manuscriptBody(writer), "");
    // The unsent text waits for the open of its Chapter (ADR 0168).
    assert.deepEqual(await writer.locator("[data-local-recovery-text]").allTextContents(), []);
    // No page sets a Chapter current at a load. A save with no response goes again first, and then the Current Chapter
    // gets its new Editor Session.
    assert.deepEqual(commands, [...held === "clock" ? [] : [`POST /api/v1/projects/${projectId}/manuscript/author-edits`],
      `POST /api/v1/projects/${projectId}/editor-sessions`]);
    // The open of Chapter A keeps the text of page 2 and the unsent text (ADR 0107).
    const afterLoad = `${held === "clock" ? "Later: " : ""}The first block.\nThe second block. Unsent on page one.`;
    await writer.locator("button[data-chapter-id]", { hasText: "Chapter A" }).click();
    // The Arriving Chapter shows the same text before its switch ends, and the end of the switch can move the caret. So the
    // input waits for the end of the switch (ADR 0168).
    await writer.waitForFunction((expected) => {
      const status = document.querySelector('[data-save-state="saved"][data-unsettled-intent-count="0"]');
      const shown = [...document.querySelectorAll("[data-manuscript-editor] > p, [data-manuscript-editor] > h1")]
        .map((block) => block.textContent ?? "").join("\n");
      return status !== null && status.getAttribute("data-editor-failure") === ""
        && status.getAttribute("data-arrival-no-open-suggestion") === "" && shown === expected;
    }, afterLoad);
    await typeAndSave(writer, "end", " Typed after the load.");
    await writer.reload();
    await writer.locator(MANUSCRIPT_EDITABLE).waitFor();
    assert.equal(await manuscriptBody(writer), `${afterLoad} Typed after the load.`);
    // Each applied Author Edit, the Volume, each Chapter, and each Set Current Chapter is one author action.
    const count = async (result: string) => Number(await queryPostgres(`SELECT count(*)::text
      FROM storyos.domain_receipts WHERE project_id = '${projectId}'::uuid AND command_kind = 'applyAuthorEdit'
      AND result_kind ${result}`));
    const [applied, conflicted] = [await count("= 'authoritative_applied'"), await count("<> 'authoritative_applied'")];
    assert.ok(applied >= 3);
    await assertProjectReceipts([projectId], { projects: 1, receipts: { createProject: 1, createVolume: 1,
      createChapter: 2, setCurrentChapter: 2, applyAuthorEdit: applied + conflicted }, authorActions: applied + 5 });
    assert.deepEqual(errors, []);
  } finally {
    await late.close();
    await context.close();
  }
}

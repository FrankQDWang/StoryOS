import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "playwright/test";
import type { BrowserContext } from "playwright";
import { getAgentRun, getChapter, updateProjectAssistance }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ApplyAuthorEditResponse, CreateAgentRunResponse, UpdateProjectAssistanceRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { SECURITY_POLICY_REVISION, uuidV7 as id } from "../../src/client-identity.ts";
import { openEmptyProjectPage } from "./empty-project.ts";
import { runStoryOSWorker, sessionFetch } from "./node-integration.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const EDITABLE = '[data-manuscript-editor][contenteditable="true"]';
const SAVED = '[data-save-state="saved"][data-unsettled-intent-count="0"]';
const TEXTS = ["One.", "Two.", "Three.", "Four."];

/**
 * A new Project with the Blocks `TEXTS` and a removal candidate on the third Block, or a change candidate with
 * `propose_block`, through the real Server and Worker. `edits` gets each Author Edit of the page. With `unread`, the
 * reads of the open Proposals of the page get no answer until the test calls `answerReads`, so the page does not show
 * the candidate.
 */
async function openRemovalCandidate(context: BrowserContext, origin: string, title: string,
  { script = "remove_block", unread = false }: { script?: "remove_block" | "propose_block"; unread?: boolean } = {}) {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(origin);
  const projectId = await openEmptyProjectPage(page, origin, `${title} ${id()}`);
  const options = { baseUrl: origin, projectId, fetchImpl: sessionFetch(origin, "session-a") };
  const request: UpdateProjectAssistanceRequest = { command_schema: "storyos.command.update-project-assistance.request.v1",
    update_project_assistance_input: { availability: "available", expected_assistance_revision: "0",
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION, correlation_id: id() } };
  const key = id();
  await updateProjectAssistance({ ...options, request, idempotencyKey: key });
  await page.locator("[data-add-chapter]").click();
  await page.locator("[data-create-volume-action]").click();
  await page.locator('input[name="volume-title"]').fill("Volume");
  await page.locator('input[name="volume-title"]').press("Enter");
  let admitted: CreateAgentRunResponse | undefined;
  await page.route((url) => url.pathname.endsWith("/agent-runs"), async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    admitted = await response.json() as CreateAgentRunResponse;
    await route.fulfill({ response });
  });
  const edits: unknown[] = [];
  page.on("response", async (response) => {
    if (response.request().method() === "POST" && response.url().endsWith("/author-edits")) {
      edits.push({ status: response.status(), request: response.request().postDataJSON(),
        body: await response.json().catch(() => null) });
    }
  });
  await page.locator("[data-add-chapter]").click();
  await page.locator('[data-chapter-placement="append"]').click();
  await page.locator('input[name="chapter-title"]').fill("Chapter A");
  await page.locator('input[name="chapter-title"]').press("Enter");
  const chapterId = await page.locator("li[data-chapter-id]").filter({ hasText: "Chapter A" })
    .getAttribute("data-chapter-id");
  assert.ok(chapterId);
  const chapterBlocks = async () => (await getChapter({ ...options, chapterId })).chapter.current_revision.blocks
    .map((item) => item.text);
  await page.locator(EDITABLE).click();
  for (const [index, text] of TEXTS.entries()) {
    if (index > 0) await page.keyboard.press("Enter");
    await page.keyboard.insertText(text);
  }
  await expect.poll(chapterBlocks).toEqual(TEXTS);
  await page.locator(SAVED).waitFor();
  const third = (await getChapter({ ...options, chapterId })).chapter.current_revision.blocks[2]!.manuscript_block_id;
  let answerReads = () => {};
  if (unread) {
    const answered = new Promise<void>((resolve) => { answerReads = resolve; });
    await page.route((url) => /\/(open-proposals|proposals\/[^/]+)$/.test(url.pathname), async (route) => {
      if (route.request().method() === "GET") await answered;
      await route.continue();
    });
  }
  await page.locator('[data-assistant-availability="available"]').waitFor();
  await page.locator('[name="assistant-message"]').fill(`Change paragraph 3 SCRIPT:${script} ${third}`);
  await page.locator(".composer button.send-button").click();
  const run = () => admitted as CreateAgentRunResponse | undefined;
  await expect.poll(() => run()?.effect.kind).toBe("admitted");
  const effect = run()?.effect;
  assert.ok(effect?.kind === "admitted");
  const runId = effect.run_id;
  for (let attempt = 0; attempt < 8 && (await getAgentRun({ ...options, runId })).status !== "completed"; attempt++) {
    await runStoryOSWorker({ repositoryRoot, workerBinary: join(repositoryRoot, "target/release-package/storyos-worker"),
      args: ["--once"] });
  }
  assert.equal((await getAgentRun({ ...options, runId })).status, "completed");
  await expect(page.locator(".block-proposal")).toHaveCount(unread ? 0 : 1);
  return { page, projectId, edits, chapterBlocks, blocks: page.locator("[data-manuscript-editor] > p"), answerReads };
}

/**
 * The card of a paragraph and its keys next to an open candidate, with the real Server. An Author Edit that names a Block with
 * an open candidate gets `conflicted` with `proposal_head_present`, so its control is disabled and its key does nothing:
 * 上移, 首行空两格, ⌥⇧↑, and ⌘⌥1 of that Block, and 删除段落 of the Block after it. A move names the later Block of the two, so 下移 of
 * that Block names the Block after it: the Server applies it, and the candidate stays.
 */
export async function verifyProductionParagraphMenu(context: BrowserContext, origin: string) {
  const { page, edits, chapterBlocks, blocks } = await openRemovalCandidate(context, origin, "Paragraph menu");
  const rowsOf = async (index: number) => {
    await blocks.nth(index).hover();
    await page.locator("[data-paragraph-handle]").click();
    // The enabled controls. Each other control stays, disabled.
    const rows = await page.locator("[data-paragraph-menu] button:enabled").evaluateAll((controls) =>
      controls.map((control) => control.getAttribute("aria-label") ?? control.textContent));
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-paragraph-menu]")).toHaveCount(0);
    return rows;
  };
  expect({ candidate: await rowsOf(2), after: await rowsOf(3) })
    .toEqual({ candidate: ["下移", "添加到对话"], after: ["正文", "小标题", "首行空两格", "顶格", "上移", "添加到对话"] });
  edits.length = 0;
  await blocks.nth(2).click();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await page.keyboard.press("ControlOrMeta+Alt+1");
  // The keys change nothing on the page. The one edit after 下移 below proves that they sent no edit.
  expect({ shown: await blocks.allTextContents(), candidates: await page.locator(".block-proposal-removal").count() })
    .toEqual({ shown: TEXTS, candidates: 1 });
  await blocks.nth(2).hover();
  await page.locator("[data-paragraph-handle]").click();
  await page.locator('[data-paragraph-menu] [data-paragraph-action="down"]').click();
  const moved = ["One.", "Two.", "Four.", "Three."];
  await expect.poll(chapterBlocks).toEqual(moved);
  await page.locator(SAVED).waitFor();
  const effects = (edits as { body: ApplyAuthorEditResponse | null }[]).map((edit) => edit.body?.effect.kind);
  expect({ effects, shown: await blocks.allTextContents(),
    struck: await page.locator("[data-manuscript-editor] > p.block-proposal-removal-target").allTextContents() })
    .toEqual({ effects: ["authoritative_applied"], shown: moved, struck: ["Three."] });
  await page.close();
}

/**
 * A letter in a paragraph with an open candidate, with the real Server (ADR 0125): the editor sends no Author Edit, the
 * save state stays 已保存 (not 需要处理), and the card shows the reason. ⌘Z after 拒绝 gives the card back. After the next
 * 拒绝 a letter in that paragraph is stored.
 */
export async function verifyProductionCandidateInput(context: BrowserContext, origin: string) {
  const { page, edits, chapterBlocks, blocks } = await openRemovalCandidate(context, origin, "Candidate input");
  const card = page.locator(".block-proposal-removal");
  // The save of a letter in another paragraph waits while the author types in the paragraph of the candidate (#2358).
  // The card stays (#2561).
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let heldSaves = 0;
  await page.route("**/manuscript/author-edits", async (route) => { heldSaves += 1; await held; await route.continue(); });
  const typedFrom = edits.length;
  await blocks.nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type("y");
  await expect.poll(() => heldSaves).toBe(1);
  await expect(card).toHaveCount(1);
  await blocks.nth(2).click();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  const during = await blocks.allTextContents();
  release();
  await expect(card.locator("[data-proposal-input-refused]")).toHaveText("请先接受或拒绝。");
  await page.locator(SAVED).waitFor();
  await page.unroute("**/manuscript/author-edits");
  const saved = ["One.", "Two.y", "Three.", "Four."];
  const effects = () => (edits as { body: ApplyAuthorEditResponse | null }[]).map((edit) => edit.body?.effect.kind);
  expect({ during, effects: effects().slice(typedFrom), shown: await blocks.allTextContents(), stored: await chapterBlocks(),
    cards: await card.count(), attention: await page.getByText("需要处理").count() })
    .toEqual({ during: saved, effects: ["authoritative_applied"], shown: saved, stored: saved, cards: 1, attention: 0 });

  // The card goes at the click, and the editor takes input after the answer.
  const reject = async () => {
    const rejected = page.waitForResponse((response) => response.request().method() === "POST"
      && response.url().endsWith("/rejections"));
    await card.locator("button[data-proposal-reject]").click();
    assert.equal((await rejected).status(), 200);
    await expect(card).toHaveCount(0);
    await expect(page.locator(EDITABLE)).toBeVisible();
  };
  await reject();
  // ⌘Z gives the card back, and 拒绝 works on its new Revision (#2563).
  const undone = page.waitForResponse((response) => response.request().method() === "POST"
    && response.url().endsWith("/author-actions/undo"));
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal((await undone).status(), 200);
  await expect(card.locator("button:enabled")).toHaveText(["接受", "拒绝"]);
  expect(await blocks.allTextContents()).toEqual(saved);
  await reject();
  edits.length = 0;
  await blocks.nth(2).click();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  const typed = ["One.", "Two.y", "Three.x", "Four."];
  await expect.poll(chapterBlocks).toEqual(typed);
  await page.locator(SAVED).waitFor();
  expect({ effects: effects(), shown: await blocks.allTextContents() })
    .toEqual({ effects: ["authoritative_applied"], shown: typed });
  await page.close();
}

/**
 * A letter in the Chapter, a letter in a candidate and its undo, and a letter in the candidate, a pause, and
 * its deletion, with the real Server (ADR 0150). ⌘Z gives the letter back, the next one takes it away, and the third one
 * takes the letter of the Chapter back.
 */
export async function verifyProductionCandidateUndo(context: BrowserContext, origin: string) {
  const { page, edits, chapterBlocks, blocks } = await openRemovalCandidate(context, origin, "Candidate undo",
    { script: "propose_block" });
  const candidate = page.locator(".block-proposal-text");
  const text = await candidate.textContent();
  assert.ok(text);
  edits.length = 0;
  const saved = async (count: number, shown: string) => {
    await expect.poll(() => edits.length).toBe(count);
    await page.locator(SAVED).waitFor();
    await expect(candidate).toHaveText(shown);
  };
  await blocks.nth(0).click();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  await saved(1, text);
  await candidate.click();
  await page.keyboard.press("End");
  await page.keyboard.type("y");
  await saved(2, `${text}y`);
  await page.keyboard.press("ControlOrMeta+z");
  await saved(3, text);
  await candidate.click();
  await page.keyboard.press("End");
  await page.keyboard.type("z");
  await saved(4, `${text}z`);
  // This pause ends the undo step of the letter on each host (ADR 0151).
  await page.waitForTimeout(600);
  await page.keyboard.press("Backspace");
  await saved(5, text);
  await page.keyboard.press("ControlOrMeta+z");
  await saved(6, `${text}z`);
  await page.keyboard.press("ControlOrMeta+z");
  await saved(7, text);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(chapterBlocks).toEqual(TEXTS);
  await saved(8, text);
  expect(await blocks.allTextContents()).toEqual(TEXTS);
  const sent = (edits as { request: { compensated_source_sequence?: string }; body: ApplyAuthorEditResponse | null }[])
    .map(({ request, body }) => ({ names: request.compensated_source_sequence, kind: body?.effect.kind,
      action: body?.effect.kind === "proposal_revised" || body?.effect.kind === "authoritative_applied"
        ? body.effect.author_action_sequence : undefined }));
  expect(sent.map(({ names, kind }) => [names, kind])).toEqual([[undefined, "authoritative_applied"],
    [undefined, "proposal_revised"], [sent[1]!.action, "proposal_revised"], [undefined, "proposal_revised"],
    [undefined, "proposal_revised"], [sent[4]!.action, "proposal_revised"], [sent[3]!.action, "proposal_revised"],
    [sent[0]!.action, "authoritative_applied"]]);
  await page.close();
}

/**
 * A letter in another paragraph between the press of 接受 and its answer, with the real Server (ADR 0123). The
 * letter goes to the Server after the answer, in the same editor part. The first ⌘Z takes the letter back, and the second
 * one takes the 接受 back. A reload shows the same text and the card.
 */
export async function verifyProductionAcceptTyping(context: BrowserContext, origin: string) {
  const { page, edits, chapterBlocks, blocks } = await openRemovalCandidate(context, origin, "Accept typing",
    { script: "propose_block" });
  const card = page.locator(".block-proposal");
  const text = await page.locator(".block-proposal-text").textContent();
  assert.ok(text);
  edits.length = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let heldAnswers = 0;
  await page.route((url) => url.pathname.endsWith("/acceptances"), async (route) => {
    const response = await route.fetch();
    heldAnswers += 1;
    await held;
    await route.fulfill({ response });
  });
  const editor = await page.locator(EDITABLE).elementHandle();
  await card.locator("button[data-proposal-accept]").click();
  await expect.poll(() => heldAnswers).toBe(1);
  await blocks.nth(0).click();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  expect({ cards: await card.count(), first: await blocks.nth(0).textContent(),
    accepted: await page.locator("[data-accepted-text]").allTextContents(), sent: edits.length })
    .toEqual({ cards: 0, first: "One.x", accepted: [text], sent: 0 });
  release();
  const both = ["One.x", "Two.", text, "Four."];
  await expect.poll(chapterBlocks).toEqual(both);
  await page.locator(SAVED).waitFor();
  expect({ shown: await blocks.allTextContents(), same: await editor!.evaluate((element) => element.isConnected),
    caret: await page.evaluate(() => [getSelection()?.anchorNode?.textContent, getSelection()?.anchorOffset]) })
    .toEqual({ shown: both, same: true, caret: ["One.x", 5] });
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(chapterBlocks).toEqual(["One.", "Two.", text, "Four."]);
  await page.locator(SAVED).waitFor();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(chapterBlocks).toEqual(TEXTS);
  for (const reloads of [true, false]) {
    await expect(card.locator("button:enabled")).toHaveText(["接受", "拒绝"]);
    await page.locator(SAVED).waitFor();
    expect(await blocks.allTextContents()).toEqual(TEXTS);
    if (reloads) await page.reload();
  }
  await page.close();
}

/**
 * A letter in a paragraph with an open candidate that the page did not read, with the real Server, for a removal
 * candidate and a change candidate (ADR 0158). The Server refuses the Author Edit with `proposal_head_present`. The page
 * catches up: it shows the stored text and the card, the letter is in 本地恢复内容, and the save state is 已保存, not
 * 需要处理. After 拒绝 a letter in that paragraph is stored, and the recovery row stays after a Chapter switch.
 */
export async function verifyProductionCandidateConflict(context: BrowserContext, origin: string) {
  for (const script of ["remove_block", "propose_block"] as const) {
    const { page, edits, chapterBlocks, blocks, answerReads } = await openRemovalCandidate(context, origin,
      "Candidate conflict", { script, unread: true });
    const card = page.locator(".block-proposal");
    const kept = page.locator("[data-local-recovery] article");
    const typedFrom = edits.length;
    const refused = page.waitForResponse((response) => response.request().method() === "POST"
      && response.url().endsWith("/author-edits"));
    await blocks.nth(2).click();
    await page.keyboard.press("End");
    await page.keyboard.type("x");
    await refused.catch(async (error: unknown) => {
      throw new Error(`No Author Edit: ${JSON.stringify({ shown: await blocks.allTextContents(),
        cards: await card.count(), sentence: await page.locator("[data-proposal-input-refused]").allTextContents() })}`,
      { cause: error });
    });
    answerReads();
    await expect(card).toHaveCount(1);
    await page.locator(SAVED).waitFor();
    const effects = () => (edits as { body: ApplyAuthorEditResponse | null }[]).map((edit) =>
      edit.body?.effect.kind === "conflicted" ? `conflicted ${edit.body.effect.reason}` : edit.body?.effect.kind);
    expect({ effects: effects().slice(typedFrom), shown: await blocks.allTextContents(), stored: await chapterBlocks(),
      kept: await kept.locator("p").first().textContent(), text: await kept.locator("[data-local-recovery-text]")
        .allTextContents(), attention: await page.getByText("需要处理").count(),
      editable: await page.locator(EDITABLE).count() }).toEqual({ effects: ["conflicted proposal_head_present"],
      shown: TEXTS, stored: TEXTS, kept: "正文修改 · 这段有待处理的建议，未写入正文", text: ["Three.x"], attention: 0,
      editable: 1 });

    // The next edit in another paragraph is stored while the candidate is open.
    const nextFrom = edits.length;
    await blocks.nth(1).click();
    await page.keyboard.press("End");
    await page.keyboard.type("z");
    await expect.poll(chapterBlocks).toEqual(["One.", "Two.z", "Three.", "Four."]);
    await page.locator(SAVED).waitFor();
    expect(effects().slice(nextFrom)).toEqual(["authoritative_applied"]);

    const rejected = page.waitForResponse((response) => response.request().method() === "POST"
      && response.url().endsWith("/rejections"));
    await card.locator("button[data-proposal-reject]").click();
    assert.equal((await rejected).status(), 200);
    await expect(card).toHaveCount(0);
    edits.length = 0;
    await blocks.nth(2).click();
    await page.keyboard.press("End");
    await page.keyboard.type("y");
    const typed = ["One.", "Two.z", "Three.y", "Four."];
    await expect.poll(chapterBlocks).toEqual(typed);
    await page.locator(SAVED).waitFor();
    expect(effects()).toEqual(["authoritative_applied"]);

    // A Chapter switch after the recovery: the row stays.
    await page.locator("[data-add-chapter]").click();
    await page.locator('[data-chapter-placement="append"]').click();
    await page.locator('input[name="chapter-title"]').fill("Chapter B");
    await page.locator('input[name="chapter-title"]').press("Enter");
    await page.locator("li[data-chapter-id]").filter({ hasText: "Chapter B" }).locator("button[data-chapter-id]").click();
    await expect(page.locator(".editor-panel h2", { hasText: "Chapter B" })).toHaveCount(1);
    await page.locator("li[data-chapter-id]").filter({ hasText: "Chapter A" }).locator("button[data-chapter-id]").click();
    await expect(page.locator(".editor-panel h2", { hasText: "Chapter A" })).toHaveCount(1);
    await expect(blocks).toHaveText(typed);
    await expect(kept.locator("[data-local-recovery-text]")).toHaveText(["Three.x"]);
    await page.close();
  }
}

/**
 * 接受 on a card of an Arriving Chapter, before its open, with the real Server: the card and the accepted text show from the
 * copy of the page, the Acceptance goes after the open, and a reload shows the same.
 */
export async function verifyProductionAcceptBeforeOpen(context: BrowserContext, origin: string) {
  const { page, chapterBlocks, blocks } = await openRemovalCandidate(context, origin, "Accept before the open", { script: "propose_block" });
  const card = page.locator(".block-proposal");
  const text = await page.locator(".block-proposal-text").textContent();
  assert.ok(text);
  const row = (title: string) => page.locator("button[data-chapter-id]").filter({ hasText: title });
  await page.locator("[data-add-chapter]").click();
  await page.locator('[data-chapter-placement="append"]').click();
  await page.locator('input[name="chapter-title"]').fill("Chapter B");
  await page.locator('input[name="chapter-title"]').press("Enter");
  await expect(page.locator(".editor-panel h2")).toHaveText("第2章 Chapter B");
  await expect(page.locator('[data-arrival-no-open-suggestion=""]')).toHaveCount(1);
  await page.locator(EDITABLE).waitFor();
  await page.locator(SAVED).waitFor();

  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname.endsWith("/current-chapter"), async (route) => { await held; await route.continue(); });
  const sent: string[] = [];
  page.on("request", (sending) => {
    if (sending.method() !== "GET") sent.push(new URL(sending.url()).pathname.split("/").at(-1)!);
  });
  await row("Chapter A").click();
  await expect(card.locator("button:enabled")).toHaveText(["接受", "拒绝"]);
  await card.locator("button[data-proposal-accept]").click();
  await expect(page.locator("[data-accepted-text]")).toHaveText([text]);
  expect({ title: await page.locator(".editor-panel h2").textContent(), cards: await card.count(), stored: await chapterBlocks(),
    accepts: sent.filter((name) => name === "acceptances") })
    .toEqual({ title: "第1章 Chapter A", cards: 0, stored: TEXTS, accepts: [] });
  release();
  const after = ["One.", "Two.", text, "Four."];
  await expect.poll(chapterBlocks).toEqual(after);
  await page.locator(SAVED).waitFor();
  expect(sent.filter((name) => ["current-chapter", "acceptances"].includes(name))).toEqual(["current-chapter", "acceptances"]);
  for (const reloads of [true, false]) {
    await expect(page.locator(".editor-panel h2")).toHaveText("第1章 Chapter A");
    await expect(blocks).toHaveText(after);
    await expect(card).toHaveCount(0);
    if (reloads) await page.reload();
  }
  await page.close();
}

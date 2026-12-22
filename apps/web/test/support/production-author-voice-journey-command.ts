import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Locator, Page } from "playwright";
import { expect } from "playwright/test";

import { getChapter, getProposal } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { USER_A, drainLeftoverWork, prepare, settleRun } from "./acceptance.ts";
import { queryStoryOSPostgres, startStoryOSServer, stopStoryOSServer } from "./node-integration.ts";
import { selectThenType, send } from "./production-skill-journey-command.ts";
import { assertProjectReceipts } from "./project-receipts.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
// The Skill directory of the release package, which the distribution ships (S10-EVD-002).
const SKILLS = join(repositoryRoot, "target/release-package/skill-packages");
// Each text differs from the fixed candidate text of the fake model for its target Block in a few words.
const FIRST = "Guard the old narrator tone in this passage.";
const SECOND = "Keep the first block voice in this passage.";
// The fake model gives one candidate for each target Block of this request.
const REVISE = "Revise these passages: keep the voice.";
const CHECK = "这一章前后有没有矛盾？";
// The text answer of the fake model.
const ADVICE = "This passage is inspectable Host-fake advice. It is not Authoritative State.";
// The marks that the rule of the runs (S10-REQ-004) gives for each candidate: `【…】` is a mark, and `▏` is a tick.
const SHOWN = ["Guard the ▏narrator 【voic】e in this passage.", "Keep the 【second】 block voice in this passage."];
const TYPED = "Keep the 【second】 block voice in this passage【 now】.";
const CANDIDATE = "Guard the narrator voice in this passage.";
const EDITED = "Keep the second block voice in this passage now.";
const DECORATIONS = ".proposal-change-mark, .proposal-change-tick, .proposal-change-pair";

/** The row of each SkillPackage of the release package in the picker: the name and the Chinese name. */
const PACKAGED_SKILLS = [["conflict-check", "核对前后矛盾"], ["local-revision", "局部去机器腔"],
  ["scene-brief", "先对齐再动笔"]];

/**
 * The name of each SkillPackage of the directory, from the front matter of its `SKILL.md`. The directory has exactly
 * the packages of the tracked directory `skill-packages/` of the distribution.
 */
async function packagedSkills(): Promise<string[]> {
  const names = (await readdir(SKILLS, { withFileTypes: true })).filter((entry) => entry.isDirectory())
    .map((entry) => entry.name).sort();
  const tracked = execFileSync("git", ["ls-files", "skill-packages"], { cwd: repositoryRoot, encoding: "utf8" })
    .split("\n").filter(Boolean).map((path) => path.split("/")[1]!);
  assert.deepEqual(names, [...new Set(tracked)].sort());
  return Promise.all(names.map(async (name) => {
    const text = await readFile(join(SKILLS, name, "SKILL.md"), "utf8");
    return new RegExp("^name: (.+)$", "mu").exec(text.split("---")[1] ?? "")?.[1] ?? "";
  }));
}

/**
 * The text of one candidate in the notation of the fixture table of S10-REQ-004. A mark counts only when its text and
 * its underline are visible, and a tick only when its line has a visible area. Other decorations give `?`.
 */
function shown(candidate: Locator): Promise<string> {
  return candidate.locator(".block-proposal-text").evaluate((text) => {
    const clear = "rgba(0, 0, 0, 0)";
    // An element is visible when it has an area, it is not hidden, and it is not transparent.
    const visible = (element: Element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && style.visibility === "visible" && Number(style.opacity) > 0;
    };
    return Array.from(text.childNodes, (node) => {
      if (!(node instanceof Element)) return node.textContent ?? "";
      const style = getComputedStyle(node);
      if (node.matches(".proposal-change-tick")) {
        const line = node.querySelector(".proposal-change-tick-line");
        return line !== null && visible(line) && getComputedStyle(line).backgroundColor !== clear ? "▏" : "?";
      }
      if (node.matches(".proposal-change-mark")) {
        return visible(node) && style.color !== clear && style.textDecorationLine.includes("underline")
          && style.textDecorationColor !== clear ? `【${node.textContent}】` : "?";
      }
      return node.textContent ?? "";
    }).join("");
  });
}

/**
 * The text of each Block of the editor, and of each element in a Block or a candidate, that has a visible background,
 * in document order. A candidate and the line of a tick have their own colours, so they do not count.
 */
function paired(page: Page): Promise<string[]> {
  return page.locator("[data-manuscript-editor] > p, [data-manuscript-editor] p *:not(.proposal-change-tick-line)")
    .evaluateAll((elements) => elements.filter((element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.backgroundColor !== "rgba(0, 0, 0, 0)" && box.width > 0 && box.height > 0
        && style.visibility === "visible" && Number(style.opacity) > 0;
    }).map((element) => element.textContent ?? ""));
}

/** The author journey S10-JRN-001 (S10-EVD-003) on the packaged Server with the SkillPackages of the release package. */
export async function verifyProductionAuthorVoiceJourney(context: BrowserContext): Promise<void> {
  const started: (() => Promise<unknown>)[] = [];
  try {
    const server = await startStoryOSServer({ repositoryRoot, sessions: { "session-a": USER_A },
      serverBinary: join(repositoryRoot, "target/release-package/storyos-server"),
      extraEnv: { STORYOS_SKILLS_DIR: SKILLS } });
    started.push(() => stopStoryOSServer(server.server));
    const page = await context.newPage();
    started.push(() => page.close());
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(10_000);
    await page.setViewportSize({ width: 1487, height: 1058 });
    // Each `settleOnce` claims the oldest queued Run, so the Runs that earlier journeys left settle first.
    await drainLeftoverWork();
    const setup = await prepare(server.baseUrl, "018f0000-0000-7001-8000-0000005a0a00", "Author voice journey", "5a0a1");
    const chapter = () => getChapter({ baseUrl: server.baseUrl, projectId: setup.projectId,
      fetchImpl: setup.fetchImpl, chapterId: setup.chapterId });
    await page.goto(`${server.baseUrl}/projects/${setup.projectId}`);
    await page.locator(`button[data-chapter-id="${setup.chapterId}"]`).click();
    await page.locator('[data-manuscript-editor][contenteditable="true"]').click();
    // Each input is saved before the next one, so each gives one Author Edit.
    const saved = async (texts: string[]) => {
      await expect.poll(async () => (await chapter()).chapter.current_revision.blocks.map((block) => block.text))
        .toEqual(texts);
      await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
    };
    await page.keyboard.insertText(FIRST);
    await saved([FIRST]);
    await page.keyboard.press("Enter");
    await saved([FIRST, ""]);
    await page.keyboard.insertText(SECOND);
    await saved([FIRST, SECOND]);
    const blocks = (await chapter()).chapter.current_revision.blocks.map((block) => block.manuscript_block_id);
    const target = (index: number) => page.locator(`[data-manuscript-editor] p[data-id="${blocks[index]}"]`);

    // 1. The picker lists each SkillPackage of the release package with its Chinese name.
    await page.locator('[data-assistant-availability="available"]').waitFor();
    const composer = page.locator('textarea[name="assistant-message"]');
    await composer.click();
    await page.keyboard.type("$");
    await expect.poll(() => page.locator("#skill-picker [data-skill-option]").evaluateAll((options) =>
      options.map((option) => [option.getAttribute("data-skill-option"),
        option.querySelector(".menu-label")?.textContent]))).toEqual(PACKAGED_SKILLS);
    assert.deepEqual(await packagedSkills(), PACKAGED_SKILLS.map(([name]) => name));
    await page.keyboard.press("Backspace");

    // 2. A `local-revision` request on the two Blocks gives one Proposal with a candidate for each Block.
    await selectThenType(page, "local-revision", REVISE);
    const revise = await send(page);
    assert.equal(revise.status, 202);
    assert.ok(revise.body.effect.kind === "admitted");
    assert.deepEqual(revise.request.create_agent_run_input.skill_selections?.map((skill) => skill.name),
      ["local-revision"]);
    const reviseRun = await settleRun(server.baseUrl, setup, revise.body.effect.run_id);
    assert.equal(reviseRun.status, "completed");
    assert.deepEqual(reviseRun.skill_uses, [{ provenance: "author_selected", name: "local-revision" }]);
    assert.ok(reviseRun.decision.kind === "prose_change", JSON.stringify(reviseRun.decision));
    assert.equal(reviseRun.decision.locations?.length, 2);
    const outcomes = (reviseRun.decision.locations ?? []).map((location) => {
      assert.ok(location.outcome.kind === "opened", JSON.stringify(location.outcome));
      return location.outcome;
    });
    assert.deepEqual(reviseRun.decision.locations?.map((location) => location.manuscript_block_id), blocks);
    const proposalId = outcomes[0]!.proposal_id;
    assert.deepEqual(outcomes.map((outcome) => outcome.proposal_id), [proposalId, proposalId]);
    const candidates = outcomes.map((outcome) =>
      page.locator(`[data-proposal-id="${proposalId}"][data-proposal-operation-id="${outcome.operation_id}"]`));
    await expect(candidates[1]!).toBeVisible();
    // The turn of the Run shows its two Proposal results.
    await expect(page.locator("[data-assistant-current-run] [data-proposal-location]")).toHaveCount(2);
    // The draw with the controls is the last draw of the candidates, and it clears a pair that a pointer made. Each try
    // reads the candidates again: a later draw can put a candidate in a new node (issue 2534).
    for (const candidate of candidates) await expect(candidate).toHaveAttribute("data-proposal-eligibility", "eligible");
    await expect.poll(async () => [await shown(candidates[0]!), await shown(candidates[1]!)]).toEqual(SHOWN);

    // 3. The pointer on the mark of the second candidate gives a background to its old words only.
    await candidates[1]!.locator(".proposal-change-mark").hover();
    await expect.poll(() => paired(page)).toEqual(["first", "second"]);
    await expect(target(1).locator(".proposal-change-pair")).toHaveText(["first"]);
    await page.mouse.move(0, 0);
    await expect.poll(() => paired(page)).toEqual([]);
    await expect(target(0).locator(DECORATIONS)).toHaveCount(0);
    await expect(target(1).locator(DECORATIONS)).toHaveCount(0);

    // 4. The author types words into the second candidate. They have a mark, and the other marks stay.
    // The location link of the panel puts the caret into the candidate.
    await page.locator(`[data-proposal-location="${outcomes[1]!.operation_id}"]`).click();
    await expect(candidates[1]!).toHaveAttribute("data-proposal-focused", "true");
    await expect.poll(() => page.evaluate(() => window.getSelection()?.anchorNode?.parentElement
      ?.closest("[data-proposal-operation-id]")?.getAttribute("data-proposal-operation-id")))
      .toBe(outcomes[1]!.operation_id);
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.insertText(" now");
    await page.mouse.move(0, 0);
    await expect.poll(async () => [await shown(candidates[0]!), await shown(candidates[1]!)]).toEqual([SHOWN[0], TYPED]);
    await expect.poll(async () => (await getProposal({ baseUrl: server.baseUrl, projectId: setup.projectId,
      fetchImpl: setup.fetchImpl, proposalId })).proposal.operations.map((operation) => operation.candidate_text))
      .toEqual([CANDIDATE, EDITED]);

    // 5. The author accepts the edited candidate and rejects the other. No mark and no tick stay.
    await candidates[1]!.locator("[data-proposal-accept]").click();
    await expect.poll(async () => (await chapter()).chapter.current_revision.blocks.map((block) => block.text))
      .toEqual([FIRST, EDITED]);
    await candidates[0]!.locator("[data-proposal-reject]").click();
    await expect.poll(async () => (await getProposal({ baseUrl: server.baseUrl, projectId: setup.projectId,
      fetchImpl: setup.fetchImpl, proposalId })).proposal.operations.map((operation) => operation.resolution))
      .toEqual(["rejected", "applied"]);
    await expect(page.locator("[data-manuscript-editor] [data-proposal-id]")).toHaveCount(0);
    await expect(page.locator(`[data-manuscript-editor] :is(${DECORATIONS})`)).toHaveCount(0);
    assert.deepEqual((await chapter()).chapter.current_revision.blocks.map((block) => block.text), [FIRST, EDITED]);

    // 6. In a new Project Conversation, a `conflict-check` request gets a text answer and no Proposal.
    await page.locator("[data-assistant-new-conversation]").click();
    await selectThenType(page, "conflict-check", CHECK);
    const check = await send(page);
    assert.equal(check.status, 202);
    assert.ok(check.body.effect.kind === "admitted");
    assert.deepEqual(check.request.create_agent_run_input.conversation, { kind: "new" });
    assert.notEqual(check.body.conversation_id, revise.body.conversation_id);
    const checkRun = await settleRun(server.baseUrl, setup, check.body.effect.run_id);
    assert.equal(checkRun.status, "completed");
    assert.ok(checkRun.decision.kind !== "prose_change", JSON.stringify(checkRun.decision));
    assert.deepEqual(checkRun.skill_uses, [{ provenance: "author_selected", name: "conflict-check" }]);
    await page.locator(`[data-assistant-run-id="${check.body.effect.run_id}"][data-assistant-dispatch="completed"]`)
      .waitFor();
    await expect(page.locator("[data-assistant-current-run] .assistant-result")).toHaveText(ADVICE);
    // The new Conversation shows only its own exchange, with no divider.
    await expect(page.locator("[data-assistant-history-run]")).toHaveCount(0);
    await expect(page.locator(".assistant-conversation-boundary")).toHaveCount(0);
    // The label has the name of the Skill list, as the picker shows it.
    await expect(page.locator("[data-assistant-current-run] [data-sent-skill-label]")).toHaveText(["核对前后矛盾"]);
    await expect(page.locator("[data-assistant-current-run] [data-assistant-skill-uses]"))
      .toHaveText(["用了技能：核对前后矛盾"]);
    await expect(page.locator("[data-assistant-current-run] [data-proposal-location]")).toHaveCount(0);
    await expect(page.locator("[data-manuscript-editor] [data-proposal-id]")).toHaveCount(0);
    // The Project has only the Proposal of the first Run.
    assert.equal(await queryStoryOSPostgres(
      `SELECT count(*)::text FROM storyos.proposals WHERE project_id = '${setup.projectId}'::uuid`), "1");
    assert.deepEqual(errors, []);

    await assertProjectReceipts([setup.projectId], { projects: 1, receipts: { createProject: 1,
      updateProjectAssistance: 1, createVolume: 1, createChapter: 1, setCurrentChapter: 1,
      // Three edits of the manuscript and one edit of the candidate.
      applyAuthorEdit: 4, createAgentRun: 2, acceptProposal: 1, rejectProposalOperations: 1 } });
  } finally {
    for (const close of started.reverse()) await close();
  }
}

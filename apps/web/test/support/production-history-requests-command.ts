import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page, Request } from "playwright";
import { expect } from "playwright/test";

import { applyAuthorEdit, createChapter, createEditorSession, digestApplyAuthorEdit, digestCreateChapter,
  digestCreateEditorSession, digestSetCurrentChapter, getChapter, getProject, setCurrentChapter }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AuthorEditPrimitive, GetAgentRunResponse }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { BINDING, PROSE, USER_A, admitRun, authorEditRequest, challenged, drainLeftoverWork, id, prepare,
  settleRun } from "./acceptance.ts";
import { queryStoryOSPostgres, startStoryOSServer, stopStoryOSServer } from "./node-integration.ts";
import { send } from "./production-project-conversations-command.ts";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const SERVER = join(repositoryRoot, "target/release-package/storyos-server");
const EDITOR = '[data-manuscript-editor][contenteditable="true"]';
const SAVED = '[data-save-state="saved"][data-unsettled-intent-count="0"]';
const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu;
const QUESTION = "这一段的节奏怎么样？";
const SENTENCE = "雨停了，林舟把船推下了水。";
const RUN_WATCH = /^\/api\/v1\/projects\/\{id\}\/agent-runs\/\{id\}\/watch$/u;
const RUN_READ = /^\/api\/v1\/projects\/\{id\}\/agent-runs\/\{id\}$/u;
const OPEN_LIST = /^\/api\/v1\/projects\/\{id\}\/chapters\/\{id\}\/open-proposals$/u;
const SET_CURRENT = /^\/api\/v1\/projects\/\{id\}\/current-chapter$/u;

/** The history of one Project before the measurement (issue 2112). */
type History = {
  readonly name: string;
  readonly ns: string;
  readonly chapters: number;
  readonly blocks: number;
  readonly conversations: number;
  /** The Rejections and the Acceptances that the tab of the measurement makes. */
  readonly tab: readonly [number, number];
  /** The Rejections and the Acceptances that an earlier tab makes. */
  readonly earlier: readonly [number, number];
  /** The question Runs of the Conversation that step 9 opens (issue 2113). The step makes it after step 8. */
  readonly opened: number;
};

const NEW: History = { name: "new", ns: "2112a", chapters: 2, blocks: 3, conversations: 1, tab: [1, 0], earlier: [0, 0],
  opened: 1 };
const USED: History = { name: "used", ns: "2112b", chapters: 30, blocks: 200, conversations: 12, tab: [8, 4],
  earlier: [8, 4], opened: 3 };

const STEPS = ["load the page", "go to a second Chapter and come back", "type one sentence", "send a question",
  "send a request that gives a suggestion", "reject the suggestion", "get a second suggestion and accept it",
  "load the page again", "open an earlier Conversation from the list"] as const;

/**
 * One request of the page: its method, its route with a placeholder for each identity, its HTTP status when the headers
 * came, and its browser error when it failed. `chapter` is the Chapter of an open Proposal list read, or the target
 * Chapter of a Set Current Chapter command. `run` is the Run of a Run read or a Run Watch.
 */
type Seen = { method: string; route: string; status?: number; failure?: string; chapter?: string; run?: string };

/**
 * The record of one step: each request in start order, and each selection in the contents at its place. `loadedRun` is
 * the last Run of the tab at a load: each request of the load for a Run must be for it.
 */
type StepRecord = { requests: Seen[]; selections: { at: number; chapter: string }[]; failure?: string;
  loadedRun?: string };

function isRunWatch(entry: Seen) {
  return entry.method === "GET" && RUN_WATCH.test(entry.route);
}

/**
 * Records each request of the page from the start of step 1 until the page closes. A request belongs to the step that
 * is current at its start. A step stays current until the next step starts, so no request of the page falls between
 * two steps.
 */
function recorder(page: Page, origin: string) {
  const steps: StepRecord[] = [];
  const open = new Map<Request, Seen>();
  const current = () => steps.at(-1)!;
  page.on("request", (request) => {
    if (steps.length === 0) return;
    const url = new URL(request.url());
    const same = url.origin === origin;
    const entry: Seen = { method: request.method(), route: (same ? url.pathname + url.search : url.href)
      .replace(UUIDS, "{id}") };
    const parts = url.pathname.split("/");
    if (same && OPEN_LIST.test(entry.route)) entry.chapter = parts[6]!;
    if (same && parts[5] === "agent-runs" && parts[6] !== undefined) entry.run = parts[6];
    if (same && entry.method === "PUT" && SET_CURRENT.test(entry.route)) {
      entry.chapter = (request.postDataJSON() as { set_current_chapter_input: { chapter_id: string } })
        .set_current_chapter_input.chapter_id;
    }
    current().requests.push(entry);
    open.set(request, entry);
  });
  page.on("response", (response) => {
    const entry = open.get(response.request());
    if (entry !== undefined) entry.status = response.status();
  });
  page.on("requestfinished", (request) => { open.delete(request); });
  page.on("requestfailed", (request) => {
    const entry = open.get(request);
    if (entry === undefined) return;
    entry.failure = request.failure()?.errorText ?? "failed";
    open.delete(request);
  });
  return {
    steps,
    current,
    start: () => { steps.push({ requests: [], selections: [] }); },
    /** Waits until no request of the page is open. */
    quiet: async () => {
      await expect.poll(() => [...open.values()].map((entry) => `${entry.method} ${entry.route}`),
        { timeout: 20_000 }).toEqual([]);
    },
    /**
     * Marks each click on a Chapter of the contents at its place in the record. A listener of the page sees the click
     * before the click handler of the page starts a request, and its call comes before the events of that request.
     */
    install: async () => {
      await page.exposeFunction("storyosHistorySelect", (chapter: string) => {
        if (steps.length > 0) current().selections.push({ at: current().requests.length, chapter });
      });
      await page.addInitScript(() => {
        document.addEventListener("click", (event) => {
          const button = (event.target as Element | null)?.closest("button[data-chapter-id]");
          const chapter = button?.getAttribute("data-chapter-id");
          const page = window as Window & { storyosHistorySelect?: (chapter: string) => void };
          if (chapter) page.storyosHistorySelect?.(chapter);
        }, true);
      });
    },
    /** True when the page opened the Run Watch of `run` in the current step. */
    watched: (run: string) => current().requests.some((entry) => entry.run === run && isRunWatch(entry)),
    fail: (failure: string) => { current().failure = failure; },
  };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

async function addChapters(baseUrl: string, setup: Prepared, count: number, ns: string) {
  const chapters: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const key = id(`${ns}c${index.toString(16).padStart(3, "0")}`);
    const request = { command_schema: "storyos.command.create-chapter.request.v1" as const,
      create_chapter_input: { title: `Chapter ${index + 2}`, expected_tree_revision: String(3 + index), ...BINDING,
        correlation_id: id(`${ns}d${index.toString(16).padStart(3, "0")}`) } };
    const created = await challenged(baseUrl, setup.fetchImpl, setup.projectId, "POST",
      "/api/v1/projects/{project_id}/volumes/{volume_id}/chapters", request.command_schema,
      await digestCreateChapter(request), key, (antiForgery) => createChapter({ baseUrl, projectId: setup.projectId,
        volumeId: setup.volumeId, fetchImpl: setup.fetchImpl, idempotencyKey: key, antiForgery, request }));
    assert.equal(created.effect.kind, "authoritative_applied");
    if (created.effect.kind === "authoritative_applied") chapters.push(created.effect.chapter_id);
  }
  return chapters;
}

/** Writes `count` Blocks into the empty Chapter of the measurement with one Author Edit, and gives their identities. */
async function writeBlocks(baseUrl: string, setup: Prepared, count: number, ns: string) {
  const sessionRequest = { command_schema: "storyos.command.create-editor-session.request.v1" as const, ...BINDING,
    correlation_id: id(`${ns}e0`) };
  const session = await challenged(baseUrl, setup.fetchImpl, setup.projectId, "POST",
    "/api/v1/projects/{project_id}/editor-sessions", sessionRequest.command_schema,
    await digestCreateEditorSession(sessionRequest), id(`${ns}e1`), (antiForgery) => createEditorSession({ baseUrl,
      projectId: setup.projectId, fetchImpl: setup.fetchImpl, idempotencyKey: id(`${ns}e1`), antiForgery,
      request: sessionRequest }));
  const empty = (await getChapter({ baseUrl, projectId: setup.projectId, chapterId: setup.chapterId,
    fetchImpl: setup.fetchImpl })).chapter.current_revision.blocks;
  assert.equal(empty.length, 1);
  const first = empty[0]!.manuscript_block_id;
  const lines = Array.from({ length: count }, (_, index) => `第${index + 1}段。`);
  const offsets = lines.map((_, index) => lines.slice(0, index).join("").length);
  const primitives: AuthorEditPrimitive[] = [{ kind: "replace_block_selection", manuscript_block_id: first, from: 0,
    to: 0, text: lines.join("") }];
  for (let index = count - 1; index > 0; index -= 1) {
    primitives.push({ kind: "split_block", manuscript_block_id: first, offset: offsets[index]!,
      new_manuscript_block_id: id(`${ns}f${index.toString(16).padStart(3, "0")}`) });
  }
  const context = { prepared: setup, session };
  const request = await authorEditRequest({ baseUrl }, context, primitives, { kind: "authoritative" }, "1", `${ns}e2`);
  const applied = await challenged(baseUrl, setup.fetchImpl, setup.projectId, "POST",
    "/api/v1/projects/{project_id}/manuscript/author-edits", request.command_schema, await digestApplyAuthorEdit(request),
    id(`${ns}e3`), (antiForgery) => applyAuthorEdit({ baseUrl, projectId: setup.projectId, fetchImpl: setup.fetchImpl,
      idempotencyKey: id(`${ns}e3`), antiForgery, request }));
  assert.equal(applied.effect.kind, "authoritative_applied");
  const blocks = (await getChapter({ baseUrl, projectId: setup.projectId, chapterId: setup.chapterId,
    fetchImpl: setup.fetchImpl })).chapter.current_revision.blocks;
  assert.deepEqual(blocks.map((block) => block.text), lines);
  return { session: session.editor_session.editor_session_id, blocks: blocks.map((block) => block.manuscript_block_id) };
}

/**
 * Sets the Chapter of the measurement current again after the new Chapters, so that each tab opens it first and visits
 * no other Chapter before the steps.
 */
async function setMeasuredChapterCurrent(baseUrl: string, setup: Prepared, session: string,
  ns: string) {
  const { open } = (await getProject({ baseUrl, projectId: setup.projectId, fetchImpl: setup.fetchImpl })).project;
  assert.ok(open.kind === "current_chapter");
  const current = open.current_chapter_id;
  if (current === setup.chapterId) return;
  const head = (await getChapter({ baseUrl, projectId: setup.projectId, chapterId: setup.chapterId,
    fetchImpl: setup.fetchImpl })).chapter.current_revision.revision_id;
  const request = { command_schema: "storyos.command.set-current-chapter.request.v1" as const,
    set_current_chapter_input: { chapter_id: setup.chapterId, expected_current_chapter_id: current,
      expected_target_revision_id: head, editor_session_id: session, ...BINDING, correlation_id: id(`${ns}a0`) } };
  const key = id(`${ns}a1`);
  const set = await challenged(baseUrl, setup.fetchImpl, setup.projectId, "PUT",
    "/api/v1/projects/{project_id}/current-chapter", request.command_schema, await digestSetCurrentChapter(request), key,
    (antiForgery) => setCurrentChapter({ baseUrl, projectId: setup.projectId, fetchImpl: setup.fetchImpl,
      idempotencyKey: key, antiForgery, request }));
  assert.equal(set.effect.kind, "authoritative_applied", JSON.stringify(set.effect));
}

function openedProposal(run: GetAgentRunResponse): string {
  assert.equal(run.status, "completed");
  assert.ok(run.decision.kind === "prose_change", JSON.stringify(run.decision));
  if (run.decision.opened_proposal.kind === "present") return run.decision.opened_proposal.proposal_id;
  const outcome = run.decision.locations?.[0]?.outcome;
  assert.ok(outcome?.kind === "opened", JSON.stringify(run.decision));
  return outcome.proposal_id;
}

function suggest(block: string) {
  return `Revise this passage: keep the voice. SCRIPT:propose_block ${block}`;
}

async function resetChallenges(projectId: string) {
  await queryStoryOSPostgres(`UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0
    WHERE project_id = '${projectId}'::uuid`);
}

async function openTab(context: BrowserContext, errors: string[]) {
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 1487, height: 1058 });
  return page;
}

/**
 * The page shows the Chapter `title` with its editor, its switch ended (ADR 0105), and its automatic save has nothing to
 * send.
 */
async function chapterShown(page: Page, title: string) {
  await expect(page.locator(".editor-panel h2").first()).toHaveText(title);
  await page.locator(EDITOR).waitFor();
  await page.locator(`${SAVED}[data-arrival-no-open-suggestion=""][data-chapter-switch-waiting=""]`
    + '[data-editor-failure=""]').waitFor();
}

/** Selects a Chapter of the contents, and moves the pointer off it: a pointer that stays reads the Chapter (ADR 0105). */
async function selectChapter(page: Page, chapterId: string) {
  await page.locator(`button[data-chapter-id="${chapterId}"]`).click();
  await page.mouse.move(0, 0);
}

/** Rejects or accepts each listed Proposal in the page, and waits until the editor shows it no more. */
async function decide(page: Page, projectId: string, proposals: readonly string[], accepted: number) {
  for (const [index, proposal] of proposals.entries()) {
    await resetChallenges(projectId);
    const candidate = page.locator(`[data-proposal-id="${proposal}"][data-proposal-eligibility="eligible"]`);
    const control = index < proposals.length - accepted ? "reject" : "accept";
    await candidate.locator(`button[data-proposal-${control}]`).click();
    await expect(page.locator(`[data-proposal-id="${proposal}"]`)).toHaveCount(0);
    await page.locator(EDITOR).waitFor();
  }
}

/**
 * Makes the history of `history` through the routes of the page and through two tabs, and gives the tab of the
 * measurement on the Chapter of the measurement.
 */
async function makeHistory(context: BrowserContext, baseUrl: string, history: History, errors: string[]) {
  const setup = await prepare(baseUrl, id(`${history.ns}00`), `History ${history.name}`, `${history.ns}1`);
  const project = setup.projectId;
  const { session, blocks } = await writeBlocks(baseUrl, setup, history.blocks, history.ns);
  const chapters = await addChapters(baseUrl, setup, history.chapters - 1, history.ns);
  await setMeasuredChapterCurrent(baseUrl, setup, session, history.ns);
  const earlierCount = history.earlier[0] + history.earlier[1];
  const decided = earlierCount + history.tab[0] + history.tab[1];
  // The Runs of the earlier tab go over the route of the composer into each Conversation but the last.
  const proposals: string[] = [];
  let conversation: string | undefined;
  for (let index = 0; index < earlierCount; index += 1) {
    const group = (at: number) => Math.floor(at * (history.conversations - 1) / earlierCount);
    if (index === 0 || group(index) !== group(index - 1)) conversation = undefined;
    await resetChallenges(project);
    const admitted = await admitRun(baseUrl, setup, id(`${history.ns}9${index.toString(16).padStart(3, "0")}`),
      suggest(blocks[index]!), conversation === undefined ? { kind: "new" }
        : { kind: "existing", conversation_id: conversation });
    conversation = admitted.conversation_id;
    assert.ok(admitted.effect.kind === "admitted");
    proposals.push(openedProposal(await settleRun(baseUrl, setup, admitted.effect.run_id)));
  }
  const workspace = `${baseUrl}/projects/${project}`;
  if (earlierCount > 0) {
    const earlier = await openTab(context, errors);
    await earlier.goto(workspace);
    await chapterShown(earlier, "Chapter A");
    await decide(earlier, project, proposals, history.earlier[1]);
    await earlier.close();
  }
  // The Runs of the tab of the measurement go through its composer into the last Conversation, so that the record of
  // the tab has that Conversation.
  const page = await openTab(context, errors);
  await page.goto(workspace);
  await chapterShown(page, "Chapter A");
  const tabProposals: string[] = [];
  const runs: string[] = [];
  for (let index = earlierCount; index < decided; index += 1) {
    await resetChallenges(project);
    const asked = await message(page, suggest(blocks[index]!));
    runs.push(asked.runId);
    const proposal = openedProposal(await settleRun(baseUrl, setup, asked.runId));
    await page.locator(`[data-proposal-id="${proposal}"][data-proposal-eligibility="eligible"]`).waitFor();
    tabProposals.push(proposal);
  }
  assert.equal(await queryStoryOSPostgres(`SELECT count(DISTINCT conversation_id)::text FROM storyos.agent_runs
    WHERE project_id = '${project}'::uuid`), String(history.conversations));
  await decide(page, project, tabProposals, history.tab[1]);
  return { setup, page, workspace, runs, second: chapters[0]!, decided, fresh: blocks.slice(decided), history };
}

/**
 * Makes the Conversation that step 9 opens, outside the page: `history.opened` question Runs in a new Conversation. It
 * gives the Conversation and its Runs, the oldest first.
 */
async function openedConversation(baseUrl: string, setup: Awaited<ReturnType<typeof makeHistory>>["setup"],
  history: History) {
  const opened = { conversation: "", runs: [] as string[] };
  for (let index = 0; index < history.opened; index += 1) {
    await resetChallenges(setup.projectId);
    const admitted = await admitRun(baseUrl, setup, id(`${history.ns}8${index.toString(16).padStart(3, "0")}`),
      QUESTION, index === 0 ? { kind: "new" } : { kind: "existing", conversation_id: opened.conversation });
    assert.ok(admitted.effect.kind === "admitted");
    opened.conversation = admitted.conversation_id;
    opened.runs.push(admitted.effect.run_id);
    assert.equal((await settleRun(baseUrl, setup, admitted.effect.run_id)).status, "completed");
  }
  return opened;
}

/** Sends one message from the composer of the page when the composer accepts it. */
async function message(page: Page, text: string) {
  await page.locator('textarea[name="assistant-message"]').fill(text);
  await expect(page.locator(".composer .send-button")).toBeEnabled({ timeout: 30_000 });
  return await send(page, text);
}

/**
 * Does the 8 core steps of issue 2112 and the open of an earlier Conversation (issue 2113) in the tab of the
 * measurement, and gives the record of each step. When a step fails, its record has the failure, and the record ends
 * with that step.
 */
async function measureSteps(baseUrl: string, made: Awaited<ReturnType<typeof makeHistory>>) {
  const { setup, page, workspace, second, fresh, history } = made;
  const runs = [...made.runs];
  const record = recorder(page, new URL(baseUrl).origin);
  await record.install();
  const step = async (action: () => Promise<void>) => {
    record.start();
    try {
      await resetChallenges(setup.projectId);
      await action();
      await record.quiet();
    } catch (error) {
      record.fail(error instanceof Error ? error.message.split("\n").slice(0, 3).join(" ") : String(error));
      throw error;
    }
  };
  // The Worker settles a Run only after the page opened its Run Watch, so that the end of the Run comes as an event of
  // the watch in each Project (ADR 0112).
  const settle = async (run: string) => {
    await expect.poll(() => record.watched(run), { timeout: 20_000 }).toBe(true);
    return await settleRun(baseUrl, setup, run);
  };
  // The panel shows the Conversation of `shown`: its last Run is complete in one visible current exchange, and each
  // earlier exchange shows, in order.
  const conversationShown = async (shown: readonly string[]) => {
    await page.locator(`[data-assistant-run-id="${shown.at(-1)}"][data-assistant-dispatch="completed"]`).waitFor();
    const visible = { opacityProperty: true, visibilityProperty: true } as CheckVisibilityOptions;
    await expect.poll(() => page.locator("[data-assistant-history-run]").evaluateAll((sections, options) => sections
      .map((section) => [section.getAttribute("data-assistant-history-run"), section.checkVisibility(options)]), visible))
      .toEqual(shown.slice(0, -1).map((run) => [run, true]));
    await expect.poll(() => page.locator("[data-assistant-current-run]").evaluateAll((sections, options) => sections
      .map((section) => [section.closest("[data-assistant-run-id]")?.getAttribute("data-assistant-run-id"),
        section.checkVisibility(options)]), visible))
      .toEqual([[shown.at(-1), true]]);
  };
  // The Chapter shows, and the panel shows the Conversation of the tab. The comparison checks the Run requests of the
  // complete record.
  const loaded = async () => {
    record.current().loadedRun = runs.at(-1)!;
    await chapterShown(page, "Chapter A");
    await conversationShown(runs);
  };
  const suggestion = async (block: string) => {
    const asked = await message(page, suggest(block));
    runs.push(asked.runId);
    const proposal = openedProposal(await settle(asked.runId));
    const candidate = page.locator(`[data-proposal-id="${proposal}"][data-proposal-eligibility="eligible"]`);
    await candidate.locator("button[data-proposal-accept]").waitFor();
    await candidate.locator("button[data-proposal-reject]").waitFor();
    return candidate;
  };
  try {
    await step(async () => {
      await page.goto(workspace);
      await loaded();
    });
    await step(async () => {
      await selectChapter(page, second);
      await chapterShown(page, "Chapter 2");
      await selectChapter(page, setup.chapterId);
      await chapterShown(page, "Chapter A");
    });
    await step(async () => {
      const saved = page.waitForResponse((response) => response.url().endsWith("/manuscript/author-edits")
        && response.request().method() === "POST");
      const editor = page.locator(EDITOR);
      await editor.focus();
      await editor.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        range.collapse(false);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      });
      await page.keyboard.insertText(SENTENCE);
      assert.equal((await saved).status(), 200);
      await page.locator(SAVED).waitFor();
    });
    await step(async () => {
      const asked = await message(page, QUESTION);
      runs.push(asked.runId);
      const run = await settle(asked.runId);
      assert.equal(run.status, "completed");
      const answer = run.results?.[0];
      assert.ok(answer?.kind === "answer", JSON.stringify(run.results));
      await page.locator(`[data-assistant-run-id="${asked.runId}"][data-assistant-dispatch="completed"]`).waitFor();
      await expect(page.locator("[data-assistant-current-run] .assistant-result")).toHaveText([answer.text]);
    });
    let rejected = page.locator("[data-proposal-id]");
    await step(async () => {
      rejected = await suggestion(fresh[0]!);
    });
    await step(async () => {
      await rejected.locator("button[data-proposal-reject]").click();
      await expect(page.locator("[data-manuscript-editor] [data-proposal-id]")).toHaveCount(0);
      await page.locator(EDITOR).waitFor();
    });
    await step(async () => {
      const accepted = await suggestion(fresh[1]!);
      await accepted.locator("button[data-proposal-accept]").click();
      await expect(page.locator("[data-manuscript-editor] [data-proposal-id]")).toHaveCount(0);
      await expect(page.locator("[data-manuscript-editor] > p").nth(made.decided + 1)).toHaveText(PROSE);
      await page.locator(EDITOR).waitFor();
    });
    await step(async () => {
      await page.reload();
      await loaded();
    });
    // Steps 1 to 8 have the history of issue 2112. The Conversation of step 9 has more Runs in the used Project.
    const earlier = await openedConversation(baseUrl, setup, history);
    await step(async () => {
      await page.locator("[data-assistant-conversation-history]").click();
      await page.locator(`[data-assistant-conversation-entry="${earlier.conversation}"]`).click();
      await conversationShown(earlier.runs);
    });
  } catch {
    // The record of the failed step has the failure. The comparison reports it with the counts of the two Projects.
  }
  await page.close();
  return record.steps;
}


/**
 * The permitted difference of step 2 (decision of the coordinator on issue 2112, product issue 2115): after a selection
 * in the contents, the page can read the open Proposal list of the target Chapter before the Set Current Chapter
 * command of that switch (the arrival read of ADR 0105 section 3). No state of the page shows before the click if the
 * read comes, so the comparison leaves out 0 or 1 of these reads for each switch, and 2 or more fail the step.
 */
function arrivalReads(record: StepRecord): { reads: Set<Seen>; failures: string[] } {
  const reads = new Set<Seen>();
  const failures: string[] = [];
  for (const [index, entry] of record.requests.entries()) {
    if (entry.method !== "PUT" || !SET_CURRENT.test(entry.route)) continue;
    const selection = record.selections.filter((mark) => mark.chapter === entry.chapter && mark.at <= index).at(-1);
    if (selection === undefined) continue;
    const found = record.requests.slice(selection.at, index)
      .filter((read) => read.method === "GET" && read.chapter === entry.chapter);
    if (found.length > 1) failures.push(`${found.length} arrival reads of the open Proposal list before one switch`);
    for (const read of found) reads.add(read);
  }
  return { reads, failures };
}

/**
 * Each status is below 400. The page can also abort the Run Watch (a GET) of a Run that ended, with no status or after
 * a status below 400 (ADR 0112, decision of the coordinator on issue 2112). No other request can end with no status,
 * and no other browser error is permitted.
 */
function failedEnds(record: StepRecord): string[] {
  return record.requests.filter((entry) => {
    if (entry.status !== undefined && entry.status >= 400) return true;
    if (isRunWatch(entry) && entry.failure === "net::ERR_ABORTED") return false;
    return entry.status === undefined || entry.failure !== undefined;
  }).map((entry) => `${entry.method} ${entry.route} ended with status ${entry.status ?? "none"}`
    + (entry.failure === undefined ? "" : ` and ${entry.failure}`));
}

/**
 * Steps 1 and 8, on the complete record of the step: the load reads the last Run of the tab with a GET of the Run read
 * route, and each request of the load for a Run is for that Run.
 */
function loadedRunReads(record: StepRecord): string[] {
  if (record.loadedRun === undefined) return [];
  const problems = record.requests.filter((entry) => entry.run !== undefined && entry.run !== record.loadedRun)
    .map((entry) => `${entry.method} ${entry.route} is for another Run than the last Run of the tab`);
  if (!record.requests.some((entry) => entry.method === "GET" && RUN_READ.test(entry.route)
    && entry.run === record.loadedRun)) problems.push("the load does not read the last Run of the tab");
  return problems;
}

function counts(requests: Iterable<Seen>) {
  const counted = new Map<string, number>();
  for (const entry of requests) {
    const key = `${entry.method} ${entry.route}`;
    counted.set(key, (counted.get(key) ?? 0) + 1);
  }
  return counted;
}

/** The comparison of one step in the two Projects (item 3 of issue 2112), with a message for a failure. */
function compareStep(index: number, fresh: StepRecord | undefined, used: StepRecord | undefined): string | undefined {
  const problems: string[] = [];
  const observed: Map<string, number>[] = [];
  const compared: Map<string, number>[] = [];
  const leftOut: number[] = [];
  for (const [project, record] of [["new", fresh], ["used", used]] as const) {
    if (record === undefined) {
      problems.push(`${project}: the measurement ended before this step`);
      observed.push(new Map());
      compared.push(new Map());
      leftOut.push(0);
      continue;
    }
    if (record.failure !== undefined) {
      problems.push(`${project}: the measurement of this step is incomplete: ${record.failure}`);
    }
    problems.push(...failedEnds(record).map((end) => `${project}: ${end}`));
    problems.push(...loadedRunReads(record).map((problem) => `${project}: ${problem}`));
    const arrival = index === 1 ? arrivalReads(record) : { reads: new Set<Seen>(), failures: [] };
    problems.push(...arrival.failures.map((failure) => `${project}: ${failure}`));
    observed.push(counts(record.requests));
    compared.push(counts(record.requests.filter((entry) => !arrival.reads.has(entry))));
    leftOut.push(arrival.reads.size);
  }
  const [a, b] = compared as [Map<string, number>, Map<string, number>];
  const keys = [...new Set([...observed[0]!.keys(), ...observed[1]!.keys()])].sort();
  if (problems.length === 0 && keys.every((key) => a.get(key) === b.get(key))) return undefined;
  return [
    `Step ${index + 1} (${STEPS[index]}) has other requests in the two Projects, or a request that failed:`,
    ...keys.map((key) => `${a.get(key) === b.get(key) ? " " : "*"} ${key}: new ${observed[0]!.get(key) ?? 0}, `
      + `used ${observed[1]!.get(key) ?? 0}`),
    ...(index === 1 ? [`  Left out as arrival reads (issue 2115): new ${leftOut[0]}, used ${leftOut[1]}`] : []),
    ...problems,
  ].join("\n");
}

/**
 * Issue 2112: the requests that the page sends for each core step of the author do not depend on the history of the
 * Project. One packaged Server with the Contract-Faithful Fake Destination serves a new Project and a used Project.
 */
export async function verifyProductionHistoryRequests(context: BrowserContext): Promise<void> {
  const started: (() => Promise<unknown>)[] = [];
  try {
    const server = await startStoryOSServer({ repositoryRoot, sessions: { "session-a": USER_A }, serverBinary: SERVER });
    started.push(() => stopStoryOSServer(server.server));
    await drainLeftoverWork();
    const errors: string[] = [];
    const fresh = await measureSteps(server.baseUrl, await makeHistory(context, server.baseUrl, NEW, errors));
    const used = await measureSteps(server.baseUrl, await makeHistory(context, server.baseUrl, USED, errors));
    for (const index of STEPS.keys()) {
      const failure = compareStep(index, fresh[index], used[index]);
      assert.equal(failure, undefined, failure);
    }
    assert.deepEqual(errors, []);
  } finally {
    for (const close of started.reverse()) await close();
  }
}

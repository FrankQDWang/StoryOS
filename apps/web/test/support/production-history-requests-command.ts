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
const ADVICE = "This passage is inspectable Host-fake advice. It is not Authoritative State.";
const SENTENCE = "雨停了，林舟把船推下了水。";
const RUN_WATCH = /^\/api\/v1\/projects\/\{id\}\/agent-runs\/\{id\}\/watch$/u;
const OPEN_LIST = /^\/api\/v1\/projects\/\{id\}\/chapters\/\{id\}\/open-proposals$/u;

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
};

const NEW: History = { name: "new", ns: "2112a", chapters: 2, blocks: 3, conversations: 1, tab: [1, 0], earlier: [0, 0] };
const USED: History = { name: "used", ns: "2112b", chapters: 30, blocks: 200, conversations: 12, tab: [8, 4],
  earlier: [8, 4] };

const STEPS = ["load the page", "go to a second Chapter and come back", "type one sentence", "send a question",
  "send a request that gives a suggestion", "reject the suggestion", "get a second suggestion and accept it",
  "load the page again"] as const;

/**
 * One request of the page: its method, its route with a placeholder for each identity, and its end. `chapter` is the
 * Chapter of an open Proposal list read, or the target Chapter of a Set Current Chapter command.
 */
type Seen = { method: string; route: string; end: number | string; chapter?: string };

/** Records each request of the page to the Server in `steps`, under the step that is current at its start. */
function recorder(page: Page, origin: string) {
  const steps: Seen[][] = [];
  let current: Seen[] | undefined;
  const open = new Map<Request, Seen>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== origin || current === undefined) return;
    const route = (url.pathname + url.search).replace(UUIDS, "{id}");
    const entry: Seen = { method: request.method(), route, end: "open" };
    if (OPEN_LIST.test(route)) entry.chapter = url.pathname.split("/")[6]!;
    if (entry.method === "PUT" && route.endsWith("/current-chapter")) {
      entry.chapter = (request.postDataJSON() as { set_current_chapter_input: { chapter_id: string } })
        .set_current_chapter_input.chapter_id;
    }
    current.push(entry);
    open.set(request, entry);
  });
  page.on("requestfinished", (request) => {
    const entry = open.get(request);
    if (entry === undefined) return;
    void request.response().then((response) => {
      entry.end = response?.status() ?? "no response";
      open.delete(request);
    });
  });
  page.on("requestfailed", (request) => {
    const entry = open.get(request);
    if (entry === undefined) return;
    open.delete(request);
    entry.end = request.failure()?.errorText ?? "failed";
  });
  return {
    steps,
    start: () => { current = []; steps.push(current); },
    /** Ends the step when no request of the page is open. */
    end: async () => {
      await expect.poll(() => [...open.values()].map((entry) => `${entry.method} ${entry.route}`),
        { timeout: 20_000 }).toEqual([]);
      current = undefined;
    },
  };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

async function addChapters(baseUrl: string, setup: Prepared, count: number, ns: string) {
  const volumeId = await queryStoryOSPostgres(`SELECT parent_volume_id::text FROM storyos.manuscript_objects
    WHERE manuscript_object_id = '${setup.chapterId}'::uuid`);
  const chapters: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const key = id(`${ns}c${index.toString(16).padStart(3, "0")}`);
    const request = { command_schema: "storyos.command.create-chapter.request.v1" as const,
      create_chapter_input: { title: `Chapter ${index + 2}`, expected_tree_revision: String(3 + index), ...BINDING,
        correlation_id: id(`${ns}d${index.toString(16).padStart(3, "0")}`) } };
    const created = await challenged(baseUrl, setup.fetchImpl, setup.projectId, "POST",
      "/api/v1/projects/{project_id}/volumes/{volume_id}/chapters", request.command_schema,
      await digestCreateChapter(request), key, (antiForgery) => createChapter({ baseUrl, projectId: setup.projectId,
        volumeId, fetchImpl: setup.fetchImpl, idempotencyKey: key, antiForgery, request }));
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
  let lastRun = "";
  for (let index = earlierCount; index < decided; index += 1) {
    await resetChallenges(project);
    const asked = await message(page, suggest(blocks[index]!));
    lastRun = asked.runId;
    const proposal = openedProposal(await settleRun(baseUrl, setup, asked.runId));
    await page.locator(`[data-proposal-id="${proposal}"][data-proposal-eligibility="eligible"]`).waitFor();
    tabProposals.push(proposal);
  }
  assert.equal(await queryStoryOSPostgres(`SELECT count(DISTINCT conversation_id)::text FROM storyos.agent_runs
    WHERE project_id = '${project}'::uuid`), String(history.conversations));
  await decide(page, project, tabProposals, history.tab[1]);
  return { setup, page, workspace, lastRun, second: chapters[0]!, decided, fresh: blocks.slice(decided),
    exchanges: decided - earlierCount - 1 };
}

/** Sends one message from the composer of the page when the composer accepts it. */
async function message(page: Page, text: string) {
  await page.locator('textarea[name="assistant-message"]').fill(text);
  await expect(page.locator(".composer .send-button")).toBeEnabled({ timeout: 30_000 });
  return await send(page, text);
}

/** Does the 8 core steps of issue 2112 in the tab of the measurement, and gives the requests of each step. */
async function measureSteps(baseUrl: string, made: Awaited<ReturnType<typeof makeHistory>>) {
  const { setup, page, workspace, second, fresh } = made;
  let { lastRun, exchanges } = made;
  const record = recorder(page, new URL(baseUrl).origin);
  const step = async (action: () => Promise<void>) => {
    await resetChallenges(setup.projectId);
    record.start();
    await action();
    await record.end();
  };
  // The Chapter shows, and the panel shows the Conversation of the tab: its last Run is complete, and each earlier
  // exchange shows.
  const loaded = async () => {
    await chapterShown(page, "Chapter A");
    await page.locator(`[data-assistant-run-id="${lastRun}"][data-assistant-dispatch="completed"]`).waitFor();
    await expect(page.locator("[data-assistant-history-run]")).toHaveCount(exchanges);
  };
  const suggestion = async (block: string) => {
    const asked = await message(page, suggest(block));
    const proposal = openedProposal(await settleRun(baseUrl, setup, asked.runId));
    lastRun = asked.runId;
    exchanges += 1;
    const candidate = page.locator(`[data-proposal-id="${proposal}"][data-proposal-eligibility="eligible"]`);
    await candidate.locator("button[data-proposal-accept]").waitFor();
    await candidate.locator("button[data-proposal-reject]").waitFor();
    return candidate;
  };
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
    assert.equal((await settleRun(baseUrl, setup, asked.runId)).status, "completed");
    lastRun = asked.runId;
    exchanges += 1;
    await page.locator(`[data-assistant-run-id="${asked.runId}"][data-assistant-dispatch="completed"]`).waitFor();
    await expect(page.locator("[data-assistant-current-run] .assistant-result")).toHaveText([ADVICE]);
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
  await page.close();
  return record.steps;
}

/**
 * The permitted difference of step 2 (decision of the coordinator on issue 2112, product issue 2115): at a selection in
 * the contents, the page can read the open Proposal list of the target Chapter before the Set Current Chapter command of
 * that switch (the arrival read of ADR 0105 section 3). No state of the page shows before the click if the read comes,
 * so the comparison leaves out 0 or 1 of these reads for each switch, and 2 or more fail the step.
 */
function withoutArrivalReads(seen: readonly Seen[]): { kept: Seen[]; failures: string[] } {
  const arrival = new Set<Seen>();
  const failures: string[] = [];
  let from = 0;
  for (const [index, entry] of seen.entries()) {
    if (entry.method !== "PUT" || entry.chapter === undefined) continue;
    const reads = seen.slice(from, index).filter((read) => read.method === "GET" && read.chapter === entry.chapter);
    if (reads.length > 1) failures.push(`${reads.length} arrival reads of the open Proposal list before one switch`);
    for (const read of reads) arrival.add(read);
    from = index + 1;
  }
  return { kept: seen.filter((entry) => !arrival.has(entry)), failures };
}

/**
 * Each end is a status below 400. The page can also abort the Run Watch of a Run that ended, with no status (ADR 0112,
 * decision of the coordinator on issue 2112). The comparison counts the Run Watch requests as each other request.
 */
function failedEnds(seen: readonly Seen[]): string[] {
  return seen.filter((entry) => !(typeof entry.end === "number" && entry.end < 400)
    && !(entry.end === "net::ERR_ABORTED" && RUN_WATCH.test(entry.route)))
    .map((entry) => `${entry.method} ${entry.route} ended with ${entry.end}`);
}

function counts(seen: readonly Seen[]) {
  const counted = new Map<string, number>();
  for (const entry of seen) {
    const key = `${entry.method} ${entry.route}`;
    counted.set(key, (counted.get(key) ?? 0) + 1);
  }
  return counted;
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
    const [fresh, used] = [[] as Seen[][], [] as Seen[][]];
    for (const [history, steps] of [[NEW, fresh], [USED, used]] as const) {
      steps.push(...await measureSteps(server.baseUrl, await makeHistory(context, server.baseUrl, history, errors)));
    }
    for (const [index, name] of STEPS.entries()) {
      const ends: string[] = [];
      const [a, b] = ([["new", fresh[index]!], ["used", used[index]!]] as const).map(([project, seen]) => {
        ends.push(...failedEnds(seen).map((end) => `${project}: ${end}`));
        if (index !== 1) return counts(seen);
        const { kept, failures } = withoutArrivalReads(seen);
        ends.push(...failures.map((failure) => `${project}: ${failure}`));
        return counts(kept);
      }) as [Map<string, number>, Map<string, number>];
      const keys = [...new Set([...a.keys(), ...b.keys()])].sort();
      assert.ok(keys.every((key) => a.get(key) === b.get(key)) && ends.length === 0, [
        `Step ${index + 1} (${name}) has other requests in the two Projects, or a request that failed:`,
        ...keys.map((key) => `${a.get(key) === b.get(key) ? " " : "*"} ${key}: new ${a.get(key) ?? 0}, `
          + `used ${b.get(key) ?? 0}`),
        ...ends,
      ].join("\n"));
    }
    assert.deepEqual(errors, []);
  } finally {
    for (const close of started.reverse()) await close();
  }
}

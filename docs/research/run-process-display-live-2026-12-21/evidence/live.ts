// The live run of #2506 (R16, R17, R18 of #2495): the end of a Run at its answer, the Work Note, and the page that
// shows the work of a Run, with the real model. One new Project with one Chapter of `cases.json`, written through the
// public commands. The first `createAgentRun` writes the Model Registration head and the research Registration of the
// Project binding, and the script starts the Worker only after a read of the store gives them. Thus the read comes
// before the first model request. Then the six Runs of `cases.json`, each in a new Conversation, one after the other: A1, A2, B1, B2, and W1 from this
// script through the public commands, and S1 from the composer of the Web Client, with its Steering Input. The Web
// Client opens the Conversation of B2 while B2 works, and the Conversations of the other Runs after their ends, with no
// new request, for the pictures at 1440 x 860. The script stops the Worker and exports the store after the last Run and
// after the Web Client case.
//
// STORYOS_LIVE_ROOT=<checkout> node live.ts <Server URL> <destination> <output directory>
// The Worker reads its keys itself (storyos-settings); this script reads no key and no env file.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.STORYOS_LIVE_ROOT ?? "";
assert.ok(root, "STORYOS_LIVE_ROOT is necessary");
const client = await import(`${root}/generated/typescript/storyos-public-release-1/client.mjs`);
const { authorEditRequest, runRequest } = await import(`${root}/apps/web/test/support/acceptance.ts`);
const { TestServer, createChapterInput, createProject, createVolumeInput } =
  await import(`${root}/apps/web/test/support/http-harness.ts`);
const { queryStoryOSPostgres } = await import(`${root}/apps/web/test/support/node-integration.ts`);
const { chromium } = await import(`${root}/apps/web/node_modules/playwright/index.mjs`);

const [baseUrl = "", destination = "", outDir = ""] = process.argv.slice(2);
assert.ok(baseUrl && destination && outDir, "usage: live.ts <Server URL> <destination> <output directory>");
const databaseUrl = process.env.STORYOS_TEST_DATABASE_URL ?? "";
assert.ok(databaseUrl, "STORYOS_TEST_DATABASE_URL is necessary");
type Case = { label: string; kind: string; start: "script" | "page"; text: string; steering?: string;
  page_while_working?: boolean };
const spec = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "cases.json"), "utf8")) as {
  chapter: { title: string; paragraphs: string[] }; cases: Case[] };
const COMMANDS_PER_MINUTE = 8;
const REQUEST_INPUT_LIMIT = 60_000;
const RUN_LIMIT_MS = 10 * 60_000;
mkdirSync(join(outDir, "pictures"), { recursive: true });
mkdirSync(join(outDir, "reads"), { recursive: true });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const lines: string[] = [];
function note(line: string): void {
  const stamped = `${new Date().toISOString()} ${line}`;
  lines.push(stamped);
  console.log(stamped);
  writeFileSync(join(outDir, "loader.log"), `${lines.join("\n")}\n`);
}
const save = (name: string, value: unknown) => writeFileSync(join(outDir, name), `${JSON.stringify(value, null, 2)}\n`);

// At most 8 commands in one minute, so that no command needs a reset of the challenge rate window.
const sent: number[] = [];
async function paced<T>(label: string, action: () => Promise<T>): Promise<T> {
  while (sent.length > 0 && Date.now() - (sent[0] ?? 0) >= 60_000) sent.shift();
  if (sent.length >= COMMANDS_PER_MINUTE) await sleep(60_000 - (Date.now() - (sent[0] ?? 0)) + 500);
  sent.push(Date.now());
  note(`command ${label}`);
  return action();
}

const sql = (query: string): Promise<string> => queryStoryOSPostgres(query);
async function rows<T>(query: string): Promise<T[]> {
  return JSON.parse(await sql(`SELECT coalesce(json_agg(row_to_json(q)), '[]'::json) FROM (${query}) AS q;`)) as T[];
}

let projectId = "";
let fetchImpl: typeof fetch = fetch;
const runLabels = new Map<string, string>();
const timeline: Array<{ label: string; run_id: string; conversation_id: string; sent_at: string; settled_ms: number;
  status: string }> = [];
let browser: any;
let page: any;

let worker: ChildProcess | undefined;
// One continuous packaged Worker, as run.sh started it in the earlier live run.
async function startWorker(): Promise<void> {
  const log = openSync(join(outDir, "worker.log"), "a");
  worker = spawn(join(root, "target/release-package/storyos-worker"), [], { cwd: root, stdio: ["ignore", log, log],
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", STORYOS_DATABASE_URL: databaseUrl,
      STORYOS_MODEL_DESTINATION: destination,
      STORYOS_SKILLS_DIR: join(root, "target/release-package/skill-packages") } });
  await sleep(2_000);
  assert.equal(worker.exitCode, null, "the Worker started");
  note(`Worker ${worker.pid} started`);
}
// The Worker stops also when the script fails.
process.on("exit", () => { worker?.kill("SIGTERM"); });
function stopWorker(): void {
  worker?.kill("SIGTERM");
  note("Worker stopped");
}

async function stop(reason: string): Promise<never> {
  stopWorker();
  note(`STOP: ${reason}`);
  if (projectId) await rawEvidence().catch((error) => note(`raw evidence: ${error}`));
  if (projectId) await writeMeasures().catch((error) => note(`measures: ${error}`));
  await browser?.close().catch(() => undefined);
  throw new Error(`STOP: ${reason}`);
}

// The stops of the plan: a request above 60,000 reported input tokens, a refused or cancelled Run, an AgentRun of
// another kind, a refusal of the request guard, `InvalidSubscription`, and a refusal of the destination.
async function checkLimits(label: string, show = true): Promise<void> {
  const [usage] = await rows<{ requests: number; request_max: number | null; other_runs: number; failed: number;
    exa: number }>(`
    SELECT (SELECT count(*) FROM storyos.model_attempts)::int AS requests,
      (SELECT max((payload #>> '{usage,input_tokens}')::int) FROM storyos.model_attempts)::int AS request_max,
      (SELECT count(*) FROM storyos.agent_runs WHERE run_kind NOT IN ('author', 'subrun'))::int AS other_runs,
      (SELECT count(*) FROM storyos.agent_runs WHERE status IN ('refused', 'cancelled'))::int AS failed,
      (SELECT used FROM live_guard.cap WHERE kind = 'exa')::int AS exa`);
  assert.ok(usage);
  if (show) note(`check after ${label}: ${JSON.stringify(usage)}`);
  if ((usage.request_max ?? 0) > REQUEST_INPUT_LIMIT || usage.other_runs > 0 || usage.failed > 0) {
    await stop(`a limit of the plan after ${label}: ${JSON.stringify(usage)}`);
  }
  const workerLog = join(outDir, "worker.log");
  const worker = existsSync(workerLog) ? readFileSync(workerLog, "utf8") : "";
  if (worker.includes("live_guard") || worker.includes('"sql_state":"P0001"')) {
    await stop(`the request guard refused a request after ${label}`);
  }
  if (worker.includes("InvalidSubscription")) await stop(`InvalidSubscription after ${label}`);
}

type Story = { projectId: string; baseUrl: string; fetchImpl: typeof fetch; key: () => string;
  binding: () => Record<string, unknown>; send: (command: string, body: unknown) => Promise<any>;
  treeRevision: () => Promise<string>; openEditorSession: () => Promise<any> };

const getRun = (runId: string) => client.getAgentRun({ baseUrl, projectId, fetchImpl, runId });

// Waits for the end of a Run, and calls `whileWorking` once, with the Run read, in each poll before the end.
async function waitForEnd(label: string, runId: string, sentAt: number,
  whileWorking?: (run: any) => Promise<void>): Promise<string> {
  let status = "";
  for (let poll = 0; ; poll += 1) {
    const run = await getRun(runId);
    const now = Date.now() - sentAt;
    if (run.status !== status) {
      status = run.status;
      note(`run ${label} status ${status} at ${now} ms`);
    }
    if (["completed", "refused", "cancelled", "paused", "failed"].includes(status)) return status;
    if (whileWorking) await whileWorking(run);
    if (now > RUN_LIMIT_MS) await stop(`no end of Run ${label} in 10 minutes`);
    if (poll % 10 === 9) await checkLimits(`Run ${label}`, false);
    await sleep(300);
  }
}

async function settle(item: Case, runId: string, conversationId: string, sentAt: number, status: string): Promise<void> {
  timeline.push({ label: item.label, run_id: runId, conversation_id: conversationId,
    sent_at: new Date(sentAt).toISOString(), settled_ms: Date.now() - sentAt, status });
  save(`reads/${item.label}-run.json`, await getRun(runId));
  await checkLimits(`Run ${item.label}`);
  if (status !== "completed") await stop(`Run ${item.label} ended ${status}`);
}

// One Run of the author from this script, in a new Conversation.
async function scriptRun(story: Story, chapterId: string, item: Case): Promise<void> {
  await checkLimits(`before Run ${item.label}`);
  const request = runRequest(chapterId, story.key(), item.text, { kind: "new" as const });
  let sentAt = 0;
  const created = await paced(`createAgentRun ${item.label}`, () => {
    sentAt = Date.now();
    return story.send("createAgentRun", { request });
  });
  const effect = created.response.effect;
  if (effect.kind !== "admitted") await stop(`the Run ${item.label} was not admitted: ${created.body}`);
  note(`run ${item.label} ${effect.run_id} conversation ${effect.conversation_id}`);
  runLabels.set(effect.run_id, item.label);
  if (worker === undefined) {
    await registrations("before-the-first-request");
    await startWorker();
  }
  let watched = false;
  let shots = 0;
  const status = await waitForEnd(item.label, effect.run_id, sentAt, item.page_while_working ? async (run) => {
    if (!watched) {
      watched = true;
      await openConversation(effect.conversation_id);
    }
    // A picture while the Run works, each time that the page shows one more Work Note, at most 4.
    const notes = await page.locator("[data-work-note]:visible").count();
    if (run.status !== "completed" && notes > shots && shots < 4) {
      shots = notes;
      await picture(`${item.label}-working-${shots}`);
      note(`${item.label} working: ${notes} Work Notes shown, ${await page.locator("[data-work-note]").count()} in all`);
    }
  } : undefined);
  await settle(item, effect.run_id, effect.conversation_id, sentAt, status);
}

async function picture(name: string): Promise<void> {
  await page.screenshot({ path: join(outDir, "pictures", `${name}-1440.png`) });
  const work = await page.locator("[data-assistant-work]").last().innerText().catch(() => "");
  writeFileSync(join(outDir, "pictures", `${name}.txt`), `${work}\n`);
}

async function openPage(): Promise<void> {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 860 } });
  await context.addCookies([{ name: "storyos_session", value: "session-a", url: `${baseUrl}/`, httpOnly: true,
    sameSite: "Strict" }]);
  page = await context.newPage();
}

// Opens the Project page and, through 历史对话, one Conversation.
async function openConversation(conversationId: string): Promise<void> {
  await page.goto(`${baseUrl}/projects/${projectId}`);
  await page.locator('textarea[name="assistant-message"]').waitFor({ timeout: 60_000 });
  await page.locator("[data-assistant-conversation-history]").click();
  await page.locator(`[data-assistant-conversation-entry="${conversationId}"]`).click({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
  note(`page: Conversation ${conversationId} open`);
}

// Opens each folded group of the shown work, and each step with sources, so that the picture shows them.
async function openWork(): Promise<void> {
  const groups = page.locator('[data-assistant-steps][aria-expanded="false"]:visible');
  for (let index = await groups.count(); index > 0; index -= 1) {
    await groups.first().click({ timeout: 2_000 }).catch(() => undefined);
  }
  const sourced = page.locator('li.work-step-opens > button[aria-expanded="false"]:visible');
  for (let index = await sourced.count(); index > 0; index -= 1) {
    await sourced.first().click({ timeout: 2_000 }).catch(() => undefined);
  }
  await page.waitForTimeout(400);
}

// S1: the request from the composer of the Web Client in a new Conversation, and the Steering Input from the
// composer while the Run works. Pictures of the live line and of the text while it grows, at most 1 each 1.5 s.
async function pageRun(item: Case): Promise<void> {
  await checkLimits(`before Run ${item.label}`);
  assert.ok(item.steering);
  await page.goto(`${baseUrl}/projects/${projectId}`);
  const composer = page.locator('textarea[name="assistant-message"]');
  await composer.waitFor({ timeout: 60_000 });
  await page.locator('[data-assistant-availability="available"]').waitFor({ timeout: 60_000 });
  // The page can open the newest Conversation after its load. 新对话 makes the next message start a new one.
  const fresh = page.locator("[data-assistant-new-conversation]");
  const exchanges = page.locator(".assistant-exchange");
  for (let wait = 0; wait < 40 && !(await fresh.isEnabled()); wait += 1) await sleep(500);
  if (await fresh.isEnabled()) await fresh.click();
  // After 新对话 the button is disabled and the panel shows no exchange until the next send.
  for (let wait = 0; wait < 40 && (await fresh.isEnabled() || await exchanges.count() > 0); wait += 1) await sleep(250);
  if (await exchanges.count() > 0) await stop(`the page shows a Conversation and no 新对话 before ${item.label}`);
  note(`${item.label}: the next message starts a new Conversation`);
  // Only a rehearsal on the Host fake gives a script line, so that the fake Run works long enough for the steering.
  await composer.fill(process.env.STORYOS_LIVE_PAGE_SCRIPT === undefined ? item.text
    : `${process.env.STORYOS_LIVE_PAGE_SCRIPT}\n${item.text}`);
  const sentAt = Date.now();
  await paced(`createAgentRun ${item.label} (page)`, () => composer.press("Enter"));
  const panel = page.locator("#writing-assistant-panel");
  let runId = "";
  for (let wait = 0; !runId && wait < 200; wait += 1) {
    const shown = (await panel.getAttribute("data-assistant-run-id")) ?? "";
    runId = runLabels.has(shown) ? "" : shown;
    if (!runId) await sleep(150);
  }
  if (!runId) await stop(`the page gave no Run of ${item.label}`);
  runLabels.set(runId, item.label);
  note(`run ${item.label} ${runId}`);
  let steered = false;
  let last = "";
  let shots = 0;
  let lastShot = 0;
  const status = await waitForEnd(item.label, runId, sentAt, async (run) => {
    const live = await page.locator(".work-live").count();
    if (!steered && live > 0) {
      steered = true;
      await picture(`${item.label}-live-before-steering`);
      await composer.fill(item.steering ?? "");
      await paced(`steerAgentRun ${item.label} (page)`, () => composer.press("Enter"));
      note(`${item.label}: Steering Input sent at ${Date.now() - sentAt} ms, Run status ${run.status}`);
      return;
    }
    const shown = await page.locator("[data-assistant-current-run]").innerText().catch(() => "");
    if (steered && shown !== last && shots < 16 && Date.now() - lastShot > 1_500) {
      last = shown;
      shots += 1;
      lastShot = Date.now();
      await picture(`${item.label}-working-${String(shots).padStart(2, "0")}`);
    }
  });
  if (!steered) await stop(`the Run ${item.label} ended before the page showed its live line`);
  const read = await getRun(runId);
  await settle(item, runId, read.conversation_id, sentAt, status);
  await page.waitForTimeout(2_000);
  await picture(`${item.label}-end-folded`);
  await openWork();
  await picture(`${item.label}-end-open`);
}

// The Chapter: the whole text in one edit, then one split for each paragraph.
async function writeChapter(story: Story, chapterId: string, editorSessionId: string): Promise<void> {
  let intent = 0;
  const edit = async (label: string, primitives: unknown[]) => {
    intent += 1;
    const request = await authorEditRequest({ baseUrl: story.baseUrl }, { prepared: { projectId: story.projectId,
      fetchImpl: story.fetchImpl }, session: { editor_session: { editor_session_id: editorSessionId } } },
    primitives, { kind: "authoritative" }, String(intent), (0xe400 + intent).toString(16));
    const edited = await paced(`applyAuthorEdit ${label}`, () => story.send("applyAuthorEdit", { request }));
    if (edited.response.effect.kind !== "authoritative_applied") await stop(`${label}: ${edited.body}`);
    return edited.response.effect.authoritative_revision;
  };
  const texts = spec.chapter.paragraphs;
  const empty = (await client.getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl, chapterId })).chapter.current_revision.blocks[0]?.manuscript_block_id ?? "";
  const whole = await edit("text", [{ kind: "replace_block_selection", manuscript_block_id: empty, from: 0, to: 0,
    text: texts.join("") }]);
  let blockId = whole.blocks[0]?.manuscript_block_id ?? "";
  const splits = texts.slice(0, -1).map((text) => {
    const split = { kind: "split_block", manuscript_block_id: blockId, offset: text.length,
      new_manuscript_block_id: story.key() };
    blockId = split.new_manuscript_block_id;
    return split;
  });
  const written = await edit("paragraphs", splits);
  assert.deepEqual(written.blocks.map((block: { text: string }) => block.text), texts, "the Blocks of the Chapter");
}

// The first step: which Model Registration head and which research Registration the store of the run has.
async function registrations(label: string): Promise<unknown> {
  const read = {
    model_registration_heads: await rows(`SELECT model_kind, model_registration_revision
      FROM storyos.model_registration_heads ORDER BY model_kind`),
    model_registration_revisions: await rows(`SELECT model_registration_revision, model_kind, api_surface,
      provider_model_id, capability_profile_revision FROM storyos.model_registration_revisions
      ORDER BY model_registration_revision`),
    tool_registration_revisions: await rows(`SELECT tool_registration_revision, registration_kind, server_url,
      server_name, protocol_revision, adapter_revision, lifecycle, quarantined_at, created_at
      FROM storyos.tool_registration_revisions ORDER BY created_at`),
    tool_registration_tools: await rows(`SELECT tool_registration_revision, tool_name, tool_spec_revision
      FROM storyos.tool_registration_tools ORDER BY tool_registration_revision, tool_name`),
  };
  save(`registrations-${label}.json`, read);
  note(`registrations ${label}: ${JSON.stringify(read)}`);
  return read;
}

const digest = (text: string | null) => text === null ? null : `sha256:${createHash("sha256").update(text).digest("hex")}`;
// A research result is a public read: the tag keeps its digest, its size, and the URL and title of each source, and not
// the text again.
function researchSummary(text: string | null): Record<string, unknown> {
  const body = text ?? "";
  const urls = [...new Set([...body.matchAll(/https?:\/\/[^\s"'<>)\]\\]+/gu)].map((match) => match[0]))];
  const titles = [...new Set([...body.matchAll(/"?[Tt]itle"?\s*[:=]\s*"?([^"\n\\]{1,200})/gu)]
    .map((match) => (match[1] ?? "").trim()))];
  return { result_digest_of_text: digest(text), result_characters: body.length, result_sources: urls,
    result_titles: titles };
}
// Puts the summary in place of each research output of a wire payload.
function reduceResearch(value: unknown, research: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((entry) => reduceResearch(entry, research));
  if (value === null || typeof value !== "object") return value;
  const entry = value as Record<string, unknown>;
  if (typeof entry.call_id === "string" && research.has(entry.call_id) && typeof entry.output === "string") {
    return { ...entry, output: { reduced_research_result: researchSummary(entry.output) } };
  }
  return Object.fromEntries(Object.entries(entry).map(([key, inner]) => [key, reduceResearch(inner, research)]));
}

async function rawEvidence(): Promise<void> {
  const attempts = await rows<{ model_attempt_id: string; run_id: string }>(`SELECT model_attempt_id, run_id::text
    FROM storyos.model_attempts ORDER BY model_attempt_id`);
  const research = new Set((await rows<{ call_id: string }>(`SELECT call_id FROM storyos.tool_calls
    WHERE registration_id <> 'host_tools'`)).map((row) => row.call_id));
  mkdirSync(join(outDir, "wire"), { recursive: true });
  const counts = new Map<string, number>();
  const index: Array<{ model_attempt_id: string; run_id: string; file: string }> = [];
  for (const attempt of attempts) {
    const label = runLabels.get(attempt.run_id) ?? attempt.run_id;
    const n = (counts.get(label) ?? 0) + 1;
    counts.set(label, n);
    const text = await sql(`SELECT payload #>> '{wire,serialized_payload}' FROM storyos.model_attempts
      WHERE model_attempt_id = '${attempt.model_attempt_id}'::uuid;`);
    const payload = text.trim() === "" ? null : reduceResearch(JSON.parse(text), research);
    const file = `wire/${label}-M${n}.json`;
    writeFileSync(join(outDir, file), `${JSON.stringify(payload, null, 2)}\n`);
    index.push({ ...attempt, file });
  }
  save("wire-index.json", index);
  const dump = async (name: string, query: string) => save(name, await rows(query));
  await dump("model-attempts.json", `SELECT a.model_attempt_id, a.run_id, r.run_kind, r.model_registration_revision,
    a.decision_position, a.attempt_role, a.dispatch_state,
    a.payload #>> '{execution_profile,mapping_revision}' AS mapping_revision,
    a.payload #>> '{response_reference}' AS response_reference, a.payload -> 'usage' AS usage,
    a.payload -> 'decision' AS decision, a.payload -> 'items' AS items
    FROM storyos.model_attempts AS a JOIN storyos.agent_runs AS r USING (owner_user_id, project_id, run_id)
    ORDER BY a.model_attempt_id`);
  // The wire payloads and this file keep only the summary of a research result.
  const calls = await rows<Record<string, unknown> & { registration_id: string; result_text: string | null }>(`
    SELECT tool_call_id, run_id, decision_position, call_position, function_name, registration_id,
      tool_registration_revision, tool_spec_revision, state, refusal, work_note, arguments, effect_outcome,
      destination_attempt_id, result_text, result_bytes
    FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  save("tool-calls.json", calls.map((call) => {
    if (call.registration_id === "host_tools") return call;
    const { result_text: text, ...rest } = call;
    return { ...rest, ...researchSummary(text) };
  }));
  await dump("guard-log.json", `SELECT at, kind, ref, role, position, run FROM live_guard.log ORDER BY at`);
  await dump("guard-cap.json", `SELECT kind, cap, used FROM live_guard.cap ORDER BY kind`);
  await dump("runs.json", `SELECT run_id, run_kind, status, conversation_id, model_registration_revision, ended_at
    FROM storyos.agent_runs ORDER BY run_id`);
  for (const run of timeline) {
    const conversation = await client.getProjectConversation({ baseUrl, projectId, fetchImpl,
      conversationId: run.conversation_id });
    save(`reads/${run.label}-conversation.json`, conversation);
  }
}

type Item = { role?: string; text?: string | null; name?: string | null; arguments?: string | null;
  summary?: string | null };
type Attempt = { model_attempt_id: string; run_id: string; decision_position: number; items: Item[] | null;
  usage: { input_tokens?: number; output_tokens?: number } | null };

// A function call has a name. A text item has text and no name. A reasoning item has a summary and no text.
const isCall = (item: Item) => typeof item.name === "string";

async function writeMeasures(): Promise<void> {
  const attempts = await rows<Attempt>(`SELECT a.model_attempt_id, a.run_id::text, a.decision_position::int,
      a.payload -> 'items' AS items, a.payload -> 'usage' AS usage
    FROM storyos.model_attempts AS a ORDER BY a.model_attempt_id`);
  const calls = await rows<{ run_id: string; decision_position: number; function_name: string; state: string;
    work_note: string | null; registration_id: string; tool_registration_revision: string | null }>(`
    SELECT run_id::text, decision_position::int, function_name, state, work_note, registration_id,
      tool_registration_revision::text FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  const names = new Set<string>();
  for (const file of JSON.parse(readFileSync(join(outDir, "wire-index.json"), "utf8")) as Array<{ file: string }>) {
    const payload = JSON.parse(readFileSync(join(outDir, file.file), "utf8"));
    for (const tool of payload?.tools ?? []) if (tool.name) names.add(tool.name);
  }
  const internal = (text: string) => [...new Set([
    ...[...names].filter((name) => text.includes(name)),
    ...[...text.matchAll(/storyos\.[a-z0-9._-]+|\b[a-z]+(?:_[a-z0-9]+)+\b/gu)].map((match) => match[0]),
  ])];
  const runs = timeline.map((run) => {
    const own = attempts.filter((attempt) => attempt.run_id === run.run_id);
    const ownCalls = calls.filter((call) => call.run_id === run.run_id);
    const responses = own.map((attempt, index) => {
      const items = attempt.items ?? [];
      const functionCalls = items.filter(isCall).map((item) => item.name);
      const text = items.filter((item) => !isCall(item)).map((item) => item.text ?? "").join("").trim();
      return { position: attempt.decision_position, text, function_calls: functionCalls,
        text_and_no_call: text.length > 0 && functionCalls.length === 0, last: index === own.length - 1,
        input_tokens: attempt.usage?.input_tokens ?? null, output_tokens: attempt.usage?.output_tokens ?? null };
    });
    const read = JSON.parse(readFileSync(join(outDir, "reads", `${run.label}-run.json`), "utf8"));
    const answers = (read.results ?? []).filter((result: { kind: string }) => result.kind === "answer")
      .map((result: { text: string }) => result.text);
    const notes = ownCalls.filter((call) => call.work_note).map((call) => ({ function_name: call.function_name,
      note: call.work_note }));
    const timelineNotes = (read.timeline ?? []).filter((entry: { kind: string }) => entry.kind === "work_note")
      .map((entry: { text: string }) => entry.text);
    const authorTexts = [...answers, ...notes.map((entry) => entry.note ?? ""),
      ...responses.filter((response) => response.text_and_no_call).map((response) => response.text)];
    return {
      label: run.label, run_id: run.run_id, status: run.status, settled_ms: run.settled_ms,
      requests: own.length, steps: own.length,
      responses,
      texts_with_no_call: responses.filter((response) => response.text_and_no_call).length,
      text_with_no_call_ended_run: responses.filter((response) => response.text_and_no_call)
        .map((response) => response.last && run.status === "completed"),
      calls: ownCalls.map((call) => `${call.function_name}:${call.state}`),
      work_notes: notes, timeline_work_notes: timelineNotes,
      run_preview: read.run_preview ?? null,
      research_calls: ownCalls.filter((call) => call.registration_id !== "host_tools")
        .map((call) => ({ function_name: call.function_name, state: call.state,
          tool_registration_revision: call.tool_registration_revision })),
      answers,
      internal_names: authorTexts.map((text) => ({ text, names: internal(text) }))
        .filter((entry) => entry.names.length > 0),
      started_at: read.started_at, ended_at: read.ended_at ?? null,
    };
  });
  const summary = { runs: runs.length, model_requests: attempts.length,
    texts_with_no_call: runs.reduce((sum, run) => sum + run.texts_with_no_call, 0),
    runs_with_two_or_more_steps: runs.filter((run) => run.steps >= 2).length,
    of_them_with_a_work_note: runs.filter((run) => run.steps >= 2 && run.work_notes.length > 0).length,
    internal_names: runs.flatMap((run) => run.internal_names), tool_names: [...names] };
  note(`summary ${JSON.stringify(summary)}`);
  save("measures.json", { summary, runs, timeline });
}

const project = await paced("createProject", () => createProject(TestServer.at(baseUrl), { title: "雾港来信",
  resetChallengeBudget: false }));
projectId = project.projectId;
fetchImpl = project.fetchImpl;
note(`project ${projectId}`);
await paced("updateProjectAssistance", () => project.send("updateProjectAssistance", { request: {
  command_schema: "storyos.command.update-project-assistance.request.v1",
  update_project_assistance_input: { availability: "available", expected_assistance_revision: "0", ...project.binding() },
} }));
const volume = await paced("createVolume", async () => project.send("createVolume",
  createVolumeInput(project, "第一卷", await project.treeRevision())));
if (volume.response.effect.kind !== "authoritative_applied") await stop(volume.body);
const chapter = await paced("createChapter", async () => project.send("createChapter",
  createChapterInput(project, volume.response.effect.volume_id, spec.chapter.title, await project.treeRevision())));
if (chapter.response.effect.kind !== "authoritative_applied") await stop(chapter.body);
const chapterId: string = chapter.response.effect.chapter_id;
const opened = await paced("createEditorSession", () => project.openEditorSession());
assert.equal(opened.base_snapshot.chapter_id, chapterId, "the new Chapter is the Current Chapter");
await writeChapter(project, chapterId, opened.editor_session.editor_session_id);
save("project.json", { projectId, chapterId });
await registrations("after-the-setup");
await checkLimits("the setup");
await openPage();
// Only a rehearsal names a part of the cases.
const only = process.env.STORYOS_LIVE_CASES?.split(",");
for (const item of spec.cases.filter((entry) => only === undefined || only.includes(entry.label))) {
  if (item.start === "script") await scriptRun(project, chapterId, item);
  else await pageRun(item);
}
// The pictures of the ended Runs, with no new request.
for (const run of timeline.filter((entry) => entry.label !== "S1")) {
  await openConversation(run.conversation_id);
  await picture(`${run.label}-end-folded`);
  await openWork();
  await picture(`${run.label}-end-open`);
}
stopWorker();
await registrations("after-the-last-run");
await browser.close();
await rawEvidence();
note("raw evidence written");
await writeMeasures();
note("measures written");

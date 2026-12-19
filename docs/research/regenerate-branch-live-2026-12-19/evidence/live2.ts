// The second live run of #2406 ("Plan of the second run"): the marked fact of turn 1 is a code that only the answer of
// turn 1 has. From the script of the first run (ADR 0137,
// ADR 0138, ADR 0140). One new Project with one Chapter of 3 paragraphs, written through the public
// commands, then the steps of `plan.md`, one after the other. The script reads `getAgentRun` about each 0.3 s. It
// checks each step and the stored wire payload of each first request, and it stops at the first result outside the
// plan. With STORYOS_LIVE_REHEARSAL=1 (the fake destination) it notes a failed check and goes on. It writes no SQL row.
//
// STORYOS_LIVE_ROOT=<checkout> node live2.ts <Server URL> <Worker PID> <output directory>
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.env.STORYOS_LIVE_ROOT ?? "";
assert.ok(root, "STORYOS_LIVE_ROOT is necessary");
const rehearsal = process.env.STORYOS_LIVE_REHEARSAL === "1";
const client = await import(`${root}/generated/typescript/storyos-public-release-1/client.mjs`);
const { authorEditRequest, runRequest } = await import(`${root}/apps/web/test/support/acceptance.ts`);
const { TestServer, createChapterInput, createProject, createVolumeInput } =
  await import(`${root}/apps/web/test/support/http-harness.ts`);
const { queryStoryOSPostgres } = await import(`${root}/apps/web/test/support/node-integration.ts`);

const [baseUrl = "", workerPid = "", outDir = ""] = process.argv.slice(2);
assert.ok(baseUrl && workerPid && outDir, "usage: live2.ts <Server URL> <Worker PID> <output directory>");
const PARAGRAPHS = [
  "雾港的灯塔在海湾最北端，白色的塔身被海风吹得斑驳，塔顶的灯每隔九秒转一圈，照亮整片灰色的海面，也照亮码头上那排旧木屋。",
  "守塔的人每天傍晚爬上一百二十级台阶去点灯。",
  "夜里的雾很重，船都停在港里。",
];
const COMMANDS_PER_MINUTE = 8;
const REQUEST_INPUT_LIMIT = 60_000;
const RUN_LIMIT_MS = 10 * 60_000;
mkdirSync(outDir, { recursive: true });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const lines: string[] = [];
function note(line: string): void {
  const stamped = `${new Date().toISOString()} ${line}`;
  lines.push(stamped);
  console.log(stamped);
  writeFileSync(join(outDir, "loader.log"), `${lines.join("\n")}\n`);
}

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
const runLabels = new Map<string, string>();
const answers: Record<string, unknown> = {};
const checks: Array<{ label: string; check: string; passed: boolean; detail: unknown }> = [];
const reads: Record<string, unknown> = {};

async function stop(reason: string): Promise<never> {
  process.kill(Number(workerPid), "SIGTERM");
  note(`STOP: ${reason}`);
  if (projectId) await evidence().catch((error) => note(`evidence: ${error}`));
  throw new Error(`STOP: ${reason}`);
}

async function expect(label: string, check: string, passed: boolean, detail: unknown, hard = true): Promise<void> {
  checks.push({ label, check, passed, detail });
  writeFileSync(join(outDir, "checks.json"), `${JSON.stringify(checks, null, 2)}\n`);
  note(`check ${label} ${check}: ${passed ? "PASS" : "FAIL"} ${JSON.stringify(detail)}`);
  if (!passed && hard && !rehearsal) await stop(`${label}: ${check}`);
}

/** A read with no model request, kept as evidence of what the page shows; a failed check of it is noted only. */
async function shown(name: string, read: () => Promise<any>): Promise<any> {
  const value = await read();
  reads[name] = value;
  writeFileSync(join(outDir, "reads.json"), `${JSON.stringify(reads, null, 2)}\n`);
  return value;
}
const rowsOf = (read: any) => (read.runs as Array<{ run_id: string; conversation_id: string; versions?: string[] }>)
  .map((row) => [row.run_id, row.conversation_id, row.versions ?? null]);

// The stops of the plan: a request above 60,000 reported input tokens, a Run that is refused or cancelled, an
// AgentRun of another kind, a refusal of the request guard, or InvalidSubscription.
async function checkLimits(label: string): Promise<void> {
  const [usage] = await rows<{ requests: number; request_max: number | null; other_runs: number; failed: number }>(`
    SELECT (SELECT count(*) FROM storyos.model_attempts)::int AS requests,
      (SELECT max((payload #>> '{usage,input_tokens}')::int) FROM storyos.model_attempts)::int AS request_max,
      (SELECT count(*) FROM storyos.agent_runs WHERE run_kind <> 'author')::int AS other_runs,
      (SELECT count(*) FROM storyos.agent_runs WHERE status IN ('refused', 'cancelled'))::int AS failed`);
  assert.ok(usage);
  note(`limits after ${label}: ${JSON.stringify(usage)}`);
  if ((usage.request_max ?? 0) > REQUEST_INPUT_LIMIT || usage.other_runs > 0 || usage.failed > 0) {
    await stop(`a limit of the plan after ${label}: ${JSON.stringify(usage)}`);
  }
  const worker = readFileSync(join(outDir, "worker.log"), "utf8");
  if (worker.includes("live_guard") || worker.includes('"sql_state":"P0001"')) await stop(`the guard refused after ${label}`);
  if (worker.includes("InvalidSubscription")) await stop(`InvalidSubscription after ${label}`);
}

type Story = { projectId: string; baseUrl: string; fetchImpl: typeof fetch; key: () => string;
  binding: () => Record<string, unknown>; send: (command: string, body: unknown) => Promise<any>;
  treeRevision: () => Promise<string>; openEditorSession: () => Promise<any> };
type Step = { runId: string; conversationId: string; closed: string[]; answer: string; proposals: string[] };

/** Sends one createAgentRun and waits for the end of its Run. */
async function step(story: Story, chapterId: string, label: string, conversation: unknown, text = ""): Promise<Step> {
  await checkLimits(`before ${label}`);
  const request = runRequest(chapterId, story.key(), text, conversation);
  if (!text) {
    // A version has no message, no Working Target, and no Skill selection (ADR 0138).
    const input = request.create_agent_run_input as Record<string, unknown>;
    delete input.author_message;
    delete input.working_target;
  }
  let sentAt = 0;
  const created = await paced(`createAgentRun ${label}`, () => {
    sentAt = Date.now();
    return story.send("createAgentRun", { request });
  });
  answers[label] = created.response;
  const effect = created.response.effect;
  if (effect.kind !== "admitted") await stop(`${label} was not admitted: ${created.body}`);
  note(`run ${label} ${effect.run_id} conversation ${effect.conversation_id} closed ${JSON.stringify(effect.closed_proposal_ids)}`);
  runLabels.set(effect.run_id, label);
  let status = "";
  let run: any = null;
  for (;;) {
    run = await client.getAgentRun({ baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl,
      runId: effect.run_id });
    const now = Date.now() - sentAt;
    if (run.status !== status) {
      status = run.status;
      note(`run ${label} status ${status} at ${now} ms`);
    }
    if (["completed", "refused", "cancelled"].includes(status)) break;
    if (now > RUN_LIMIT_MS) await stop(`no end of ${label} in 10 minutes`);
    await sleep(300);
  }
  await checkLimits(label);
  if (status !== "completed") await stop(`${label} ended ${status}`);
  const results = (run.results ?? []) as Array<{ kind: string; text?: string; proposal_id?: string }>;
  const answer = results.filter((result) => result.kind === "answer").map((result) => result.text ?? "").join("\n");
  note(`answer ${label}: ${JSON.stringify(answer)}`);
  return { runId: effect.run_id, conversationId: effect.conversation_id, closed: effect.closed_proposal_ids, answer,
    proposals: results.filter((result) => result.kind === "proposal").map((result) => result.proposal_id ?? "") };
}

type Wire = { position: number; previous: string | null; turns: string[]; input: string };
/** The decision requests of the Run as the stored wire payloads give them, and the response of its last request. */
async function wire(runId: string): Promise<{ requests: Wire[]; response: string | null }> {
  const attempts = await rows<{ position: number; wire: string | null; response: string | null }>(`
    SELECT decision_position::int AS position, payload #>> '{wire,serialized_payload}' AS wire,
           payload #>> '{response_reference}' AS response
      FROM storyos.model_attempts WHERE run_id = '${runId}'::uuid AND attempt_role = 'decision'
     ORDER BY model_attempt_id`);
  const requests = attempts.map((attempt) => {
    const body = attempt.wire ? JSON.parse(attempt.wire) : {};
    const input = JSON.stringify(body.input ?? null);
    return { position: attempt.position, previous: body.previous_response_id ?? null,
      turns: [...input.matchAll(/\[turn (\d+)\]/gu)].map((match) => match[1] ?? ""), input };
  });
  return { requests, response: attempts.at(-1)?.response ?? null };
}

/** The checks of the first request of a Run: its prior response and the turns of its section of earlier turns. */
async function checkFirst(label: string, runId: string, previous: string | null, turns: string[],
  texts: string[] = []): Promise<void> {
  const { requests } = await wire(runId);
  const first = requests[0];
  await expect(label, "first request: prior response and earlier turns", first !== undefined
    && first.previous === previous && JSON.stringify(first.turns) === JSON.stringify(turns)
    && texts.every((text) => first.input.includes(JSON.stringify(text).slice(1, -1))),
  { previous: first?.previous ?? null, expected_previous: previous, turns: first?.turns ?? null,
    expected_turns: turns, texts_in_input: texts.map((text) => first?.input.includes(JSON.stringify(text).slice(1, -1))) });
  for (const [index, later] of requests.slice(1).entries()) {
    const before = (await rows<{ response: string | null }>(`SELECT payload #>> '{response_reference}' AS response
      FROM storyos.model_attempts WHERE run_id = '${runId}'::uuid AND attempt_role = 'decision'
      ORDER BY model_attempt_id OFFSET ${index} LIMIT 1`))[0]?.response ?? null;
    await expect(label, `request ${index + 2} continues the request before it`, later.previous === before,
      { previous: later.previous, expected: before });
  }
}

const CODE = /(?<![A-Z0-9])(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*[0-9])[A-Z0-9]{8}(?![A-Z0-9])/u;
const code = (text: string) => CODE.exec(text)?.[0] ?? null;

async function evidence(): Promise<void> {
  const attempts = await rows<{ model_attempt_id: string; run_id: string }>(`SELECT model_attempt_id, run_id::text
    FROM storyos.model_attempts ORDER BY model_attempt_id`);
  mkdirSync(join(outDir, "wire"), { recursive: true });
  const counts = new Map<string, number>();
  const index: Array<{ model_attempt_id: string; run_id: string; file: string }> = [];
  for (const attempt of attempts) {
    const label = runLabels.get(attempt.run_id) ?? attempt.run_id;
    const n = (counts.get(label) ?? 0) + 1;
    counts.set(label, n);
    const text = await sql(`SELECT payload #>> '{wire,serialized_payload}' FROM storyos.model_attempts
      WHERE model_attempt_id = '${attempt.model_attempt_id}'::uuid;`);
    const file = `wire/${label}-M${n}.json`;
    writeFileSync(join(outDir, file), `${JSON.stringify(text.trim() === "" ? null : JSON.parse(text), null, 2)}\n`);
    index.push({ ...attempt, file });
  }
  writeFileSync(join(outDir, "wire-index.json"), `${JSON.stringify(index, null, 2)}\n`);
  const dump = async (name: string, query: string) => writeFileSync(join(outDir, name),
    `${JSON.stringify(await rows(query), null, 2)}\n`);
  await dump("model-attempts.json", `SELECT a.model_attempt_id, a.run_id, r.model_registration_revision,
    a.decision_position, a.attempt_role, a.dispatch_state,
    a.payload #>> '{execution_profile,mapping_revision}' AS mapping_revision,
    a.payload #>> '{response_reference}' AS response_reference, a.payload -> 'usage' AS usage,
    a.payload -> 'decision' AS decision, a.payload -> 'items' AS items
    FROM storyos.model_attempts AS a JOIN storyos.agent_runs AS r USING (owner_user_id, project_id, run_id)
    ORDER BY a.model_attempt_id`);
  await dump("tool-calls.json", `SELECT tool_call_id, run_id, decision_position, call_position, function_name, state,
    refusal, arguments, result_text FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  await dump("runs.json", `SELECT * FROM storyos.agent_runs ORDER BY run_id`);
  await dump("proposals.json", `SELECT * FROM storyos.proposals ORDER BY proposal_id`);
  await dump("proposal-revisions.json", `SELECT * FROM storyos.proposal_revisions ORDER BY proposal_id, revision_id`);
  await dump("proposal-operations.json", `SELECT * FROM storyos.proposal_operations ORDER BY proposal_id, operation_id`);
  await dump("guard-log.json", `SELECT at, kind, ref, role, position, run FROM live_guard.log ORDER BY at`);
  writeFileSync(join(outDir, "answers.json"), `${JSON.stringify({ labels: Object.fromEntries(runLabels), answers },
    null, 2)}\n`);
}

// The Chapter: the whole text in one edit, then one split for each paragraph.
async function writeChapter(story: Story, chapterId: string, editorSessionId: string): Promise<string[]> {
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
  const empty = (await client.getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl, chapterId })).chapter.current_revision.blocks[0]?.manuscript_block_id ?? "";
  const whole = await edit("text", [{ kind: "replace_block_selection", manuscript_block_id: empty, from: 0, to: 0,
    text: PARAGRAPHS.join("") }]);
  let blockId = whole.blocks[0]?.manuscript_block_id ?? "";
  const splits = PARAGRAPHS.slice(0, -1).map((text) => {
    const split = { kind: "split_block", manuscript_block_id: blockId, offset: text.length,
      new_manuscript_block_id: story.key() };
    blockId = split.new_manuscript_block_id;
    return split;
  });
  const written = await edit("paragraphs", splits);
  assert.deepEqual(written.blocks.map((block: { text: string }) => block.text), PARAGRAPHS, "the Blocks of the Chapter");
  return written.blocks.map((block: { manuscript_block_id: string }) => block.manuscript_block_id);
}

const project = await paced("createProject", () => createProject(TestServer.at(baseUrl), { title: "雾港",
  resetChallengeBudget: false }));
projectId = project.projectId;
note(`project ${projectId}`);
await paced("updateProjectAssistance", () => project.send("updateProjectAssistance", { request: {
  command_schema: "storyos.command.update-project-assistance.request.v1",
  update_project_assistance_input: { availability: "available", expected_assistance_revision: "0", ...project.binding() },
} }));
const volume = await paced("createVolume", async () => project.send("createVolume",
  createVolumeInput(project, "第一卷", await project.treeRevision())));
if (volume.response.effect.kind !== "authoritative_applied") await stop(volume.body);
const chapter = await paced("createChapter", async () => project.send("createChapter",
  createChapterInput(project, volume.response.effect.volume_id, "灯塔", await project.treeRevision())));
if (chapter.response.effect.kind !== "authoritative_applied") await stop(chapter.body);
const chapterId: string = chapter.response.effect.chapter_id;
const opened = await paced("createEditorSession", () => project.openEditorSession());
assert.equal(opened.base_snapshot.chapter_id, chapterId, "the new Chapter is the Current Chapter");
const editorSessionId: string = opened.editor_session.editor_session_id;
const blocks = await writeChapter(project, chapterId, editorSessionId);
writeFileSync(join(outDir, "project.json"), `${JSON.stringify({ projectId, chapterId, blocks }, null, 2)}\n`);
await checkLimits("the setup");

const M_A1 = "请编一个 8 位编号，大写字母和数字随机混合，只回答这个编号。不要调用任何工具，不要写入记忆。";
const M_A2 = "你上一条回答里的编号是多少？再另编一个新的 8 位编号。只回答：「旧编号<旧编号>，新编号<新编号>」。";
const M_C1 = "你上一条回答里的编号是多少？只回答编号。";
const codes = (text: string) => [...text.matchAll(new RegExp(CODE.source, "gu"))].map((match) => match[0]);

/** No request of the run has a Memory index section, and no request has `k1` outside the section of earlier turns. */
async function checkNoMemory(label: string, k1: string | null): Promise<void> {
  const [entries] = await rows<{ entries: number }>(`SELECT count(*)::int AS entries FROM storyos.memory_entry_versions`);
  const all = (await Promise.all([...runLabels].map(async ([run, name]) => (await wire(run)).requests
    .map((request) => ({ name, request }))))).flat();
  const memory = all.filter(({ request }) => request.input.includes("Memory index")).map(({ name }) => name);
  const leaked = all.filter(({ request }) => k1 !== null && request.input.replace(/\[turn 1\][^]*?Author request:/u, "")
    .includes(k1)).map(({ name, request }) => `${name}-${request.position}`);
  await expect(label, "no Memory entry, no Memory index, and K1 only in the earlier turns", (entries?.entries ?? 0) === 0
    && memory.length === 0 && leaked.length === 0, { entries: entries?.entries ?? null, memory, leaked });
}

const a1 = await step(project, chapterId, "A1'", { kind: "new" }, M_A1);
await checkFirst("A1'", a1.runId, null, []);
const k1 = code(a1.answer);
const a1Calls = await rows<{ function_name: string }>(`SELECT function_name FROM storyos.tool_calls
  WHERE run_id = '${a1.runId}'::uuid ORDER BY decision_position, call_position`);
await expect("A1'", "a code K1, and no ToolCall other than finish", k1 !== null
  && a1Calls.every((call) => call.function_name === "finish"), { k1, calls: a1Calls.map((call) => call.function_name) });
await checkNoMemory("A1'", k1);
const a1Response = (await wire(a1.runId)).response;
const inA = { kind: "existing", conversation_id: a1.conversationId };
const a2 = await step(project, chapterId, "A2'", inA, M_A2);
await checkFirst("A2'", a2.runId, a1Response, []);
const a2Codes = codes(a2.answer);
const k2 = a2Codes.find((value) => value !== k1) ?? null;
await expect("A2'", "K1 and a new code K2", a2Codes.includes(k1 ?? "-") && k2 !== null, { k1, codes: a2Codes });
const a2v = await step(project, chapterId, "A2v'", { kind: "version", conversation_id: a1.conversationId,
  run_id: a2.runId });
await checkFirst("A2v'", a2v.runId, a1Response, []);
const a2vCodes = codes(a2v.answer);
await expect("A2v'", "K1 and a new code that is not K2", a2vCodes.includes(k1 ?? "-")
  && a2vCodes.some((value) => value !== k1 && value !== k2), { k1, k2, codes: a2vCodes });
const c1 = await step(project, chapterId, "C1'", { kind: "branch", run_id: a1.runId }, M_C1);
await expect("C1'", "a new Conversation", c1.conversationId !== a1.conversationId, c1.conversationId);
await checkFirst("C1'", c1.runId, null, ["1"], [M_A1, a1.answer]);
await expect("C1'", "the section [turn 1] has K1 in the answer of the assistant", (await wire(c1.runId)).requests[0]
  ?.input.includes(`Assistant:\\n${a1.answer}`) === true, null);
await expect("C1'", "answer has K1", c1.answer.includes(k1 ?? "-"), { k1 });
await checkNoMemory("C1'", k1);
await checkLimits("the last step");
process.kill(Number(workerPid), "SIGTERM");
note("Worker stopped");
await evidence();
note("evidence written");

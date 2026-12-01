// The live check of the Reasoning Effort of 2026-12-01 (plan.md, #2035). One Project gets Chapters 1 to 3 of
// `fixtures/memory-calibration/` through the public commands. A scenario `minimal`, `low`, `medium`, or `high` sends one
// Run of the author with that Reasoning Effort: a rewrite of one paragraph. The scenario `mixed` sends three Runs with
// three values in one Project Conversation, one Run with no value that starts a Subrun, and then one Chapter capture,
// one consolidation pass, and one intent pass. While a Run works, the script reads `getAgentRun` each second and keeps
// the time of the first Run preview, of the first result, and of the settlement. The only SQL writes are the
// statements of `due.sql`, which make a row of the Memory work schedule due now. The script stops the Worker after
// the last step.
//
// STORYOS_LIVE_ROOT=<checkout> node live.ts <Server URL> <Worker PID> <output directory> <scenario>
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.env.STORYOS_LIVE_ROOT ?? "";
assert.ok(root, "STORYOS_LIVE_ROOT is necessary");
const client = await import(`${root}/generated/typescript/storyos-public-release-1/client.mjs`);
const { authorEditRequest, runRequest } = await import(`${root}/apps/web/test/support/acceptance.ts`);
const { TestServer, createChapterInput, createProject, createVolumeInput } =
  await import(`${root}/apps/web/test/support/http-harness.ts`);
const { queryStoryOSPostgres } = await import(`${root}/apps/web/test/support/node-integration.ts`);

const [baseUrl = "", workerPid = "", outDir = "", scenario = ""] = process.argv.slice(2);
assert.ok(baseUrl && workerPid && outDir && scenario, "usage: live.ts <Server URL> <Worker PID> <output directory> <scenario>");
const EFFORTS = ["minimal", "low", "medium", "high"];
assert.ok([...EFFORTS, "mixed"].includes(scenario), `unknown scenario ${scenario}`);
const fixtures = join(root, "fixtures", "memory-calibration");
const COMMANDS_PER_MINUTE = 8;
const REQUEST_INPUT_LIMIT = 60_000;
const RUN_LIMIT_MS = 15 * 60_000;
const REWRITE = "请改写本章里以“知遥站在灵堂一侧”开头的那一段，让它更有画面感，不超过120字。";
const QUESTION = "沈知遥在第一章里是怎么到临水街的？请用三句话回答。";
const SHORTER = "请把你刚才的回答缩成一句话。";
const DETAIL = "在你的回答里，她到临水街的那天是什么天气？只用一句话回答。";
// Only a rehearsal on `host_fake` sets STORYOS_REHEARSAL_SUBRUN: then the Subrun Run is the Subrun script of the fake.
const SUBRUN = process.env.STORYOS_REHEARSAL_SUBRUN === "1" ? "SCRIPT:start_subrun"
  : "请交给一个子任务：从第一章到第三章逐章通读，每一步只读一章，然后列出每一章里出现的地名。";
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
const count = async (query: string) => Number(await sql(query));
async function rows<T>(query: string): Promise<T[]> {
  return JSON.parse(await sql(`SELECT coalesce(json_agg(row_to_json(q)), '[]'::json) FROM (${query}) AS q;`)) as T[];
}

let projectId = "";
async function stop(reason: string): Promise<never> {
  process.kill(Number(workerPid), "SIGTERM");
  note(`STOP: ${reason}`);
  if (projectId) await rawEvidence().catch((error) => note(`raw evidence: ${error}`));
  if (projectId) await writeMeasures().catch((error) => note(`measures: ${error}`));
  throw new Error(`STOP: ${reason}`);
}

// The stops of the plan, read only: a request above 60,000 reported input tokens, a Run that is refused or cancelled,
// an AgentRun of another kind, or a refusal of the request guard.
async function checkLimits(label: string, show = true): Promise<void> {
  const [usage] = await rows<{ requests: number; request_max: number | null; other_runs: number; failed: number }>(`
    SELECT (SELECT count(*) FROM storyos.model_attempts)::int AS requests,
      (SELECT max((payload #>> '{usage,input_tokens}')::int) FROM storyos.model_attempts)::int AS request_max,
      (SELECT count(*) FROM storyos.agent_runs WHERE run_kind NOT IN ('author', 'subrun', 'memory_capture',
        'memory_consolidation', 'intent_pass'))::int AS other_runs,
      (SELECT count(*) FROM storyos.agent_runs WHERE status IN ('refused', 'cancelled'))::int AS failed`);
  assert.ok(usage);
  if (show) note(`check after ${label}: ${JSON.stringify(usage)}`);
  if ((usage.request_max ?? 0) > REQUEST_INPUT_LIMIT || usage.other_runs > 0 || usage.failed > 0) {
    await stop(`a limit of the plan after ${label}: ${JSON.stringify(usage)}`);
  }
  if (readFileSync(join(outDir, "worker.log"), "utf8").includes("live_guard")) {
    await stop(`the request guard refused a request after ${label}`);
  }
}

type Story = { projectId: string; baseUrl: string; fetchImpl: typeof fetch; key: () => string;
  binding: () => Record<string, unknown>; send: (command: string, body: unknown) => Promise<any>;
  treeRevision: () => Promise<string>; chapterIds: string[]; editorSessionId: string; intent: number;
  current: string };

type RunMeasure = { label: string; run_id: string; conversation_id: string; effort: string | null; text: string;
  sent_at: string; first_preview_ms: number | null; first_result_ms: number | null; settled_ms: number; status: string;
  subruns: unknown; results: unknown };
type RunSpec = { label: string; chapter: number; text: string; effort?: string; conversation?: string };
const runMeasures: RunMeasure[] = [];

// One Run of the author to its settlement: in a new Conversation, or in the Conversation of `spec.conversation`. The
// request has `reasoning_effort` only when `spec.effort` has a value.
async function authorRun(story: Story, spec: RunSpec): Promise<{ runId: string; conversationId: string }> {
  await setCurrent(story, spec.chapter);
  await checkLimits(`before Run ${spec.label}`);
  const request = runRequest(story.current, story.key(), spec.text, spec.conversation
    ? { kind: "existing" as const, conversation_id: spec.conversation } : { kind: "new" as const });
  if (spec.effort) Object.assign(request.create_agent_run_input, { reasoning_effort: spec.effort });
  let sentAt = 0;
  const created = await paced(`createAgentRun ${spec.label}`, () => {
    sentAt = Date.now();
    return story.send("createAgentRun", { request });
  });
  const effect = created.response.effect;
  if (effect.kind !== "admitted") await stop(`the Run of ${spec.label} was not admitted: ${created.body}`);
  note(`run ${spec.label} ${effect.run_id} effort ${spec.effort ?? "none"}`);
  const conversationId = await sql(`SELECT conversation_id FROM storyos.agent_runs
    WHERE run_id = '${effect.run_id}'::uuid;`);
  let subruns = "null";
  let firstPreview: number | null = null;
  let firstResult: number | null = null;
  let status = "";
  let results: unknown = null;
  for (let poll = 0; ; poll += 1) {
    const run = await client.getAgentRun({ baseUrl: story.baseUrl, projectId: story.projectId,
      fetchImpl: story.fetchImpl, runId: effect.run_id });
    const now = Date.now() - sentAt;
    const preview = run.run_preview;
    const shown = (preview?.answer_text ?? "").length > 0
      || (preview?.change_texts ?? []).some((text: string) => text.length > 0);
    if (shown && firstPreview === null) {
      firstPreview = now;
      note(`run ${spec.label} first preview at ${now} ms`);
    }
    if ((run.results ?? []).length > 0 && firstResult === null) {
      firstResult = now;
      note(`run ${spec.label} first result at ${now} ms`);
    }
    if (JSON.stringify(run.subruns ?? null) !== subruns) {
      subruns = JSON.stringify(run.subruns ?? null);
      note(`run ${spec.label} subruns ${subruns} at ${now} ms`);
    }
    if (run.status !== status) {
      status = run.status;
      note(`run ${spec.label} status ${status} at ${now} ms`);
    }
    if (["completed", "refused", "cancelled"].includes(status)) {
      results = run.results ?? [];
      runMeasures.push({ label: spec.label, run_id: effect.run_id, conversation_id: conversationId,
        effort: spec.effort ?? null, text: spec.text, sent_at: new Date(sentAt).toISOString(),
        first_preview_ms: firstPreview, first_result_ms: firstResult, settled_ms: now, status,
        subruns: JSON.parse(subruns), results });
      break;
    }
    if (now > RUN_LIMIT_MS) await stop(`no end of Run ${spec.label} in 15 minutes`);
    if (poll % 5 === 4) await checkLimits(`Run ${spec.label}`, false);
    await sleep(1_000);
  }
  await checkLimits(`Run ${spec.label}`);
  if (status !== "completed") await stop(`Run ${spec.label} ended ${status}`);
  return { runId: effect.run_id, conversationId };
}

// Each poll also checks the stops of the plan.
async function until(label: string, check: () => Promise<boolean>, limitMs: number): Promise<void> {
  const start = Date.now();
  let shown = start;
  for (;;) {
    await checkLimits(label, false);
    if (await check()) break;
    if (Date.now() - start > limitMs) await stop(`no end of ${label} in ${limitMs / 60_000} minutes`);
    if (Date.now() - shown > 60_000) { note(`wait ${label}`); shown = Date.now(); }
    await sleep(5_000);
  }
  note(`done ${label} after ${Date.now() - start} ms`);
}

// The one kind of SQL write of the script: a row of the Memory work schedule becomes due now.
const statements: string[] = [];
async function makeDue(kind: "chapter_capture" | "consolidation", sourceId: string): Promise<void> {
  const statement = `UPDATE storyos.memory_work_schedules SET due_at = now() WHERE project_id = '${projectId}'::uuid`
    + ` AND work_kind = '${kind}' AND source_id = '${sourceId}'::uuid`;
  const changed = await sql(`WITH moved AS (${statement} RETURNING 1) SELECT count(*) FROM moved;`);
  statements.push(`-- ${new Date().toISOString()}: ${changed} row\n${statement};`);
  writeFileSync(join(outDir, "due.sql"), `${statements.join("\n")}\n`);
  note(`due ${kind} ${sourceId}: ${changed} row`);
  if (changed !== "1") await stop(`the statement must change exactly 1 row: ${statement}`);
}

// One Chapter capture, then one consolidation pass, then one intent pass. The capture and the pass start from the
// statement when they did not start by time. The intent pass starts by the rules of the Worker.
async function backgroundWork(chapterId: string): Promise<void> {
  const project = `project_id = '${projectId}'::uuid`;
  const settled = (table: string) => count(`SELECT count(*) FROM storyos.${table} WHERE ${project}
    AND outcome IS NOT NULL;`);
  if (await count(`SELECT count(*) FROM storyos.memory_captures WHERE ${project};`) === 0) {
    await makeDue("chapter_capture", chapterId);
  }
  await until("capture", async () => (await settled("memory_captures")) > 0, 20 * 60_000);
  const due = await sql(`SELECT coalesce((SELECT CASE WHEN due_at IS NULL THEN 'none' WHEN due_at > now()
      THEN 'later' ELSE 'now' END FROM storyos.memory_work_schedules WHERE ${project}
      AND work_kind = 'consolidation'), 'none');`);
  const started = await count(`SELECT count(*) FROM storyos.memory_consolidation_passes WHERE ${project};`);
  note(`consolidation row ${due}, passes ${started}`);
  if (due === "none" && started === 0) await stop("no consolidation pass: the capture recorded no observation");
  if (due === "later") await makeDue("consolidation", projectId);
  await until("consolidation pass", async () => (await settled("memory_consolidation_passes")) > 0, 20 * 60_000);
  await until("intent pass", async () => (await settled("intent_passes")) > 0, 15 * 60_000);
}

// One author edit of the Current Chapter of the editor session.
async function edit(story: Story, label: string, primitives: unknown[]) {
  story.intent += 1;
  const ns = (0xe400 + story.intent).toString(16);
  const request = await authorEditRequest({ baseUrl: story.baseUrl }, { prepared: { projectId: story.projectId,
    fetchImpl: story.fetchImpl }, session: { editor_session: { editor_session_id: story.editorSessionId } } },
  primitives, { kind: "authoritative" }, String(story.intent), ns);
  const edited = await paced(`applyAuthorEdit ${label}`, () => story.send("applyAuthorEdit", { request }));
  if (edited.response.effect.kind !== "authoritative_applied") await stop(`${label}: ${edited.body}`);
  return edited.response.effect.authoritative_revision;
}

const paragraphs = (file: string) => readFileSync(join(fixtures, file), "utf8").split("\n")
  .filter((line) => line.trim().length > 0 && !line.startsWith("# "));
const titleOf = (file: string) => readFileSync(join(fixtures, file), "utf8").split("\n")[0]?.replace(/^# /, "") ?? file;

// Makes the Chapter of `index` the Current Chapter of the editor session.
async function setCurrent(story: Story, index: number) {
  const chapterId = story.chapterIds[index] ?? "";
  const session = await client.getEditorSession({ baseUrl: story.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl, editorSessionId: story.editorSessionId });
  const target = (await client.getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl, chapterId })).chapter;
  if (session.base_snapshot.chapter_id !== chapterId) {
    await paced(`setCurrentChapter ${index + 1}`, () => story.send("setCurrentChapter", { request: {
      command_schema: "storyos.command.set-current-chapter.request.v1",
      set_current_chapter_input: { chapter_id: chapterId, expected_current_chapter_id: session.base_snapshot.chapter_id,
        expected_target_revision_id: target.current_revision.revision_id, editor_session_id: story.editorSessionId,
        ...story.binding() } } }));
  }
  story.current = chapterId;
  return target;
}

// Makes the empty Chapter the Current Chapter, and then writes the paragraphs of the file: the whole text, then one
// split for each paragraph.
async function writeChapter(story: Story, index: number, file: string): Promise<void> {
  const target = await setCurrent(story, index);
  const texts = paragraphs(file);
  const filled = target.current_revision.blocks.filter((block: { text: string }) => block.text.length > 0);
  if (filled.length > 0) await stop(`${file}: the Chapter is not empty`);
  const whole = await edit(story, `${file} text`, [{ kind: "replace_selection", from: 0, to: 0, text: texts.join("") }]);
  let blockId = whole.blocks[0]?.manuscript_block_id ?? "";
  const splits = texts.slice(0, -1).map((text) => {
    const split = { kind: "split_block", manuscript_block_id: blockId, offset: text.length,
      new_manuscript_block_id: story.key() };
    blockId = split.new_manuscript_block_id;
    return split;
  });
  if (splits.length === 0) return;
  const written = await edit(story, `${file} paragraphs`, splits);
  assert.deepEqual(written.blocks.map((block: { text: string }) => block.text), texts, `the Blocks of ${file}`);
}

async function createChapter(story: Story, volumeId: string, file: string): Promise<string> {
  const chapter = await paced(`createChapter ${titleOf(file)}`, async () => story.send("createChapter",
    createChapterInput(story, volumeId, titleOf(file), await story.treeRevision())));
  if (chapter.response.effect.kind !== "authoritative_applied") await stop(chapter.body);
  return chapter.response.effect.chapter_id;
}

async function rawEvidence(): Promise<void> {
  const attempts = await rows<{ model_attempt_id: string }>(`SELECT model_attempt_id FROM storyos.model_attempts
    ORDER BY model_attempt_id`);
  mkdirSync(join(outDir, "wire"), { recursive: true });
  for (const [index, attempt] of attempts.entries()) {
    const text = await sql(`SELECT payload #>> '{wire,serialized_payload}' FROM storyos.model_attempts
      WHERE model_attempt_id = '${attempt.model_attempt_id}'::uuid;`);
    const payload = text.trim() === "" ? null : JSON.parse(text);
    writeFileSync(join(outDir, "wire", `M${index + 1}.json`), `${JSON.stringify(payload, null, 2)}\n`);
  }
  const dump = async (name: string, query: string) => writeFileSync(join(outDir, name),
    `${JSON.stringify(await rows(query), null, 2)}\n`);
  await dump("model-attempts.json", `SELECT a.model_attempt_id, a.run_id, r.run_kind, r.model_registration_revision,
    a.decision_position, a.attempt_role, a.dispatch_state, a.payload #>> '{execution_profile,mapping_revision}' AS mapping_revision,
    a.payload #>> '{response_reference}' AS response_reference, a.payload -> 'usage' AS usage,
    a.payload -> 'decision' AS decision
    FROM storyos.model_attempts AS a JOIN storyos.agent_runs AS r USING (owner_user_id, project_id, run_id)
    ORDER BY a.model_attempt_id`);
  await dump("tool-calls.json", `SELECT tool_call_id, run_id, decision_position, call_position, function_name, state,
    refusal, arguments, result_text FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  await dump("guard-log.json", `SELECT at, kind, ref, role, position FROM live_guard.log ORDER BY at`);
  await dump("runs.json", `SELECT * FROM storyos.agent_runs ORDER BY run_id`);
  await dump("background.json", `SELECT 'capture' AS kind, run_id, outcome, started_at::text AS started_at
      FROM storyos.memory_captures
    UNION ALL SELECT 'consolidation', run_id, outcome, started_at::text FROM storyos.memory_consolidation_passes
    UNION ALL SELECT 'intent_pass', run_id, outcome, started_at::text FROM storyos.intent_passes`);
  await dump("subrun-requests.json", `SELECT * FROM storyos.subrun_requests`);
}

// The measures: each Run, and each model request with the `reasoning` field and the prior response reference of its
// wire payload.
async function writeMeasures(): Promise<void> {
  const requests = await rows<{ wire: string | null }>(`SELECT a.run_id, r.run_kind, r.reasoning_effort AS run_effort,
      a.model_attempt_id, a.decision_position, a.attempt_role, a.dispatch_state,
      (a.payload #>> '{usage,input_tokens}')::int AS input_tokens,
      (a.payload #>> '{usage,output_tokens}')::int AS output_tokens, a.payload #>> '{decision,kind}' AS decision,
      a.payload #>> '{wire,serialized_payload}' AS wire
    FROM storyos.model_attempts AS a JOIN storyos.agent_runs AS r USING (owner_user_id, project_id, run_id)
    ORDER BY a.model_attempt_id`);
  const measures = {
    scenario,
    runs: runMeasures,
    stored_runs: await rows(`SELECT run_id, run_kind, status, reasoning_effort, model_registration_revision
      FROM storyos.agent_runs ORDER BY run_id`),
    requests: requests.map(({ wire, ...request }) => {
      const body = wire ? JSON.parse(wire) : null;
      return { ...request, wire_reasoning: body?.reasoning ?? null, wire_model: body?.model ?? null,
        wire_previous_response: typeof body?.previous_response_id === "string", wire_tool_choice: body?.tool_choice ?? null };
    }),
    calls: await rows(`SELECT run_id, decision_position, call_position, function_name, state, refusal
      FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`),
    background: await rows(`SELECT 'capture' AS kind, run_id, outcome FROM storyos.memory_captures
      UNION ALL SELECT 'consolidation', run_id, outcome FROM storyos.memory_consolidation_passes
      UNION ALL SELECT 'intent_pass', run_id, outcome FROM storyos.intent_passes`),
  };
  writeFileSync(join(outDir, "measures.json"), `${JSON.stringify(measures, null, 2)}\n`);
}

const files = ["chapter-01.md", "chapter-02.md", "chapter-03.md"];
note(`scenario ${scenario}`);
const project = await paced("createProject", () => createProject(TestServer.at(baseUrl), { title: "临水茶馆",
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
const volumeId = volume.response.effect.volume_id;
const first = await paced(`createChapter ${titleOf(files[0] ?? "")}`, async () => project.send("createChapter",
  createChapterInput(project, volumeId, titleOf(files[0] ?? ""), await project.treeRevision())));
if (first.response.effect.kind !== "authoritative_applied") await stop(first.body);
const opened = await paced("createEditorSession", () => project.openEditorSession());
const story: Story = Object.assign(project, { chapterIds: [first.response.effect.chapter_id],
  editorSessionId: opened.editor_session.editor_session_id, intent: 0, current: opened.base_snapshot.chapter_id });

for (const [index, file] of files.entries()) {
  if (index > 0) story.chapterIds.push(await createChapter(story, volumeId, file));
  await writeChapter(story, index, file);
}
await checkLimits("the Chapters");

if (EFFORTS.includes(scenario)) {
  await authorRun(story, { label: `rewrite ${scenario}`, chapter: 1, text: REWRITE, effort: scenario });
} else {
  // Three Runs with three values in one Project Conversation. The second and the third continue the prior response.
  const first = await authorRun(story, { label: "conversation 1 medium", chapter: 2, text: QUESTION, effort: "medium" });
  await authorRun(story, { label: "conversation 2 minimal", chapter: 2, text: SHORTER, effort: "minimal",
    conversation: first.conversationId });
  await authorRun(story, { label: "conversation 3 high", chapter: 2, text: DETAIL, effort: "high",
    conversation: first.conversationId });
  // One Run with no value, so that admission records the default. It starts a Subrun.
  await authorRun(story, { label: "subrun default", chapter: 0, text: SUBRUN });
  await backgroundWork(story.chapterIds[0] ?? "");
}
process.kill(Number(workerPid), "SIGTERM");
note("Worker stopped");

await rawEvidence();
note("raw evidence written");
await writeMeasures();
note("measures written");

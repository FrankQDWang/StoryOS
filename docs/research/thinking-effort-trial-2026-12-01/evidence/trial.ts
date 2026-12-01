// The thinking effort trial of 2026-12-01 (plan.md). One Project gets Chapters 1 to 3 of `fixtures/memory-calibration/`
// through the public commands. Then four Runs of the author follow, each in a new Project Conversation. While a Run
// works, the script reads `getAgentRun` each second and keeps the time of the first Run preview, of the first result,
// and of the settlement. The script makes no SQL write. It reads each measure with read-only SQL, and it stops the
// Worker after the last Run, so no Memory work of the quiet times (30 minutes and 1 hour) starts.
//
// STORYOS_LIVE_ROOT=<checkout> node trial.ts <Server URL> <Worker PID> <output directory> <level>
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

const [baseUrl = "", workerPid = "", outDir = "", level = ""] = process.argv.slice(2);
assert.ok(baseUrl && workerPid && outDir && level, "usage: trial.ts <Server URL> <Worker PID> <output directory> <level>");
const fixtures = join(root, "fixtures", "memory-calibration");
const COMMANDS_PER_MINUTE = 8;
const REQUEST_INPUT_LIMIT = 60_000;
const RUN_LIMIT_MS = 15 * 60_000;
const RUNS = [
  { label: "A", chapter: 2, text: "沈知遥在第一章里是怎么到临水街的？请用三句话回答。" },
  { label: "B", chapter: 0, text: "把本章第一段里的“雨正下得紧”改成“雨下得正紧”，别的不要动。" },
  { label: "C", chapter: 1, text: "请改写本章里以“知遥站在灵堂一侧”开头的那一段，让它更有画面感，不超过120字。" },
  { label: "D", chapter: 2, text: "请接着本章结尾往下续写三段，每段不超过100字，作为修改建议。" },
];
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
      (SELECT count(*) FROM storyos.agent_runs WHERE run_kind NOT IN ('author', 'subrun'))::int AS other_runs,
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

type RunMeasure = { label: string; run_id: string; text: string; sent_at: string; first_preview_ms: number | null;
  first_result_ms: number | null; settled_ms: number; status: string; results: unknown };
const runMeasures: RunMeasure[] = [];

// One Run of the author in a new Conversation, to its settlement.
async function authorRun(story: Story, spec: { label: string; chapter: number; text: string }): Promise<void> {
  await setCurrent(story, spec.chapter);
  await checkLimits(`before Run ${spec.label}`);
  const request = runRequest(story.current, story.key(), spec.text, { kind: "new" as const });
  let sentAt = 0;
  const created = await paced(`createAgentRun ${spec.label}`, () => {
    sentAt = Date.now();
    return story.send("createAgentRun", { request });
  });
  const effect = created.response.effect;
  if (effect.kind !== "admitted") await stop(`the Run of ${spec.label} was not admitted: ${created.body}`);
  note(`run ${spec.label} ${effect.run_id}`);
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
    if (run.status !== status) {
      status = run.status;
      note(`run ${spec.label} status ${status} at ${now} ms`);
    }
    if (["completed", "refused", "cancelled"].includes(status)) {
      results = run.results ?? [];
      runMeasures.push({ label: spec.label, run_id: effect.run_id, text: spec.text,
        sent_at: new Date(sentAt).toISOString(), first_preview_ms: firstPreview, first_result_ms: firstResult,
        settled_ms: now, status, results });
      break;
    }
    if (now > RUN_LIMIT_MS) await stop(`no end of Run ${spec.label} in 15 minutes`);
    if (poll % 5 === 4) await checkLimits(`Run ${spec.label}`, false);
    await sleep(1_000);
  }
  await checkLimits(`Run ${spec.label}`);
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
}

async function writeMeasures(): Promise<void> {
  const measures = {
    level,
    runs: runMeasures,
    requests: await rows(`SELECT a.run_id, a.model_attempt_id, a.decision_position, a.attempt_role, a.dispatch_state,
        (a.payload #>> '{usage,input_tokens}')::int AS input_tokens,
        (a.payload #>> '{usage,output_tokens}')::int AS output_tokens, a.payload #>> '{decision,kind}' AS decision
      FROM storyos.model_attempts AS a ORDER BY a.model_attempt_id`),
    calls: await rows(`SELECT run_id, decision_position, call_position, function_name, state, refusal, arguments
      FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`),
  };
  writeFileSync(join(outDir, "measures.json"), `${JSON.stringify(measures, null, 2)}\n`);
}

const files = ["chapter-01.md", "chapter-02.md", "chapter-03.md"];
note(`level ${level}`);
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

// STORYOS_TRIAL_RUNS, for example "A,D", limits a repeat to the named Runs. The Project is the same.
const only = (process.env.STORYOS_TRIAL_RUNS ?? "").split(",").filter((label) => label.length > 0);
for (const spec of RUNS) {
  if (only.length === 0 || only.includes(spec.label)) await authorRun(story, spec);
}
process.kill(Number(workerPid), "SIGTERM");
note("Worker stopped");

await rawEvidence();
note("raw evidence written");
await writeMeasures();
note("measures written");

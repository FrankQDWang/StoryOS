// The measurement of #1980, from the script of the measurement of #2070. Each of the 10 Projects has one Chapter,
// written through the public commands, and one Conversation with one Run of the author: the request of #1980 word for
// word. The Chapter of an odd Project has form A (one paragraph of three sentences), and the Chapter of an even Project
// has form B (three paragraphs). When the Run opens one Proposal whose candidate texts are the two paragraphs and
// nothing else, the script accepts the Proposal and keeps the Blocks of the Chapter after the Acceptance. While a Run
// works, the script reads `getAgentRun` and the provisional items of each Model Attempt of the Run with read-only SQL,
// about each 0.1 s. The script makes no SQL write. It stops the Worker after the last Run.
//
// STORYOS_LIVE_ROOT=<checkout> node live.ts <Server URL> <Worker PID> <output directory>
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

const [baseUrl = "", workerPid = "", outDir = ""] = process.argv.slice(2);
assert.ok(baseUrl && workerPid && outDir, "usage: live.ts <Server URL> <Worker PID> <output directory>");
const COMMANDS_PER_MINUTE = 8;
const REQUEST_INPUT_LIMIT = 100_000;
const RUN_LIMIT_MS = 15 * 60_000;
const REQUEST = "把本章正文整段换成下面两段，原样照写，不要别的改动。第一段：雨还在下。第二段：门外有人敲门。";
const TARGET = ["雨还在下。", "门外有人敲门。"];
const FORMS = {
  A: ["傍晚的临水街很安静，茶馆的灯一盏一盏亮起来。沈知遥把最后一壶茶端给窗边的客人。她回到柜台后面，开始数今天的铜钱。"],
  B: ["傍晚的临水街很安静，茶馆的灯一盏一盏亮起来。", "沈知遥把最后一壶茶端给窗边的客人。",
    "她回到柜台后面，开始数今天的铜钱。"],
} as const;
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

// The stops of the plan, read only: a request above 100,000 reported input tokens, a Run that is refused or cancelled,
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
  // The Worker logs a refusal of the guard as the SQL state P0001 of a failed attempt.
  const workerLog = readFileSync(join(outDir, "worker.log"), "utf8");
  if (workerLog.includes("live_guard") || workerLog.includes('"sql_state":"P0001"')) {
    await stop(`the request guard refused a request after ${label}`);
  }
}

type Story = { projectId: string; baseUrl: string; fetchImpl: typeof fetch; key: () => string;
  binding: () => Record<string, unknown>; send: (command: string, body: unknown) => Promise<any>;
  treeRevision: () => Promise<string>; chapterIds: string[]; editorSessionId: string; intent: number;
  current: string };

// The times of one Model Attempt, in ms from the send of the command.
type AttemptTimes = { model_attempt_id: string; decision_position: number; attempt_role: string; seen_ms: number;
  first_text_ms: number | null; first_answer_argument_ms: number | null; settled_ms: number | null };
type RunMeasure = { label: string; repetition: number; project_id: string; run_id: string; text: string;
  sent_at: string; first_preview_ms: number | null; first_result_ms: number | null; settled_ms: number; status: string;
  results: unknown; attempts: AttemptTimes[] };
const runMeasures: RunMeasure[] = [];

// The provisional items of each Model Attempt of the Run: the length of the assistant text, and whether a `finish` call
// has a part of its `answer` argument.
async function pollAttempts(runId: string, sentAt: number, times: Map<string, AttemptTimes>): Promise<void> {
  const polled = await rows<{ id: string; pos: number; role: string; state: string; text: number; arg: boolean }>(`
    SELECT a.model_attempt_id AS id, a.decision_position::int AS pos, a.attempt_role AS role, a.dispatch_state AS state,
      (SELECT coalesce(sum(length(i->>'text')), 0) FROM jsonb_array_elements(coalesce(a.payload->'items', '[]')) AS i
        WHERE i->>'role' = 'assistant')::int AS text,
      (SELECT coalesce(bool_or((i->>'arguments') ~ '"answer"\\s*:\\s*"[^"]'), false)
        FROM jsonb_array_elements(coalesce(a.payload->'items', '[]')) AS i WHERE i->>'name' = 'finish') AS arg
    FROM storyos.model_attempts AS a WHERE a.run_id = '${runId}'::uuid ORDER BY a.model_attempt_id`);
  const now = Date.now() - sentAt;
  for (const attempt of polled) {
    const known = times.get(attempt.id) ?? { model_attempt_id: attempt.id, decision_position: attempt.pos,
      attempt_role: attempt.role, seen_ms: now, first_text_ms: null, first_answer_argument_ms: null, settled_ms: null };
    if (attempt.text > 0 && known.first_text_ms === null) known.first_text_ms = now;
    if (attempt.arg && known.first_answer_argument_ms === null) known.first_answer_argument_ms = now;
    if (attempt.state === "settled" && known.settled_ms === null) known.settled_ms = now;
    times.set(attempt.id, known);
  }
}

// One Run of the author to its settlement, in a new Conversation or in the Conversation of `conversation`.
async function authorRun(story: Story, repetition: number,
  spec: { label: string; chapter: number; text: string; conversation?: string }): Promise<string> {
  const name = `P${repetition}-${spec.label}`;
  await setCurrent(story, spec.chapter);
  await checkLimits(`before Run ${name}`);
  const request = runRequest(story.current, story.key(), spec.text, spec.conversation
    ? { kind: "existing" as const, conversation_id: spec.conversation } : { kind: "new" as const });
  let sentAt = 0;
  const created = await paced(`createAgentRun ${name}`, () => {
    sentAt = Date.now();
    return story.send("createAgentRun", { request });
  });
  const effect = created.response.effect;
  if (effect.kind !== "admitted") await stop(`the Run ${name} was not admitted: ${created.body}`);
  note(`run ${name} ${effect.run_id}`);
  runLabels.set(effect.run_id, name);
  const times = new Map<string, AttemptTimes>();
  let firstPreview: number | null = null;
  let firstResult: number | null = null;
  let status = "";
  for (let poll = 0; ; poll += 1) {
    await pollAttempts(effect.run_id, sentAt, times);
    const run = await client.getAgentRun({ baseUrl: story.baseUrl, projectId: story.projectId,
      fetchImpl: story.fetchImpl, runId: effect.run_id });
    const now = Date.now() - sentAt;
    const preview = run.run_preview;
    const shown = (preview?.answer_text ?? "").length > 0
      || (preview?.change_texts ?? []).some((text: string) => text.length > 0);
    if (shown && firstPreview === null) firstPreview = now;
    if ((run.results ?? []).length > 0 && firstResult === null) firstResult = now;
    if (run.status !== status) {
      status = run.status;
      note(`run ${name} status ${status} at ${now} ms`);
    }
    if (["completed", "refused", "cancelled"].includes(status)) {
      await pollAttempts(effect.run_id, sentAt, times);
      runMeasures.push({ label: spec.label, repetition, project_id: story.projectId, run_id: effect.run_id,
        text: spec.text, sent_at: new Date(sentAt).toISOString(), first_preview_ms: firstPreview,
        first_result_ms: firstResult, settled_ms: now, status, results: run.results ?? [],
        attempts: [...times.values()] });
      break;
    }
    if (now > RUN_LIMIT_MS) await stop(`no end of Run ${name} in 15 minutes`);
    if (poll % 10 === 9) await checkLimits(`Run ${name}`, false);
    await sleep(100);
  }
  await checkLimits(`Run ${name}`);
  if (status !== "completed") await stop(`Run ${name} ended ${status}`);
  return effect.run_id;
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

// Makes the empty Chapter the Current Chapter, and then writes the paragraphs: the whole text, then one split for each
// paragraph.
async function writeChapter(story: Story, index: number, file: string, texts: readonly string[]): Promise<void> {
  const target = await setCurrent(story, index);
  const filled = target.current_revision.blocks.filter((block: { text: string }) => block.text.length > 0);
  if (filled.length > 0) await stop(`${file}: the Chapter is not empty`);
  // An authoritative edit is a Block replacement since #2229, so the text goes into the first Block of the empty Chapter.
  const first = target.current_revision.blocks[0]?.manuscript_block_id ?? "";
  const whole = await edit(story, `${file} text`, [{ kind: "replace_block_selection", manuscript_block_id: first,
    from: 0, to: 0, text: texts.join("") }]);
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

// The label of each Run of the author that the script sent, for example P2-B for the Run of Project 2 (form B).
const runLabels = new Map<string, string>();

// The wire payload of each Model Attempt goes to `wire/<Run label>-M<n>.json`, where n counts the Model Attempts of the
// Run from 1. `wire-index.json` gives the file of each Model Attempt.
async function rawEvidence(): Promise<void> {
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
    const payload = text.trim() === "" ? null : JSON.parse(text);
    const file = `wire/${label}-M${n}.json`;
    writeFileSync(join(outDir, file), `${JSON.stringify(payload, null, 2)}\n`);
    index.push({ ...attempt, file });
  }
  writeFileSync(join(outDir, "wire-index.json"), `${JSON.stringify(index, null, 2)}\n`);
  const dump = async (name: string, query: string) => writeFileSync(join(outDir, name),
    `${JSON.stringify(await rows(query), null, 2)}\n`);
  await dump("model-attempts.json", `SELECT a.model_attempt_id, a.run_id, r.run_kind, r.model_registration_revision,
    a.decision_position, a.attempt_role, a.dispatch_state, a.payload #>> '{execution_profile,mapping_revision}' AS mapping_revision,
    a.payload #>> '{response_reference}' AS response_reference, a.payload -> 'usage' AS usage,
    a.payload ->> 'rejection' AS rejection, a.payload -> 'decision' AS decision, a.payload -> 'items' AS items
    FROM storyos.model_attempts AS a JOIN storyos.agent_runs AS r USING (owner_user_id, project_id, run_id)
    ORDER BY a.model_attempt_id`);
  await dump("tool-calls.json", `SELECT tool_call_id, run_id, decision_position, call_position, function_name, state,
    refusal, arguments, result_text FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  await dump("guard-log.json", `SELECT at, kind, ref, role, position FROM live_guard.log ORDER BY at`);
  await dump("runs.json", `SELECT * FROM storyos.agent_runs ORDER BY run_id`);
  // The log of each live request: the time of the guard log, the Model Attempt, the response reference, the state, the
  // mapping, the Registration, the effort, and the reported tokens.
  const requests = await rows<Record<string, unknown>>(`SELECT g.at, a.model_attempt_id, a.run_id::text,
      a.payload #>> '{response_reference}' AS response_reference, a.dispatch_state,
      a.payload ->> 'rejection' AS rejection, a.payload -> 'decision' ->> 'kind' AS decision, a.payload #>> '{execution_profile,mapping_revision}' AS mapping,
      r.model_registration_revision AS registration,
      a.payload #>> '{wire,serialized_payload}' AS wire,
      (a.payload #>> '{usage,input_tokens}')::int AS input_tokens, (a.payload #>> '{usage,output_tokens}')::int AS output_tokens
    FROM storyos.model_attempts AS a JOIN storyos.agent_runs AS r USING (owner_user_id, project_id, run_id)
      LEFT JOIN live_guard.log AS g ON g.kind = 'model' AND g.ref = a.model_attempt_id
    ORDER BY a.model_attempt_id`);
  writeFileSync(join(outDir, "requests.json"), `${JSON.stringify(requests.map(({ wire, run_id, ...request }) => ({
    ...request, file: index.find((item) => item.model_attempt_id === request.model_attempt_id)?.file ?? null,
    effort: typeof wire === "string" && wire.trim() !== "" ? JSON.parse(wire).reasoning?.effort ?? null : null })),
  null, 2)}\n`);
}

type Attempt = { model_attempt_id: string; run_id: string; decision_position: number; attempt_role: string;
  response_reference: string | null; decision: { kind?: string; text?: string } | null;
  items: Array<{ role?: string; text?: string; name?: string; arguments?: string; call_id?: string }> | null;
  usage: { input_tokens?: number; output_tokens?: number } | null; wire: string | null };
type Call = { run_id: string; decision_position: number; call_position: number; function_name: string | null;
  state: string; refusal: string | null; arguments: unknown };
type Run = { run_id: string; run_kind: string; parent_run_id: string | null; status: string };

// The longest common substring of `a` and `b`, in characters.
function longestCommon(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  let best = 0;
  let previous = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i += 1) {
    const row = new Array<number>(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j += 1) {
      if (x[i - 1] === y[j - 1]) {
        row[j] = (previous[j - 1] ?? 0) + 1;
        best = Math.max(best, row[j] ?? 0);
      }
    }
    previous = row;
  }
  return best;
}

// The measures of each Run: the count of requests (also of its Subrun), the answer of the counted `finish` call, the
// text beside each `finish` call, the times, and for a Run with a Proposal the longest part of a candidate text that its
// answer repeats.
async function writeMeasures(): Promise<void> {
  const attempts = await rows<Attempt>(`SELECT a.model_attempt_id, a.run_id::text, a.decision_position::int,
      a.attempt_role, a.payload #>> '{response_reference}' AS response_reference, a.payload -> 'decision' AS decision,
      a.payload -> 'items' AS items, a.payload -> 'usage' AS usage, a.payload #>> '{wire,serialized_payload}' AS wire
    FROM storyos.model_attempts AS a ORDER BY a.model_attempt_id`);
  const calls = await rows<Call>(`SELECT run_id::text, decision_position::int, call_position::int, function_name, state,
      refusal, arguments FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  // The arguments of a refused call can be a JSON text.
  const args = (call: Call): { answer?: string; changes?: Array<{ candidate_text?: string }> } => {
    if (typeof call.arguments !== "string") return (call.arguments ?? {}) as { answer?: string };
    try { return JSON.parse(call.arguments); } catch { return {}; }
  };
  const allRuns = await rows<Run>(`SELECT r.run_id::text, r.run_kind, s.parent_run_id::text, r.status
    FROM storyos.agent_runs AS r LEFT JOIN storyos.subrun_requests AS s
      ON (s.owner_user_id, s.project_id, s.subrun_run_id) = (r.owner_user_id, r.project_id, r.run_id)
    ORDER BY r.run_id`);
  const candidates = await rows<{ run_id: string; candidate_text: string }>(`SELECT p.source_run_id::text AS run_id,
      o.candidate_text FROM storyos.proposals AS p JOIN storyos.proposal_operations AS o
      USING (owner_user_id, project_id, proposal_id) ORDER BY p.proposal_id, o.operation_id`);
  const text = (attempt: Attempt) => (attempt.items ?? []).filter((item) => item.role === "assistant")
    .map((item) => item.text ?? "").join("\n\n");
  const measure = (runId: string) => {
    const own = attempts.filter((attempt) => attempt.run_id === runId);
    const ownCalls = calls.filter((call) => call.run_id === runId);
    const at = (position: number) => ownCalls.filter((call) => call.decision_position === position);
    const counted = ownCalls.filter((call) => call.function_name === "finish" && call.state === "settled"
      && !at(call.decision_position).some((other) => other.state === "refused"));
    const finish = counted.at(-1) ?? null;
    const answer = finish ? args(finish).answer ?? null : null;
    const proposeCalls = ownCalls.filter((call) => call.function_name === "propose_edit");
    const refusedCandidates = proposeCalls.filter((call) => call.state !== "settled")
      .flatMap((call) => (args(call).changes ?? []).map((change) => change.candidate_text ?? ""));
    const runCandidates = candidates.filter((candidate) => candidate.run_id === runId);
    return {
      run_id: runId,
      requests: own.length,
      tool_choices: own.map((attempt) => (attempt.wire ? JSON.parse(attempt.wire).tool_choice : null)),
      calls: own.map((attempt) => at(attempt.decision_position)
        .map((call) => `${call.function_name}:${call.state}`)),
      finish_position: finish?.decision_position ?? null,
      answer,
      answer_characters: answer === null ? null : [...answer].length,
      texts_beside_finish: ownCalls.filter((call) => call.function_name === "finish").map((call) => {
        const attempt = own.find((item) => item.decision_position === call.decision_position
          && (item.items ?? []).some((native) => native.name === "finish"));
        return { position: call.decision_position, text: attempt ? text(attempt) : null };
      }),
      candidate_texts: runCandidates.map((candidate) => candidate.candidate_text),
      answer_repeats_candidate_characters: answer === null ? null
        : Math.max(0, ...runCandidates.map((candidate) => longestCommon(answer, candidate.candidate_text))),
      propose_edit_calls: proposeCalls.map((call) => ({ position: call.decision_position, state: call.state,
        refusal: call.refusal, arguments: call.arguments })),
      propose_edit_items: own.flatMap((attempt) => (attempt.items ?? []).filter((item) => item.name === "propose_edit")
        .map((item) => ({ position: attempt.decision_position, call_id: item.call_id ?? null,
          arguments_text: item.arguments ?? null }))),
      answer_repeats_refused_candidate_characters: answer === null ? null
        : Math.max(0, ...refusedCandidates.map((candidate) => longestCommon(answer, candidate))),
      output_tokens: own.map((attempt) => attempt.usage?.output_tokens ?? null),
      input_tokens: own.map((attempt) => attempt.usage?.input_tokens ?? null),
    };
  };
  const runs = runMeasures.map((run) => ({
    label: `P${run.repetition}-${run.label}`, status: run.status, ...measure(run.run_id),
    acceptance: acceptances.get(run.run_id) ?? null,
    subruns: allRuns.filter((other) => other.parent_run_id === run.run_id)
      .map((subrun) => ({ status: subrun.status, ...measure(subrun.run_id) })),
    times_ms: { first_preview: run.first_preview_ms, first_result: run.first_result_ms, settled: run.settled_ms,
      first_result_to_settled: run.first_result_ms === null ? null : run.settled_ms - run.first_result_ms },
  }));
  writeFileSync(join(outDir, "measures.json"), `${JSON.stringify({ runs, timeline: runMeasures }, null, 2)}\n`);
}

// The Acceptance of each Run that the script accepted, and the Blocks of the Chapter after it.
const acceptances = new Map<string, unknown>();

async function newStory(repetition: number, form: keyof typeof FORMS): Promise<Story> {
  const project = await paced("createProject", () => createProject(TestServer.at(baseUrl), { title: `临水茶馆 ${repetition}`,
    resetChallengeBudget: false }));
  projectId = project.projectId;
  note(`project ${projectId} form ${form}`);
  await paced("updateProjectAssistance", () => project.send("updateProjectAssistance", { request: {
    command_schema: "storyos.command.update-project-assistance.request.v1",
    update_project_assistance_input: { availability: "available", expected_assistance_revision: "0", ...project.binding() },
  } }));
  const volume = await paced("createVolume", async () => project.send("createVolume",
    createVolumeInput(project, "第一卷", await project.treeRevision())));
  if (volume.response.effect.kind !== "authoritative_applied") await stop(volume.body);
  const first = await paced("createChapter 第一章", async () => project.send("createChapter",
    createChapterInput(project, volume.response.effect.volume_id, "第一章 雨夜", await project.treeRevision())));
  if (first.response.effect.kind !== "authoritative_applied") await stop(first.body);
  const opened = await paced("createEditorSession", () => project.openEditorSession());
  const story: Story = Object.assign(project, { chapterIds: [first.response.effect.chapter_id],
    editorSessionId: opened.editor_session.editor_session_id, intent: 0, current: opened.base_snapshot.chapter_id });
  await writeChapter(story, 0, `form ${form}`, FORMS[form]);
  await checkLimits("the Chapter");
  return story;
}

// Accepts the one Proposal of the Run when its candidate texts are the two paragraphs and nothing else (white space
// does not count), with each Operation of the Proposal.
async function acceptIfTwoParagraphs(story: Story, runId: string, name: string): Promise<void> {
  const ids = await rows<{ proposal_id: string }>(`SELECT proposal_id::text FROM storyos.proposals
    WHERE source_run_id = '${runId}'::uuid ORDER BY proposal_id`);
  if (ids.length !== 1) { note(`${name}: ${ids.length} Proposals, no Acceptance`); return; }
  const proposal = (await client.getProposal({ baseUrl: story.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl, proposalId: ids[0]?.proposal_id ?? "" })).proposal;
  const candidate = proposal.operations.map((operation: { candidate_text: string }) => operation.candidate_text)
    .join("").replace(/\s/g, "");
  if (candidate !== TARGET.join("")) { note(`${name}: candidate ${JSON.stringify(candidate)}, no Acceptance`); return; }
  if (proposal.validation_receipt.kind !== "present") {
    acceptances.set(runId, { proposal_id: proposal.proposal_id, result: "no Validation Receipt" });
    note(`${name}: no Validation Receipt, no Acceptance`);
    return;
  }
  const chapter = async () => (await client.getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl, chapterId: story.current })).chapter;
  const before = await chapter();
  const accepted = await paced(`acceptProposal ${name}`, () => story.send("acceptProposal", { request: {
    command_schema: "storyos.command.accept-proposal.request.v1",
    accept_proposal_input: { proposal_revision_id: proposal.revision_id,
      validation_receipt_id: proposal.validation_receipt.validation_receipt_id,
      selected_operation_ids: proposal.operations.map((operation: { operation_id: string }) => operation.operation_id),
      expected_authoritative_revision_id: before.current_revision.revision_id, editor_session_id: story.editorSessionId,
      ...story.binding() } }, path: { proposalId: proposal.proposal_id } }));
  const after = await chapter();
  const result = { proposal_id: proposal.proposal_id, receipt: accepted.response.receipt?.result ?? null,
    effect: accepted.response.effect?.kind ?? null,
    blocks: after.current_revision.blocks.map((block: { block_kind: string; text: string }) =>
      ({ block_kind: block.block_kind, text: block.text })) };
  acceptances.set(runId, result);
  note(`${name}: Acceptance ${JSON.stringify(result)}`);
}

const projects = Number(process.env.STORYOS_LIVE_PROJECTS ?? "10");
for (let repetition = 1; repetition <= projects; repetition += 1) {
  const form = repetition % 2 === 1 ? "A" : "B";
  const story = await newStory(repetition, form);
  const runId = await authorRun(story, repetition, { label: form, chapter: 0, text: REQUEST });
  // The rehearsal on `host_fake` opens no Proposal, so a fault of the Acceptance is recorded and does not stop the run.
  await acceptIfTwoParagraphs(story, runId, `P${repetition}-${form}`).catch((error) => {
    acceptances.set(runId, { result: `fault: ${String(error).slice(0, 500)}` });
    note(`P${repetition}-${form}: Acceptance fault ${String(error).slice(0, 500)}`);
  });
}
process.kill(Number(workerPid), "SIGTERM");
note("Worker stopped");

await rawEvidence();
note("raw evidence written");
await writeMeasures();
note("measures written");

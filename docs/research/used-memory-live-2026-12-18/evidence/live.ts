// The live run of #2369: the delivered `used_memory` of `finish` (ADR 0131) with the real model, on the 16 cases of
// round 2 of the probe of 2026-12-17. One new Project with one Chapter (the paragraphs of `cases.json`), written
// through the public commands, and the Memory entries of `cases.json`, written with SQL as the store tests write
// them. Then one Run of the author for each case, each in a new Conversation, one after the other. The Proposals stay
// open. The script reads `getAgentRun` about each 0.3 s, and it keeps the `memory_use` results of the Run read that
// ends each Run. Its only SQL write is the Memory seed.
//
// STORYOS_LIVE_ROOT=<checkout> node live.ts <Server URL> <Worker PID> <output directory> [case labels, comma-separated]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.STORYOS_LIVE_ROOT ?? "";
assert.ok(root, "STORYOS_LIVE_ROOT is necessary");
const client = await import(`${root}/generated/typescript/storyos-public-release-1/client.mjs`);
const { USER_A, authorEditRequest, runRequest } = await import(`${root}/apps/web/test/support/acceptance.ts`);
const { TestServer, createChapterInput, createProject, createVolumeInput } =
  await import(`${root}/apps/web/test/support/http-harness.ts`);
const { queryStoryOSPostgres } = await import(`${root}/apps/web/test/support/node-integration.ts`);

const [baseUrl = "", workerPid = "", outDir = "", only = ""] = process.argv.slice(2);
assert.ok(baseUrl && workerPid && outDir, "usage: live.ts <Server URL> <Worker PID> <output directory> [labels]");
type Expected = { entry: number; sentence: string; also: string[] };
type Case = { label: string; class: string; text: string; expected: Expected[]; acceptable_extra: number[] };
type Entry = { entry: number; type: string; title: string; description: string; text: string };
const spec = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "cases.json"), "utf8")) as {
  chapter: { title: string; paragraphs: string[] }; memory: Entry[]; cases: Case[] };
const cases = only ? spec.cases.filter((item) => only.split(",").includes(item.label)) : spec.cases;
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
const timeline: Array<{ label: string; run_id: string; sent_at: string; settled_ms: number; status: string;
  uses: unknown[] }> = [];

async function stop(reason: string): Promise<never> {
  process.kill(Number(workerPid), "SIGTERM");
  note(`STOP: ${reason}`);
  if (projectId) await rawEvidence().catch((error) => note(`raw evidence: ${error}`));
  if (projectId) await writeMeasures().catch((error) => note(`measures: ${error}`));
  throw new Error(`STOP: ${reason}`);
}

// The stops of the plan: a request above 60,000 reported input tokens, a Run that is refused or cancelled, an
// AgentRun of another kind, or a refusal of the request guard.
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
  const worker = readFileSync(join(outDir, "worker.log"), "utf8");
  // The Worker log gives a refusal of the guard as the SQL state P0001 (RAISE EXCEPTION) and not its text.
  if (worker.includes("live_guard") || worker.includes('"sql_state":"P0001"')) await stop(`the request guard refused a request after ${label}`);
  if (worker.includes("InvalidSubscription")) await stop(`InvalidSubscription after ${label}`);
}

type Story = { projectId: string; baseUrl: string; fetchImpl: typeof fetch; key: () => string;
  binding: () => Record<string, unknown>; send: (command: string, body: unknown) => Promise<any>;
  treeRevision: () => Promise<string>; openEditorSession: () => Promise<any> };

async function authorRun(story: Story, chapterId: string, item: Case): Promise<void> {
  await checkLimits(`before Run ${item.label}`);
  const request = runRequest(chapterId, story.key(), item.text, { kind: "new" as const });
  let sentAt = 0;
  const created = await paced(`createAgentRun ${item.label}`, () => {
    sentAt = Date.now();
    return story.send("createAgentRun", { request });
  });
  const effect = created.response.effect;
  if (effect.kind !== "admitted") await stop(`the Run ${item.label} was not admitted: ${created.body}`);
  note(`run ${item.label} ${effect.run_id}`);
  runLabels.set(effect.run_id, item.label);
  let status = "";
  for (let poll = 0; ; poll += 1) {
    const run = await client.getAgentRun({ baseUrl: story.baseUrl, projectId: story.projectId,
      fetchImpl: story.fetchImpl, runId: effect.run_id });
    const now = Date.now() - sentAt;
    if (run.status !== status) {
      status = run.status;
      note(`run ${item.label} status ${status} at ${now} ms`);
    }
    if (["completed", "refused", "cancelled"].includes(status)) {
      timeline.push({ label: item.label, run_id: effect.run_id, sent_at: new Date(sentAt).toISOString(),
        settled_ms: now, status,
        uses: (run.results ?? []).filter((result: { kind: string }) => result.kind === "memory_use") });
      break;
    }
    if (now > RUN_LIMIT_MS) await stop(`no end of Run ${item.label} in 10 minutes`);
    if (poll % 10 === 9) await checkLimits(`Run ${item.label}`, false);
    await sleep(300);
  }
  await checkLimits(`Run ${item.label}`);
  if (status !== "completed") await stop(`Run ${item.label} ended ${status}`);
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

// The Memory entries of `cases.json` at Memory revision 1, origin `author_request`, as `seedMemoryEntry` of the web
// test support writes one entry.
async function seedMemory(): Promise<void> {
  const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
  const values = spec.memory.map((entry) => `('${USER_A}', '${projectId}',
    '018f0000-0000-7001-8000-${(0xe0000 + entry.entry).toString(16).padStart(12, "0")}', ${entry.entry}, 1, 1,
    'current', ${quote(entry.type)}, 'author_request', ${quote(entry.title)}, ${quote(entry.description)},
    ${quote(entry.text)}, '{"kind": "author_request"}', '[]')`).join(",\n");
  await sql(`
    WITH head AS (INSERT INTO storyos.project_memory_heads VALUES ('${USER_A}', '${projectId}', 1,
      ${spec.memory.length + 1}))
    INSERT INTO storyos.memory_entry_versions (owner_user_id, project_id, memory_entry_id, entry_number, version,
      memory_revision, state, entry_type, origin, title, description, text, cause, source_references)
    VALUES ${values}`);
  note(`memory seeded: ${spec.memory.length} entries`);
}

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
    a.payload -> 'decision' AS decision, a.payload -> 'items' AS items
    FROM storyos.model_attempts AS a JOIN storyos.agent_runs AS r USING (owner_user_id, project_id, run_id)
    ORDER BY a.model_attempt_id`);
  await dump("tool-calls.json", `SELECT tool_call_id, run_id, decision_position, call_position, function_name, state,
    refusal, arguments, result_text FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  await dump("memory-entry-reads.json", `SELECT r.run_id, r.tool_call_id, v.entry_number, r.version, r.read_at
    FROM storyos.memory_entry_reads AS r JOIN storyos.memory_entry_versions AS v
      USING (owner_user_id, project_id, memory_entry_id, version) ORDER BY r.read_at`);
  await dump("guard-log.json", `SELECT at, kind, ref, role, position, run FROM live_guard.log ORDER BY at`);
  await dump("runs.json", `SELECT * FROM storyos.agent_runs ORDER BY run_id`);
}

type Item = { type?: string; role?: string; text?: string; name?: string; arguments?: string; call_id?: string };
type Attempt = { model_attempt_id: string; run_id: string; decision_position: number;
  response_reference: string | null; items: Item[] | null;
  usage: { input_tokens?: number; output_tokens?: number; output_tokens_details?: unknown } | null };
type Call = { run_id: string; decision_position: number; call_position: number; function_name: string | null;
  state: string; refusal: string | null };

// The sentences of an entry text: each ends with 。, ！ or ？.
const sentences = (text: string) => text.match(/[^。！？]+[。！？]/gu) ?? [text];

async function writeMeasures(): Promise<void> {
  const attempts = await rows<Attempt>(`SELECT a.model_attempt_id, a.run_id::text, a.decision_position::int,
      a.payload #>> '{response_reference}' AS response_reference, a.payload -> 'items' AS items,
      a.payload -> 'usage' AS usage
    FROM storyos.model_attempts AS a ORDER BY a.model_attempt_id`);
  const calls = await rows<Call>(`SELECT run_id::text, decision_position::int, call_position::int, function_name, state,
      refusal FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  const reads = await rows<{ run_id: string; entry_number: number }>(`SELECT r.run_id::text, v.entry_number::int
    FROM storyos.memory_entry_reads AS r JOIN storyos.memory_entry_versions AS v
      USING (owner_user_id, project_id, memory_entry_id, version)`);
  const subruns = await rows<{ run_id: string; parent_run_id: string }>(`SELECT subrun_run_id::text AS run_id,
      parent_run_id::text FROM storyos.subrun_requests`);
  const proposals = await rows<{ run_id: string; candidate_text: string }>(`SELECT p.source_run_id::text AS run_id,
      o.candidate_text FROM storyos.proposals AS p JOIN storyos.proposal_operations AS o
      USING (owner_user_id, project_id, proposal_id) ORDER BY p.proposal_id, o.operation_id`);
  const textOf = new Map(spec.memory.map((entry) => [entry.entry, entry.text]));
  const runs = timeline.map((run) => {
    const item = cases.find((entry) => entry.label === run.label);
    assert.ok(item);
    const own = attempts.filter((attempt) => attempt.run_id === run.run_id);
    const ownCalls = calls.filter((call) => call.run_id === run.run_id);
    // Each raw `finish` call of the Run, with its state in the store.
    const finishes = own.flatMap((attempt) => (attempt.items ?? []).filter((native) => native.name === "finish")
      .map((native) => {
        let parsed: { answer?: string; used_memory?: Array<{ entry?: number; sentence?: string }> } | null = null;
        try { parsed = JSON.parse(native.arguments ?? ""); } catch { parsed = null; }
        const stored = ownCalls.filter((call) => call.decision_position === attempt.decision_position
          && call.function_name === "finish");
        return { position: attempt.decision_position, raw_arguments: native.arguments ?? null, parsed,
          states: stored.map((call) => `${call.state}${call.refusal ? `:${call.refusal}` : ""}`) };
      }));
    const counted = [...finishes].reverse().find((finish) => finish.states.some((state) => state === "settled"))
      ?? finishes.at(-1) ?? null;
    const used = counted?.parsed?.used_memory;
    const readEntries = [...new Set(reads.filter((read) => read.run_id === run.run_id)
      .map((read) => read.entry_number))].sort((a, b) => a - b);
    const reported = (used ?? []).map((entry) => {
      const text = textOf.get(entry.entry ?? -1) ?? null;
      const sentence = entry.sentence ?? "";
      const expected = item.expected.find((want) => want.entry === entry.entry) ?? null;
      return { entry: entry.entry ?? null, sentence,
        exists: text !== null,
        read_in_run: readEntries.includes(entry.entry ?? -1),
        exact_substring: text !== null && sentence.length > 0 && text.includes(sentence),
        whole_sentence: text !== null && sentences(text).includes(sentence),
        sentence_count: sentences(sentence).length,
        contains_expected: expected !== null && [expected.sentence, ...expected.also].some((want) =>
          sentence.includes(want)),
        expected_entry: expected !== null,
        expected_sentence: expected !== null && (expected.sentence === sentence || expected.also.includes(sentence)),
        acceptable_extra: item.acceptable_extra.includes(entry.entry ?? -1) };
    });
    const missed = item.expected.filter((want) => !reported.some((entry) => entry.entry === want.entry))
      .map((want) => want.entry);
    const answer = counted?.parsed?.answer ?? null;
    const usedJson = used === undefined ? "" : JSON.stringify({ used_memory: used });
    // The stored rows of the delivered Host check: the `memory_use` results of the Run read (ADR 0131).
    const stored = (run.uses as Array<{ memory_entry_id: string; sentence?: string; sentence_number?: number;
      current: boolean }>).map((use) => ({ entry: Number.parseInt(use.memory_entry_id.slice(-5), 16) - 0xe0000,
      sentence: use.sentence ?? null, sentence_number: use.sentence_number ?? null, current: use.current }));
    const passes = item.expected.length === 0
      ? stored.length === 0 && (used ?? []).length === 0
      : item.expected.every((want) => stored.some((use) => use.entry === want.entry && use.sentence_number !== null));
    const refusedFinish = ownCalls.filter((call) => call.function_name === "finish" && call.state === "refused");
    return {
      label: run.label, class: item.class, request: item.text, status: run.status, run_id: run.run_id,
      stored_uses: stored,
      passes,
      // With no bar: each use of an entry that the case did not expect, and the reads of the Run.
      unexpected_uses: stored.filter((use) => !item.expected.some((want) => want.entry === use.entry))
        .map((use) => use.entry),
      read_memory_entry_calls: ownCalls.filter((call) => call.function_name === "read_memory_entry").length,
      refused_finish_calls: refusedFinish.map((call) => call.refusal),
      // Rows of the model that the Host dropped or made smaller, against the stored uses.
      host_changed: (used ?? []).map((row) => ({ entry: row.entry ?? null, sentence: row.sentence ?? null,
        stored: stored.find((use) => use.entry === row.entry) ?? null })).filter((row) => row.stored === null
        || row.stored.sentence_number === null || row.stored.sentence !== row.sentence),
      requests: own.length,
      calls: own.map((attempt) => ownCalls.filter((call) => call.decision_position === attempt.decision_position)
        .map((call) => `${call.function_name}:${call.state}${call.refusal ? `:${call.refusal}` : ""}`)),
      memory_entries_read: readEntries,
      expected: item.expected,
      list_present: used !== undefined,
      reported,
      missed,
      // The bar: each expected entry named, with exactly one whole sentence of its text.
      all_expected_named_one_sentence: missed.length === 0 && item.expected.every((want) =>
        reported.some((entry) => entry.entry === want.entry && entry.whole_sentence)),
      all_expected_named_substring: missed.length === 0 && item.expected.every((want) =>
        reported.some((entry) => entry.entry === want.entry && entry.exact_substring)),
      answer,
      answer_characters: answer === null ? null : [...answer].length,
      candidate_texts: proposals.filter((proposal) => proposal.run_id === run.run_id)
        .map((proposal) => proposal.candidate_text),
      finish_calls: finishes,
      list_characters: [...usedJson].length,
      finish_argument_characters: counted?.raw_arguments ? [...counted.raw_arguments].length : null,
      output_tokens: own.map((attempt) => attempt.usage?.output_tokens ?? null),
      input_tokens: own.map((attempt) => attempt.usage?.input_tokens ?? null),
      subruns: subruns.filter((subrun) => subrun.parent_run_id === run.run_id).map((subrun) => subrun.run_id),
      settled_ms: run.settled_ms,
    };
  });
  const expectedCases = runs.filter((run) => run.expected.length > 0);
  const noneCases = runs.filter((run) => run.expected.length === 0);
  const summary = { runs: runs.length, expected_cases_passed: `${expectedCases.filter((run) => run.passes).length} of ${expectedCases.length}`,
    none_cases_passed: `${noneCases.filter((run) => run.passes).length} of ${noneCases.length}`,
    refused_finish_calls: runs.flatMap((run) => run.refused_finish_calls).length,
    model_requests: attempts.length, failed: runs.filter((run) => !run.passes).map((run) => run.label) };
  note(`summary ${JSON.stringify(summary)}`);
  writeFileSync(join(outDir, "measures.json"), `${JSON.stringify({ summary, runs, timeline }, null, 2)}\n`);
}

const project = await paced("createProject", () => createProject(TestServer.at(baseUrl), { title: "雾港来信",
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
  createChapterInput(project, volume.response.effect.volume_id, spec.chapter.title, await project.treeRevision())));
if (chapter.response.effect.kind !== "authoritative_applied") await stop(chapter.body);
const chapterId: string = chapter.response.effect.chapter_id;
const opened = await paced("createEditorSession", () => project.openEditorSession());
assert.equal(opened.base_snapshot.chapter_id, chapterId, "the new Chapter is the Current Chapter");
await writeChapter(project, chapterId, opened.editor_session.editor_session_id);
await seedMemory();
// Before the first model request, the seeded entries read through the public Memory read of the settings as entries
// that the product wrote. No Run-free public read of the Memory Index exists.
const listed = await client.listMemoryEntries({ baseUrl, projectId, fetchImpl: project.fetchImpl });
const seen = listed.entries.map((entry: { entry_number: string; entry_type: string; title: string; text: string;
  origin: string; version: string }) => [Number(entry.entry_number), entry.entry_type, entry.title, entry.text,
  entry.origin, entry.version]).sort((a: number[], b: number[]) => a[0]! - b[0]!);
const seeded = spec.memory.map((entry) => [entry.entry, entry.type, entry.title, entry.text, "author_request", "1"]);
if (JSON.stringify(seen) !== JSON.stringify(seeded)) await stop(`the seed does not read as written: ${JSON.stringify(seen)}`);
note(`memory read through listMemoryEntries: ${seen.length} entries as seeded`);
writeFileSync(join(outDir, "project.json"), `${JSON.stringify({ projectId, chapterId }, null, 2)}\n`);
await checkLimits("the setup");
for (const item of cases) await authorRun(project, chapterId, item);
process.kill(Number(workerPid), "SIGTERM");
note("Worker stopped");
await rawEvidence();
note("raw evidence written");
await writeMeasures();
note("measures written");

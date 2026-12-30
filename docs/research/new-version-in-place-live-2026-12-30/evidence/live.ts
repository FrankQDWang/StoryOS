// The live run of #2641 and #2656: a stop and the message after it, then new versions of open suggestions with no
// Selection Reference. One new Project with one Chapter of `cases.json`, and eight messages in one Conversation, all
// through the public commands. After each Run the script reads the Chapter and each open suggestion.
//
// STORYOS_LIVE_ROOT=<checkout> node live.ts <Server URL> <destination> <output directory>
// The Worker reads its key itself (storyos-settings); this script reads no key and no env file.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.STORYOS_LIVE_ROOT ?? "";
const databaseUrl = process.env.STORYOS_TEST_DATABASE_URL ?? "";
assert.ok(root && databaseUrl, "STORYOS_LIVE_ROOT and STORYOS_TEST_DATABASE_URL are necessary");
const client = await import(`${root}/generated/typescript/storyos-public-release-1/client.mjs`);
const { authorEditRequest, runRequest } = await import(`${root}/apps/web/test/support/acceptance.ts`);
const { TestServer, createStory } = await import(`${root}/apps/web/test/support/http-harness.ts`);
const { queryStoryOSPostgres } = await import(`${root}/apps/web/test/support/node-integration.ts`);
const [baseUrl = "", destination = "", outDir = ""] = process.argv.slice(2);
assert.ok(baseUrl && destination && outDir, "usage: live.ts <Server URL> <destination> <output directory>");
type Case = { label: string; text: string; stop_after_ms?: number; author_edit_first?: { block: number; append: string } };
const spec = JSON.parse(readFileSync(process.env.STORYOS_LIVE_CASES
  ?? join(dirname(fileURLToPath(import.meta.url)), "cases.json"), "utf8")) as {
  chapter: { title: string; paragraphs: string[] }; cases: Case[] };
const REQUEST_INPUT_LIMIT = 60_000;
const RUN_LIMIT_MS = 5 * 60_000;
mkdirSync(join(outDir, "wire"), { recursive: true });
mkdirSync(join(outDir, "runs"), { recursive: true });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const lines: string[] = [];
function note(line: string): void {
  const stamped = `${new Date().toISOString()} ${line}`;
  lines.push(stamped);
  console.log(stamped);
  writeFileSync(join(outDir, "run.log"), `${lines.join("\n")}\n`);
}
const save = (name: string, value: unknown) => writeFileSync(join(outDir, name), `${JSON.stringify(value, null, 2)}\n`);
const sql = (query: string): Promise<string> => queryStoryOSPostgres(query);
async function rows<T>(query: string): Promise<T[]> {
  return JSON.parse(await sql(`SELECT coalesce(json_agg(row_to_json(q)), '[]'::json) FROM (${query}) AS q;`)) as T[];
}

let worker: ChildProcess | undefined;
async function startWorker(): Promise<void> {
  const log = openSync(join(outDir, "worker.log"), "a");
  worker = spawn(join(root, "target/release-package/storyos-worker"), [], { cwd: root, stdio: ["ignore", log, log],
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", STORYOS_DATABASE_URL: databaseUrl,
      STORYOS_MODEL_DESTINATION: destination,
      STORYOS_SKILLS_DIR: join(root, "target/release-package/skill-packages") } });
  await sleep(2_000);
  assert.equal(worker.exitCode, null, "the Worker started");
  note("Worker started");
}
process.on("exit", () => { worker?.kill("SIGTERM"); });

const story = await createStory(TestServer.at(baseUrl), { title: "雾港", chapters: [spec.chapter.title],
  assistance: true });
const { projectId, fetchImpl } = story;
const chapterId: string = story.chapterIds[0];
const labels = new Map<string, string>();
const results: unknown[] = [];

async function evidence(): Promise<void> {
  const attempts = await rows<{ model_attempt_id: string; run_id: string }>(`SELECT model_attempt_id::text, run_id::text
    FROM storyos.model_attempts ORDER BY model_attempt_id`);
  const counts = new Map<string, number>();
  for (const attempt of attempts) {
    const label = labels.get(attempt.run_id) ?? attempt.run_id;
    const n = (counts.get(label) ?? 0) + 1;
    counts.set(label, n);
    const text = await sql(`SELECT payload #>> '{wire,serialized_payload}' FROM storyos.model_attempts
      WHERE model_attempt_id = '${attempt.model_attempt_id}'::uuid;`);
    save(`wire/${label}-M${n}.json`, text.trim() === "" ? null : JSON.parse(text));
  }
  const dump = async (name: string, query: string) => save(name, await rows(query));
  await dump("model-attempts.json", `SELECT a.model_attempt_id, a.run_id, r.model_registration_revision,
    a.decision_position, a.attempt_role, a.dispatch_state,
    a.payload #>> '{execution_profile,mapping_revision}' AS mapping_revision,
    a.payload #>> '{response_reference}' AS response_reference, a.payload -> 'usage' AS usage,
    a.payload -> 'proposed_edit' AS proposed_edit, a.payload -> 'items' AS items
    FROM storyos.model_attempts AS a JOIN storyos.agent_runs AS r USING (owner_user_id, project_id, run_id)
    ORDER BY a.model_attempt_id`);
  await dump("tool-calls.json", `SELECT run_id, decision_position, call_position, function_name, state, refusal, work_note,
    arguments, result_text FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  await dump("guard-log.json", `SELECT at, kind, ref, role, position, run FROM live_guard.log ORDER BY at`);
  await dump("guard-cap.json", `SELECT kind, cap, used FROM live_guard.cap ORDER BY kind`);
  save("results.json", { labels: Object.fromEntries(labels), results });
}

async function stop(reason: string): Promise<never> {
  worker?.kill("SIGTERM");
  note(`STOP: ${reason}`);
  await evidence().catch((error) => note(`evidence: ${error}`));
  throw new Error(`STOP: ${reason}`);
}

async function checkLimits(label: string): Promise<void> {
  const [usage] = await rows<{ requests: number; request_max: number | null; refused: number }>(`
    SELECT (SELECT count(*) FROM storyos.model_attempts)::int AS requests,
      (SELECT max((payload #>> '{usage,input_tokens}')::int) FROM storyos.model_attempts)::int AS request_max,
      (SELECT count(*) FROM storyos.agent_runs WHERE status = 'refused')::int AS refused`);
  assert.ok(usage);
  note(`check after ${label}: ${JSON.stringify(usage)}`);
  if ((usage.request_max ?? 0) > REQUEST_INPUT_LIMIT || usage.refused > 0) await stop(`a limit of the plan after ${label}`);
  const log = existsSync(join(outDir, "worker.log")) ? readFileSync(join(outDir, "worker.log"), "utf8") : "";
  if (log.includes("live_guard") || log.includes('"sql_state":"P0001"')) await stop("the request guard refused a request");
  if (log.includes("InvalidSubscription")) await stop("InvalidSubscription");
}

type Suggestion = { paragraph: number; proposal: string; operation: string; block: string; revision: string;
  revisions: number; kind: string; text: string };
let blocks: string[] = [];
/** Each open suggestion of the Chapter, in the order of the manuscript. */
async function suggestions(): Promise<Suggestion[]> {
  const found = await rows<Omit<Suggestion, "paragraph">>(`
    SELECT p.proposal_id::text AS proposal, o.operation_id::text AS operation, o.manuscript_block_id::text AS block,
      h.current_revision_id::text AS revision, o.operation_kind AS kind, o.candidate_text AS text,
      (SELECT count(*) FROM storyos.proposal_revisions AS every WHERE every.proposal_id = p.proposal_id)::int AS revisions
    FROM storyos.proposals AS p JOIN storyos.proposal_heads AS h USING (owner_user_id, project_id, proposal_id)
      JOIN storyos.proposal_revisions AS r ON r.proposal_id = p.proposal_id AND r.revision_id = h.current_revision_id
      JOIN storyos.proposal_operations AS o ON o.proposal_id = p.proposal_id
    WHERE r.closure = 'open' AND o.resolution = 'pending'`);
  return found.map((one) => ({ paragraph: blocks.indexOf(one.block) + 1, ...one }))
    .sort((a, b) => a.paragraph - b.paragraph);
}

let sequence = 0;
const session = await story.openEditorSession();
async function edit(label: string, primitives: unknown[], ownership: unknown): Promise<any> {
  sequence += 1;
  const request = await authorEditRequest({ baseUrl }, { prepared: { projectId, fetchImpl }, session }, primitives,
    ownership, String(sequence), (0xe400 + sequence).toString(16));
  const edited = await story.send("applyAuthorEdit", { request });
  note(`author edit ${label}: ${edited.response.effect.kind}`);
  return edited.response.effect;
}

// The Chapter: all of the text in one edit, then one split for each paragraph.
const texts = spec.chapter.paragraphs;
const empty = (await client.getChapter({ baseUrl, projectId, fetchImpl, chapterId })).chapter.current_revision.blocks[0]
  .manuscript_block_id;
await edit("text", [{ kind: "replace_block_selection", manuscript_block_id: empty, from: 0, to: 0, text: texts.join("") }],
  { kind: "authoritative" });
let last = empty;
const written = await edit("paragraphs", texts.slice(0, -1).map((text) => {
  const split = { kind: "split_block", manuscript_block_id: last, offset: text.length, new_manuscript_block_id: story.key() };
  last = split.new_manuscript_block_id;
  return split;
}), { kind: "authoritative" });
assert.deepEqual(written.authoritative_revision.blocks.map((block: { text: string }) => block.text), texts);
blocks = written.authoritative_revision.blocks.map((block: { manuscript_block_id: string }) => block.manuscript_block_id);

let conversation: { kind: "new" } | { kind: "existing"; conversation_id: string } = { kind: "new" };
for (const item of spec.cases) {
  if (item.author_edit_first) {
    const { block, append } = item.author_edit_first;
    const target = (await suggestions()).find((one) => one.block === blocks[block]);
    if (!target) await stop(`${item.label}: paragraph ${block + 1} has no open suggestion for the edit of the author`);
    const at = target!.text.length;
    const effect = await edit(`of the suggestion before ${item.label}`,
      [{ kind: "replace_selection", from: at, to: at, text: append }], { kind: "targeted", proposal: {
        proposal_id: target!.proposal, operation_id: target!.operation, revision_id: target!.revision,
        manuscript_block_id: target!.block } });
    if (effect.kind !== "proposal_revised" && effect.kind !== "proposal_applied") note(`effect ${JSON.stringify(effect).slice(0, 300)}`);
  }
  // Only a rehearsal on the Host fake names a file of cases, and its messages name a Block as `{2}`.
  item.text = item.text.replace(/\{(\d)\}/gu, (_, n) => blocks[Number(n) - 1] ?? "");
  const before = await suggestions();
  const request = runRequest(chapterId, story.key(), item.text, conversation);
  const sentAt = Date.now();
  const created = await story.send("createAgentRun", { request });
  const effect = created.response.effect;
  if (effect.kind !== "admitted") await stop(`${item.label} was not admitted: ${created.body}`);
  conversation = { kind: "existing", conversation_id: effect.conversation_id };
  labels.set(effect.run_id, item.label);
  note(`${item.label} sent: ${item.text}`);
  let stopped = false;
  const stopRun = async () => {
    stopped = true;
    await story.send("cancelAgentRun", { path: { runId: effect.run_id }, request: {
      command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding() } });
    note(`${item.label} stopped by the author at ${Date.now() - sentAt} ms`);
  };
  // Only a rehearsal stops a Run before the Worker starts.
  if (item.stop_after_ms === 0) await stopRun();
  if (worker === undefined) await startWorker();
  let status = "";
  for (;;) {
    const run = await client.getAgentRun({ baseUrl, projectId, fetchImpl, runId: effect.run_id });
    if (run.status !== status) note(`${item.label} status ${run.status} at ${Date.now() - sentAt} ms`);
    status = run.status;
    if (["completed", "refused", "cancelled", "paused", "failed"].includes(status)) break;
    if (item.stop_after_ms !== undefined && !stopped && Date.now() - sentAt > item.stop_after_ms) {
      await stopRun();
    }
    if (Date.now() - sentAt > RUN_LIMIT_MS) await stop(`${item.label} has no end in 5 minutes`);
    await sleep(300);
  }
  const elapsed = Date.now() - sentAt;
  const run = await client.getAgentRun({ baseUrl, projectId, fetchImpl, runId: effect.run_id });
  save(`runs/${item.label}-run.json`, run);
  const after = await suggestions();
  const answer = (run.results ?? []).filter((one: { kind: string }) => one.kind === "answer")
    .map((one: { text: string }) => one.text).join("\n");
  results.push({ label: item.label, text: item.text, status, elapsed_ms: elapsed, answer, before, after });
  const line = (all: Suggestion[]) => all.map((one) => `P${one.paragraph}r${one.revisions}`).join(" ") || "none";
  note(`${item.label} end ${status} in ${elapsed} ms; open suggestions before: ${line(before)}; after: ${line(after)}`);
  note(`${item.label} answer: ${answer}`);
  for (const one of after) {
    const old = before.find((each) => each.operation === one.operation);
    if (old?.text !== one.text) note(`${item.label} paragraph ${one.paragraph} ${old ? "new version" : "opened"} (${one.kind}): ${one.text}`);
  }
  await checkLimits(item.label);
  if (status !== (item.stop_after_ms === undefined ? "completed" : "cancelled")) await stop(`${item.label} ended ${status}`);
}
const chapter = (await client.getChapter({ baseUrl, projectId, fetchImpl, chapterId })).chapter;
note(`the manuscript has the text of the author: ${JSON.stringify(chapter.current_revision.blocks
  .map((block: { text: string }) => block.text)) === JSON.stringify(texts)}`);
// The late response of the stopped Run stays evidence, and the Worker ends its duties.
await sleep(3_000);
worker?.kill("SIGTERM");
await evidence();
note("evidence written");

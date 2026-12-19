// The live run of #2406: 重新生成, a message after an older version, and a branch with the real model (ADR 0137,
// ADR 0138, ADR 0139, ADR 0140). One new Project with one Chapter of 3 paragraphs, written through the public
// commands, then the steps of `plan.md`, one after the other. The script reads `getAgentRun` about each 0.3 s. It
// checks each step and the stored wire payload of each first request, and it stops at the first result outside the
// plan. With STORYOS_LIVE_REHEARSAL=1 (the fake destination) it notes a failed check and goes on. It writes no SQL row.
//
// STORYOS_LIVE_ROOT=<checkout> node live.ts <Server URL> <Worker PID> <output directory>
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
assert.ok(baseUrl && workerPid && outDir, "usage: live.ts <Server URL> <Worker PID> <output directory>");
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

const M_A1 = "记住：灯塔守护人名叫「乌桕」，他养的猫叫「铜铃」。只回答「记住了」。";
const M_A2 = "给乌桕的猫编一个 8 位编号，大写字母和数字随机混合。只回答：「<猫的名字>的编号是<编号>」。";
const M_B = "刚才那个编号是多少？只回答编号。";
const M_C1 = "乌桕的猫叫什么？我们之前给它编过号吗？编过就写出编号，没有就说没有。";
const M_C2 = "把你上一条回答里猫的名字倒过来写，只回答这两个字。";
const M_D1 = "用 propose_edit 把第一段改写得更简短，只改第一段，然后结束。";

const a1 = await step(project, chapterId, "A1", { kind: "new" }, M_A1);
await checkFirst("A1", a1.runId, null, []);
const a1Response = (await wire(a1.runId)).response;
const inA = { kind: "existing", conversation_id: a1.conversationId };
const a2 = await step(project, chapterId, "A2", inA, M_A2);
const k2 = code(a2.answer);
await checkFirst("A2", a2.runId, a1Response, []);
await expect("A2", "answer has 铜铃 and a code K2", a2.answer.includes("铜铃") && k2 !== null, { k2 });
const a2Response = (await wire(a2.runId)).response;
const version = { kind: "version", conversation_id: a1.conversationId, run_id: a2.runId };
let a2v = await step(project, chapterId, "A2v", version);
let k2v = code(a2v.answer);
if (k2v !== null && k2v === k2) {
  note("K2v is the same as K2: the one repeat of the plan");
  a2v = await step(project, chapterId, "A2v2", version);
  k2v = code(a2v.answer);
}
const a2vLabel = runLabels.get(a2v.runId) ?? "A2v";
await checkFirst(a2vLabel, a2v.runId, a1Response, []);
await expect(a2vLabel, "admitted with no closed Proposal", a2v.closed.length === 0, a2v.closed);
await expect(a2vLabel, "answer has 铜铃 and a code K2v, and not K2", a2v.answer.includes("铜铃") && k2v !== null
  && k2v !== k2 && !a2v.answer.includes(k2 ?? "-"), { k2, k2v });
const query = { baseUrl, projectId, fetchImpl: project.fetchImpl };
const afterVersion = await shown("A after A2v", () => client.getProjectConversation({ ...query,
  conversationId: a1.conversationId }));
const versionsOfA2 = [...runLabels].filter(([, label]) => label === "A2" || label.startsWith("A2v")).map(([run]) => run);
await expect("A after A2v", "newest path A1, A2v; the second row has the versions of the turn",
  JSON.stringify(rowsOf(afterVersion)) === JSON.stringify([[a1.runId, a1.conversationId, null],
    [a2v.runId, a1.conversationId, versionsOfA2]]), rowsOf(afterVersion), false);
const b = await step(project, chapterId, "B", { ...inA, after_run_id: a2.runId }, M_B);
await checkFirst("B", b.runId, a2Response, []);
await expect("B", "answer has K2 and not K2v", b.answer.includes(k2 ?? "-") && !b.answer.includes(k2v ?? "-"),
  { k2, k2v });
const throughA2 = await shown("A through A2 after B", () => client.getProjectConversation({ ...query,
  conversationId: a1.conversationId, throughRunId: a2.runId }));
await expect("A through A2 after B", "the path A1, A2, B", JSON.stringify(rowsOf(throughA2).map((row) => row[0]))
  === JSON.stringify([a1.runId, a2.runId, b.runId]), rowsOf(throughA2), false);
const c1 = await step(project, chapterId, "C1", { kind: "branch", run_id: a1.runId }, M_C1);
await expect("C1", "a new Conversation", c1.conversationId !== a1.conversationId, c1.conversationId);
await checkFirst("C1", c1.runId, null, ["1"], [M_A1, a1.answer]);
await expect("C1", "answer has 铜铃 and neither K2 nor K2v", c1.answer.includes("铜铃")
  && !c1.answer.includes(k2 ?? "-") && !c1.answer.includes(k2v ?? "-"), { k2, k2v });
const c1Response = (await wire(c1.runId)).response;
const c2 = await step(project, chapterId, "C2", { kind: "existing", conversation_id: c1.conversationId }, M_C2);
await checkFirst("C2", c2.runId, c1Response, []);
await expect("C2", "answer has 铃铜", c2.answer.includes("铃铜"), null);
const branchRead = await shown("C after C2", () => client.getProjectConversation({ ...query,
  conversationId: c1.conversationId }));
const point = { conversation_id: a1.conversationId, run_id: a1.runId };
await expect("C after C2", "branched_from A1; rows A1, C1, C2", JSON.stringify(branchRead.branched_from)
  === JSON.stringify(point) && JSON.stringify(rowsOf(branchRead)) === JSON.stringify([[a1.runId, a1.conversationId,
  null], [c1.runId, c1.conversationId, null], [c2.runId, c1.conversationId, null]]),
{ branched_from: branchRead.branched_from, rows: rowsOf(branchRead) }, false);
const history = await shown("history after C2", () => client.listProjectConversations(query));
const entryOfC = history.conversations.find((entry: { conversation_id: string }) =>
  entry.conversation_id === c1.conversationId);
await expect("history after C2", "the entry of C has branched_from A1", JSON.stringify(entryOfC?.branched_from)
  === JSON.stringify(point), entryOfC ?? null, false);

/** The open Proposals of the Chapter whose source is `runId`, with the paragraph of each. */
async function openOf(runId: string): Promise<Array<{ proposal_id: string; block: string; proposal: any }>> {
  const listed = await client.listChapterOpenProposals({ baseUrl, projectId, chapterId, fetchImpl: project.fetchImpl });
  const own = listed.proposals.filter((entry: { source: { run_id?: string } }) => entry.source.run_id === runId);
  return Promise.all(own.map(async (entry: { proposal_id: string }) => {
    const read = await client.getProposal({ baseUrl, projectId, proposalId: entry.proposal_id,
      fetchImpl: project.fetchImpl });
    return { proposal_id: entry.proposal_id, block: read.proposal.manuscript_block_id, proposal: read.proposal };
  }));
}
const d1 = await step(project, chapterId, "D1", { kind: "new" }, M_D1);
await checkFirst("D1", d1.runId, null, []);
const p1 = await openOf(d1.runId);
await expect("D1", "one open Proposal P1 for paragraph 1", p1.length === 1 && p1[0]?.block === blocks[0],
  p1.map((entry) => [entry.proposal_id, entry.block]));
const beforeVersion = p1[0] ? await shown("P1 before D1v", async () => (await client.getProposal({ ...query,
  proposalId: p1[0]?.proposal_id ?? "" })).proposal) : null;
await expect("P1 before D1v", "P1 is open with a pending Operation", beforeVersion?.closure === "open"
  && beforeVersion?.operation_resolution === "pending", { closure: beforeVersion?.closure ?? null,
  operation_resolution: beforeVersion?.operation_resolution ?? null });
const d1Before = await shown("D1 before D1v", () => client.getAgentRun({ ...query, runId: d1.runId }));
const d1v = await step(project, chapterId, "D1v", { kind: "version", conversation_id: d1.conversationId,
  run_id: d1.runId });
await checkFirst("D1v", d1v.runId, null, []);
await expect("D1v", "closed_proposal_ids is [P1]", JSON.stringify(d1v.closed) === JSON.stringify(
  p1.map((entry) => entry.proposal_id)), d1v.closed);
const p2 = await openOf(d1v.runId);
await expect("D1v", "one open Proposal P2 for paragraph 1", p2.length === 1 && p2[0]?.block === blocks[0],
  p2.map((entry) => [entry.proposal_id, entry.block]));
const old = p1[0] ? (await client.getProposal({ baseUrl, projectId, proposalId: p1[0].proposal_id,
  fetchImpl: project.fetchImpl })).proposal : null;
await expect("D1v", "P1 has the closure superseded", old?.closure === "superseded", old?.closure ?? null);
const proposal = p2[0]?.proposal;
if (proposal) {
  const head = (await client.getChapter({ baseUrl, projectId, chapterId, fetchImpl: project.fetchImpl }))
    .chapter.current_revision.revision_id;
  if (proposal.validation_receipt.kind !== "present") await stop("P2 has no Validation Receipt");
  const accepted = await paced("acceptProposal P2", () => project.send("acceptProposal", { request: {
    command_schema: "storyos.command.accept-proposal.request.v1",
    accept_proposal_input: { proposal_revision_id: proposal.revision_id,
      validation_receipt_id: proposal.validation_receipt.validation_receipt_id,
      selected_operation_ids: [proposal.operation_id], expected_authoritative_revision_id: head,
      editor_session_id: editorSessionId, ...project.binding() } }, path: { proposalId: proposal.proposal_id } }));
  answers.accept = accepted.response;
  const text = (await client.getChapter({ baseUrl, projectId, chapterId, fetchImpl: project.fetchImpl }))
    .chapter.current_revision.blocks[0]?.text ?? null;
  await expect("Accept", "applied, and paragraph 1 is the candidate of P2", accepted.response.receipt.result
    === "applied" && text === proposal.candidate_text, { result: accepted.response.receipt.result, text,
    candidate: proposal.candidate_text });
}
const d1After = await shown("D1 after the Accept", () => client.getAgentRun({ ...query, runId: d1.runId }));
const runFacts = (run: any) => ({ status: run.status, results: run.results, decision: run.decision });
await expect("D1 after the Accept", "the Run D1 and its answer did not change", JSON.stringify(runFacts(d1After))
  === JSON.stringify(runFacts(d1Before)), { before: runFacts(d1Before).status, after: runFacts(d1After).status });
await checkLimits("the last step");
process.kill(Number(workerPid), "SIGTERM");
note("Worker stopped");
await evidence();
note("evidence written");

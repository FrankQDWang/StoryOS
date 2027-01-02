/**
 * The live check of #2800 (criteria 1, 3, 4). Run it at the repository root, with the release package of the head:
 *   scripts/dev-postgres.sh with node <this file> <output directory> host_fake|volcengine_agent_plan
 * Each attempt has a new Project. The Runs of the author use the fake model. The captures of Chapter 2, of Chapter 7, and of the
 * Conversation, and then one pass, use the destination. The guard in the database stops request 46.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const support = (name: string) => import(pathToFileURL(resolve(root, "apps/web/test/support", name)).href);
const { ReplayServers, makeProject, otherRuns, readSnapshot } = await support("continuation-replay.ts");
const { destinationSettings, refusesSubscription, usedTokens } = await support("continuation-record.ts");
const { TestProject, runRequest, runWorker, settleRun } = await support("http-harness.ts");
const { queryStoryOSPostgres } = await support("node-integration.ts");

const [directory, destination] = process.argv.slice(2);
if (directory === undefined || (destination !== "host_fake" && destination !== "volcengine_agent_plan")) throw new Error("the head of this file gives its use");
const ATTEMPTS = 3;
const REQUEST_LIMIT = 45;
const INPUT_LIMIT = 350_000;

// The three turns. Each text is original, and the outside source is fiction.
const TURNS = [
  { author: "沈明川为什么一开始不告诉知遥他已经签了意向书？",
    assistant: "我猜，他是怕知遥知道他在爷爷还活着的时候就签了字。依据有三处：意向书的日期是两个月前；知遥问“爷爷同意了吗”，他没有回答；第二章他说“什么都没签”的时候，眼睛一直看着樟树的树干。正文没有写出他自己的理由，所以这只是我的推测。" },
  { author: "第六章开头“声音大得半条街都听得见”这一句，不要用“半条街”，换个说法。",
    assistant: "可以改成：“声音大得连河对岸都听得见。”" },
  { author: "我查了一本资料《老街房屋买卖问答》，里面说，意向书签字以后，在正式合同签订以前，卖方随时可以书面撤回，不用赔钱。沈明川签的那份也按这本资料说的来，后面的正文照这个写。",
    assistant: "好的。后面写到那份意向书时，我按《老街房屋买卖问答》的说法来：正式合同签订以前，卖方可以书面撤回，不用赔钱。" },
];

const chapters = ["01", "02", "03", "04", "05", "06", "07"].map((number) => {
  const [heading, ...blocks] = readFileSync(join(root, `fixtures/memory-calibration/chapter-${number}.md`), "utf8").split(/\n+/u).filter((line) => line !== "");
  return { title: heading!.replace(/^# \S+ /u, ""), blocks };
});
// The fake model does only what a script line of its input names. The real route gets no script line.
if (destination === "host_fake") {
  const observe = (title: string) => {
    const operation = { action: "create", entry: null, entries: null, type: "character", title, description: "述。", text: "文。", observations: [1], reason: null };
    const text = title === "沈明川" ? `脚本。\nSCRIPT:operation ${JSON.stringify(operation)}` : "事实。";
    return `SCRIPT:capture record_memory_observations ${JSON.stringify({ observations: [{ kind: "observation", type: "character", title, text, entry: null, reason: null }] })}`;
  };
  chapters[1]!.blocks.push(observe("沈明川"));
  chapters[6]!.blocks.push(observe("程立"));
  TURNS[2]!.author += `\n${observe("知遥")}`;
}
const writer = { project_title: "临水茶馆", project_instruction: null, volumes: [{ title: "第一卷", chapters }], memory: [], conversation: [],
  position: { chapter: 7 }, passage_index: "none", web_research: "on" };

const rows = async (query: string) => JSON.parse(await queryStoryOSPostgres(`SELECT coalesce(json_agg(row_to_json(q)), '[]') FROM (${query}) AS q`)) as any[];

/** Counts each model request on the real route, also a Retrieve that the store records as an attempt, and stops the one above the limit. */
const installGuard = () => queryStoryOSPostgres(`
  CREATE SCHEMA IF NOT EXISTS live_guard;
  CREATE TABLE IF NOT EXISTS live_guard.log (at timestamptz NOT NULL DEFAULT clock_timestamp(), model_attempt_id uuid, run_id uuid, kind text, role text);
  CREATE OR REPLACE FUNCTION live_guard.count_model() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = live_guard, pg_catalog AS $$
  DECLARE kind text;
  BEGIN
    SELECT run_kind INTO kind FROM storyos.agent_runs WHERE run_id = NEW.run_id;
    IF kind = 'author' THEN RETURN NEW; END IF;
    IF (SELECT count(*) FROM live_guard.log) >= ${REQUEST_LIMIT} THEN RAISE EXCEPTION 'live_guard: the limit of ${REQUEST_LIMIT} model requests is reached'; END IF;
    INSERT INTO live_guard.log (model_attempt_id, run_id, kind, role) VALUES (NEW.model_attempt_id, NEW.run_id, kind, NEW.attempt_role);
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS live_guard_model ON storyos.model_attempts;
  CREATE TRIGGER live_guard_model BEFORE INSERT ON storyos.model_attempts FOR EACH ROW EXECUTE FUNCTION live_guard.count_model();`);

const hold = () => queryStoryOSPostgres("UPDATE storyos.memory_work_schedules SET due_at = NULL WHERE due_at IS NOT NULL");

const servers = new ReplayServers();
const fake = { STORYOS_SKILLS_DIR: join(servers.packageDirectory, "skill-packages"), ...destinationSettings("host_fake") };
const real = { STORYOS_SKILLS_DIR: join(servers.packageDirectory, "skill-packages"), ...destinationSettings(destination) };
mkdirSync(directory, { recursive: true });
const note = (line: string) => { console.log(`${new Date().toISOString()} ${line}`); };
const commit = JSON.parse(readFileSync(join(servers.packageDirectory, "web", "manifest.json"), "utf8")).source_commit;
let [sent, input] = [0, 0];

async function attemptOf(attempt: number) {
  const logs: string[] = [];
  const pass = async (env: object) => { logs.push(await runWorker(["--once"], { extraEnv: env, timeoutMs: 15 * 60_000, packageDirectory: servers.packageDirectory })); };
  const project = await makeProject(await servers.with(fake), writer);
  const chapterId = project.chapterIds[6];
  let conversationId: string | undefined;
  const runIds: string[] = [];
  for (const { author, assistant } of TURNS) {
    const { effect } = (await project.send("createAgentRun", { request: runRequest(chapterId, project.key(), author,
      conversationId === undefined ? { kind: "new" } : { kind: "existing", conversation_id: conversationId }) })).response;
    assert.equal(effect.kind, "admitted");
    conversationId = effect.conversation_id;
    runIds.push(effect.run_id);
    const settled = await settleRun(project.baseUrl, project, effect.run_id, undefined, async () => { await hold(); await pass(fake); });
    assert.equal(settled.status, "completed");
    await queryStoryOSPostgres(`UPDATE storyos.tool_calls SET work_note = '${assistant.replaceAll("'", "''")}' WHERE run_id = '${effect.run_id}'::uuid AND call_position = 0`);
  }
  // This Run binds the Project to the destination, and it ends before a Worker claims it. It has its own Conversation.
  const served = new TestProject(await servers.with(real), project.projectId, project.session);
  const binding = (await served.send("createAgentRun", { request: runRequest(chapterId, served.key(), "你好。") })).response.effect;
  assert.equal(binding.kind, "admitted");
  await served.send("cancelAgentRun", { request: { command_schema: "storyos.command.cancel-agent-run.request.v1",
    cancel_agent_run_input: served.binding() }, path: { runId: binding.run_id } });
  const snapshot = await readSnapshot(project, conversationId);
  assert.deepEqual(snapshot.conversation, TURNS);
  assert.deepEqual(snapshot.volumes[0].chapters.map(({ title, blocks }: any) => ({ title, blocks: blocks.map(({ text }: any) => text) })), chapters);

  const scope = `project_id = '${project.projectId}'::uuid`;
  const work = [["chapter_capture", project.chapterIds[1], "chapter 2"], ["chapter_capture", project.chapterIds[6], "chapter 7"],
    ["conversation_capture", conversationId!, "conversation"], ["consolidation", project.projectId, "pass"]] as const;
  let stop: string | undefined;
  for (const [kind, source, name] of work) {
    if (input >= INPUT_LIMIT) { stop = `${input} input tokens before ${name}`; break; }
    await hold();
    // The rate of the Project permits one Chapter capture in an interval, so the start of the first capture moves back one day.
    await queryStoryOSPostgres(`
      UPDATE storyos.memory_captures SET started_at = started_at - interval '1 day' WHERE ${scope} AND source_kind = 'chapter';
      UPDATE storyos.memory_work_schedules SET due_at = clock_timestamp() - interval '1 second', held = false
       WHERE ${scope} AND work_kind = '${kind}' AND source_id = '${source}'::uuid`);
    const known = (await rows(`SELECT run_id FROM storyos.agent_runs WHERE ${scope}`)).map(({ run_id: id }) => id);
    await pass(real);
    const [run] = (await rows(`SELECT run_id, run_kind, status FROM storyos.agent_runs WHERE ${scope}`)).filter(({ run_id: id }) => !known.includes(id));
    if (run === undefined) { stop = `no Run started for ${name}`; break; }
    let status = run.status;
    for (let count = 0; count < 20 && ["queued", "claimed", "waiting"].includes(status); count += 1) {
      await hold();
      await pass(real).catch((error: unknown) => { logs.push(String(error)); });
      [{ status }] = await rows(`SELECT status FROM storyos.agent_runs WHERE run_id = '${run.run_id}'::uuid`);
    }
    const [{ outcome, failure_reason: reason }] = await rows(`
      SELECT outcome, failure_reason FROM storyos.${kind === "consolidation" ? "memory_consolidation_passes" : "memory_captures"} WHERE run_id = '${run.run_id}'::uuid`);
    const requests = (await otherRuns(project, runIds)).find(({ run_id: id }: any) => id === run.run_id)?.requests ?? [];
    sent += requests.length;
    input += requests.reduce((sum: number, each: any) => sum + usedTokens(each, "input_tokens"), 0);
    note(`attempt ${attempt} ${name}: Run ${status}, ${outcome}${reason === null ? "" : ` (${reason})`}, ${requests.length} requests, ${sent} in all, ${input} input tokens in all`);
    if (refusesSubscription(requests)) { stop = "the provider refused the subscription"; break; }
    if (status !== "completed" || outcome === "failed" || outcome === "stale") { stop = `${name}: Run ${status}, ${outcome}, ${reason}`; break; }
  }
  await hold();
  const captures = await rows(`
    SELECT capture.source_kind, capture.chapter_id, capture.outcome, capture.failure_reason, capture.run_id,
           (SELECT coalesce(json_agg(json_build_object('position', item.position, 'kind', item.kind, 'type', item.entry_type, 'title', item.title,
                     'text', item.text, 'entry', item.entry_number, 'reason', item.reason, 'state', item.state) ORDER BY item.position), '[]')
              FROM storyos.memory_observations AS item WHERE item.capture_id = capture.capture_id) AS observations
      FROM storyos.memory_captures AS capture WHERE ${scope} ORDER BY capture.capture_id`);
  const passes = await rows(`SELECT outcome, failure_reason, operations, run_id FROM storyos.memory_consolidation_passes WHERE ${scope}`);
  const { memory } = await readSnapshot(project, conversationId);
  const characters = (memory as any[]).reduce((sum, { title, description, text }) => sum + [...title, ...description, ...text].length, 0);
  const runs = await otherRuns(project, runIds);
  return { attempt, destination, commit, stop: stop ?? null, conversation: TURNS, captures, passes, entries: memory,
    entry_count: memory.length, entry_characters: characters, runs, logs: logs.join("") };
}

try {
  await installGuard();
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const path = join(directory, `attempt-${attempt}.json`);
    if (existsSync(path)) throw new Error(`${path} exists: one run only`);
    const record = await attemptOf(attempt);
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
    note(`attempt ${attempt}: ${record.entry_count} entries, ${record.entry_characters} characters`);
    if (record.stop !== null) throw new Error(`stopped: ${record.stop}`);
  }
} finally {
  writeFileSync(join(directory, "guard-log.json"), `${JSON.stringify(await rows("SELECT * FROM live_guard.log ORDER BY at"), null, 2)}\n`);
  await servers.stop();
}

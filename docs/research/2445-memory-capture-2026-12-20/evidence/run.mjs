// One matched capture of #2445. The public setup follows the evidence script of #2444.
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createInterface } from "node:readline";

const root = process.cwd();
const here = fileURLToPath(new URL(".", import.meta.url));
const spec = JSON.parse(readFileSync(join(here, "cases.json")));
const [mode, name] = process.argv.slice(2);
const live = mode === "live";
assert.ok(live || mode === "rehearsal");
assert.ok(spec.order.includes(name) || (!live && ["corrected", "limit", "empty", "conflict"].includes(name)));
const out = join(here, mode, name);
mkdirSync(out);
const save = (file, data) => writeFileSync(join(out, file), JSON.stringify(data, null, 2) + "\n");
const client = await import(`${root}/generated/typescript/storyos-public-release-1/client.mjs`);
const { authorEditRequest, runRequest } = await import(`${root}/apps/web/test/support/acceptance.ts`);
const { TestServer, createChapterInput, createProject, createVolumeInput } =
  await import(`${root}/apps/web/test/support/http-harness.ts`);
const { queryStoryOSPostgres } = await import(`${root}/apps/web/test/support/node-integration.ts`);
const rows = async (query) =>
  JSON.parse(await queryStoryOSPostgres(`SELECT coalesce(json_agg(row_to_json(q)), '[]'::json) FROM (${query}) AS q;`));

const db = process.env.STORYOS_TEST_DATABASE_URL;
const container = process.env.STORYOS_TEST_POSTGRES_CONTAINER;
assert.ok(container?.startsWith("storyos-check-") && new URL(db).hostname === "127.0.0.1");
execFileSync("docker", ["exec", "-i", container, "psql", "-X", "-q", "-U", "postgres",
  "-v", "ON_ERROR_STOP=1"],
{ input: readFileSync(join(here, "guard.sql")) });

const pkg = join(root, "target/release-package");
const env = { PATH: process.env.PATH, HOME: process.env.HOME, STORYOS_DATABASE_URL: db,
  STORYOS_MODEL_DESTINATION: live ? "volcengine_agent_plan" : "host_fake",
  STORYOS_LOG: "info", STORYOS_SKILLS_DIR: join(pkg, "skill-packages") };
const log = openSync(join(out, "server.log"), "wx");
const server = spawn(join(pkg, "storyos-server"), ["--bind", "127.0.0.1:0", "--web-root", join(pkg, "web")],
  { env: { ...env, STORYOS_WORKER: "0", STORYOS_CHALLENGE_SECRET: randomBytes(32).toString("hex"),
    STORYOS_BOOTSTRAP_SESSIONS: JSON.stringify({ "session-a": "018f0000-0000-7001-8000-000000000001" }) },
    stdio: ["ignore", "pipe", log] });
closeSync(log);
const closed = once(server, "close");
function source() {
  if (spec.order.includes(name)) return [spec[name[0]][name[2]]];
  const fact = { kind: "observation", type: "relationship", title: "剪纸师仲佳与奚芽",
    text: "剪纸师仲佳收了奚芽为徒。", entry: null, reason: null };
  const malformed = { ...fact, entry: 1 };
  const conflict = { kind: "conflict", entry: 1, reason: "姐姐与妹妹矛盾。", type: null, title: null, text: null };
  const command = items => "SCRIPT:capture record_memory_observations " + JSON.stringify({ observations: items });
  if (name === "empty") return [spec.E.A, command([])];
  if (name === "conflict") return [spec.C.A, command([conflict])];
  if (name === "limit") return [spec.R.A, ...Array(8).fill(command([malformed]))];
  return [spec.R.A, command([malformed]), command([fact])];
}

const paragraphs = source();

async function setup(baseUrl) {
  const p = await createProject(TestServer.at(baseUrl), { title: "Two Trades", resetChallengeBudget: false });
  await p.send("updateProjectAssistance", { request: {
    command_schema: "storyos.command.update-project-assistance.request.v1",
    update_project_assistance_input: { availability: "available", expected_assistance_revision: "0", ...p.binding() },
  } });
  const volume = await p.send("createVolume", createVolumeInput(p, "Workshops", await p.treeRevision()));
  const chapter = await p.send("createChapter",
    createChapterInput(p, volume.response.effect.volume_id, "Relations", await p.treeRevision()));
  const chapterId = chapter.response.effect.chapter_id;
  return { p, chapterId };
}

async function writeChapter(p, chapterId) {
  const baseUrl = p.baseUrl;
  const session = await p.openEditorSession();
  assert.equal(session.base_snapshot.chapter_id, chapterId);
  const edit = async (n, commands) => {
    const request = await authorEditRequest({ baseUrl }, { prepared: p, session }, commands,
      { kind: "authoritative" }, String(n), (0xb700 + n).toString(16));
    const sent = await p.send("applyAuthorEdit", { request });
    assert.equal(sent.response.effect.kind, "authoritative_applied");
    return sent.response.effect.authoritative_revision.blocks;
  };
  const empty = session.base_snapshot.materialized_revision.blocks[0].manuscript_block_id;
  const [whole] = await edit(1, [{ kind: "replace_block_selection", manuscript_block_id: empty,
    from: 0, to: 0, text: paragraphs.join("") }]);
  let id = whole.manuscript_block_id;
  const blocks = paragraphs.length === 1 ? [whole] : await edit(2, paragraphs.slice(0, -1).map((text) => {
    const op = { kind: "split_block", manuscript_block_id: id, offset: text.length, new_manuscript_block_id: p.key() };
    id = op.new_manuscript_block_id;
    return op;
  }));
  assert.deepEqual(blocks.map(x => x.text), paragraphs);
}

// The fixture has the shape of seedMemoryEntry in the HTTP harness. It has no history from a user.
async function initialMemory(projectId) {
  const seed = spec.seed;
  const user = "018f0000-0000-7001-8000-000000000001";
  await queryStoryOSPostgres(`
    WITH head AS (INSERT INTO storyos.project_memory_heads VALUES ('${user}', '${projectId}', 1, 2)
      ON CONFLICT (owner_user_id, project_id) DO UPDATE SET memory_revision = 1, next_entry_number = 2)
    INSERT INTO storyos.memory_entry_versions (owner_user_id, project_id, memory_entry_id, entry_number, version,
       memory_revision, state, entry_type, origin, title, description, text, cause, source_references)
    VALUES ('${user}', '${projectId}', gen_random_uuid(), 1, 1, 1, 'current', 'relationship',
       'author_request', '${seed.title}', '${seed.description}', '${seed.description}',
       '{"kind":"author_request"}', '[]')`);
}

const memory = () => rows(`SELECT entry_number::int AS entry, version::int, state, entry_type AS type,
  origin, title, description, text FROM storyos.memory_entry_versions ORDER BY entry_number, version`);

function invoke(label) {
  const started = Date.now();
  const result = spawnSync(join(pkg, "storyos-worker"), ["--once"], { env, timeout: 240000, killSignal: "SIGKILL" });
  const elapsed = Date.now() - started;
  writeFileSync(join(out, label + ".log"), result.stderr);
  assert.equal(result.status, 0);
  assert.equal(result.stdout.length, 0);
  assert.ok(!result.stderr.toString().includes("P0001"));
  return elapsed;
}

async function collect() {
  const attempts = await rows(`SELECT g.at, r.run_kind, a.model_attempt_id, a.run_id, a.decision_position, a.attempt_role,
      a.dispatch_state, r.model_registration_revision, a.payload #>> '{execution_profile,mapping_revision}' AS mapping,
      a.payload #>> '{response_reference}' AS response_reference, a.payload->'usage' AS usage,
      a.payload->>'rejection' AS rejection, a.payload->'decision'->>'kind' AS result, a.payload->'items' AS items,
      a.payload #>> '{wire,serialized_payload}' AS wire
    FROM storyos.model_attempts a JOIN storyos.agent_runs r USING (owner_user_id, project_id, run_id)
    LEFT JOIN live_guard.log g ON g.kind = 'model' AND g.ref = a.model_attempt_id ORDER BY g.at`);
  for (const [index, attempt] of attempts.entries()) {
    if (attempt.wire) {
      const file = `M${index + 1}.json`;
      writeFileSync(join(out, file), attempt.wire);
      attempt.wire = file;
    }
  }
  save("requests.json", attempts);
  const calls = await rows(`SELECT tool_call_id, run_id, decision_position, call_position, function_name,
    state, refusal, arguments, result_text FROM storyos.tool_calls ORDER BY run_id, decision_position, call_position`);
  save("tool-calls.json", calls);
  save("guard.json", await rows("SELECT at, kind, ref, role, position, run FROM live_guard.log ORDER BY at"));
  return { attempts, calls };
}

async function run(baseUrl) {
  const { p, chapterId } = await setup(baseUrl);
  const request = runRequest(chapterId, p.key(), spec.setup);
  const submit = await p.send("createAgentRun", { request });
  assert.equal(submit.response.effect.kind, "admitted");
  const authorId = submit.response.effect.run_id;
  const setupMs = invoke("author");
  const scope = { baseUrl, projectId: p.projectId, fetchImpl: p.fetchImpl };
  assert.equal((await client.getAgentRun({ ...scope, runId: authorId })).status, "completed");
  assert.deepEqual(await memory(), []);
  await initialMemory(p.projectId);
  await writeChapter(p, chapterId);
  const input = await memory();
  assert.deepEqual(input, [{ ...spec.seed, version: 1, state: "current", text: spec.seed.description }]);
  const selected = await queryStoryOSPostgres(`UPDATE storyos.memory_work_schedules
    SET due_at = clock_timestamp() - interval '1 second'
    WHERE work_kind = 'chapter_capture' AND chapter_id = '${chapterId}'::uuid RETURNING chapter_id::text`);
  assert.ok(selected.includes(chapterId));
  const claimMs = invoke("schedule");
  const [capture] = await rows("SELECT run_id, source_kind FROM storyos.memory_captures");
  assert.equal(capture.source_kind, "chapter");
  const elapsedMs = invoke("capture");
  const [outcome] = await rows(`SELECT c.run_id, c.capture_id, c.state, c.outcome, c.failure_reason, r.status
    FROM storyos.memory_captures c JOIN storyos.agent_runs r USING (owner_user_id, project_id, run_id)`);
  const accepted = await rows(`SELECT position::int, kind, entry_type AS type, title, text,
    entry_number::int AS entry, reason, state FROM storyos.memory_observations ORDER BY position`);
  const unchanged = await memory();
  const chapter = (await client.getChapter({ ...scope, chapterId })).chapter;
  assert.deepEqual(chapter.current_revision.blocks.map(b => b.text), paragraphs);
  const { attempts, calls } = await collect();
  save("measure.json", { name, authorId, setupMs, claimMs, elapsedMs, input, outcome, accepted });
  console.log(name, outcome.status, outcome.outcome, elapsedMs, accepted.length, attempts.length,
    calls.map(c => [c.function_name, c.state, c.refusal]));
  assert.deepEqual(input, unchanged);
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.state, "settled");
  assert.ok(["observations_recorded", "no_observation", "step_limit"].includes(outcome.outcome));
  assert.ok(attempts.length >= 2 && attempts.length <= 11);
  for (const a of attempts) {
    assert.ok(a.run_id === authorId || a.run_id === outcome.run_id);
    assert.equal(a.dispatch_state, "settled");
    assert.equal(a.rejection, null);
    if (live) {
      assert.equal(a.model_registration_revision, "018f0000-0000-7001-8000-00000000fa36");
      assert.equal(a.mapping, "storyos.volcengine-agent-plan.responses.create.v21");
      assert.ok(a.at && a.model_attempt_id);
      if (a.attempt_role === "decision") {
        const wire = JSON.parse(readFileSync(join(out, a.wire)));
        assert.equal(wire.model, "doubao-seed-2-1-pro-260915");
        assert.equal(wire.reasoning.effort, "medium");
      }
    }
  }
}
try {
  const first = await createInterface({ input: server.stdout })[Symbol.asyncIterator]().next();
  assert.ok(first.value?.startsWith("STORYOS_SERVER_URL="));
  try {
    await run(first.value.split("=")[1]);
  } catch (error) {
    await collect();
    throw error;
  }
} finally {
  server.kill("SIGTERM");
  await closed;
}

// An optional comparison in scripts/measure-writing.mjs with the daily profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { BINDING, admitRun, id, issueChallenge, prepare, runWorker, settleRun } from "../apps/web/test/support/acceptance.ts";
import { queryStoryOSPostgres as sql } from "../apps/web/test/support/node-integration.ts";
import { digestUpdateProject, updateProject } from "../generated/typescript/storyos-public-release-1/client.mjs";

export const embedding = { STORYOS_EMBEDDING_DESTINATION: "host_fake" };

async function until(condition, description) {
  const start = performance.now();
  while (!await condition()) {
    assert.ok(performance.now() - start < 45000, description);
    await wait(250);
  }
}

// A wait in the same database and with the same role must not stop catch-up by itself.
async function withOtherWait(action) {
  const session = () => spawn("docker", ["exec", "-i", process.env.STORYOS_TEST_POSTGRES_CONTAINER,
    "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "storyos_runtime", "-d", "postgres"]);
  const owner = session();
  const blocker = once(owner, "exit");
  let blocked;
  try {
    const ready = once(owner.stdout, "data", { signal: AbortSignal.timeout(10000) });
    owner.stdin.write("BEGIN; SELECT pg_advisory_xact_lock(2428);\n");
    await ready;
    const waiter = session();
    blocked = once(waiter, "exit");
    waiter.stdin.end("SELECT pg_advisory_xact_lock(2428);\n");
    const waits = async () => await sql(`SELECT count(*) FROM pg_stat_activity WHERE usename = 'storyos_runtime'
      AND state = 'active' AND wait_event_type = 'Lock' AND wait_event = 'advisory'`) === "1";
    await until(waits, "The other session did not wait.");
    await action();
    assert.ok(await waits());
  } finally {
    owner.stdin.end("ROLLBACK;\n");
    await Promise.all([blocker, blocked]);
  }
}

async function holdCommand(baseUrl, { projectId, fetchImpl }) {
  const request = { command_schema: "storyos.command.update-project.request.v1",
    update_project_input: { title: "After the wait", expected_project_revision: "1", ...BINDING, correlation_id: id("242808") } };
  const key = id("242809");
  const challenge = await issueChallenge(baseUrl, fetchImpl, projectId, "PATCH", "/api/v1/projects/{project_id}",
    request.command_schema, await digestUpdateProject(request), key);
  const lock = spawn("docker", ["exec", "-i", process.env.STORYOS_TEST_POSTGRES_CONTAINER,
    "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres"]);
  const exited = once(lock, "exit");
  const release = async () => {
    lock.stdin.end("ROLLBACK;\n");
    await exited;
  };
  try {
    const locked = once(lock.stdout, "data", { signal: AbortSignal.timeout(10000) });
    lock.stdin.write(`BEGIN; SELECT 1 FROM storyos.project_command_challenges
      WHERE project_id = '${projectId}' AND idempotency_key = '${key}' FOR UPDATE;\n`);
    assert.equal((await locked)[0].toString().trim(), "1");
    const rename = () => updateProject({ baseUrl, projectId, fetchImpl, idempotencyKey: key,
      antiForgery: challenge.nonce, request });
    const blocked = rename();
    void blocked.catch(() => {});
    await until(async () => await sql(`SELECT count(*) FROM pg_stat_activity WHERE usename = 'storyos_runtime'
      AND state = 'active' AND wait_event_type = 'Lock'`) === "1", "The Server did not wait.");
    return async () => {
      await release();
      // The long Serializable transaction can conflict with the work that ran during the wait.
      let retries = 0;
      const result = await blocked.catch((error) => {
        if (error.status !== 503 || JSON.parse(error.responseBody).code !== "project_store_unavailable") throw error;
        ++retries;
        return rename();
      });
      assert.equal(result.effect.kind, "authoritative_applied");
      assert.deepEqual((await rename()).effect, result.effect);
      assert.equal(await sql(`SELECT count(*) FROM storyos.domain_receipts
        WHERE project_id = '${projectId}' AND idempotency_key = '${key}'`), "1");
      return retries;
    };
  } catch (error) {
    await release();
    throw error;
  }
}

export async function setup(baseUrl, mode) {
  const project = await prepare(baseUrl, id("2428000"), "Work", "24281");
  const sources = [];
  const pass = () => runWorker(["--once"], { extraEnv: embedding });
  for (let i = 0; i < 3; ++i) {
    const turn = await admitRun(baseUrl, project, id(`24284${i}`), "Comment on the rain.");
    const result = await settleRun(baseUrl, project, turn.effect.run_id, undefined, pass);
    assert.equal(result.status, "completed");
    sources.push(turn.conversation_id);
  }
  const scope = `project_id = '${project.projectId}'`;
  const [claimed, first, second] = sources;
  const due = (id) => sql(`UPDATE storyos.memory_work_schedules SET due_at = clock_timestamp()
      WHERE ${scope} AND source_id = '${id}'`);
  assert.equal(await due(claimed), "UPDATE 1");
  await pass();
  await runWorker(["--claim-only"], { extraEnv: embedding });
  const held = `${scope} AND run_kind = 'memory_capture' AND status = 'claimed'`;
  assert.equal(await sql(`SELECT count(*) FROM storyos.agent_runs WHERE ${held}`), "1");
  assert.equal(await due(first), "UPDATE 1");
  await pass();
  assert.equal(await due(second), "UPDATE 1");
  const marker = () => sql(`SELECT due_at FROM storyos.memory_work_schedules
    WHERE ${scope} AND source_id = '${second}'`);
  const marked = await marker();
  await sql(`UPDATE storyos.passage_index_work SET not_before = clock_timestamp() WHERE ${scope}`);
  const state = async () => JSON.parse(await sql(`SELECT json_build_object(
    'queued', (SELECT count(*) FROM storyos.agent_runs WHERE ${scope} AND run_kind = 'memory_capture' AND status = 'queued'),
    'due', (SELECT count(*) FROM storyos.memory_work_schedules WHERE ${scope} AND due_at <= clock_timestamp()),
    'index', (SELECT json_build_object('mark', mark_generation, 'claim', claim_generation,
        'fence', fence_token, 'completed', completed_generation, 'leased', lease_expires_at IS NOT NULL)
      FROM storyos.passage_index_work WHERE ${scope}))`));
  const initial = await state();
  const mark = initial.index.mark;
  assert.ok(mark > 0);
  assert.deepEqual(initial, { queued: 1, due: 1, index: { mark, claim: 0, fence: 0, completed: 0, leased: false } });

  const recovery = await admitRun(baseUrl, project, id("242862"), "Comment on the rain.");
  const run = `${scope} AND run_id = '${recovery.effect.run_id}'`;
  const lease = () => sql(`SELECT status || ' ' || claim_generation FROM storyos.agent_runs WHERE ${run}`);
  const started = performance.now();
  const release = await holdCommand(baseUrl, project);
  let released;
  const unlock = () => released ??= release();
  try {
    await runWorker(["--claim-only"], { extraEnv: { ...embedding, STORYOS_EXPORT_LEASE_TTL_SECS: "0" } });
    assert.equal(await lease(), "claimed 1");
    assert.equal(await sql(`UPDATE storyos.agent_runs SET lease_expires_at = clock_timestamp()
      WHERE ${held}`), "UPDATE 1");
  } catch (error) {
    await unlock();
    throw error;
  }
  const events = { deferred: 0, resumed: 0 };
  const dispatched = new Set();
  let unexpected = 0;
  const watch = (worker) => {
    createInterface({ input: worker.stderr }).on("line", (line) => {
      const { fields, span } = JSON.parse(line);
      if (fields.message === "Worker background work deferred for a command lock wait") ++events.deferred;
      if (fields.message === "Worker background work can continue after a command lock wait") ++events.resumed;
      if (fields.message === "close" && span?.name === "dispatch" && span.project_id === project.projectId) {
        if (span.request_kind !== "create" || span.observation !== "terminal" || dispatched.has(span.run_id)) {
          ++unexpected;
        }
        dispatched.add(span.run_id);
      }
    });
  };
  const captures = async () => JSON.parse(await sql(`SELECT json_build_object(
    'settled', count(*) FILTER (WHERE state = 'settled' AND outcome <> 'failed'
      AND EXISTS (SELECT 1 FROM storyos.model_attempts AS a WHERE a.run_id = c.run_id AND a.project_id = c.project_id
        AND a.dispatch_state = 'settled')),
    'conversations', count(DISTINCT conversation_id),
    'attempts', (SELECT count(*) FROM storyos.model_attempts WHERE ${scope}
      AND run_id IN (SELECT run_id FROM storyos.memory_captures WHERE ${scope})))
    FROM storyos.memory_captures AS c WHERE ${scope}`));
  const checkClaims = async (expectedCapture) => {
    await until(async () => await lease() === "completed 2"
      && await sql(`SELECT status || ' ' || claim_generation FROM storyos.agent_runs
        WHERE ${scope} AND run_kind = 'memory_capture' AND claim_generation >= 2
        AND lease_expires_at IS NULL`) === expectedCapture, `Expected author Run completed 2 and capture ${expectedCapture}.`);
    assert.equal(await sql(`SELECT count(*) FROM storyos.model_attempts WHERE ${run}`), "1");
  };
  async function finish(worker, restart) {
    // The expired capture has no Attempt. In control mode it completes on its second claim.
    // In background mode it releases that claim and stays queued until the wait ends.
    await checkClaims(mode === "control" ? "completed 2" : "queued 2");
    const during = await state();
    const current = await captures();
    const empty = { queued: 0, due: 0, index: { mark, claim: 1, fence: 1, completed: mark, leased: false } };
    const full = { settled: 3, conversations: 3, attempts: 3 };
    if (mode === "control") {
      assert.deepEqual(during, empty);
      assert.deepEqual(current, full);
      const retries = await unlock();
      assert.deepEqual([dispatched.size, unexpected], [4, 0]);
      return { initial, during, current, retries, requests: dispatched.size };
    }
    assert.deepEqual(during, { ...initial, queued: 2 });
    assert.ok(await marker() === marked);
    assert.deepEqual(current, { settled: 0, conversations: 2, attempts: 0 });
    assert.equal(dispatched.size, 1);
    assert.equal(events.deferred, 1);
    const oneShot = await pass();
    assert.ok(oneShot.includes("Worker background work deferred for a command lock wait"));
    const exit = once(worker, "exit");
    worker.kill();
    await exit;
    await sql("SELECT pg_notify('storyos_work', '')");
    restart();
    await until(() => events.deferred === 2, "The next Worker did not defer.");
    const restarted = await state();
    assert.deepEqual(restarted, during);
    assert.ok(await marker() === marked);
    let delay, catchUp, retries;
    await withOtherWait(async () => {
      const end = performance.now();
      delay = Math.round(end - started);
      retries = await unlock();
      await until(() => events.resumed === 1, "The Worker did not report the end of the command lock wait.");
      await until(async () => (await captures()).settled === 3 && (await state()).index.completed === mark,
        "The Worker did not catch up.");
      catchUp = Math.round(performance.now() - end);
    });
    const after = await state();
    assert.deepEqual(after, empty);
    const completed = await captures();
    assert.deepEqual(completed, full);
    assert.deepEqual(events, { deferred: 2, resumed: 1 });
    await checkClaims("completed 3");
    assert.deepEqual([dispatched.size, unexpected], [4, 0]);
    return { initial, during, restarted, current, delay, catchUp, after, completed, events, retries, requests: dispatched.size };
  }
  return { watch, unlock, finish };
}

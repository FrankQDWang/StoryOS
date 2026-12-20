// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

import { getSubrun } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { PROJECT_A, TestServer, USER_A, createStory, drainLeftoverWork, inspectRun, postRun, runRequest, settleOnce, settleRun,
  startServer } from "../support/http-harness.ts";
import { fakeExaMcp } from "../support/research-journey-fakes.ts";
import { queryStoryOSPostgres, stopStoryOSServer } from "../support/node-integration.ts";

const command = fileURLToPath(new URL("../../../../scripts/agent-trace.py", import.meta.url));

/** A capture in progress, two past passes, and a capture with no record. */
async function backgroundExamples(parent: string) {
  const capture = randomUUID(), consolidation = randomUUID(), intent = randomUUID(), missing = randomUUID();
  const entry = randomUUID();
  await queryStoryOSPostgres(`
    BEGIN;
    INSERT INTO storyos.agent_runs (owner_user_id, project_id, run_id, project_agent_id, grant_id,
      project_model_use_binding_revision, model_registration_revision, run_kind, status, wakeup_pending, settlement)
    SELECT owner_user_id, project_id, example.id::uuid, project_agent_id, grant_id,
      project_model_use_binding_revision, model_registration_revision, example.kind, example.state, false,
      '{"reason":"private provider error","request":"private model input","key":"private credential"}'::jsonb
    FROM storyos.agent_runs CROSS JOIN (VALUES
      ('${capture}', 'memory_capture', 'claimed'), ('${consolidation}', 'memory_consolidation', 'completed'),
      ('${intent}', 'intent_pass', 'completed'), ('${missing}', 'memory_capture', 'claimed')
    ) AS example(id, kind, state) WHERE run_id = '${parent}';
    INSERT INTO storyos.memory_captures (owner_user_id, project_id, capture_id, run_id, source_kind,
      conversation_id, first_run_id, last_run_id, memory_settings_revision)
    SELECT owner_user_id, project_id, gen_random_uuid(), '${capture}', 'conversation', conversation_id, run_id,
      run_id, memory_settings_revision FROM storyos.agent_runs WHERE run_id = '${parent}';
    INSERT INTO storyos.memory_consolidation_passes (owner_user_id, project_id, pass_id, run_id, memory_revision,
      observations, outcome, operations)
    SELECT owner_user_id, project_id, gen_random_uuid(), '${consolidation}', 0, '[]', 'no_operation', '[]'
    FROM storyos.agent_runs WHERE run_id = '${parent}';
    INSERT INTO storyos.memory_entry_versions (owner_user_id, project_id, memory_entry_id, entry_number, version,
      memory_revision, state, entry_type, origin, title, description, text, cause, source_references)
    SELECT owner_user_id, project_id, '${entry}', 1, 1, 1, 'current', 'character', 'chapter', 'Private name',
      'Private description', 'Private note', '{}', '[]' FROM storyos.agent_runs WHERE run_id = '${parent}';
    INSERT INTO storyos.intent_passes (owner_user_id, project_id, pass_id, run_id, memory_entry_id, entry_version,
      outcome, failure_reason)
    SELECT owner_user_id, project_id, gen_random_uuid(), '${intent}', '${entry}', 1, 'failed', 'private error'
    FROM storyos.agent_runs WHERE run_id = '${parent}';
    COMMIT;`);
  return { capture, consolidation, intent, missing };
}

test("the local Agent Trace gives the Run state and the available task outcome in both forms", async () => {
  await drainLeftoverWork();
  const root = mkdtempSync("/tmp/storyos-trace-");
  const directory = join(root, "reader");
  const started = await startServer({ extraEnv: { STORYOS_AGENT_TRACE_DIR: directory,
    STORYOS_DATABASE_MAX_CONNECTIONS: "1" } });
  try {
    const story = await createStory(TestServer.at(started.baseUrl), { title: "Private Title", assistance: true });
    const { projectId, baseUrl, fetchImpl } = story;
    const created = await postRun(baseUrl, fetchImpl, projectId, story.key(),
      runRequest(story.chapterIds[0] ?? "", story.key(), "SCRIPT:start_subrun"));
    if (created.effect.kind !== "admitted") throw new Error("expected an admitted Run");
    const parent = created.effect.run_id;
    const trace = (run: string, options: { session?: string; origin?: string; project?: string; args?: string[] } = {}) =>
      spawnSync("python3", [command, directory, options.origin ?? baseUrl, "summary", options.project ?? projectId,
        run, ...options.args ?? []], { encoding: "utf8", input: options.session ?? story.session, timeout: 20_000 });
    function check(run: string, kind: string, state: string, task: string, evidence: string,
      parentId: string | null = null, results: string[] = []) {
      const json = trace(run);
      const text = trace(run, { args: ["--text"] });
      assert.deepEqual([json.status, json.stderr, text.status, text.stderr], [0, "", 0, ""]);
      assert.deepEqual(JSON.parse(json.stdout), {
        kind: "run", project_id: projectId, run_id: run, run_kind: kind, state,
        task_outcome: task, evidence, parent_run_id: parentId, ...(results.length ? { result_kinds: results } : {}),
      });
      assert.equal(text.stdout,
        `run ${projectId}/${run} ${kind} ${state} task=${task} evidence=${evidence} parent=${parentId ?? "-"}`
        + (results.length ? ` results=${results.join(",")}` : "") + "\n");
    }
    check(parent, "author", "queued", "pending", "pending");
    const settled = await settleRun(baseUrl, story, parent);
    const child = settled.subruns?.[0];
    assert.ok(child);
    assert.equal(child.state, "completed");
    check(parent, "author", "completed", "answer_recorded", "available");
    check(child.subrun_id, "subrun", "completed", "answer_recorded", "available", parent);

    const { capture, consolidation, intent, missing } = await backgroundExamples(parent);
    try {
      check(capture, "memory_capture", "claimed", "pending", "pending");
      check(missing, "memory_capture", "claimed", "unknown", "missing");
    } finally {
      await queryStoryOSPostgres(`BEGIN;
        UPDATE storyos.memory_captures SET state = 'settled', outcome = 'step_limit' WHERE run_id = '${capture}';
        UPDATE storyos.agent_runs SET status = 'completed' WHERE run_id IN ('${capture}', '${missing}'); COMMIT;`);
    }
    check(capture, "memory_capture", "completed", "step_limit", "available");
    check(consolidation, "memory_consolidation", "completed", "no_operation", "available");
    check(intent, "intent_pass", "completed", "failed", "available");
    check(missing, "memory_capture", "completed", "unknown", "missing");

    for (const run of [capture, consolidation, intent, child.subrun_id]) {
      await assert.rejects(inspectRun(baseUrl, story, run), { status: 404 });
    }
    const subrun = await getSubrun({ baseUrl, projectId, fetchImpl, subrunId: child.subrun_id });
    assert.equal(subrun.state, child.state);
    assert.ok(subrun.answer);
    assert.equal("evidence" in subrun, false);
    assert.equal("evidence" in settled, false);

    const start = async (message: string) => {
      const { response } = await story.send("createAgentRun", { request:
        runRequest(story.chapterIds[0] ?? "", story.key(), message) });
      if (response.effect.kind !== "admitted") throw new Error("expected an admitted Run");
      return response.effect.run_id;
    };
    const empty = await start("SCRIPT:empty_final_answer");
    await settleRun(baseUrl, story, empty);
    check(empty, "author", "completed", "empty_answer", "available");
    const noResult = await start('SCRIPT:refuse start_subrun {"title":"Read","brief":"SCRIPT:empty_final_answer"}');
    const noAnswer = (await settleRun(baseUrl, story, noResult)).subruns?.[0];
    assert.ok(noAnswer);
    check(noAnswer.subrun_id, "subrun", "completed", "no_result", "available", noResult);

    const mcp = await fakeExaMcp(fileURLToPath(new URL("../../../..", import.meta.url)));
    try {
      const quiet = await start("SCRIPT:submit_research quiet web_search "
        + '{"summary":"Private synthesis","claims":[{"text":"The tide rose.","citations":["$SOURCE"]}]}');
      await queryStoryOSPostgres(`UPDATE storyos.processing_destination_identity_evidence_revisions
        SET endpoint = '${mcp.base}' WHERE project_id = '${projectId}' AND evidence_kind = 'mcp_remote_boundary'`);
      await settleOnce({ STORYOS_EXA_API_KEY: "test-only-exa-key" });
      check(quiet, "author", "completed", "empty_answer", "available", null, ["research_artifact"]);
    } finally {
      await mcp.close();
    }
    const proposed = await start("Revise this passage: keep the voice.");
    await settleRun(baseUrl, story, proposed);
    // A past Proposal remains available when the final answer evidence is missing.
    await queryStoryOSPostgres(`UPDATE storyos.tool_calls SET arguments = arguments - 'answer'
      WHERE run_id IN ('${empty}', '${proposed}') AND function_name = 'finish'`);
    check(proposed, "author", "completed", "result_recorded", "available", null, ["proposal"]);
    check(empty, "author", "completed", "unknown", "missing");

    const paused = await postRun(baseUrl, fetchImpl, projectId, story.key(),
      runRequest(story.chapterIds[0] ?? "", story.key(), "Private request"));
    if (paused.effect.kind !== "admitted") throw new Error("expected an admitted Run");
    await story.send("pauseAgentRun", { path: { runId: paused.effect.run_id }, request: {
      command_schema: "storyos.command.pause-agent-run.request.v1", pause_agent_run_input: story.binding(),
    } });
    check(paused.effect.run_id, "author", "paused", "pending", "pending");

    const other = await createStory(TestServer.at(baseUrl), { title: "Other Project", assistance: true });
    const otherRun = await postRun(baseUrl, other.fetchImpl, other.projectId, other.key(),
      runRequest(other.chapterIds[0] ?? "", other.key(), "Private request"));
    if (otherRun.effect.kind !== "admitted") throw new Error("expected an admitted Run");
    for (const result of [
      trace(otherRun.effect.run_id),
      trace(parent, { session: "session-a;extra" }), trace(parent, { session: "" }), trace(parent, { session: USER_A }), trace(parent, { session: "session-b" }),
      trace(parent, { session: "private credential", args: ["--text"] }), trace(parent, { project: PROJECT_A }),
      trace(parent, { origin: "https://invalid.example" }), trace(randomUUID()), trace("private provider error"),
    ]) {
      assert.deepEqual([result.status, result.stdout, result.stderr], [1, "", "Agent Trace unavailable.\n"]);
    }
    const forged = trace(parent, { args: ["--owner", USER_A] });
    assert.equal(forged.status, 1);
    assert.equal(forged.stdout, "");
    assert.doesNotMatch(forged.stderr, /private|session-a|SCRIPT:start_subrun/i);
  } finally {
    await stopStoryOSServer(started.server);
    if (started.server.stderr?.closed === false) await once(started.server.stderr, "close");
    rmSync(root, { recursive: true });
    await drainLeftoverWork();
  }
  assert.doesNotMatch(started.stderr(), /private|session-a|SCRIPT:start_subrun/i);
});

test("a previous Agent Trace directory does not stop writing after a Server restart", async () => {
  const root = mkdtempSync("/tmp/storyos-trace-");
  const directory = join(root, "reader");
  const options = { extraEnv: { STORYOS_AGENT_TRACE_DIR: directory } };
  try {
    const first = await startServer(options);
    await stopStoryOSServer(first.server);
    const socket = join(directory, "reader");
    const previous = statSync(socket).ino;
    const restarted = await startServer(options);
    try {
      await createStory(TestServer.at(restarted.baseUrl), { title: "After restart" });
      assert.equal(statSync(socket).ino, previous);
    } finally {
      await stopStoryOSServer(restarted.server);
      if (restarted.server.stderr?.closed === false) await once(restarted.server.stderr, "close");
    }
    assert.match(restarted.stderr(), /Agent Trace listener is unavailable/);
    assert.equal(restarted.stderr().includes(root), false);
  } finally {
    rmSync(root, { recursive: true });
  }
});

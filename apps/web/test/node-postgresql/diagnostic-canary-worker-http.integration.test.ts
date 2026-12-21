// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/diagnostic-canary-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "vitest";

import {
  createChapter,
  createVolume,
  digestCreateChapter,
  digestCreateVolume,
  digestExportHumanReadableManuscript,
  digestUpdateProjectAssistance,
  exportHumanReadableManuscript,
  getAgentRun,
  getHumanReadableManuscriptExport,
  pauseAgentRun,
  updateProjectAssistance,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  assertNoCanary,
  canary,
  canaryDatabaseUrl,
  closedSpans,
  diagnosticLines,
} from "../support/diagnostic-canary.ts";
import {
  createEmptyProject,
  queryStoryOSPostgres,
  requireStoryOSProtocolError,
  sessionFetch as browserFetch,
  stopStoryOSServer as stopRealServer,
} from "../support/node-integration.ts";
import { BINDING, USER_A, TestServer, attempt, challenged, createStory, drainLeftoverWork, postRun,
  runRequest, runWorker, startServer, timelineSubruns } from "../support/http-harness.ts";

function id(suffix: string): string {
  return `018f0000-0000-7001-8000-0000000a48${suffix}`;
}

test("the Diagnostic Projection of Worker claims and dispatches holds no author text", async () => {
  await drainLeftoverWork();
  const title = canary("title");
  const message = canary("author-message");
  const applicationName = canary("database").replaceAll("-", "_");
  const databaseUrl = canaryDatabaseUrl(applicationName);
  const { baseUrl, server, stderr: serverStderr } = await startServer({
    sessions: { "session-a": USER_A },
    databaseUrl,
    extraEnv: { STORYOS_LOG: "debug" },
  });
  const closed = once(server, "close");
  let workerStderr = "";
  let recovery: Awaited<ReturnType<typeof recover>>;
  let readInterval = 0;
  let runId = "";
  let projectId = "";
  let attemptId = "";
  let readId = "";
  try {
    const fetchImpl = browserFetch(baseUrl, "session-a");
    projectId = await createEmptyProject({
      baseUrl, fetchImpl, createKey: id("01"), correlationId: id("11"), title,
    });
    const command = { baseUrl, fetchImpl, projectId };
    const assistance = {
      command_schema: "storyos.command.update-project-assistance.request.v1" as const,
      update_project_assistance_input: {
        availability: "available" as const,
        expected_assistance_revision: "0",
        ...BINDING,
        correlation_id: id("12"),
      },
    };
    await challenged(
      baseUrl, fetchImpl, projectId, "PUT", "/api/v1/projects/{project_id}/assistance", assistance.command_schema,
      await digestUpdateProjectAssistance(assistance), id("02"),
      (antiForgery) => updateProjectAssistance({
        ...command, idempotencyKey: id("02"), antiForgery, request: assistance,
      }),
    );
    const volumeRequest = {
      command_schema: "storyos.command.create-volume.request.v1" as const,
      create_volume_input: { title, expected_tree_revision: "1", ...BINDING, correlation_id: id("13") },
    };
    const volume = await challenged(
      baseUrl, fetchImpl, projectId, "POST", "/api/v1/projects/{project_id}/volumes", volumeRequest.command_schema,
      await digestCreateVolume(volumeRequest), id("03"),
      (antiForgery) => createVolume({
        ...command, idempotencyKey: id("03"), antiForgery, request: volumeRequest,
      }),
    );
    if (volume.effect.kind !== "authoritative_applied") throw new Error("the volume must apply");
    const volumeId = volume.effect.volume_id;
    const chapterRequest = {
      command_schema: "storyos.command.create-chapter.request.v1" as const,
      create_chapter_input: { title, expected_tree_revision: "2", ...BINDING, correlation_id: id("14") },
    };
    const chapter = await challenged(
      baseUrl, fetchImpl, projectId, "POST", "/api/v1/projects/{project_id}/volumes/{volume_id}/chapters",
      chapterRequest.command_schema, await digestCreateChapter(chapterRequest), id("04"),
      (antiForgery) => createChapter({
        ...command, volumeId, idempotencyKey: id("04"), antiForgery, request: chapterRequest,
      }),
    );
    if (chapter.effect.kind !== "authoritative_applied") throw new Error("the chapter must apply");

    const request = runRequest(chapter.effect.chapter_id, id("15"), message);
    const run = await postRun(baseUrl, fetchImpl, projectId, id("05"), request);
    if (run.effect.kind !== "admitted") throw new Error("the AgentRun must admit");
    runId = run.effect.run_id;
    await assert.rejects(getAgentRun({ ...command, runId: id("19") }),
      (error) => requireStoryOSProtocolError(error).status === 404);
    const exportRequest = {
      command_schema: "storyos.command.export-human-readable-manuscript.request.v1" as const,
      export_human_readable_manuscript_input: { ...BINDING, correlation_id: id("16") },
    };
    const exported = await challenged(
      baseUrl, fetchImpl, projectId, "POST", "/api/v1/projects/{project_id}/manuscript/exports",
      exportRequest.command_schema, await digestExportHumanReadableManuscript(exportRequest), id("06"),
      (antiForgery) => exportHumanReadableManuscript({
        ...command, idempotencyKey: id("06"), antiForgery, request: exportRequest,
      }),
    );
    if (exported.effect.kind !== "admitted") throw new Error("the export must admit");
    const exportId = exported.effect.export_id;

    for (let pass = 0; pass < 16; pass += 1) {
      const settledRun = (await getAgentRun({ ...command, runId })).status === "completed";
      const settledExport = (await getHumanReadableManuscriptExport({ ...command, exportId })).status !== "in_progress";
      if (settledRun && settledExport) break;
      workerStderr += await runWorker(["--once"], { databaseUrl, extraEnv: { STORYOS_LOG: "debug" } });
    }
    const started = performance.now();
    const completed = await getAgentRun({ ...command, runId });
    readInterval = (performance.now() - started) * 1000;
    assert.equal(completed.status, "completed");
    attemptId = attempt(completed).model_attempt_id;
    readId = completed.correlation_id;
    recovery = await recover(baseUrl, fetchImpl, projectId, chapter.effect.chapter_id, databaseUrl);
  } finally {
    await stopRealServer(server);
    await closed;
  }
  assertNoCanary(workerStderr + recovery.output + serverStderr(), [
    title, message, applicationName, databaseUrl, USER_A, id("05"), id("07"), id("19"),
    "Host-fake advice", "fc_finish", "used_memory", ...recovery.canaries,
  ]);
  const requests = closedSpans(diagnosticLines(serverStderr()), "request_span");
  const created = requests.find((line) => line.span?.correlation_id === id("15"))?.span;
  assert.deepEqual([created?.status, created?.project_id, created?.run_id, created?.model_attempt_id],
    [202, projectId, runId, undefined]);
  const reads = requests.filter((line) => line.span?.route === "/api/v1/projects/{project_id}/agent-runs/{run_id}");
  const missing = reads.find((line) => line.span?.status === 404)?.span;
  assert.deepEqual([missing?.lookup, missing?.run_id, missing?.model_attempt_id], ["not_found", undefined, undefined]);
  assert.ok(reads.some((line) => line.span?.run_id === runId && line.span.model_attempt_id === undefined));
  const read = reads.find((line) => line.span?.correlation_id === readId)?.span;
  assert.deepEqual([read?.status, read?.project_id, read?.run_id, read?.model_attempt_id], [200, projectId, runId, attemptId]);
  assert.ok(typeof read?.elapsed_us === "number" && read.elapsed_us > 0 && read.elapsed_us <= readInterval);
  const lines = diagnosticLines(workerStderr);
  assert.deepEqual(lines.filter((line) => !line.target.startsWith("storyos")), []);
  for (const name of ["agent_run_claim", "readable_export_claim", "dispatch"]) {
    const closed = closedSpans(lines, name);
    assert.ok(closed.length > 0, `no ${name} span in ${workerStderr}`);
  }
  for (const claim of [...closedSpans(lines, "agent_run_claim"), ...closedSpans(lines, "readable_export_claim")]) {
    assert.equal(claim.span?.attempt, 1);
    assert.equal(typeof claim.span?.outcome, "string");
  }
  const dispatches = closedSpans(lines, "dispatch");
  assert.ok(dispatches.some((line) => line.span?.run_id === runId && line.span.model_attempt_id === attemptId));
  assert.ok(dispatches.some((line) => line.span?.request_kind === "create"
    && line.span.observation === "terminal"
    && line.span.adapter === "host_fake"), workerStderr);
  for (const name of ["prepare", "exchange", "commit_dispatch_claim", "record"]) {
    assert.ok(closedSpans(lines, name).length > 0, `no ${name} span in ${workerStderr}`);
  }
});

/** A sequence keeps its next value after rollback. Each fault occurs once in this Run only. */
async function recover(baseUrl: string, fetchImpl: typeof fetch, projectId: string, chapterId: string, databaseUrl: string,
  level = "debug") {
  const script = "SCRIPT:retrieve-complete";
  const error = canary("store-error");
  const credential = canary("credential");
  const run = await postRun(baseUrl, fetchImpl, projectId, id("07"), runRequest(chapterId, id("17"), script));
  if (run.effect.kind !== "admitted") throw new Error("the recovery Run must admit");
  const runId = run.effect.run_id;
  await queryStoryOSPostgres(`
    CREATE SEQUENCE storyos.test_canary_claim;
    CREATE SEQUENCE storyos.test_canary_record;
    GRANT USAGE ON SEQUENCE storyos.test_canary_claim, storyos.test_canary_record TO storyos_runtime;
    CREATE FUNCTION storyos.test_canary_fault() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval(TG_ARGV[0]::regclass) = 1 THEN
        RAISE EXCEPTION '${error}' USING ERRCODE = '40001';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER test_canary_claim BEFORE UPDATE OF status ON storyos.agent_runs
      FOR EACH ROW WHEN (NEW.run_id = '${runId}'::uuid AND NEW.status = 'claimed')
      EXECUTE FUNCTION storyos.test_canary_fault('storyos.test_canary_claim');
    CREATE TRIGGER test_canary_record BEFORE UPDATE OF dispatch_state ON storyos.model_attempts
      FOR EACH ROW WHEN (NEW.run_id = '${runId}'::uuid AND NEW.attempt_role = 'retrieval')
      EXECUTE FUNCTION storyos.test_canary_fault('storyos.test_canary_record');`);
  let output: string;
  let interval: number;
  const started = performance.now();
  try {
    output = await runWorker(["--once"], { databaseUrl, extraEnv: {
      STORYOS_LOG: level, STORYOS_AGENT_PLAN_API_KEY: credential,
    } });
    interval = (performance.now() - started) * 1000;
  } finally {
    await queryStoryOSPostgres(`
      DROP TRIGGER test_canary_record ON storyos.model_attempts;
      DROP TRIGGER test_canary_claim ON storyos.agent_runs;
      DROP FUNCTION storyos.test_canary_fault();
      DROP SEQUENCE storyos.test_canary_claim, storyos.test_canary_record;`);
  }
  const result = await getAgentRun({ baseUrl, projectId, fetchImpl, runId });
  const retrieval = result.original_result_retrieval;
  if (retrieval.kind !== "present" || result.decision.kind !== "advisory") throw new Error("no recovered advice");
  assert.equal(result.status, "completed");
  const lines = diagnosticLines(output);
  const failures = lines.filter((line) => line.level === "WARN" && line.fields.sql_state === "40001");
  assert.deepEqual(failures.map(({ fields }) => [fields.message, fields.run_id, fields.model_attempt_id, fields.attempt]),
    [["Worker claim failed", undefined, undefined, 1], ["Worker attempt failed", runId, retrieval.retrieval_attempt_id, 1]]);
  assert.equal(failures[0]?.fields.operation, "claim_next_agent_run");
  assert.equal(failures[0]?.span, undefined);
  const canaries = [script, error, credential, result.decision.text];
  if (level === "warn") {
    assert.ok(lines.every((line) => line.level === "WARN" && line.span === undefined));
    return { output, canaries };
  }
  assert.equal(failures[1]?.span?.run_id, runId);
  assert.ok(failures.every((line) => !("model_attempt_id" in (line.span ?? {}))));
  const dispatches = closedSpans(lines, "dispatch").filter((line) => line.span?.run_id === runId);
  assert.deepEqual(dispatches.map((line) => [line.span?.request_kind, line.span?.model_attempt_id,
    line.span?.observation, line.span?.outcome]), [
    ["create", retrieval.original_model_attempt_id, "outcome_unknown", "recorded"],
    ["retrieve", retrieval.retrieval_attempt_id, "terminal", "unavailable"],
    ["retrieve", retrieval.retrieval_attempt_id, "terminal", "recorded"],
  ]);
  assert.equal(dispatches[1]?.span?.sql_state, "40001");
  const claims = closedSpans(lines, "agent_run_claim").filter((line) => line.span?.run_id === runId);
  assert.deepEqual(claims.map((line) => [line.span?.attempt, line.span?.outcome]), [[2, "settled"]]);
  for (const duration of [...failures.map((line) => line.fields.elapsed_us),
    ...dispatches.map((line) => line.span?.elapsed_us), claims[0]?.span?.elapsed_us]) {
    assert.ok(typeof duration === "number" && duration > 0 && duration <= interval);
  }
  return { output, canaries };
}

test.each(["info", "warn"])("the retry of a failed claim and a failed Retrieve keeps safe IDs at %s", async (level) => {
  await drainLeftoverWork();
  const applicationName = canary("database").replaceAll("-", "_");
  const databaseUrl = canaryDatabaseUrl(applicationName);
  const title = canary("title");
  const { baseUrl, server, stderr } = await startServer({ databaseUrl, extraEnv: { STORYOS_LOG: level } });
  const closed = once(server, "close");
  let recovery: Awaited<ReturnType<typeof recover>>;
  try {
    const story = await createStory(TestServer.at(baseUrl), { title, assistance: true });
    recovery = await recover(baseUrl, story.fetchImpl, story.projectId, story.chapterIds[0]!, databaseUrl, level);
  } finally {
    await stopRealServer(server);
    await closed;
  }
  diagnosticLines(stderr());
  assertNoCanary(stderr() + recovery.output, [title, applicationName, databaseUrl, USER_A, id("07"),
    "Host-fake advice", "fc_finish", "used_memory", ...recovery.canaries]);
});

const holdMs = { renewal: 20, deferred: 50, final: 250 };

test.each(["info", "warn"])("control conflicts and Subrun failures keep verified IDs and durations at %s", async (level) => {
  await drainLeftoverWork();
  const applicationName = canary("database").replaceAll("-", "_");
  const databaseUrl = canaryDatabaseUrl(applicationName);
  const started = await startServer({ databaseUrl, extraEnv: { STORYOS_LOG: level } });
  const closed = once(started.server, "close");
  const { baseUrl } = started;
  const script = "SCRIPT:start_subrun";
  const title = canary("private-title");
  const message = canary("steering");
  const storeError = canary("store-error");
  const credential = canary("credential");
  const secrets = [script, title, message, storeError, USER_A, applicationName, databaseUrl, credential,
    "Host-fake advice", "fc_finish", "used_memory"];
  let worker = "";
  let runId = "";
  let childId = "";
  let attemptId = "";
  const expected = new Map<string, (string | undefined)[]>();
  try {
    const story = await createStory(TestServer.at(baseUrl), { title, assistance: true });
    const { projectId, fetchImpl } = story;
    const request = runRequest(story.chapterIds[0]!, story.key(), script);
    const createKey = story.key();
    secrets.push(createKey);
    const run = await postRun(baseUrl, fetchImpl, projectId, createKey, request);
    if (run.effect.kind !== "admitted") throw new Error("the parent must admit");
    runId = run.effect.run_id;
    worker = await failSubrun(projectId, storeError, level, databaseUrl, credential);
    const parent = await getAgentRun({ baseUrl, projectId, fetchImpl, runId });
    const child = timelineSubruns(parent)[0];
    assert.equal(parent.status, "completed");
    assert.ok(child && child.state === "completed");
    childId = child.subrun_id;
    attemptId = await queryStoryOSPostgres(`SELECT model_attempt_id::text FROM storyos.model_attempts
      WHERE run_id = '${childId}' ORDER BY decision_position LIMIT 1`);
    assert.ok(attemptId);
    const path = { runId };
    const steering = await story.send("steerAgentRun", { path, request: {
      command_schema: "storyos.command.steer-agent-run.request.v1",
      steer_agent_run_input: { ...story.binding(), conversation_id: parent.conversation_id,
        author_message: { text: message } },
    } });
    const pause = { command_schema: "storyos.command.pause-agent-run.request.v1" as const,
      pause_agent_run_input: story.binding() };
    const paused = await story.send("pauseAgentRun", { path, request: pause });
    const cancelled = await story.send("cancelAgentRun", { path, request: {
      command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding(),
    } });
    for (const { response, command } of [steering, paused, cancelled]) {
      assert.deepEqual(response.effect, { kind: "conflicted", reason: "terminal_run" });
      secrets.push(command.key, command.nonce);
      expected.set(response.correlation_id, [runId]);
    }
    // A replay reads a receipt. It does not lock the Run of the path.
    const missing = story.key();
    secrets.push(missing);
    const replay = await pauseAgentRun({ baseUrl, projectId, fetchImpl, runId: missing, request: pause,
      idempotencyKey: paused.command.key, antiForgery: paused.command.nonce });
    assert.deepEqual(replay, paused.response);
    expected.set(paused.response.correlation_id, [runId, undefined]);
    for (const target of [missing, childId]) {
      const binding = story.binding();
      const refusal = await story.challenge("pauseAgentRun", { path: { runId: target }, request: {
        ...pause, pause_agent_run_input: binding,
      } });
      secrets.push(refusal.key, refusal.nonce);
      await assert.rejects(refusal.send(), (e) => requireStoryOSProtocolError(e).status === 404);
      expected.set(binding.correlation_id, [undefined]);
    }
    const alias = await story.send("pauseAgentRun", { path, key: runId, request: {
      ...pause, pause_agent_run_input: story.binding(),
    } });
    assert.equal(alias.response.effect.kind, "conflicted");
    expected.set(alias.response.correlation_id, [undefined]);
    secrets.push(alias.command.nonce);
  } finally {
    await stopRealServer(started.server);
    await closed;
  }
  assertNoCanary(worker + started.stderr(), secrets);
  const serverLines = diagnosticLines(started.stderr());
  assert.deepEqual(serverLines.filter((line) => line.level === "WARN" || line.level === "ERROR"), []);
  const requests = closedSpans(serverLines, "request_span");
  for (const [correlation, ids] of expected) {
    assert.deepEqual(requests.filter((line) => line.span?.correlation_id === correlation)
      .map((line) => line.span?.run_id), level === "warn" ? [] : ids);
  }
  const lines = diagnosticLines(worker);
  const warnings = lines.filter((line) => line.level === "WARN");
  assert.deepEqual(warnings.map(({ fields }) => [fields.message, fields.run_id, fields.model_attempt_id]), [
    ["Worker attempt failed", childId, undefined],
    ["Run Lease renewal failed", childId, attemptId],
    ["Model Stream Event append deferred", childId, attemptId],
    ["Model Stream Event append failed", childId, attemptId],
  ]);
  // Each operation starts after the previous warning. Date.parse discards fractions of a millisecond.
  const times = warnings.map((line) => {
    assert.ok("timestamp" in line && typeof line.timestamp === "string");
    return Date.parse(line.timestamp);
  });
  for (const [index, minimum] of [holdMs.renewal, holdMs.deferred, holdMs.final].entries()) {
    const elapsed = warnings[index + 1]!.fields.elapsed_us;
    const windowMs = times[index + 1]! - times[index]! + 1;
    assert.ok(typeof elapsed === "number" && elapsed >= minimum * 1000 && elapsed <= windowMs * 1000);
  }
  if (level === "warn") assert.ok(lines.every((line) => line.span === undefined && line.level === "WARN"));
});

// Fail all three attempts of the deferred commit and all three of the final commit.
async function failSubrun(projectId: string, storeError: string, level: string, databaseUrl: string, credential: string) {
  await queryStoryOSPostgres(`
    CREATE SEQUENCE storyos.child_dispatch;
    CREATE SEQUENCE storyos.child_renewal;
    CREATE SEQUENCE storyos.child_stream;
    GRANT USAGE ON SEQUENCE storyos.child_dispatch, storyos.child_renewal, storyos.child_stream TO storyos_runtime;
    CREATE FUNCTION storyos.fail_child_step() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM storyos.subrun_requests WHERE subrun_run_id = NEW.run_id)
         AND nextval(TG_ARGV[0]::regclass) <= TG_ARGV[1]::int THEN
        IF TG_NAME = 'child_renewal' THEN
          PERFORM pg_sleep(${holdMs.renewal} / 1000.0);
        ELSIF TG_NAME = 'child_stream' THEN
          CASE currval('storyos.child_stream')
            WHEN 1 THEN PERFORM pg_sleep(${holdMs.deferred} / 1000.0);
            WHEN 4 THEN PERFORM pg_sleep(${holdMs.final} / 1000.0);
            ELSE NULL;
          END CASE;
        END IF;
        RAISE EXCEPTION '${storeError}' USING ERRCODE = '40001';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER child_dispatch BEFORE INSERT ON storyos.model_attempts
      FOR EACH ROW WHEN (NEW.project_id = '${projectId}'::uuid)
      EXECUTE FUNCTION storyos.fail_child_step('storyos.child_dispatch', '1');
    CREATE TRIGGER child_renewal BEFORE UPDATE OF lease_expires_at ON storyos.agent_runs
      FOR EACH ROW WHEN (NEW.project_id = '${projectId}'::uuid AND OLD.fence_token = NEW.fence_token)
      EXECUTE FUNCTION storyos.fail_child_step('storyos.child_renewal', '1');
    CREATE TRIGGER child_stream BEFORE UPDATE OF payload ON storyos.model_attempts
      FOR EACH ROW WHEN (NEW.project_id = '${projectId}'::uuid AND NEW.decision_id IS NULL)
      EXECUTE FUNCTION storyos.fail_child_step('storyos.child_stream', '6');`);
  try {
    return await runWorker(["--once"], { databaseUrl, extraEnv: {
      STORYOS_LOG: level, STORYOS_AGENT_PLAN_API_KEY: credential,
    } });
  } finally {
    await queryStoryOSPostgres(`
      DROP TRIGGER child_dispatch ON storyos.model_attempts;
      DROP TRIGGER child_renewal ON storyos.agent_runs;
      DROP TRIGGER child_stream ON storyos.model_attempts;
      DROP FUNCTION storyos.fail_child_step();
      DROP SEQUENCE storyos.child_dispatch, storyos.child_renewal, storyos.child_stream;`);
  }
}

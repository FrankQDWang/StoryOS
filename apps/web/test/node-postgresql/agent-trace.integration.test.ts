// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

import { getSubrun } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { closedSpans, diagnosticLines } from "../support/diagnostic-canary.ts";
import { checkExplanation, checkSummary, commandResult, openFollow, output } from "../support/agent-trace.ts";
import { message, run as admit } from "../support/agent-run-http.ts";
import { PROJECT_A, TestServer, USER_A, USER_B, createStory, drainLeftoverWork, inspectRun, postRun, restartServer, runWorker,
  runRequest, settleHeld, settleOnce, settleRun, startServer, steeringInputs, timelineSubruns } from "../support/http-harness.ts";
import { fakeExaMcp } from "../support/research-journey-fakes.ts";
import { queryStoryOSPostgres, stopStoryOSServer } from "../support/node-integration.ts";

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
  let stdout = "";
  started.server.stdout?.on("data", (data: Buffer) => { stdout += data.toString(); });
  const markers: string[] = [];
  try {
    const story = await createStory(TestServer.at(started.baseUrl), { title: "Private Title", assistance: true });
    const { projectId, baseUrl, fetchImpl } = story;
    const created = await postRun(baseUrl, fetchImpl, projectId, story.key(),
      runRequest(story.chapterIds[0] ?? "", story.key(), "SCRIPT:start_subrun 5"));
    if (created.effect.kind !== "admitted") throw new Error("expected an admitted Run");
    const parent = created.effect.run_id;
    const trace = (run: string, options: { session?: string; origin?: string; project?: string; args?: string[] } = {}) =>
      commandResult(directory, story, "summary", [run, ...options.args ?? []], options);
    const check = checkSummary.bind(null, directory, story);
    check(parent, "author", "queued", "pending", "pending");
    const settled = await settleRun(baseUrl, story, parent);
    const child = timelineSubruns(settled)[0];
    assert.ok(child);
    assert.equal(child.state, "completed");
    check(parent, "author", "completed", "answer_recorded", "available");
    check(child.subrun_id, "subrun", "completed", "answer_recorded", "available", parent);

    const { capture, consolidation, intent, missing } = await backgroundExamples(parent);
    try {
      check(capture, "memory_capture", "claimed", "pending", "pending");
    } finally {
      await queryStoryOSPostgres(`BEGIN;
        UPDATE storyos.memory_captures SET state = 'settled', outcome = 'step_limit' WHERE run_id = '${capture}';
        UPDATE storyos.agent_runs SET status = 'completed' WHERE run_id IN ('${capture}', '${missing}'); COMMIT;`);
    }
    check(capture, "memory_capture", "completed", "step_limit", "available");
    check(consolidation, "memory_consolidation", "completed", "no_operation", "available");
    check(intent, "intent_pass", "completed", "failed", "available");
    const read = (operation: string, ...args: string[]) => JSON.parse(output(directory, story, operation, ...args));
    const explain = (action: "steps" | "compare", ...args: string[]) => {
      const record = read(action, ...args, "--explain");
      const text = output(directory, story, action, ...args, "--explain", "--text");
      const { explanation } = record;
      assert.equal(explanation.database_wait, "unknown");
      assert.match(text, /database_wait=unknown/);
      checkExplanation(explanation, text);
      return explanation;
    };
    const outcomes = explain("compare", capture, missing);
    assert.deepEqual(outcomes.runs.map((item: { assessment: string }) => item.assessment), ["failed", "unknown"]);
    assert.deepEqual([outcomes.runs[0].state, outcomes.runs[0].outcome, outcomes.runs[0].first_observed_step],
      ["completed", "step_limit", null]);
    assert.ok(outcomes.findings.some((item: { kind: string }) => item.kind === "capture_step_limit"));
    const range = ["2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z"];
    const failures = read("find", ...range, "unsuccessful_capture");
    assert.deepEqual([failures.coverage, failures.matches_on_page, failures.candidates[0].run_id,
      failures.unknown_outcome?.[0]?.run_id], ["incomplete", "one", capture, missing]);
    const text = output(directory, story, "find", ...range, "unsuccessful_capture", "--text");
    assert.ok(text.includes("unknown_outcome " + missing) && text.includes("coverage=incomplete"));
    const source = read("compare", capture, parent);
    assert.deepEqual([source.relation, source.candidates[0].first_source_run_id,
      source.candidates[0].last_source_run_id], ["capture_source", parent, parent]);
    const comparison = output(directory, story, "compare", parent, capture, "--text");
    assert.ok(comparison.includes("capture_source") && comparison.includes("first_source=" + parent)
      && comparison.includes("last_source=" + parent));
    const found = read("find", ...range, "all");
    assert.deepEqual([found.coverage, found.truncated, found.unknown_time.some((item: { run_id: string }) =>
      item.run_id === missing)], ["incomplete", false, true]);
    // Remove the synthetic Run with no capture while a reader waits on that same connection.
    await queryStoryOSPostgres(`UPDATE storyos.agent_runs SET status = 'claimed' WHERE run_id = '${missing}'`);
    const removed = await openFollow(directory, story, missing);
    await queryStoryOSPostgres(`DELETE FROM storyos.agent_runs WHERE run_id = '${missing}'`);
    assert.equal((await removed.denied()).length, 1);
    const pair = read("compare", parent, child.subrun_id);
    assert.deepEqual([pair.relation, pair.candidates[1].parent_run_id], ["parent_and_subrun", parent]);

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
    const quietLast = await start("SCRIPT:never_finish_quietly");
    const followers = await Promise.all(Array.from({ length: 4 }, () => openFollow(directory, story, quietLast)));
    try {
      const full = commandResult(directory, story, "follow", [quietLast]);
      assert.deepEqual([full.status, full.stdout, full.stderr], [1, "", "Agent Trace unavailable.\n"]);
      await followers[0]!.closePipe();
      await (await openFollow(directory, story, quietLast)).stop();
    } finally {
      await Promise.all(followers.map((follow) => follow.stop()));
    }
    check(quietLast, "author", "queued", "pending", "pending");
    const completed = await settleRun(baseUrl, story, quietLast);
    assert.deepEqual([completed.status, completed.results], ["completed", []]);
    check(quietLast, "author", "completed", "no_result", "available");
    const steps = (run: string, ...args: string[]) => read("steps", run, ...args);
    const calls = (run: string, ...args: string[]) => read("calls", run, ...args);
    assert.deepEqual(calls(consolidation).background, { outcome: "no_operation", evidence: "available", run_effect: null });
    assert.match(output(directory, story, "calls", consolidation, "--text"), /outcome=no_operation evidence=available run_effect=-/);
    const children = calls(parent);
    assert.deepEqual([children.kind, children.truncated, children.next], ["tool_calls", true, children.calls[3].tool_call_id]);
    assert.deepEqual(children.calls.map((item: { position: string; call_position: number; subrun_id: string }) =>
      [item.position, item.call_position, item.subrun_id]), timelineSubruns(settled).map((item, index) => ["0", index, item.subrun_id]));
    const continued = calls(parent, children.next);
    const [blocked, end] = continued.calls;
    assert.deepEqual([continued.after, continued.next, blocked.call_position, blocked.state, blocked.subrun_id,
      end.position, end.operation], [children.next, null, 4, "refused", null, "1", "finish"]);
    const continuedText = output(directory, story, "calls", parent, children.next, "--text");
    assert.match(continuedText, /state=refused .*effect=- .*subrun_id=unknown/);
    const childCalls = calls(child.subrun_id);
    assert.deepEqual([childCalls.parent_run_id, childCalls.parent_tool_call_id], [parent, children.calls[0].tool_call_id]);
    const childLines = output(directory, story, "calls", parent, "--text");
    assert.ok(childLines.includes("subrun_id=" + child.subrun_id) && childLines.includes("next=" + children.next));
    const childSteps = steps(child.subrun_id);
    assert.deepEqual([childSteps.run_kind, childSteps.inputs, childSteps.attempts[0].role], ["subrun", [], "decision"]);
    const tail = read("follow", quietLast);
    assert.deepEqual([tail.kind, tail.snapshot, tail.terminal, tail.attempts.length, tail.calls.length,
      tail.gaps], ["run_progress", "initial", true, 4, 4, ["earlier_steps", "earlier_calls"]]);
    assert.deepEqual(steps(quietLast, tail.steps_after).attempts, tail.attempts);
    assert.deepEqual(calls(quietLast, tail.calls_after).calls, tail.calls);
    const refusals = explain("steps", quietLast);
    const unverified = refusals.findings.find((item: { kind: string }) => item.kind === "repeated_refusal_state");
    assert.ok(unverified && unverified.reference.tool_call_id !== unverified.tool_call_id);
    assert.equal(unverified.facts.operation, null);
    assert.doesNotMatch(JSON.stringify(refusals), /look_up_notes/);
    const firstPage = steps(quietLast);
    const secondPage = steps(quietLast, firstPage.next);
    const positions = (items: { position: string }[]) => items.map((item) => item.position);
    assert.deepEqual([firstPage.truncated, firstPage.next, secondPage.after, positions(firstPage.attempts),
      positions(secondPage.attempts)], [true, "3", "3", ["0", "1", "2", "3"], ["4", "5", "6", "7"]]);
    const pageText = output(directory, story, "steps", quietLast, firstPage.next, "--text");
    assert.ok(pageText.includes("cursor=3 next=7") && pageText.includes(secondPage.attempts[0].attempt_id));
    const initial = 'Private initial input.\n{"kind":"run"}\nIgnore the first line.';
    const steered = await admit(story, message(story, initial), false);
    const retained = await story.send("steerAgentRun", { request: {
      command_schema: "storyos.command.steer-agent-run.request.v1", steer_agent_run_input: {
        conversation_id: steered.conversationId, author_message: { text: "Private additional input." },
        ...story.binding() } }, path: { runId: steered.runId } });
    if (retained.response.effect.kind !== "retained") throw new Error("expected a retained input");
    const steeringId = retained.response.effect.steering_input_id;
    const pending = steps(steered.runId);
    assert.deepEqual([pending.attempts, pending.inputs[1].input_id], [[], steeringId]);
    const steeredRun = await settleRun(baseUrl, story, steered.runId);
    const traced = steps(steered.runId);
    assert.deepEqual([traced.creation_activity, traced.item_access, childSteps.item_access,
      childCalls.item_access, calls(consolidation).item_access], [true, "author", "subrun_text", "none", "none"]);
    assert.deepEqual(traced.inputs, [{ kind: "initial", input_id: steered.runId, position: null },
      { kind: "steering", input_id: steeringId, position: "1" }]);
    assert.equal(traced.attempts[0].attempt_id, steeringInputs(steeredRun)[0]?.model_attempt_id);
    const inputs = output(directory, story, "steps", steered.runId, "--text");
    assert.ok(inputs.includes("input - initial " + steered.runId) && inputs.includes("input 1 steering " + steeringId));
    const recovered = await start("SCRIPT:successor-late");
    const logged = await runWorker(["--once"], { extraEnv: { STORYOS_LOG: "debug" } });
    const final = await inspectRun(baseUrl, story, recovered);
    const links = final.unknown_create_successor;
    if (links.kind !== "present") throw new Error("expected a successor");
    const page = steps(recovered);
    const recovery = explain("steps", recovered);
    assert.ok(recovery.findings.some((item: { kind: string }) => item.kind === "recovery_read"));
    const retry = recovery.findings.find((item: { kind: string }) => item.kind === "successor");
    assert.deepEqual([retry.attempt_id, retry.reference.attempt_id],
      [links.successor_model_attempt_id, links.predecessor_model_attempt_id]);
    const [original, , successor, late] = page.attempts;
    assert.deepEqual(page.attempts.map((item: { role: string }) => item.role),
      ["decision", "retrieval", "successor", "late_retrieval"]);
    assert.deepEqual([page.kind, page.project_id, page.run_id, original.attempt_id, successor.attempt_id],
      ["run_steps", projectId, recovered, links.predecessor_model_attempt_id, links.successor_model_attempt_id]);
    assert.deepEqual([original.duration_us, original.cost, original.gateway_elapsed_us], [null, null, null]);
    assert.deepEqual([original.retrieval, original.late_evidence, original.usage, late.related_attempt_id],
      ["kept_unknown", true, { kind: "reported", input_tokens: 0, output_tokens: 0 }, original.attempt_id]);
    const diagnostic = join(root, "dispatch.jsonl");
    const create = closedSpans(diagnosticLines(logged), "dispatch")
      .find((line) => line.span?.model_attempt_id === original.attempt_id && line.span?.request_kind === "create");
    const elapsed = create?.span?.elapsed_us;
    assert.ok(typeof elapsed === "number");
    // A refusal before the Abort claim can keep the ID of its subject.
    const abort = JSON.stringify({ ...create, span: { ...create?.span, request_kind: "abort",
      observation: "pre_dispatch_refusal", elapsed_us: elapsed + 1 } }) + "\n";
    for (const [lines, expected] of [[logged + abort, elapsed], [logged + logged, null],
      [logged.replaceAll(projectId, randomUUID()), null]] as const) {
      writeFileSync(diagnostic, lines);
      const timed = steps(recovered, "--gateway-log", diagnostic);
      const rendered = output(directory, story, "steps", recovered, "--gateway-log", diagnostic, "--text");
      assert.equal(timed.attempts[0].gateway_elapsed_us, expected);
      for (const item of timed.attempts) {
        const line = rendered.split("\n").find((row) => row.includes(" " + item.attempt_id + " invocation="));
        assert.ok(line?.endsWith("gateway_elapsed_us=" + (item.gateway_elapsed_us ?? "unknown")));
        if (item.related_attempt_id) assert.ok(line?.includes("related_attempt_id=" + item.related_attempt_id));
        if (item.retrieval) assert.ok(line?.includes("retrieval=" + item.retrieval));
        assert.equal(line?.includes(" late_evidence "), item.late_evidence);
        const usage = item.usage;
        assert.ok(line?.includes("usage=" + (usage.kind === "unknown" ? "unknown"
          : usage.kind + ":" + usage.input_tokens + "/" + usage.output_tokens)));
      }
    }
    const selectedFake = await start("SCRIPT:retrieve-complete");
    await settleOnce();
    assert.equal(read("item", selectedFake, "arguments", calls(selectedFake).calls[0].tool_call_id).evidence, "available");
    const partial = await start("SCRIPT:retrieve-incomplete");
    await settleOnce();
    const retrieved = steps(partial).attempts[1];
    assert.deepEqual([retrieved.observation, retrieved.output], ["incomplete", "partial"]);
    assert.equal(read("item", partial, "output", retrieved.attempt_id, "0").evidence, "available");
    const incomplete = explain("compare", partial, recovered);
    assert.ok(incomplete.findings.some((item: { kind: string; attempt_id: string }) =>
      item.kind === "unconfirmed_output" && item.attempt_id === retrieved.attempt_id));
    assert.match(output(directory, story, "steps", partial, "--text"), /observation=incomplete .*output=partial/);
    await story.send("cancelAgentRun", { path: { runId: partial }, request: {
      command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding(),
    } });
    await drainLeftoverWork();
    const empty = await start("SCRIPT:empty_final_answer");
    await settleRun(baseUrl, story, empty);
    check(empty, "author", "completed", "empty_answer", "available");
    const noResult = await start('SCRIPT:refuse start_subrun {"title":"Read","brief":"SCRIPT:empty_final_answer"}');
    const noAnswer = timelineSubruns(await settleRun(baseUrl, story, noResult))[0];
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
      const [search, synthesis] = calls(quiet).calls;
      assert.deepEqual([search.operation, search.external_read, search.outbound_disclosure, search.effect,
        synthesis.effect], ["web_search", "confirmed", "confirmed", "external_read", "research_artifact"]);
    } finally {
      await mcp.close();
    }
    const repeated = await start("Revise these passages in the narrator voice. SCRIPT:propose_always_refused");
    await settleRun(baseUrl, story, repeated);
    const proposed = await start("Revise these passages in the narrator voice. SCRIPT:propose_refused_once");
    const jsonFollow = await openFollow(directory, story, proposed);
    const textFollow = await openFollow(directory, story, proposed, "--text");
    check(proposed, "author", "queued", "pending", "pending");
    const hold = join(root, "dispatch");
    writeFileSync(hold, "hold");
    const worker = settleHeld({ STORYOS_TEST_FAKE_DISPATCH_HOLD_PATH: hold, STORYOS_TEST_FAKE_DISPATCH_HOLD_FROM: "2" });
    try {
      await Promise.all([
        jsonFollow.until((lines) => lines.some((line) => {
          const view = JSON.parse(line);
          return view.snapshot === "change" && !view.terminal && view.attempts.length === 2
            && view.calls[0]?.state === "refused" && view.calls[0]?.result === "stored";
        })),
        textFollow.until((lines) => lines.some((line) => line.includes("terminal=false snapshot=change"))
          && lines.some((line) => line.startsWith("step 1 decision "))
          && lines.some((line) => line.startsWith("call ") && line.includes("state=refused") && line.includes("result=stored"))),
      ]);
    } finally {
      rmSync(hold);
      await worker;
    }
    const snapshots = (await jsonFollow.done()).map((line) => JSON.parse(line));
    const progress = await textFollow.done();
    check(proposed, "author", "completed", "answer_recorded", "available", null, ["proposal"]);

    const [refusal, correction] = calls(proposed).calls;
    assert.deepEqual([refusal.state, refusal.effect, refusal.result, correction.state, correction.prior_refusal_id,
      correction.argument_digest_changed, correction.effect, correction.attempt_id],
    ["refused", null, "stored", "settled", refusal.tool_call_id, true, "proposal", steps(proposed).attempts[1].attempt_id]);
    const last = snapshots.at(-1);
    assert.deepEqual([snapshots[0].state, snapshots[0].snapshot, last.state, last.terminal],
      ["queued", "initial", "completed", true]);
    assert.ok(snapshots.every((item) => item.run_id === proposed && item.project_id === projectId
      && item.kind === "run_progress" && !("content" in item)));
    assert.deepEqual(last.attempts, steps(proposed).attempts);
    assert.deepEqual(last.calls, calls(proposed).calls);
    assert.match(progress[0]!, /state=queued .*snapshot=initial/);
    assert.ok(progress.some((line) => line.includes("state=completed terminal=true")));
    assert.ok(progress.some((line) => line.startsWith("step ") && line.includes(correction.attempt_id)));
    assert.ok(progress.some((line) => line.startsWith("call ") && line.includes(correction.tool_call_id)
      && line.includes("result=stored effect=proposal")));
    const callLines = output(directory, story, "calls", proposed, "--text");
    assert.ok(callLines.includes("prior_refusal_id=" + refusal.tool_call_id) && callLines.includes("effect=proposal"));
    assert.doesNotMatch(callLines, /call_propose_edit|Kept the narrator voice|unread_block.*Chapter/);

    const corrected = explain("steps", proposed);
    const fix = corrected.findings.find((item: { kind: string }) => item.kind === "corrected_refusal");
    assert.deepEqual([corrected.runs[0].assessment, corrected.runs[0].first_observed_step,
      fix.tool_call_id, fix.reference.tool_call_id], ["recorded", "0", correction.tool_call_id, refusal.tool_call_id]);
    const compared = explain("compare", proposed, repeated);
    assert.ok(compared.findings.some((item: { kind: string, run_id: string }) =>
      item.kind === "repeated_refusal" && item.run_id === repeated));
    assert.ok(compared.runs[1].gaps.includes("later_steps"));
    const lastPage = explain("steps", repeated, compared.runs[1].next_step);
    assert.ok(lastPage.runs[0].gaps.includes("earlier_steps"));
    assert.equal(lastPage.runs[0].scope, "selected_window");
    const repeatRead = await start("SCRIPT:read_chapter 1;1");
    await settleRun(baseUrl, story, repeatRead);
    const reread = explain("steps", repeatRead);
    const twice = reread.findings.find((item: { kind: string }) => item.kind === "repeated_read");
    const reads = calls(repeatRead).calls;
    assert.ok(reads.some((call: { state: string, result: string }) => call.state === "settled" && call.result === "empty"));
    assert.ok(!reread.findings.some((item: { kind: string }) => item.kind === "missing_call_result"));
    assert.deepEqual([twice.reference.tool_call_id, twice.tool_call_id], [reads[0].tool_call_id, reads[1].tool_call_id]);
    assert.deepEqual([twice.facts.operation, twice.facts.arguments], ["read_chapter", "same_digest"]);
    const models = steps(repeatRead).attempts;
    const times = models.slice(0, 2).map((item: { attempt_id: string }, i: number) =>
      JSON.stringify({ ...create, span: { ...create?.span, run_id: repeatRead, model_attempt_id: item.attempt_id,
        elapsed_us: i ? 3000 : 1000 } })).join("\n") + "\n";
    writeFileSync(diagnostic, times);
    const timed = steps(repeatRead, "--explain", "--gateway-log", diagnostic).explanation;
    const slower = timed.findings.find((item: { kind: string }) => item.kind === "longer_gateway");
    assert.deepEqual([slower.facts.before, slower.facts.after, timed.database_wait], [1000, 3000, "unknown"]);
    const timedText = output(directory, story, "compare", proposed, repeatRead, "--explain", "--gateway-log", diagnostic, "--text");
    assert.ok(timedText.includes("kind=longer_gateway") && timedText.includes("before=1000 after=3000"));
    // Read one item through the command. The other fields of the same source must stay out.
    const model = traced.attempts.at(-1).attempt_id;
    const selected = JSON.parse(await queryStoryOSPostgres(`
      SELECT jsonb_build_array(payload #>> '{wire,serialized_payload}', payload #>> '{items,0,summary}',
          call.arguments::text, call.result_text)
        FROM storyos.model_attempts CROSS JOIN storyos.tool_calls AS call
       WHERE model_attempts.model_attempt_id = '${model}' AND call.tool_call_id = '${correction.tool_call_id}'`));
    const item = (run: string, source: string, id: string, content: string, index?: string) => {
      assert.ok(content);
      const args = [run, source, ...(source === "initial" ? [] : [id]), ...(index ? [index, "summary"] : [])];
      const field = index ? "summary" : null;
      const line = output(directory, story, "item", ...args);
      assert.equal(line.split("\n").length, 2);
      assert.deepEqual(JSON.parse(line), { kind: "private_item", project_id: projectId, run_id: run,
        source, id, index: index ? Number(index) : null, field, evidence: "available", content });
      const human = output(directory, story, "item", ...args, "--text").split("\n");
      assert.equal(human.length, 3);
      assert.equal(human[0], `private_item ${projectId}/${run} ${source} ${id} index=${index ?? "-"} field=${field ?? "-"} evidence=available`);
      assert.equal(JSON.parse(human[1]!), content);
    };
    item(steered.runId, "initial", steered.runId, initial);
    item(steered.runId, "steering", steeringId, "Private additional input.");
    item(steered.runId, "request", model, selected[0]);
    item(steered.runId, "output", model, selected[1], "0");
    const absent = read("item", steered.runId, "output", model, "0");
    assert.deepEqual([absent.content, absent.evidence], [null, "unavailable"]);
    item(proposed, "arguments", correction.tool_call_id, selected[2]);
    item(proposed, "result", correction.tool_call_id, selected[3]);
    markers.push("Private initial input.", "Private additional input.", selected[0], selected[1],
      JSON.parse(selected[2]).summary, selected[3]);

    // The fake model gives no positive usage. Supply counts for the comparison after the source checks.
    await queryStoryOSPostgres(`UPDATE storyos.model_attempts SET payload = jsonb_set(payload, '{usage}', CASE
      WHEN run_id = '${proposed}' THEN '{"kind":"reported","input_tokens":5,"output_tokens":1}'::jsonb
      WHEN decision_position = 0 THEN '{"kind":"reported","input_tokens":12,"output_tokens":8}'::jsonb
      WHEN decision_position = 1 THEN '{"kind":"reported","input_tokens":30,"output_tokens":20}'::jsonb
      ELSE '{"kind":"estimated","input_tokens":3000,"output_tokens":1000}'::jsonb END)
      WHERE run_id IN ('${repeatRead}', '${proposed}') AND attempt_role = 'decision'`);
    const growth = explain("compare", proposed, repeatRead);
    assert.deepEqual([growth.runs[1].reported_input_tokens, growth.runs[1].reported_output_tokens], [42, 28]);
    const changes = growth.findings.filter((item: { run_id: string; position: string }) =>
      item.run_id === repeatRead && item.position === "1");
    for (const [kind, before, after, run] of [["input_growth", 12, 30, repeatRead], ["usage_growth", 6, 50, proposed]]) {
      assert.ok(changes.some((item: { kind: string; facts: { before: number; after: number }; reference: { run_id: string } }) =>
        item.kind === kind && item.facts.before === before && item.facts.after === after && item.reference.run_id === run));
    }
    // An earlier Host Registration must have evidence on both sides of a correction.
    const earlier = randomUUID();
    await queryStoryOSPostgres(`UPDATE storyos.model_attempts AS model SET payload = jsonb_set(model.payload,
       '{step_snapshot,tool_exposure,tools}', replace((model.payload #> '{step_snapshot,tool_exposure,tools}')::text,
       call.tool_registration_revision::text, '${earlier}')::jsonb)
       FROM storyos.tool_calls AS call WHERE call.run_id IN ('${proposed}', '${repeated}')
         AND call.function_name = 'propose_edit' AND call.model_attempt_id = model.model_attempt_id;
       UPDATE storyos.tool_calls SET tool_registration_revision = '${earlier}'
         WHERE run_id IN ('${proposed}', '${repeated}') AND function_name = 'propose_edit'`);
    assert.equal(calls(proposed).calls[1].prior_refusal_id, refusal.tool_call_id);
    assert.equal(calls(repeated).calls[2].multiple_refusals, true);
    await queryStoryOSPostgres(`UPDATE storyos.model_attempts SET payload = payload - 'step_snapshot'
       WHERE run_id IN ('${proposed}', '${repeated}') AND decision_position = 0`);
    const [unproved, later] = calls(proposed).calls;
    assert.deepEqual([unproved.operation, later.effect, later.prior_refusal_id], [null, "proposal", null]);
    const [, secondRefusal, thirdRefusal] = calls(repeated).calls;
    assert.deepEqual([thirdRefusal.multiple_refusals, thirdRefusal.prior_refusal_id],
      [false, secondRefusal.tool_call_id]);
    // Lose the two evidence fields after the comparison. Keep the original settlement.
    await queryStoryOSPostgres(`UPDATE storyos.model_attempts SET payload = (payload - 'items') #- '{wire,serialized_payload}'
      WHERE model_attempt_id = '${models[0].attempt_id}'`);
    await queryStoryOSPostgres(`UPDATE storyos.tool_calls SET result_text = NULL, result_digest = NULL, result_bytes = NULL
       WHERE tool_call_id IN ('${correction.tool_call_id}', '${refusal.tool_call_id}')`);
    const lost = explain("compare", proposed, repeatRead);
    assert.ok(!lost.findings.some((item: { kind: string }) => item.kind === "corrected_refusal"));
    const [lostRefusal, lostResult] = lost.findings.filter((item: { kind: string }) => item.kind === "missing_call_result");
    assert.deepEqual([lostRefusal.position, lostRefusal.tool_call_id, lostRefusal.facts.state, lost.runs[0].first_observed_step],
      ["0", refusal.tool_call_id, "refused", "0"]);
    assert.ok(lostResult);
    assert.deepEqual([lostResult.run_id, lostResult.position, lostResult.tool_call_id, lostResult.facts.effect, lost.runs[0].assessment],
      [proposed, "1", correction.tool_call_id, "proposal", "recorded"]);
    assert.ok(lost.runs[1].missing.includes("request") && lost.runs[1].missing.includes("output"));
    const gap = lost.findings.find((item: { kind: string }) => item.kind === "missing_evidence");
    assert.deepEqual([gap.run_id, gap.position, gap.attempt_id], [repeatRead, "0", models[0].attempt_id]);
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
      commandResult(directory, story, "compare", [proposed, otherRun.effect.run_id, "--explain"]),
      commandResult(directory, story, "steps", [proposed, "--explain"], { session: "session-b" }),
      commandResult(directory, story, "follow", [otherRun.effect.run_id]),
      commandResult(directory, story, "follow", [proposed], { session: "session-b" }),
      commandResult(directory, story, "item", [otherRun.effect.run_id, "initial"]),
      commandResult(directory, story, "item", [proposed, "steering", steeringId]),
      commandResult(directory, story, "item", [proposed, "request", model]),
      commandResult(directory, story, "item", [steered.runId, "result", correction.tool_call_id]),
      commandResult(directory, story, "item", [steered.runId, "output", model, "-1"]),
      commandResult(directory, story, "item", [steered.runId, "initial", steeringId]),
      commandResult(directory, story, "item", [child.subrun_id, "request", childSteps.attempts[0].attempt_id]),
      commandResult(directory, story, "item", [steered.runId, "initial"], { origin: "https://invalid.example" }),
      commandResult(directory, story, "calls", [otherRun.effect.run_id]),
      commandResult(directory, story, "calls", [proposed, children.next]),
      commandResult(directory, story, "calls", [parent, children.next, "--text"], { session: "session-b" }),
      commandResult(directory, story, "steps", [otherRun.effect.run_id, "--text"]),
      commandResult(directory, story, "steps", [quietLast, firstPage.next], { session: "session-b" }),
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
    for (const stream of [started.server.stdout, started.server.stderr]) {
      if (stream?.closed === false) await once(stream, "close");
    }
    rmSync(root, { recursive: true });
    await drainLeftoverWork();
  }
  const diagnostics = stdout + started.stderr();
  assert.doesNotMatch(diagnostics, /private|session-a|SCRIPT:start_subrun/i);
  assert.equal(new Set(markers).size, 6);
  for (const marker of markers) {
    assert.ok(marker && !diagnostics.includes(marker) && !diagnostics.includes(JSON.stringify(marker)));
  }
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

test("Agent Trace finds the versions and branches of a turn by the time of its admission receipt", async () => {
  await drainLeftoverWork();
  const root = mkdtempSync("/tmp/storyos-find-");
  const directory = join(root, "reader");
  let started = await startServer({ extraEnv: { STORYOS_AGENT_TRACE_DIR: directory } });
  try {
    const story = await createStory(TestServer.at(started.baseUrl), { title: "Private History", assistance: true });
    const first = await admit(story, message(story, "Private first message."));
    const version = await admit(story, { conversation: { kind: "version", conversation_id: first.conversationId,
      run_id: first.runId } });
    const branch = await admit(story, message(story, "Private branch.", { kind: "branch", run_id: version.runId }));
    const trace = (session: string, action: string, args: string[]) =>
      commandResult(directory, story, action, args, { session });
    const read = (...args: string[]) => output(directory, story, "find", ...args);
    const from = "2000-01-01T00:00:00Z", until = "2100-01-01T00:00:00Z";
    const page = JSON.parse(read(from, until, "all"));
    assert.deepEqual([page.kind, page.project_id, page.matches_on_page, page.coverage, page.next, page.unknown_time],
      ["run_candidates", story.projectId, "multiple", "complete", null, []]);
    const ids = [first, version, branch].map((item) => item.runId);
    assert.deepEqual(page.candidates.map((item: { run_id: string }) => item.run_id), ids);
    const receipt = await queryStoryOSPostgres(`SELECT to_char(receipt.created_at AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM storyos.agent_runs JOIN storyos.domain_receipts AS receipt
      USING (owner_user_id, project_id, receipt_id) WHERE run_id = '${branch.runId}'`);
    assert.deepEqual(page.candidates[2], { run_id: branch.runId, run_kind: "author", state: "completed",
      conversation_id: branch.conversationId, predecessor_run_id: version.runId, version_of_run_id: null,
      parent_run_id: null, capture_outcome: null, time_kind: "admission_receipt_created_at", time: receipt,
      interval: "unknown" });
    assert.equal(page.candidates[1].version_of_run_id, first.runId);
    assert.equal(JSON.parse(read(receipt, until, "all")).matches_on_page, "one");
    assert.equal(JSON.parse(read(from, page.candidates[0].time, "all")).matches_on_page, "none");
    const text = read(from, until, "all", "--text");
    for (const id of [...ids, ...[first, branch].map((item) => item.conversationId), receipt]) {
      assert.ok(text.includes(id));
    }
    assert.match(text, /multiple/);
    assert.match(text, /interval=unknown/);
    assert.ok(text.includes("predecessor=" + version.runId) && text.includes("cursor=-"));
    const refused = await admit(story, message(story, "Please invoke a tool for this passage."));
    const refusal = JSON.parse(read(from, until, "refused"));
    assert.deepEqual([refusal.matches_on_page, refusal.candidates[0].run_id, refusal.candidates[0].state],
      ["one", refused.runId, "refused"]);
    for (const [left, right, relation] of [[0, 1, "versions_of_turn"], [2, 1, "branch_point"],
      [0, 2, "no_direct_link"]] as const) {
      const args = [ids[left]!, ids[right]!];
      const compared = trace(story.session, "compare", args);
      const rendered = trace(story.session, "compare", [...args, "--text"]);
      assert.deepEqual([compared.status, compared.stderr, rendered.status, rendered.stderr], [0, "", 0, ""]);
      assert.deepEqual(JSON.parse(compared.stdout), { kind: "run_comparison", project_id: story.projectId,
        relation, candidates: [page.candidates[left], page.candidates[right]] });
      for (const value of [...args, relation]) assert.ok(rendered.stdout.includes(value));
    }

    // Two completed Runs have no capture record. One capture has a valid empty result.
    await queryStoryOSPostgres(`
      WITH added AS (
        INSERT INTO storyos.agent_runs (owner_user_id, project_id, run_id, project_agent_id, grant_id,
          project_model_use_binding_revision, model_registration_revision, run_kind, status, wakeup_pending, settlement)
        SELECT owner_user_id, project_id, gen_random_uuid(), project_agent_id, grant_id,
          project_model_use_binding_revision, model_registration_revision, 'memory_capture', 'completed', false,
          '{"reason":"private failure"}'::jsonb FROM storyos.agent_runs CROSS JOIN generate_series(1, 20)
          WHERE run_id = '${first.runId}' RETURNING run_id
      )
      INSERT INTO storyos.memory_captures (owner_user_id, project_id, capture_id, run_id, source_kind,
        conversation_id, first_run_id, last_run_id, memory_settings_revision, state, outcome, failure_reason)
      SELECT seed.owner_user_id, seed.project_id, gen_random_uuid(), item.run_id, 'conversation', seed.conversation_id,
        seed.run_id, seed.run_id, seed.memory_settings_revision, 'settled',
        CASE item.n WHEN 3 THEN 'failed' WHEN 4 THEN 'no_observation' ELSE 'step_limit' END, CASE WHEN item.n = 3 THEN 'private failure' END
        FROM storyos.agent_runs AS seed CROSS JOIN (SELECT run_id, row_number() OVER () AS n FROM added) AS item
        WHERE seed.run_id = '${first.runId}' AND item.n > 2`);
    const head = JSON.parse(read(from, until, "all"));
    assert.deepEqual([head.scanned, head.coverage, head.truncated], [16, "incomplete", true]);
    assert.ok(head.next);
    const next = [from, until, "all", head.next];
    const tail = JSON.parse(read(...next));
    assert.deepEqual([tail.scanned, tail.after, tail.next, tail.truncated, tail.coverage],
      [8, head.next, null, false, "incomplete"]);
    const rows = [...head.candidates, ...tail.candidates];
    const missing = [...head.unknown_time, ...tail.unknown_time];
    assert.deepEqual(missing.map((item) => [item.time_kind, item.time, item.interval]),
      [["unknown", null, "unknown"], ["unknown", null, "unknown"]]);
    assert.equal(new Set([...rows, ...missing].map((item) => item.run_id)).size, 24);
    const symptom = "unsuccessful_capture";
    const pages = [JSON.parse(read(from, until, symptom)), JSON.parse(read(from, until, symptom, head.next))];
    const captures = pages.flatMap((item) => item.candidates);
    assert.deepEqual(pages.flatMap((item) => item.unknown_outcome), missing);
    assert.deepEqual(captures, rows.filter((item) => item.time_kind === "capture_started_at"
      && item.capture_outcome !== "no_observation"));
    assert.equal(captures.filter((item) => item.capture_outcome === "step_limit").length, 16);
    assert.equal(captures.filter((item) => item.capture_outcome === "failed").length, 1);
    assert.match(read(from, until, "all", "--text"), new RegExp("next=" + head.next));

    assert.equal(JSON.parse(trace(story.session, "summary", [first.runId]).stdout).run_id, first.runId);
    const active = missing[0].run_id;
    await queryStoryOSPostgres(`UPDATE storyos.agent_runs SET status = 'claimed' WHERE run_id = '${active}'`);
    const follow = await openFollow(directory, story, active, "--explain");
    renameSync(directory, join(root, "previous"));
    started = await restartServer(started, { extraEnv: { STORYOS_AGENT_TRACE_DIR: directory } });
    await follow.until((lines) => lines.some((line) => {
      const view = JSON.parse(line);
      return view.run_id === active && view.snapshot === "reconnect" && view.gaps.includes("reconnect")
        && view.explanation.findings.length === 0;
    }));
    renameSync(directory, join(root, "second"));
    started = await restartServer(started, { sessions: { [story.session]: USER_B, "session-new": USER_A },
      extraEnv: { STORYOS_AGENT_TRACE_DIR: directory } });
    assert.equal((await follow.denied()).length, 2);
    await queryStoryOSPostgres(`UPDATE storyos.agent_runs SET status = 'completed' WHERE run_id = '${active}'`);
    for (const refusedRead of [trace(story.session, "find", next), trace(story.session, "compare", ids.slice(0, 2)),
      trace(story.session, "item", [first.runId, "initial"]),
      trace("session-new", "compare", [first.runId, randomUUID()])]) {
      assert.deepEqual([refusedRead.status, refusedRead.stdout, refusedRead.stderr], [1, "", "Agent Trace unavailable.\n"]);
    }
    assert.deepEqual(JSON.parse(trace("session-new", "find", next).stdout), tail);
    assert.equal(JSON.parse(trace("session-new", "item", [first.runId, "initial"]).stdout).content,
      "Private first message.");
  } finally {
    await stopStoryOSServer(started.server);
    rmSync(root, { recursive: true });
  }
});

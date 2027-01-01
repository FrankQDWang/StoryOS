// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/continue-conversation-input-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  getAgentRun,
  type GetAgentRunResponse,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  queryStoryOSPostgres as queryPostgres,
  requireStoryOSProtocolError,
  sessionFetch as browserFetch,
  stopStoryOSServer as stopRealServer,
} from "../support/node-integration.ts";
import { USER_A, admitRun, attempt, drainLeftoverWork, id, inspectFirstRunStep, inspectRun, prepare, rewriteChapter, selected, settleHeld,
  settleOnce, startServer, waitFor } from "../support/http-harness.ts";

const ORDINARY = "Help with this passage.";
const COMPACT = "Compact active context between calls.";
// The Host refuses the scripted call, so the `finish` call beside it does not count, and the Run has a second RunStep
// (ADR 0111).
const SECOND_RUN_STEP = "SCRIPT:refuse look_up_notes {}";
const ADVICE = "This passage is inspectable Host-fake advice. It is not Authoritative State.";
const OUTPUT = "Bounded later-request summary. Semantic preservation is unknown.";

function compaction(queried: GetAgentRunResponse) {
  if (queried.active_compaction.kind !== "present") throw new Error("expected compaction");
  return queried.active_compaction;
}

function decisionAttempt(queried: GetAgentRunResponse) {
  return attempt(queried).model_attempt_id;
}

async function attemptRoles(projectId: string, runId: string) {
  return queryPostgres(`
    SELECT string_agg(attempt_role, ',' ORDER BY attempt_role)
      FROM storyos.model_attempts
     WHERE project_id = '${projectId}'::uuid
       AND run_id = '${runId}'::uuid;
  `);
}

// The role and the first selected source class of the Context Assembly Manifest that the
// decision request of the first RunStep of one AgentRun disclosed.
async function sentAssembly(projectId: string, runId: string) {
  return queryPostgres(`
    SELECT assembly.manifest_role || ',' || (assembly.payload->'selected'->0->>'source_class')
      FROM storyos.model_attempts AS attempt
      JOIN storyos.context_assembly_manifests AS assembly
        ON assembly.destination_context_manifest_id = attempt.destination_context_manifest_id
     WHERE attempt.project_id = '${projectId}'::uuid
       AND attempt.run_id = '${runId}'::uuid
       AND attempt.attempt_role = 'decision'
     ORDER BY attempt.decision_position
     LIMIT 1;
  `);
}

test("active context compaction summarizes the prior response, then installs or refuses for the decision request", async () => {
  const started = await startServer();
  const hold = join(tmpdir(), `storyos-fake-compaction-${process.pid}`);
  try {
    await drainLeftoverWork();
    const prepared = await prepare(started.baseUrl, id("d210"), "Compact Novel", "d21");
    const first = await admitRun(started.baseUrl, prepared, id("d217"), `${COMPACT} ${SECOND_RUN_STEP}`);
    await settleOnce();
    const firstInspect = await inspectRun(started.baseUrl, prepared, first.effect.run_id);
    assert.equal(firstInspect.status, "completed");
    // The first RunStep has no prior response. The second RunStep has one, so it compacts (ADR 0055, ADR 0111).
    assert.equal(compaction(firstInspect).install_state, "installed");
    assert.equal(await attemptRoles(prepared.projectId, first.effect.run_id), "compaction,decision,decision");
    const conversation = { kind: "existing" as const, conversation_id: first.conversation_id };
    const ordinary = await admitRun(started.baseUrl, prepared, id("d211"), ORDINARY, conversation);
    await settleOnce();
    const ordinaryInspect = await inspectRun(started.baseUrl, prepared, ordinary.effect.run_id);
    assert.equal(ordinaryInspect.status, "completed");
    assert.equal(ordinaryInspect.active_compaction.kind, "absent");
    assert.equal(ordinaryInspect.compactions, undefined);
    assert.equal(attempt(ordinaryInspect).input_mapping, "incremental");

    // Compact, and hold after the summary stages. Each Run ends at its first RunStep (ADR 0111).
    async function heldCompaction(key: string) {
      writeFileSync(hold, "hold");
      const run = await admitRun(started.baseUrl, prepared, id(key), COMPACT, conversation);
      const worker = settleHeld({ STORYOS_TEST_FAKE_COMPACTION_STAGE_HOLD_PATH: hold });
      const staged = await waitFor(
        () => inspectRun(started.baseUrl, prepared, run.effect.run_id),
        (current) => current.status === "claimed" && current.active_compaction.kind === "present" && current.active_compaction.install_state === "staged",
      );
      return { run, worker, staged };
    }

    const happy = await heldCompaction("d212");
    const stagedCompaction = compaction(happy.staged);
    assert.equal(happy.staged.model_attempt.kind, "absent");
    assert.equal(stagedCompaction.installed.kind, "absent");
    assert.equal(stagedCompaction.prior_model_attempt_id, decisionAttempt(ordinaryInspect));
    assert.equal(await attemptRoles(prepared.projectId, happy.run.effect.run_id), "compaction");
    unlinkSync(hold);
    await happy.worker;
    const installed = await inspectRun(started.baseUrl, prepared, happy.run.effect.run_id);
    const installedCompaction = compaction(installed);
    assert.equal(installed.status, "completed");
    assert.equal(installedCompaction.install_state, "installed");
    assert.equal(installedCompaction.producer, "host_fake_summary");
    assert.equal(installedCompaction.mapping_kind, "host_managed");
    assert.equal(installedCompaction.mapping_revision, "storyos.host-fake.mapping.v1");
    assert.equal(installedCompaction.output_text, OUTPUT);
    assert.equal(installedCompaction.usage.kind, "unknown");
    assert.deepEqual(installedCompaction.loss_facts, ["semantic_preservation_unknown"]);
    // The admission names the mapping of the tool loop Registration (ADR 0091).
    assert.equal(installedCompaction.admission.adapter_mapping, "storyos.host-fake.mapping.v2");
    // The prior response has the answer and the `finish` call of the earlier Run (ADR 0174).
    assert.deepEqual(installedCompaction.preserved_item_ids, ["msg_answer", "fc_finish"]);
    if (installedCompaction.installed.kind !== "present") throw new Error("expected install");
    // The Run has one RunStep, and the later request is its attempt (ADR 0111).
    const later = await inspectFirstRunStep(started.baseUrl, prepared, happy.run.effect.run_id);
    assert.equal(installedCompaction.installed.model_attempt_id, decisionAttempt(later));
    assert.equal(installedCompaction.installed.model_invocation_id, attempt(later).model_invocation_id);
    assert.notEqual(installedCompaction.installed.model_attempt_id, installedCompaction.producer_model_attempt_id);
    assert.notEqual(installedCompaction.installed.run_step_id, installedCompaction.prior_run_step_id);
    assert.notEqual(installedCompaction.installed.model_invocation_id, installedCompaction.producer_invocation_id);
    assert.equal(attempt(later).input_mapping, "new_transport");
    assert.equal(attempt(later).prior_continuation.kind, "absent");
    assert.equal(selected(later, "author_instruction"), COMPACT);
    assert.equal(selected(later, "working_target"), "");
    assert.equal(selected(later, "conversation_summary"), undefined);
    // The final answer is the argument of the `finish` call (ADR 0111).
    if (installed.decision.kind !== "advisory") throw new Error("expected the final answer");
    assert.equal(installed.decision.text, ADVICE);
    assert.equal(installed.memory_settings_revision, happy.staged.memory_settings_revision);
    assert.equal(await attemptRoles(prepared.projectId, happy.run.effect.run_id), "compaction,decision");
    assert.equal(await sentAssembly(prepared.projectId, happy.run.effect.run_id), "later_request,conversation_summary");
    await assert.rejects(
      () => inspectRun(started.baseUrl, prepared, happy.run.effect.run_id, installedCompaction.producer_model_attempt_id),
      (error) => requireStoryOSProtocolError(error).status === 404,
    );
    await assert.rejects(
      () => getAgentRun({
        baseUrl: started.baseUrl,
        projectId: prepared.projectId,
        runId: happy.run.effect.run_id,
        fetchImpl: browserFetch(started.baseUrl, "session-b"),
      }),
      (error) => requireStoryOSProtocolError(error).status === 404
        && !String(requireStoryOSProtocolError(error).responseBody).includes(USER_A),
    );

    const changed = await heldCompaction("d213");
    await rewriteChapter(prepared.projectId, prepared.chapterId, "'Short rewrite.'");
    unlinkSync(hold);
    await changed.worker;
    const changedInspect = await inspectRun(started.baseUrl, prepared, changed.run.effect.run_id);
    const changedCompaction = compaction(changedInspect);
    assert.equal(changedInspect.status, "completed");
    assert.equal(changedCompaction.install_state, "refused");
    assert.equal(changedCompaction.refusal_reason, "changed_input");
    assert.equal(changedCompaction.installed.kind, "absent");
    assert.equal(attempt(await inspectFirstRunStep(started.baseUrl, prepared, changed.run.effect.run_id)).input_mapping, "incremental");
    assert.equal(selected(await inspectFirstRunStep(started.baseUrl, prepared, changed.run.effect.run_id), "author_instruction"), COMPACT);
    assert.equal(await attemptRoles(prepared.projectId, changed.run.effect.run_id), "compaction,decision");
    assert.equal(await sentAssembly(prepared.projectId, changed.run.effect.run_id), "decision,author_instruction");

    const restricted = await heldCompaction("d214");
    await queryPostgres(`
      UPDATE storyos.model_attempts
         SET payload = jsonb_set(payload, '{produced_binding,covered_copy_restricted}', 'true')
       WHERE project_id = '${prepared.projectId}'::uuid
         AND model_attempt_id = '${compaction(restricted.staged).prior_model_attempt_id}'::uuid;
    `);
    unlinkSync(hold);
    await restricted.worker;
    const restrictedInspect = await inspectRun(started.baseUrl, prepared, restricted.run.effect.run_id);
    assert.equal(restrictedInspect.status, "completed");
    assert.equal(compaction(restrictedInspect).install_state, "refused");
    assert.equal(compaction(restrictedInspect).refusal_reason, "restricted_source");
    assert.equal(compaction(restrictedInspect).installed.kind, "absent");
    assert.equal(attempt(await inspectFirstRunStep(started.baseUrl, prepared, restricted.run.effect.run_id)).input_mapping, "new_transport");

    const exact = await heldCompaction("d215");
    await rewriteChapter(prepared.projectId, prepared.chapterId, "repeat('a', 32001)");
    unlinkSync(hold);
    await exact.worker;
    const exactInspect = await inspectRun(started.baseUrl, prepared, exact.run.effect.run_id);
    // The Run ends at the `finish` call of its one RunStep, so no later RunStep assembles the long Chapter
    // (ADR 0111). The refused compaction does not stop the decision request.
    assert.equal(exactInspect.status, "completed");
    assert.ok(exactInspect.decision.kind === "advisory");
    assert.equal(exactInspect.decision.text, ADVICE);
    assert.equal(compaction(exactInspect).install_state, "refused");
    assert.equal(compaction(exactInspect).refusal_reason, "exact_required_unsatisfied");
    assert.equal(compaction(exactInspect).installed.kind, "absent");

    await rewriteChapter(prepared.projectId, prepared.chapterId, "''");
    const stale = await heldCompaction("d216");
    await queryPostgres(`
      UPDATE storyos.agent_runs
         SET fence_token = fence_token + 1,
             lease_expires_at = clock_timestamp() - interval '1 second'
       WHERE project_id = '${prepared.projectId}'::uuid
         AND run_id = '${stale.run.effect.run_id}'::uuid;
    `);
    unlinkSync(hold);
    await stale.worker;
    const stillStaged = await inspectRun(started.baseUrl, prepared, stale.run.effect.run_id);
    assert.equal(stillStaged.status, "claimed");
    assert.equal(compaction(stillStaged).install_state, "staged");
    assert.equal(stillStaged.model_attempt.kind, "absent");
    await settleOnce();
    const reclaimed = await inspectRun(started.baseUrl, prepared, stale.run.effect.run_id);
    assert.equal(reclaimed.status, "completed");
    assert.equal(compaction(reclaimed).install_state, "installed");
    assert.equal(attempt(await inspectFirstRunStep(started.baseUrl, prepared, stale.run.effect.run_id)).input_mapping, "new_transport");
    assert.equal(selected(await inspectFirstRunStep(started.baseUrl, prepared, stale.run.effect.run_id), "author_instruction"), COMPACT);

    // The Host fake compacts at each RunStep that the message names. The read gives each record in
    // RunStep order, and `active_compaction` is the last one (ADR 0093).
    const twice = await admitRun(started.baseUrl, prepared, id("d218"), `${COMPACT} At RunSteps 0 1. Help again. ${SECOND_RUN_STEP}`, conversation);
    await settleOnce();
    const twiceInspect = await inspectRun(started.baseUrl, prepared, twice.effect.run_id);
    const records = (twiceInspect.compactions ?? []).map((record) => {
      if (record.kind !== "present") throw new Error("expected a compaction record");
      return record;
    });
    assert.equal(twiceInspect.status, "completed");
    assert.deepEqual(records.map((record) => record.install_state), ["installed", "installed"]);
    assert.deepEqual(twiceInspect.active_compaction, twiceInspect.compactions?.[1]);
    assert.equal(records[1]?.prior_model_attempt_id, records[0]?.installed.kind === "present" ? records[0].installed.model_attempt_id : undefined);
    // The result of `finish` is short, so it keeps its exact form, and no record names a stub (ADR 0093).
    assert.deepEqual(records.map((record) => record.stub_tool_call_ids), [undefined, undefined]);
    // Each compaction keeps the messages of the earlier completed Runs of the Conversation, oldest first (ADR 0093).
    const earlier = [first, ordinary, happy.run, changed.run, restricted.run, exact.run, stale.run]
      .map((run) => run.effect.run_id);
    assert.deepEqual(records.map((record) => record.kept_author_message_ids), [earlier, earlier]);
  } finally {
    if (existsSync(hold)) unlinkSync(hold);
    await stopRealServer(started.server);
  }
});

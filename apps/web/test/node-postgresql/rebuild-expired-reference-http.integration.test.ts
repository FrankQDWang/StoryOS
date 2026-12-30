// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/compact-active-context-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  getAgentRun,
  type CreateAgentRunRequest,
  type GetAgentRunResponse,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  queryStoryOSPostgres as queryPostgres,
  requireStoryOSProtocolError,
  sessionFetch as browserFetch,
  stopStoryOSServer as stopRealServer,
} from "../support/node-integration.ts";
import { USER_A, admitRun, attempt, drainLeftoverWork, id, inspectFirstRunStep, inspectRun, postRun, prepare, produced, runRequest,
  selected, settleHeld, settleOnce, startServer, waitFor } from "../support/http-harness.ts";

const FIRST = "Help with this passage.";
const EXPIRING = `${FIRST} SCRIPT:reference-expires`;
const UNUSABLE = `${FIRST} SCRIPT:reference-unusable`;
const CORRECTION = "I changed my mind: keep the voice.";

type Conversation = CreateAgentRunRequest["create_agent_run_input"]["conversation"];

/** Admits a new version of a turn: the request has no message, because the Server takes the message of the turn. */
async function admitVersion(baseUrl: string, prepared: Awaited<ReturnType<typeof prepare>>, key: string,
  conversation: Conversation) {
  const request = runRequest(prepared.chapterId, id(key.slice(-4)), "", conversation);
  const { author_message: _message, working_target: _target, ...input } = request.create_agent_run_input;
  const created = await postRun(baseUrl, prepared.fetchImpl, prepared.projectId, key, { ...request, create_agent_run_input: input });
  if (created.effect.kind !== "admitted") throw new Error("expected admitted");
  return created;
}

async function admit(
  baseUrl: string,
  prepared: Awaited<ReturnType<typeof prepare>>,
  key: string,
  text: string,
  conversation: Conversation = { kind: "new" },
  settle = true,
) {
  const created = conversation.kind === "version" ? await admitVersion(baseUrl, prepared, key, conversation)
    : await admitRun(baseUrl, prepared, key, text, conversation);
  if (settle) await settleOnce();
  return created;
}

async function recoveryCount(projectId: string, runId: string) {
  return queryPostgres(`
    SELECT count(*)::text
      FROM storyos.context_reference_recoveries
     WHERE project_id = '${projectId}'::uuid
       AND successor_run_id = '${runId}'::uuid;
  `);
}

function recovery(queried: GetAgentRunResponse) {
  if (queried.reference_recovery.kind !== "present") throw new Error("expected reference recovery");
  return queried.reference_recovery;
}

async function setBinding(projectId: string, bindingId: string, patch: string) {
  await queryPostgres(`
    UPDATE storyos.model_attempts
       SET payload = payload || jsonb_build_object(
             'produced_binding',
             COALESCE(payload->'produced_binding', '{}'::jsonb) || '${patch}'::jsonb
           )
     WHERE project_id = '${projectId}'::uuid
       AND continuation_binding_id = '${bindingId}'::uuid;
  `);
}

async function rejectedCreates(projectId: string, runId: string) {
  return queryPostgres(`
    SELECT count(*)::text || ' ' || count(DISTINCT outbound_disclosure_event_id)::text
        || ' ' || coalesce(min(payload->>'rejection'), 'none')
      FROM storyos.model_attempts
     WHERE project_id = '${projectId}'::uuid
       AND run_id = '${runId}'::uuid
       AND attempt_role = 'rejected_create';
  `);
}

/**
 * Gets the destination rejection on a probe Run that a Budget block keeps from a rebuild. It gives the place of a new
 * version of the probe, which continues from the completed Run before the probe.
 */
async function confirmByProbe(
  baseUrl: string,
  prepared: Awaited<ReturnType<typeof prepare>>,
  key: string,
  conversationId: string,
  bindingId: string,
): Promise<Conversation> {
  await setBinding(prepared.projectId, bindingId, '{"budget_exhausted":true}');
  const probe = await admit(baseUrl, prepared, key, CORRECTION, {
    kind: "existing",
    conversation_id: conversationId,
  });
  const probeInspect = await inspectRun(baseUrl, prepared, probe.effect.run_id);
  assert.equal(probeInspect.status, "refused");
  assert.equal(probeInspect.model_attempt.kind, "absent");
  assert.equal((await rejectedCreates(prepared.projectId, probe.effect.run_id)).split(" ")[0], "1");
  await setBinding(prepared.projectId, bindingId, '{"budget_exhausted":false}');
  return { kind: "version", conversation_id: conversationId, run_id: probe.effect.run_id };
}

test("confirmed reference expiry rebuilds eligible context and keeps the old run", async () => {
  const started = await startServer();
  const hold = join(tmpdir(), `storyos-fake-expiry-${process.pid}`);
  try {
    await drainLeftoverWork();
    const prepared = await prepare(started.baseUrl, id("e7c8"), "Expiry Novel", "e42");
    const first = await admit(started.baseUrl, prepared, id("e431"), EXPIRING);
    const firstInspect = await inspectRun(started.baseUrl, prepared, first.effect.run_id);
    const firstBinding = produced(firstInspect);
    assert.equal(firstInspect.status, "completed");
    assert.equal(firstInspect.reference_recovery.kind, "absent");
    const firstRequest = await inspectFirstRunStep(started.baseUrl, prepared, first.effect.run_id);
    assert.equal(attempt(firstRequest).input_mapping, "none");
    const rebuilt = await admit(started.baseUrl, prepared, id("e433"), CORRECTION, {
      kind: "existing",
      conversation_id: first.conversation_id,
    });
    const rebuiltInspect = await inspectRun(started.baseUrl, prepared, rebuilt.effect.run_id);
    const rebuiltRecovery = recovery(rebuiltInspect);
    const rebuiltRequest = await inspectFirstRunStep(started.baseUrl, prepared, rebuilt.effect.run_id);
    assert.equal(rebuilt.conversation_id, first.conversation_id);
    assert.equal(rebuilt.effect.project_agent_id, first.effect.project_agent_id);
    assert.equal(rebuiltInspect.status, "completed");
    assert.equal(await rejectedCreates(prepared.projectId, rebuilt.effect.run_id), "1 1 continuation_expired");
    assert.equal(rebuiltRecovery.disposition, "rebuilt");
    assert.equal(rebuiltRecovery.block_reason, undefined);
    assert.equal(rebuiltRecovery.predecessor_run_id, first.effect.run_id);
    assert.equal(rebuiltRecovery.predecessor_continuation_binding_id, firstBinding);
    assert.equal(rebuiltRecovery.predecessor_terminal, true);
    assert.equal(rebuiltRecovery.lossless_provider_reconstruction, false);
    assert.equal(rebuiltRecovery.semantic_erasure, false);
    assert.equal(rebuiltRecovery.opaque_reused, false);
    assert.equal(rebuiltRecovery.covered_content_included, true);
    assert.equal(rebuiltRecovery.assembly_manifest_id, rebuiltRequest.context.assembly_manifest_id);
    assert.equal(rebuiltRecovery.model_attempt_id, attempt(rebuiltRequest).model_attempt_id);
    assert.equal(rebuiltRecovery.model_invocation_id, attempt(rebuiltRequest).model_invocation_id);
    assert.notEqual(rebuiltRecovery.model_invocation_id, attempt(firstRequest).model_invocation_id);
    assert.match(rebuiltRecovery.run_step_id ?? "", /^[0-9a-f-]{36}$/);
    assert.equal(attempt(rebuiltRequest).input_mapping, "full");
    assert.equal(attempt(rebuiltRequest).prior_continuation.kind, "absent");
    assert.deepEqual(attempt(rebuiltRequest).known_prior_continuation, {
      kind: "present",
      continuation_binding_id: firstBinding,
    });
    assert.equal(selected(rebuiltRequest, "author_instruction"), CORRECTION);
    const predecessor = await inspectRun(started.baseUrl, prepared, first.effect.run_id);
    assert.equal(predecessor.status, "completed");
    assert.equal(selected(predecessor, "author_instruction"), EXPIRING);
    assert.equal(produced(predecessor), firstBinding);

    const restartFirst = await admit(started.baseUrl, prepared, id("e449"), EXPIRING);
    const restartBinding = produced(await inspectRun(started.baseUrl, prepared, restartFirst.effect.run_id));
    const restartPlace = await confirmByProbe(started.baseUrl, prepared, id("e461"), restartFirst.conversation_id, restartBinding);
    writeFileSync(hold, "hold");
    const restart = await admit(started.baseUrl, prepared, id("e44b"), CORRECTION, restartPlace, false);
    const restartWorker = settleHeld({ STORYOS_TEST_FAKE_DISPATCH_HOLD_PATH: hold });
    const held = await waitFor(
      () => inspectRun(started.baseUrl, prepared, restart.effect.run_id),
      (current) => current.status === "claimed" && current.reference_recovery.kind === "present",
    );
    const heldRecovery = recovery(held);
    assert.equal(heldRecovery.disposition, "rebuilt");
    assert.equal(held.model_attempt.kind, "present");
    assert.equal(held.decision.kind, "absent");
    assert.equal(await recoveryCount(prepared.projectId, restart.effect.run_id), "1");
    unlinkSync(hold);
    await restartWorker;
    const resumed = await inspectRun(started.baseUrl, prepared, restart.effect.run_id);
    assert.equal(resumed.status, "completed");
    assert.equal(recovery(resumed).recovery_id, heldRecovery.recovery_id);
    assert.equal(recovery(resumed).model_invocation_id, heldRecovery.model_invocation_id);
    assert.equal(await recoveryCount(prepared.projectId, restart.effect.run_id), "1");
    assert.equal((await inspectRun(started.baseUrl, prepared, restartFirst.effect.run_id)).status, "completed");

    const unknownFirst = await admit(started.baseUrl, prepared, id("e435"), FIRST);
    const unknownBinding = produced(await inspectRun(started.baseUrl, prepared, unknownFirst.effect.run_id));
    await queryPostgres(`
      UPDATE storyos.model_attempts
         SET dispatch_state = 'uncertain'
       WHERE project_id = '${prepared.projectId}'::uuid
         AND continuation_binding_id = '${unknownBinding}'::uuid;
    `);
    const unknown = await admit(started.baseUrl, prepared, id("e437"), CORRECTION, {
      kind: "existing",
      conversation_id: unknownFirst.conversation_id,
    });
    const unknownInspect = await inspectRun(started.baseUrl, prepared, unknown.effect.run_id);
    // The Run needs no response of the Run before it, so it sends the full input (#2656).
    assert.equal(unknownInspect.status, "completed");
    assert.equal(unknownInspect.reference_recovery.kind, "absent");
    const unknownAttempt = attempt(await inspectFirstRunStep(started.baseUrl, prepared, unknown.effect.run_id));
    assert.equal(unknownAttempt.prior_continuation.kind, "absent");

    const budgetFirst = await admit(started.baseUrl, prepared, id("e439"), EXPIRING);
    const budgetBinding = produced(await inspectRun(started.baseUrl, prepared, budgetFirst.effect.run_id));
    await setBinding(prepared.projectId, budgetBinding, '{"budget_exhausted":true}');
    const budget = await admit(started.baseUrl, prepared, id("e43b"), CORRECTION, {
      kind: "existing",
      conversation_id: budgetFirst.conversation_id,
    });
    const budgetInspect = await inspectRun(started.baseUrl, prepared, budget.effect.run_id);
    assert.equal(budgetInspect.status, "refused");
    assert.deepEqual(budgetInspect.decision, {
      kind: "execution_refused",
      capability: "expiry_rebuild_budget_insufficient",
    });
    assert.equal(budgetInspect.model_attempt.kind, "absent");
    assert.equal(recovery(budgetInspect).disposition, "blocked");
    assert.equal(recovery(budgetInspect).block_reason, "budget_insufficient");

    const boundaryFirst = await admit(started.baseUrl, prepared, id("e43d"), UNUSABLE);
    const boundaryBinding = produced(await inspectRun(started.baseUrl, prepared, boundaryFirst.effect.run_id));
    const boundaryPlace = await confirmByProbe(started.baseUrl, prepared, id("e463"), boundaryFirst.conversation_id, boundaryBinding);
    await setBinding(
      prepared.projectId,
      boundaryBinding,
      '{"processing_destination_identity":"018f0000-0000-7001-8000-00000000dead"}',
    );
    const boundary = await admit(started.baseUrl, prepared, id("e43f"), CORRECTION, boundaryPlace);
    const boundaryInspect = await inspectRun(started.baseUrl, prepared, boundary.effect.run_id);
    assert.equal(boundaryInspect.status, "refused");
    assert.deepEqual(boundaryInspect.decision, {
      kind: "execution_refused",
      capability: "expiry_rebuild_processing_boundary_changed",
    });
    assert.equal(recovery(boundaryInspect).disposition, "blocked");
    assert.equal(recovery(boundaryInspect).block_reason, "processing_boundary_changed");
    assert.equal(boundaryInspect.model_attempt.kind, "absent");

    const copyFirst = await admit(started.baseUrl, prepared, id("e441"), EXPIRING);
    const copyBinding = produced(await inspectRun(started.baseUrl, prepared, copyFirst.effect.run_id));
    const copyPlace = await confirmByProbe(started.baseUrl, prepared, id("e465"), copyFirst.conversation_id, copyBinding);
    await setBinding(prepared.projectId, copyBinding, '{"covered_copy_restricted":true}');
    const copied = await admit(started.baseUrl, prepared, id("e443"), CORRECTION, copyPlace);
    const copyInspect = await inspectRun(started.baseUrl, prepared, copied.effect.run_id);
    const copyRecovery = recovery(copyInspect);
    assert.equal(copyInspect.status, "completed");
    assert.equal(copyRecovery.disposition, "rebuilt");
    assert.equal(copyRecovery.opaque_reused, false);
    assert.equal(copyRecovery.covered_content_included, false);
    assert.equal(copyRecovery.semantic_erasure, false);
    assert.equal(attempt(await inspectFirstRunStep(started.baseUrl, prepared, copied.effect.run_id)).prior_continuation.kind, "absent");
    assert.equal(selected(copyInspect, "author_instruction"), CORRECTION);

    const missingFirst = await admit(started.baseUrl, prepared, id("e445"), EXPIRING);
    const missingBinding = produced(await inspectRun(started.baseUrl, prepared, missingFirst.effect.run_id));
    const missingPlace = await confirmByProbe(started.baseUrl, prepared, id("e467"), missingFirst.conversation_id, missingBinding);
    await queryPostgres(`
      UPDATE storyos.authoritative_payloads AS payload
         SET canonical_bytes = convert_to(repeat('a', 32001), 'UTF8')
        FROM storyos.authoritative_heads AS head
        JOIN storyos.authoritative_revisions AS revision
          ON (revision.owner_user_id, revision.project_id, revision.manuscript_object_id, revision.revision_id)
           = (head.owner_user_id, head.project_id, head.manuscript_object_id, head.current_revision_id)
       WHERE (payload.owner_user_id, payload.project_id, payload.payload_id)
           = (revision.owner_user_id, revision.project_id, revision.payload_id)
         AND head.project_id = '${prepared.projectId}'::uuid
         AND head.manuscript_object_id = '${prepared.chapterId}'::uuid;
    `);
    const missing = await admit(started.baseUrl, prepared, id("e447"), CORRECTION, missingPlace);
    const missingInspect = await inspectRun(started.baseUrl, prepared, missing.effect.run_id);
    assert.equal(missingInspect.status, "refused");
    assert.equal(recovery(missingInspect).disposition, "blocked");
    assert.equal(recovery(missingInspect).block_reason, "required_input_missing");
    assert.equal(missingInspect.model_attempt.kind, "absent");

    await assert.rejects(
      () => getAgentRun({
        baseUrl: started.baseUrl,
        projectId: prepared.projectId,
        runId: rebuilt.effect.run_id,
        fetchImpl: browserFetch(started.baseUrl, "session-b"),
      }),
      (error) => requireStoryOSProtocolError(error).status === 404
        && !String(requireStoryOSProtocolError(error).responseBody).includes(USER_A),
    );
  } finally {
    if (existsSync(hold)) unlinkSync(hold);
    await stopRealServer(started.server);
  }
});

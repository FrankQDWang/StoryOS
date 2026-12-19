// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import {
  getProjectConversation,
  listProjectConversations,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type Conversation, message, refusal, run } from "../support/agent-run-http.ts";
import { queryStoryOSPostgres as queryPostgres } from "../support/node-integration.ts";
import { createStory, drainLeftoverWork, id, serverForFile, settleRun } from "../support/http-harness.ts";

// The first message of a branch: a new Conversation after a completed Run of another one (ADR 0140).
const server = serverForFile();

const branch = (runId: string): Conversation => ({ kind: "branch", run_id: runId });

test("a branch at a completed Run is a new Conversation that the history and its read give with its branch point", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Branch Novel", assistance: true });
  const a1 = await run(story, message(story, "First."));
  const inA: Conversation = { kind: "existing", conversation_id: a1.conversationId };
  const a2 = await run(story, message(story, "Second.", inA));
  // The branch point is a version: in its own Conversation its row has the two versions of its turn.
  const a2v = await run(story, { conversation: { kind: "version", conversation_id: a1.conversationId,
    run_id: a2.runId } });
  const b1 = await run(story, message(story, "Branch.", branch(a2v.runId)), false);
  const retried = await b1.command.send();
  assert.equal((await settleRun(story.baseUrl, story, b1.runId)).status, "completed");
  // A version of the first Run of the branch sends the stored request of that Run again.
  const b1v = await run(story, { conversation: { kind: "version", conversation_id: b1.conversationId,
    run_id: b1.runId } });
  const inB: Conversation = { kind: "existing", conversation_id: b1.conversationId };
  const b2 = await run(story, message(story, "Branch second.", inB));
  const activity = JSON.parse(await queryPostgres(`
    SELECT jsonb_build_array(event.event_kind, admission.correlation_id, event.payload ->> 'run_id')::text
      FROM storyos.project_activity_event_payloads AS event
      JOIN storyos.domain_receipts AS receipt USING (owner_user_id, project_id, receipt_id)
      JOIN storyos.author_command_admissions AS admission USING (owner_user_id, project_id, author_command_admission_id)
     WHERE event.event_kind = 'agent_run_created' AND event.payload ->> 'run_id' = '${b1.runId}';`)) as unknown;
  const project = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const listed = await listProjectConversations(project);
  const newest = await getProjectConversation({ ...project, conversationId: b1.conversationId });
  const throughB1 = await getProjectConversation({ ...project, conversationId: b1.conversationId,
    throughRunId: b1.runId });
  const original = await getProjectConversation({ ...project, conversationId: a1.conversationId });
  const rows = (read: typeof newest) =>
    read.runs.map((row) => [row.run_id, row.conversation_id, row.versions ?? null]);
  const point = { conversation_id: a1.conversationId, run_id: a2v.runId };

  assert.deepEqual(retried.response, b1.response);
  assert.notEqual(b1.conversationId, a1.conversationId);
  assert.deepEqual([a2.status, a2v.status, b1v.status, b2.status], ["completed", "completed", "completed",
    "completed"]);
  assert.deepEqual(activity, ["agent_run_created", b1.response.correlation_id, b1.runId]);
  assert.deepEqual(listed.conversations.map((entry) => [entry.conversation_id, entry.branched_from ?? null]),
    [[b1.conversationId, point], [a1.conversationId, null]]);
  assert.deepEqual(original.runs.map((row) => row.versions ?? null), [null, [a2.runId, a2v.runId]]);
  assert.deepEqual([newest.branched_from, throughB1.branched_from], [point, point]);
  assert.deepEqual(rows(newest), [[a1.runId, a1.conversationId, null], [a2v.runId, a1.conversationId, null],
    [b1v.runId, b1.conversationId, [b1.runId, b1v.runId]], [b2.runId, b1.conversationId, null]]);
  assert.deepEqual(rows(throughB1), [[a1.runId, a1.conversationId, null], [a2v.runId, a1.conversationId, null],
    [b1.runId, b1.conversationId, [b1.runId, b1v.runId]]]);
});

test("a branch at a Run that is missing, in work, or cancelled gets its refusal", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Branch Refusal Novel", assistance: true });
  const a1 = await run(story, message(story, "First."));
  const live = await run(story, message(story, "Live."), false);
  const refused = [
    await refusal(story, message(story, "Missing.", branch(id("e5")))),
    await refusal(story, message(story, "Live.", branch(live.runId))),
    // The store gets the canonical form of the identity.
    await refusal(story, message(story, "Live.", branch(`urn:uuid:${live.runId}`))),
    await refusal(story, message(story, "Not an identity.", branch("not-a-uuid"))),
    await refusal(story, { ...message(story, "Shape.", branch(a1.runId)),
      conversation: { kind: "branch", run_id: a1.runId, conversation_id: a1.conversationId } as Conversation }),
    await refusal(story, { conversation: branch(a1.runId) }),
  ];
  await story.send("cancelAgentRun", { path: { runId: live.runId }, request: {
    command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding() } });
  const cancelled = await refusal(story, message(story, "Cancelled.", branch(live.runId)));

  assert.deepEqual([...refused, cancelled], ["422 run_not_in_conversation", "422 run_not_completed",
    "422 run_not_completed", "400 invalid_request", "422 invalid_request_shape", "422 invalid_request_shape",
    "422 run_not_completed"]);
});

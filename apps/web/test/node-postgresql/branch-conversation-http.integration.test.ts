// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import {
  getProjectConversation,
  listProjectConversations,
  type CreateAgentRunRequest,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { queryStoryOSPostgres as queryPostgres } from "../support/node-integration.ts";
import { type TestStory, createStory, drainLeftoverWork, id, problemOf, serverForFile, settleRun }
  from "../support/http-harness.ts";

// The first message of a branch is a form of createAgentRun: a new Conversation whose first Run comes
// after a completed Run of another Conversation (ADR 0140).
const server = serverForFile();

type Input = CreateAgentRunRequest["create_agent_run_input"];
type Conversation = Input["conversation"];

function request(story: TestStory, input: Partial<Input>): CreateAgentRunRequest {
  return { command_schema: "storyos.command.create-agent-run.request.v2", create_agent_run_input: {
    conversation: { kind: "new" }, instruction: { kind: "absent" }, cause: { kind: "author_request" },
    ...story.binding(), ...input } };
}

function message(story: TestStory, text: string, conversation: Conversation = { kind: "new" }): Partial<Input> {
  return { conversation, author_message: { text },
    working_target: { kind: "current_chapter", chapter_id: story.chapterIds[0] ?? "" } };
}

/** Admits one Run, settles it unless `settle` is false, and gives its identities and its status. */
async function run(story: TestStory, input: Partial<Input>, settle = true) {
  const sent = await story.send("createAgentRun", { request: request(story, input) });
  const { effect } = sent.response;
  if (effect.kind !== "admitted") throw new Error("expected admitted");
  const status = settle ? (await settleRun(story.baseUrl, story, effect.run_id)).status : "queued";
  return { ...sent, runId: effect.run_id, conversationId: effect.conversation_id, status };
}

async function refusal(story: TestStory, input: Partial<Input>) {
  const problem = await problemOf(story.send("createAgentRun", { request: request(story, input) }));
  return `${problem.status} ${problem.code ?? ""}`;
}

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
  const conversations = () => queryPostgres(
    `SELECT count(*)::text FROM storyos.project_conversations WHERE project_id = '${story.projectId}';`);
  const b1 = await run(story, message(story, "Branch.", branch(a2v.runId)), false);
  const retried = await b1.command.send();
  const afterRetry = await conversations();
  assert.equal((await settleRun(story.baseUrl, story, b1.runId)).status, "completed");
  // A version of the first Run of the branch reads the stored request of that Run, whose form is the branch.
  const b1v = await run(story, { conversation: { kind: "version", conversation_id: b1.conversationId,
    run_id: b1.runId } });
  const inB: Conversation = { kind: "existing", conversation_id: b1.conversationId };
  const b2 = await run(story, message(story, "Branch second.", inB));
  const stored = JSON.parse(await queryPostgres(`
    SELECT jsonb_agg(jsonb_build_array(run_id, conversation_id, predecessor_run_id, version_of_run_id)
             ORDER BY run_id)::text
      FROM storyos.agent_runs WHERE run_id::text IN ('${b1.runId}', '${b1v.runId}');`)) as unknown;
  const activity = JSON.parse(await queryPostgres(`
    SELECT jsonb_build_array(event.event_kind, admission.correlation_id, event.payload ->> 'run_id')::text
      FROM storyos.project_activity_event_payloads AS event
      JOIN storyos.domain_receipts AS receipt USING (owner_user_id, project_id, receipt_id)
      JOIN storyos.author_command_admissions AS admission USING (owner_user_id, project_id, author_command_admission_id)
     WHERE event.event_kind = 'agent_run_created' AND event.payload ->> 'run_id' = '${b1.runId}';`)) as unknown;
  const project = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const listed = await listProjectConversations(project);
  const read = await getProjectConversation({ ...project, conversationId: b1.conversationId,
    throughRunId: b2.runId });
  const original = await getProjectConversation({ ...project, conversationId: a1.conversationId });

  assert.deepEqual(retried.response, b1.response);
  assert.notEqual(b1.conversationId, a1.conversationId);
  assert.equal(afterRetry, "2");
  assert.deepEqual([a2.status, a2v.status, b2.status, b1v.status], ["completed", "completed", "completed",
    "completed"]);
  assert.deepEqual(stored, [[b1.runId, b1.conversationId, a2v.runId, null],
    [b1v.runId, b1.conversationId, a2v.runId, b1.runId]]);
  assert.deepEqual(activity, ["agent_run_created", b1.response.correlation_id, b1.runId]);
  assert.deepEqual(listed.conversations.map((entry) => [entry.conversation_id, entry.branched_from ?? null]),
    [[b1.conversationId, { conversation_id: a1.conversationId, run_id: a2v.runId }], [a1.conversationId, null]]);
  assert.deepEqual(original.runs.map((row) => row.versions ?? null), [null, [a2.runId, a2v.runId]]);
  assert.deepEqual(read.branched_from, { conversation_id: a1.conversationId, run_id: a2v.runId });
  assert.deepEqual(read.runs.map((row) => [row.run_id, row.conversation_id, row.versions ?? null]),
    [[a1.runId, a1.conversationId, null], [a2v.runId, a1.conversationId, null], [b1v.runId, b1.conversationId, [b1.runId, b1v.runId]],
      [b2.runId, b1.conversationId, null]]);
});

test("a branch at a Run that is missing, in work, or cancelled gets its refusal and writes no Conversation", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Branch Refusal Novel", assistance: true });
  const a1 = await run(story, message(story, "First."));
  const live = await run(story, message(story, "Live."), false);
  const rows = () => queryPostgres(`
    SELECT (SELECT count(*) FROM storyos.project_conversations WHERE project_id = '${story.projectId}')::text || ' '
        || (SELECT count(*) FROM storyos.agent_runs WHERE project_id = '${story.projectId}')::text;`);
  const before = await rows();
  const refused = [
    await refusal(story, message(story, "Missing.", branch(id("e5")))),
    await refusal(story, message(story, "Live.", branch(live.runId))),
    // The store gets the canonical form of the identity.
    await refusal(story, message(story, "Live.", branch(`urn:uuid:${live.runId}`))),
    await refusal(story, { ...message(story, "Shape.", branch(a1.runId)),
      conversation: { kind: "branch", run_id: a1.runId, conversation_id: a1.conversationId } as Conversation }),
    await refusal(story, { conversation: branch(a1.runId) }),
  ];
  await story.send("cancelAgentRun", { path: { runId: live.runId }, request: {
    command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding() } });
  const cancelled = await refusal(story, message(story, "Cancelled.", branch(live.runId)));
  const after = await rows();

  assert.deepEqual([...refused, cancelled], ["422 run_not_in_conversation", "422 run_not_completed",
    "422 run_not_completed", "422 invalid_request_shape", "422 invalid_request_shape", "422 run_not_completed"]);
  assert.equal(after, before);
});

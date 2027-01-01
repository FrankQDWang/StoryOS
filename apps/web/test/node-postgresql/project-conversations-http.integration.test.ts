// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/open-block-proposal-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "vitest";

import {
  getAgentRun,
  getProjectConversation,
  listProjectConversations,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  queryStoryOSPostgres as queryPostgres,
  requireStoryOSProtocolError,
  sessionFetch as browserFetch,
} from "../support/node-integration.ts";
import {
  USER_A, admitRun, drainLeftoverWork, id, prepare, problemOf, serverForFile, settleOnce,
} from "../support/http-harness.ts";

const started = serverForFile();

// The first message is longer than the label bound of 80 characters, and each character of the start is CJK.
const FIRST = `${"雨".repeat(79)}落在窗沿。`;
const OTHER = "Write about the storm.";
// The fake model proposes a change of the passage for this message, with a `finish` call beside it.
const SECOND = "Revise this passage: keep the voice of the narrator.";
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The rows of the Project in the tables that a Run and a read could change. */
async function rowCounts(projectId: string): Promise<string> {
  return queryPostgres(`
    SELECT (SELECT count(*) FROM storyos.domain_receipts WHERE project_id = '${projectId}'::uuid)::text || ' '
        || (SELECT count(*) FROM storyos.agent_run_events WHERE project_id = '${projectId}'::uuid)::text || ' '
        || (SELECT string_agg(status, ',' ORDER BY run_id) FROM storyos.agent_runs
             WHERE project_id = '${projectId}'::uuid);
  `);
}

function unavailable(error: unknown, ...hidden: string[]): boolean {
  const protocol = requireStoryOSProtocolError(error);
  const body = String(protocol.responseBody);
  return protocol.status === 404 && hidden.every((value) => !body.includes(value));
}

test("listProjectConversations and getProjectConversation give the Conversations of one Project", async () => {
  await drainLeftoverWork();
  const ns = randomBytes(3).toString("hex");
  const prepared = await prepare(started.baseUrl, id(`${ns}a1`), "Conversation List Novel", `${ns}b`);
  const project = { baseUrl: started.baseUrl, projectId: prepared.projectId, fetchImpl: prepared.fetchImpl };
  const list = () => listProjectConversations(project);
  const read = (conversationId: string) => getProjectConversation({ ...project, conversationId });
  assert.deepEqual((await list()).conversations, []);

  const first = await admitRun(started.baseUrl, prepared, id(`${ns}c1`), FIRST);
  await settleOnce();
  const other = await admitRun(started.baseUrl, prepared, id(`${ns}c2`), OTHER);
  await settleOnce();
  const second = await admitRun(started.baseUrl, prepared, id(`${ns}c3`), SECOND,
    { kind: "existing", conversation_id: first.conversation_id });
  await settleOnce();
  const before = await rowCounts(prepared.projectId);

  const listed = await list();
  const conversation = await read(first.conversation_id);
  const otherRuns = (await read(other.conversation_id)).runs;
  const [firstRun, secondRun] = conversation.runs;
  assert.ok(firstRun && secondRun && otherRuns[0]);
  assert.match(firstRun.created_at, DATE_TIME);
  assert.deepEqual({ ...listed, correlation_id: "" }, {
    schema_id: "storyos.query.project-conversations.response.v1",
    correlation_id: "",
    project_scope: { owner_user_id: USER_A, project_id: prepared.projectId },
    completeness: "complete",
    conversations: [
      { conversation_id: first.conversation_id, label: "雨".repeat(79) + "落",
        first_run_created_at: firstRun.created_at, newest_run_created_at: secondRun.created_at,
        newest_run_status: "completed" },
      { conversation_id: other.conversation_id, label: OTHER,
        first_run_created_at: otherRuns[0].created_at, newest_run_created_at: otherRuns[0].created_at,
        newest_run_status: "completed" },
    ],
  });
  // ADR 0115: each Run has the data that the panel shows, as the Run read gives it, and no context of the Run. As in
  // the Run read, an optional list with no item is not in the answer.
  const shown = async (runId: string) => {
    const run = await getAgentRun({ ...project, runId });
    // The row has the end time and the Run Timeline of the Run read.
    const optional = { skill_uses: run.skill_uses, plan: run.plan, ended_at: run.ended_at, timeline: run.timeline };
    return { decision: run.decision, results: run.results,
    unknown_create_successor: run.unknown_create_successor,
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)) };
  };
  // The Run read answer of the last row is a part of this answer, so it has its correlation ID (ADR 0175).
  const newestRun = { ...await getAgentRun({ ...project, runId: second.effect.run_id }),
    correlation_id: conversation.correlation_id };
  assert.deepEqual({ ...conversation, correlation_id: "" }, {
    schema_id: "storyos.query.project-conversation.response.v3",
    correlation_id: "",
    project_scope: { owner_user_id: USER_A, project_id: prepared.projectId },
    conversation_id: first.conversation_id,
    completeness: "complete",
    runs: [
      { run_id: first.effect.run_id, conversation_id: first.conversation_id, author_message: FIRST,
        chapter_id: prepared.chapterId, status: "completed", created_at: firstRun.created_at,
        ...await shown(first.effect.run_id) },
      { run_id: second.effect.run_id, conversation_id: first.conversation_id, author_message: SECOND,
        chapter_id: prepared.chapterId, status: "completed", created_at: secondRun.created_at,
        ...await shown(second.effect.run_id) },
    ],
    newest_run: newestRun,
  });
  // The Run with a suggestion: its Proposal and its final answer, from its two tool calls.
  assert.deepEqual(secondRun.results.map((result) => result.kind), ["proposal", "answer"]);
  assert.equal(secondRun.decision.kind, "prose_change");
  // The one item of its Run Timeline is the step of the call that made the Proposal (issue 2547).
  const changeCall = await queryPostgres(`SELECT tool_call_id::text FROM storyos.tool_calls
    WHERE run_id = '${second.effect.run_id}'::uuid AND function_name = 'propose_edit'`);
  assert.deepEqual(secondRun.timeline, [{ kind: "tool_use", tool_call_id: changeCall,
    tool_use: { kind: "change_proposal", state: "done" } }]);
  // The Run has no Skill use and no plan, so those optional fields are not there. It ended, so it has its end time.
  assert.match(secondRun.ended_at ?? "", DATE_TIME);
  assert.deepEqual(Object.keys(secondRun).sort(), ["author_message", "chapter_id", "conversation_id", "created_at",
    "decision", "ended_at", "results", "run_id", "status", "timeline", "unknown_create_successor"]);
  assert.deepEqual(otherRuns.map((run) => run.run_id), [other.effect.run_id]);

  // The read through the first Run gives the path through it, which ends at the newest Run. A Run of another
  // Conversation is unavailable, and a value that is not a UUID is an invalid request.
  const through = (throughRunId: string) => getProjectConversation({ ...project,
    conversationId: first.conversation_id, throughRunId });
  assert.deepEqual((await through(first.effect.run_id)).runs.map((run) => run.run_id),
    [first.effect.run_id, second.effect.run_id]);
  const otherRun = await problemOf(through(other.effect.run_id));
  assert.deepEqual([otherRun.status, otherRun.code], [404, "resource_unavailable"]);
  assert.ok(!otherRun.body.includes(OTHER));
  const notUuid = await problemOf(through("not-a-run"));
  assert.deepEqual([notUuid.status, notUuid.code], [400, "invalid_request"]);

  // The reads write no row.
  assert.equal(await rowCounts(prepared.projectId), before);

  // Another User, a Conversation of another Project, and an unknown Conversation are unavailable.
  const stranger = browserFetch(started.baseUrl, "session-b");
  await assert.rejects(() => listProjectConversations({ ...project, fetchImpl: stranger }),
    (error) => unavailable(error, USER_A, first.conversation_id));
  await assert.rejects(() => getProjectConversation({ ...project, fetchImpl: stranger,
    conversationId: first.conversation_id }), (error) => unavailable(error, USER_A, FIRST));
  const elsewhere = await prepare(started.baseUrl, id(`${ns}d1`), "Other Conversation Novel", `${ns}e`);
  assert.deepEqual((await listProjectConversations({ ...project, projectId: elsewhere.projectId })).conversations, []);
  await assert.rejects(() => getProjectConversation({ ...project, projectId: elsewhere.projectId,
    conversationId: first.conversation_id }), (error) => unavailable(error, FIRST));
  await assert.rejects(() => read(id(`${ns}f1`)), (error) => unavailable(error));
});

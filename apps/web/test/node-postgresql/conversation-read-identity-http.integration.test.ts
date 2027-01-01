// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { getProjectConversation } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type Conversation, message, run } from "../support/agent-run-http.ts";
import { createStory, drainLeftoverWork, serverForFile } from "../support/http-harness.ts";

// The Conversation read gives its identities to PostgreSQL and back to the caller in the canonical form (#2418).
const server = serverForFile();

test("the Conversation read through an earlier version gives the same answer for each form of its two identities", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Identity Novel", assistance: true });
  const first = await run(story, message(story, "First."));
  const inFirst: Conversation = { kind: "existing", conversation_id: first.conversationId };
  const second = await run(story, message(story, "Second.", inFirst));
  // A second version of the second turn: with no `through_run_id`, the read gives the newest path through it.
  const newer = await run(story, { conversation: { kind: "version", conversation_id: first.conversationId,
    run_id: second.runId } });
  const project = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const read = async (conversationId: string, throughRunId?: string) => {
    const answer = await getProjectConversation({ ...project, conversationId, throughRunId: throughRunId ?? null });
    return { ...answer, correlation_id: "", newest_run: { ...answer.newest_run, correlation_id: "" } };
  };
  const urn = (value: string) => `urn:uuid:${value}`;
  const upper = (value: string) => value.toUpperCase();
  const path = (answer: Awaited<ReturnType<typeof read>>) => answer.runs.map((row) => row.run_id);

  const newest = await read(first.conversationId);
  const canonical = await read(first.conversationId, second.runId);
  const forms = [
    await read(urn(first.conversationId), urn(second.runId)),
    await read(upper(first.conversationId), upper(second.runId)),
    await read(urn(first.conversationId), upper(second.runId)),
    await read(upper(first.conversationId), urn(second.runId)),
  ];

  assert.deepEqual([newer.status, path(newest), path(canonical)],
    ["completed", [first.runId, newer.runId], [first.runId, second.runId]]);
  assert.equal(canonical.conversation_id, first.conversationId);
  assert.deepEqual(forms, [canonical, canonical, canonical, canonical]);
});

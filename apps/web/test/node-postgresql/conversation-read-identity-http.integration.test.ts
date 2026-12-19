// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { getProjectConversation } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type Conversation, message, run } from "../support/agent-run-http.ts";
import { createStory, drainLeftoverWork, serverForFile } from "../support/http-harness.ts";

// The Conversation read gives its identities to PostgreSQL and back to the caller in the canonical form (#2418).
const server = serverForFile();

test("the Conversation read gives the same answer for each form of its two identities", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Identity Novel", assistance: true });
  const first = await run(story, message(story, "First."));
  const inFirst: Conversation = { kind: "existing", conversation_id: first.conversationId };
  const second = await run(story, message(story, "Second.", inFirst));
  const project = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const read = async (conversationId: string, throughRunId: string) => {
    const answer = await getProjectConversation({ ...project, conversationId, throughRunId });
    return { ...answer, correlation_id: "" };
  };
  const urn = (value: string) => `urn:uuid:${value}`;
  const upper = (value: string) => value.toUpperCase();

  const canonical = await read(first.conversationId, first.runId);
  const urnForm = await read(urn(first.conversationId), urn(first.runId));
  const upperForm = await read(upper(first.conversationId), upper(first.runId));

  assert.equal(canonical.conversation_id, first.conversationId);
  assert.deepEqual(canonical.runs.map((row) => row.run_id), [first.runId, second.runId]);
  assert.deepEqual(urnForm, canonical);
  assert.deepEqual(upperForm, canonical);
});

// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { afterAll, test } from "vitest";

import { closeAgentRunKey, createAgentRun, digestCreateAgentRun, listProjectConversations }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateAgentRunRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { message, request, run } from "../support/agent-run-http.ts";
import { createStory, drainLeftoverWork, problemOf, serverForFile, type TestStory } from "../support/http-harness.ts";
import { NOTHING_STORED, storedCommand } from "../support/stored-command.ts";

// The page sends a message with no answer again with its key, and closes the key when the author stops it.
const server = serverForFile();
afterAll(() => drainLeftoverWork());

const scope = ({ baseUrl, projectId, fetchImpl }: TestStory) => ({ baseUrl, projectId, fetchImpl });
const send = (story: TestStory, idempotencyKey: string, body: CreateAgentRunRequest) =>
  createAgentRun({ ...scope(story), idempotencyKey, request: body });
const close = async (story: TestStory, idempotencyKey: string, body: CreateAgentRunRequest, fetchImpl = story.fetchImpl) =>
  (await closeAgentRunKey({ ...scope(story), fetchImpl, idempotencyKey,
    request: { canonical_command_digest: await digestCreateAgentRun(body) } })).outcome;
const refusal = async (response: Promise<unknown>) => {
  const { status, code } = await problemOf(response);
  return [status, code];
};
const conversations = async (story: TestStory) => (await listProjectConversations(scope(story))).conversations.length;

test("two copies of the first message of a new Conversation give one Conversation, one Run, and one answer", async () => {
  const story = await createStory(server, { title: "Two Copies Novel", assistance: true });
  const [key, body] = [story.key(), request(story, message(story, "Help."))];
  const [first, second] = await Promise.all([send(story, key, body), send(story, key, body)]);
  assert.deepEqual(second, first);
  assert.equal(await conversations(story), 1);
});

test("a close stops each later copy of a message, and gives the Run of a message that came first", async () => {
  const story = await createStory(server, { title: "Closed Message Novel", assistance: true });
  const [lost, used] = ["Late.", "Sent."].map((text) => request(story, message(story, text))) as
    [CreateAgentRunRequest, CreateAgentRunRequest];
  const lostKey = story.key();
  const otherSite: typeof fetch = (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set("origin", "https://elsewhere.example");
    return fetch(url, { ...init, headers });
  };
  assert.deepEqual(await refusal(close(story, lostKey, lost, otherSite)), [403, "request_site_refused"]);
  assert.deepEqual(await storedCommand(story, lostKey), NOTHING_STORED);

  assert.deepEqual(await close(story, lostKey, lost), { outcome_kind: "closed" });
  assert.deepEqual(await close(story, lostKey, lost), { outcome_kind: "closed" });
  assert.deepEqual(await refusal(send(story, lostKey, lost)), [422, "command_not_applied"]);
  assert.deepEqual(await refusal(close(story, lostKey, used)), [409, "idempotency_binding_conflict"]);
  assert.equal(await conversations(story), 0);

  const usedKey = story.key();
  const { effect } = await send(story, usedKey, used);
  assert.ok(effect.kind === "admitted");
  assert.deepEqual(await close(story, usedKey, used), { outcome_kind: "committed", run_id: effect.run_id,
    conversation_id: effect.conversation_id });
});

test("a second copy of the message after a stopped Run gives the Run of the first copy", async () => {
  const story = await createStory(server, { title: "Message After A Stop Novel", assistance: true });
  const live = await run(story, message(story, "Stop this."), false);
  await story.send("cancelAgentRun", { path: { runId: live.runId }, request: {
    command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding() } });
  const [key, body] = [story.key(), request(story, message(story, "Next.", { kind: "existing",
    conversation_id: live.conversationId, after_run_id: live.runId }))];
  const first = await send(story, key, body);
  assert.ok(first.effect.kind === "admitted");
  assert.deepEqual(await send(story, key, body), first);
});

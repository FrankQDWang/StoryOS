import type { CreateAgentRunRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type TestStory, problemOf, settleRun } from "./http-harness.ts";

/** The createAgentRun requests of the HTTP files of a message, a version, and a branch (ADR 0138, ADR 0140). */
export type Input = CreateAgentRunRequest["create_agent_run_input"];
export type Conversation = Input["conversation"];

export function request(story: TestStory, input: Partial<Input>): CreateAgentRunRequest {
  return { command_schema: "storyos.command.create-agent-run.request.v2", create_agent_run_input: {
    conversation: { kind: "new" }, instruction: { kind: "absent" }, cause: { kind: "author_request" },
    ...story.binding(), ...input } };
}

export function message(story: TestStory, text: string, conversation: Conversation = { kind: "new" }): Partial<Input> {
  return { conversation, author_message: { text },
    working_target: { kind: "current_chapter", chapter_id: story.chapterIds[0] ?? "" } };
}

/** Admits one Run, settles it unless `settle` is false, and gives its identities and its status. */
export async function run(story: TestStory, input: Partial<Input>, settle = true) {
  const sent = await story.send("createAgentRun", { request: request(story, input) });
  const { effect } = sent.response;
  if (effect.kind !== "admitted") throw new Error("expected admitted");
  const status = settle ? (await settleRun(story.baseUrl, story, effect.run_id)).status : "queued";
  return { ...sent, runId: effect.run_id, conversationId: effect.conversation_id, status };
}

/** The status and the code of the problem that the request gets. */
export async function refusal(story: TestStory, input: Partial<Input>) {
  const problem = await problemOf(story.send("createAgentRun", { request: request(story, input) }));
  return `${problem.status} ${problem.code ?? ""}`;
}

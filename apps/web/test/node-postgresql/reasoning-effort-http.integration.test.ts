// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { getProjectAssistance } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { TestServer, createStory, drainLeftoverWork, postRun, problemCode, startServer } from "../support/http-harness.ts";
import { runRequest } from "../support/acceptance.ts";
import {
  queryStoryOSPostgres as queryPostgres,
  requireStoryOSProtocolError,
  stopStoryOSServer,
} from "../support/node-integration.ts";

type Started = Awaited<ReturnType<typeof startServer>>;
type Story = Awaited<ReturnType<typeof createStory>>;

/** Sends one createAgentRun of `story` with `effort` in `reasoning_effort`, or with no such field
 * when `effort` is `undefined`. Gives the Run, or the status and the problem code of a refusal. */
function sender(started: Started, story: Story) {
  return (effort?: unknown) => {
    const request = runRequest(story.chapterIds[0] ?? "", story.key(), "Help.");
    if (effort !== undefined) {
      Object.assign(request.create_agent_run_input, { reasoning_effort: effort });
    }
    return postRun(started.baseUrl, story.fetchImpl, story.projectId, story.key(), request).then(
      (created) => created.effect.kind === "admitted" ? created.effect.run_id : created.effect.kind,
      (error: unknown) => `${requireStoryOSProtocolError(error).status} ${problemCode(error) ?? ""}`);
  };
}

/** The Reasoning Effort of each AgentRun of the Project, in the order of the Runs. */
async function efforts(story: Story) {
  return JSON.parse(await queryPostgres(`SELECT coalesce(json_agg(
      json_build_array(run_id::text, reasoning_effort) ORDER BY run_id), '[]')
    FROM storyos.agent_runs WHERE project_id = '${story.projectId}'::uuid`)) as unknown;
}

// ADR 0110 section 1: createAgentRun records the requested Reasoning Effort or the default of the
// Registration. It refuses a value that the profile does not list, and then no AgentRun exists.
test("createAgentRun records the requested or the default effort and refuses an unlisted one", async () => {
  await drainLeftoverWork();
  const started = await startServer();
  try {
    const story = await createStory(TestServer.at(started.baseUrl), { title: "Effort Novel", assistance: true });
    const send = sender(started, story);
    const refused = [await send("max"), await send("Low"), await send(null)];
    const afterRefusals = await efforts(story);
    const defaulted = await send();
    const low = await send("low");

    assert.deepEqual(refused, ["422 invalid_request_shape", "422 invalid_request_shape",
      "422 invalid_request_shape"]);
    assert.deepEqual([afterRefusals, await efforts(story)], [[], [[defaulted, "medium"], [low, "low"]]]);
  } finally {
    await stopStoryOSServer(started.server);
  }
  await drainLeftoverWork();
});

// ADR 0110 section 3: the read of the Project assistance gives the display name of the model, its
// Reasoning Effort values in the order of the profile, and the default. Each value of the read
// admits a Run with that value.
test("the read of the Project assistance gives the model name and the effort values that admission accepts", async () => {
  await drainLeftoverWork();
  const started = await startServer();
  try {
    const story = await createStory(TestServer.at(started.baseUrl), { title: "Effort Read Novel", assistance: true });
    const read = await getProjectAssistance({
      baseUrl: started.baseUrl,
      projectId: story.projectId,
      fetchImpl: story.fetchImpl,
    });
    const assistance = read.assistance;
    assert.ok(assistance);
    const send = sender(started, story);
    const runs = [];
    for (const effort of assistance.reasoning_efforts) {
      runs.push([await send(effort), effort]);
    }

    assert.deepEqual(
      [assistance.destination, assistance.model_display_name, assistance.reasoning_efforts,
        assistance.default_reasoning_effort],
      ["host_fake", "StoryOS fake model", ["minimal", "low", "medium", "high"], "medium"]);
    assert.deepEqual(await efforts(story), runs);
  } finally {
    await stopStoryOSServer(started.server);
  }
  await drainLeftoverWork();
});

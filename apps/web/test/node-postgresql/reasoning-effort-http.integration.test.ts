// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { getProjectAssistance } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { createStory, drainLeftoverWork, postRun, problemCode, serverForFile } from "../support/http-harness.ts";
import { runRequest } from "../support/acceptance.ts";
import { queryStoryOSPostgres as queryPostgres, requireStoryOSProtocolError } from "../support/node-integration.ts";

type Story = Awaited<ReturnType<typeof createStory>>;

const server = serverForFile();

/** Sends one createAgentRun of `story` with `effort` in `reasoning_effort`, or with no such field
 * when `effort` is `undefined`. Gives the Run, or the status and the problem code of a refusal. */
function sender(story: Story) {
  return (effort?: unknown) => {
    const request = runRequest(story.chapterIds[0] ?? "", story.key(), "Help.");
    if (effort !== undefined) {
      Object.assign(request.create_agent_run_input, { reasoning_effort: effort });
    }
    return postRun(server.baseUrl, story.fetchImpl, story.projectId, story.key(), request).then(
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
  const story = await createStory(server, { title: "Effort Novel", assistance: true });
  const send = sender(story);
  const refused = [await send("max"), await send("Low"), await send(null)];
  const afterRefusals = await efforts(story);
  const defaulted = await send();
  const low = await send("low");
  const recorded = await efforts(story);
  await drainLeftoverWork();

  assert.deepEqual(refused, ["422 invalid_request_shape", "422 invalid_request_shape",
    "422 invalid_request_shape"]);
  assert.deepEqual([afterRefusals, recorded], [[], [[defaulted, "medium"], [low, "low"]]]);
});

// ADR 0110 section 3: the read of the Project assistance gives the display name of the model, its
// Reasoning Effort values in the order of the profile, and the default. A new Project has no binding
// yet, so the read gives the model of the deployment destination, which its first Run binds (ADR
// 0048). Each value of the read admits a Run with that value, and then the binding gives the same
// model.
test("the read of the Project assistance gives the model name and the effort values that admission accepts", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Effort Read Novel" });
  const read = () => getProjectAssistance({ baseUrl: server.baseUrl, projectId: story.projectId,
    fetchImpl: story.fetchImpl });
  const unbound = await read();
  const send = sender(story);
  const runs = [];
  for (const effort of unbound.model.reasoning_efforts) {
    runs.push([await send(effort), effort]);
  }
  const recorded = await efforts(story);
  const bound = await read();
  await drainLeftoverWork();

  assert.deepEqual(
    [unbound.assistance, unbound.model],
    [null, { display_name: "StoryOS fake model", reasoning_efforts: ["minimal", "low", "medium", "high"],
      default_reasoning_effort: "medium" }]);
  assert.deepEqual(recorded, runs);
  assert.deepEqual([bound.assistance?.destination, bound.model], ["host_fake", unbound.model]);
});

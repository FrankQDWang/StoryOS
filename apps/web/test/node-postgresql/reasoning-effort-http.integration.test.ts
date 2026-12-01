// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { TestServer, createStory, drainLeftoverWork, postRun, problemCode, startServer } from "../support/http-harness.ts";
import { runRequest } from "../support/acceptance.ts";
import {
  queryStoryOSPostgres as queryPostgres,
  requireStoryOSProtocolError,
  stopStoryOSServer,
} from "../support/node-integration.ts";

// ADR 0110 section 1: createAgentRun records the requested Reasoning Effort or the default of the
// Registration. It refuses a value that the profile does not list, and then no AgentRun exists.
test("createAgentRun records the requested or the default effort and refuses an unlisted one", async () => {
  await drainLeftoverWork();
  const started = await startServer();
  try {
    const story = await createStory(TestServer.at(started.baseUrl), { title: "Effort Novel", assistance: true });
    const send = (effort?: unknown) => {
      const request = runRequest(story.chapterIds[0] ?? "", story.key(), "Help.");
      if (effort !== undefined) {
        Object.assign(request.create_agent_run_input, { reasoning_effort: effort });
      }
      return postRun(started.baseUrl, story.fetchImpl, story.projectId, story.key(), request).then(
        (created) => created.effect.kind === "admitted" ? created.effect.run_id : created.effect.kind,
        (error: unknown) => `${requireStoryOSProtocolError(error).status} ${problemCode(error) ?? ""}`);
    };
    /** The Reasoning Effort of each AgentRun of the Project, in the order of the Runs. */
    const efforts = async () => JSON.parse(await queryPostgres(`SELECT coalesce(json_agg(
        json_build_array(run_id::text, reasoning_effort) ORDER BY run_id), '[]')
      FROM storyos.agent_runs WHERE project_id = '${story.projectId}'::uuid`)) as unknown;
    const refused = [await send("max"), await send("Low"), await send(null)];
    const afterRefusals = await efforts();
    const defaulted = await send();
    const low = await send("low");

    assert.deepEqual(refused, ["422 invalid_request_shape", "422 invalid_request_shape",
      "422 invalid_request_shape"]);
    assert.deepEqual([afterRefusals, await efforts()], [[], [[defaulted, "medium"], [low, "low"]]]);
  } finally {
    await stopStoryOSServer(started.server);
  }
  await drainLeftoverWork();
});

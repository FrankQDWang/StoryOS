// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { getProject, listProjects } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { USER_A, createProject, createStory, problemOf, serverForFile } from "../support/http-harness.ts";
import type { CommandInput, TestProject } from "../support/http-harness.ts";

// #2225: deleteProject removes the Project for good (ADR 0120). The delete writes no Receipt, so a retry after a
// lost response gets the status 404. The store reads the Project before the Challenge, so another User also gets 404,
// with the Challenge of the owner.
const server = serverForFile();

function remove(project: TestProject, expectedProjectRevision: string): CommandInput<"deleteProject"> {
  return { request: {
    command_schema: "storyos.command.delete-project.request.v1",
    delete_project_input: { expected_project_revision: expectedProjectRevision, ...project.binding() },
  } };
}

const listed = async (project: TestProject) =>
  (await listProjects({ baseUrl: project.baseUrl, fetchImpl: project.fetchImpl })).projects
    .map((item) => item.project_scope.project_id);

test("deleteProject conflicts on a stale revision, deletes, and answers a retry and a read with 404", async () => {
  const story = await createStory(server, { title: "Delete Novel", chapters: ["Chapter A"] });
  const other = await createProject(server, { title: "Kept Novel" });
  const foreign = await problemOf(story.as("session-b").send("deleteProject", remove(story, "1")));
  const stale = await story.send("deleteProject", remove(story, "2"));
  const listedBefore = await listed(story);

  const lost = await story.challenge("deleteProject", remove(story, "1"));
  await assert.rejects(lost.send({ fetchImpl: async (input, init) => {
    await (await story.fetchImpl(input, init)).arrayBuffer();
    throw new Error("simulated acknowledgement delivery loss");
  } }), /simulated acknowledgement delivery loss/);
  const status = async (sent: Promise<unknown>) => problemOf(sent).then(({ status, code }) => ({ status, code }));
  const gone = { status: 404, code: "resource_unavailable" };

  assert.deepEqual({
    foreign: [foreign.status, foreign.code, foreign.body.includes(USER_A)],
    stale: [stale.response.schema_id, stale.response.effect],
    listedBefore: [listedBefore.includes(story.projectId), listedBefore.includes(other.projectId)],
    retry: await status(lost.send()),
    again: await status(story.send("deleteProject", remove(story, "1"))),
    read: await status(getProject({ baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl })),
    listedAfter: (await listed(story)).filter((id) => [story.projectId, other.projectId].includes(id)),
  }, {
    foreign: [404, "resource_unavailable", false],
    stale: ["storyos.command.delete-project.response.v1", { kind: "conflicted", reason: "stale_project_revision" }],
    listedBefore: [true, true],
    retry: gone,
    again: gone,
    read: gone,
    listedAfter: [other.projectId],
  });
});

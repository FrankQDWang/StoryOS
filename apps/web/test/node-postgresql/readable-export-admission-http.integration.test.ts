// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/project-export-pinned-source-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";

import { getHumanReadableManuscriptExport, getProject,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { TestServer, USER_A, UUID_V7, addVolume, assertForeignRefused, createProject, id, problemOf,
  serverForFile, settleOnce, waitFor,
} from "../support/http-harness.ts";
import type { CommandInput, TestProject } from "../support/http-harness.ts";

// The Profile Probe of export admission. An export command is admit-only, so it has no conflict outcome.
const server = serverForFile();
const EMPTY_MANUSCRIPT = "\n";
const EMPTY_MANUSCRIPT_SHA256 = createHash("sha256").update(EMPTY_MANUSCRIPT).digest("hex");

function exportInput(project: TestProject, chapterIds?: string[]): CommandInput<"exportHumanReadableManuscript"> {
  return { request: {
    command_schema: "storyos.command.export-human-readable-manuscript.request.v1",
    export_human_readable_manuscript_input: { ...chapterIds === undefined ? {} : { chapter_ids: chapterIds },
      ...project.binding() },
  } };
}

/** Admits one export and returns its exact retry and a reader of its operation. */
async function admitted(project: TestProject, input = exportInput(project)) {
  const sent = await project.send("exportHumanReadableManuscript", input);
  if (sent.response.effect.kind !== "admitted") throw new Error("Human-readable export must admit");
  const exportId = sent.response.effect.export_id;
  const read = (fetchImpl = project.fetchImpl) => getHumanReadableManuscriptExport({ baseUrl: project.baseUrl,
    projectId: project.projectId, exportId, fetchImpl });
  return { sent, exportId, read };
}

/** Runs the Worker once at a time until the export leaves in_progress. Earlier tests can leave other export work. */
async function settled(read: () => ReturnType<typeof getHumanReadableManuscriptExport>) {
  return waitFor(async () => {
    await settleOnce();
    return read();
  }, (page) => page.status !== "in_progress", { attempts: 16, intervalMs: 0 });
}

test("exportHumanReadableManuscript admits and replays", async () => {
  const project = await createProject(server, { title: "Readable Export Novel" });
  const { sent, exportId, read } = await admitted(project);
  const { effect } = sent.response;
  assert.equal(sent.response.schema_id, "storyos.command.export-human-readable-manuscript.response.v1");
  assert.equal(sent.response.acknowledgement, "accepted");
  assert.equal("receipt" in sent.response, false);
  if (effect.kind !== "admitted") throw new Error("Human-readable export must admit");
  assert.match(exportId, UUID_V7);
  assert.equal(effect.export_profile, "storyos.readable-export.utf8-lf.v2");
  assert.match(effect.source_snapshot.snapshot_id, UUID_V7);
  assert.equal(sent.response.operation_ref?.kind, "human_readable_manuscript_export");
  const inspected = await read();
  if (inspected.status !== "in_progress") throw new Error("a new human-readable export must stay in progress");
  assert.deepEqual([inspected.export_id, inspected.export_profile, inspected.source_snapshot.snapshot_id],
    [exportId, effect.export_profile, effect.source_snapshot.snapshot_id]);
  assert.deepEqual(["manuscript_utf8" in inspected, "content_sha256" in inspected], [false, false]);
  assert.deepEqual(await sent.command.send(), { response: sent.response, body: sent.body });

  const { status, code } = await problemOf(sent.command.send({ request: exportInput(project).request }));
  assert.deepEqual({ status, code }, { status: 409, code: "idempotency_binding_conflict" });
  const unknown = await problemOf(getHumanReadableManuscriptExport({ baseUrl: project.baseUrl,
    projectId: project.projectId, exportId: id("ae99"), fetchImpl: project.fetchImpl }));
  assert.equal(unknown.status, 404);
  const foreignRead = await problemOf(read(project.as("session-b").fetchImpl));
  assert.equal(foreignRead.status, 404);
  assert.ok(!foreignRead.body.includes(USER_A));
  await assertForeignRefused(project, "exportHumanReadableManuscript", exportInput(project));
});

test("exportHumanReadableManuscript replays its first acknowledgement after later changes, settlement, and a Server restart",
  async () => {
    const project = await createProject(server, { title: "Readable Freeze Novel" });
    const { sent, read } = await admitted(project);
    assert.deepEqual([sent.response.project.title, sent.response.project.open.kind], ["Readable Freeze Novel", "empty"]);
    await addVolume(project, ["Chapter A"]);
    const renamed = await project.send("updateProject", { request: {
      command_schema: "storyos.command.update-project.request.v1",
      update_project_input: { title: "Later Readable Title", expected_project_revision: "1", ...project.binding() },
    } });
    assert.equal(renamed.response.effect.kind, "authoritative_applied");
    const later = (await getProject({ baseUrl: project.baseUrl, projectId: project.projectId,
      fetchImpl: project.fetchImpl })).project;
    assert.deepEqual([later.title, later.open.kind], ["Later Readable Title", "current_chapter"]);

    assert.deepEqual(await sent.command.send(), { response: sent.response, body: sent.body });
    assert.equal((await settled(read)).status, "ready");
    assert.deepEqual(await sent.command.send(), { response: sent.response, body: sent.body });
    await server.restart();
    assert.deepEqual(await sent.command.send(), { response: sent.response, body: sent.body });
  });

test("the in-process Worker settles an admitted human-readable export to ready", async () => {
  const worker = await TestServer.start({ STORYOS_WORKER: "1" });
  try {
    const project = await createProject(worker, { title: "Worker Novel" });
    const { sent, read } = await admitted(project);
    const ready = await waitFor(read, (page) => page.status === "ready");
    if (ready.status !== "ready") throw new Error("the Worker must settle the human-readable export");
    assert.deepEqual([ready.manuscript_utf8, ready.content_sha256], [EMPTY_MANUSCRIPT, EMPTY_MANUSCRIPT_SHA256]);
    assert.deepEqual(await sent.command.send(), { response: sent.response, body: sent.body });
    assert.equal((await read()).status, "ready");
  } finally {
    await worker.stop();
  }
});

test("exportHumanReadableManuscript writes only the selected Chapters in tree order", async () => {
  const project = await createProject(server, { title: "Selection Novel" });
  const { chapterIds: [first, second] } = await addVolume(project, ["Chapter A", "Chapter B"]);
  const { chapterIds: [third] } = await addVolume(project, ["Chapter C"], "Volume B");
  const manuscript = async (input: CommandInput<"exportHumanReadableManuscript">) => {
    const { sent, read } = await admitted(project, input);
    const page = await settled(read);
    if (page.status !== "ready") throw new Error("the export must settle to ready");
    return { sent, manuscript: page.manuscript_utf8 };
  };
  const input = exportInput(project, [third!, first!]);
  const selected = await manuscript(input);
  assert.equal(selected.manuscript, "# Volume A\n\n## Chapter A\n\n\n\n# Volume B\n\n## Chapter C\n\n\n");
  assert.equal((await manuscript(exportInput(project, [second!, third!, first!]))).manuscript,
    (await manuscript(exportInput(project))).manuscript);
  // The Server compares the values of the ids, so an id in upper case names the same Chapter.
  assert.equal((await manuscript(exportInput(project, [third!.toUpperCase()]))).manuscript,
    "# Volume B\n\n## Chapter C\n\n\n");

  assert.deepEqual(await selected.sent.command.send(), { response: selected.sent.response, body: selected.sent.body });
  // The same request with only another selection.
  const body = input.request.export_human_readable_manuscript_input;
  const changed = await problemOf(project.send("exportHumanReadableManuscript", { key: selected.sent.command.key,
    request: { ...input.request, export_human_readable_manuscript_input: { ...body, chapter_ids: [first!] } } }));
  assert.deepEqual({ status: changed.status, code: changed.code }, { status: 409, code: "idempotency_binding_conflict" });
});

// The wire form of a selection. `readable_export_tests.rs` and `admit_tests.rs` have each refused selection.
test("exportHumanReadableManuscript refuses a null selection, an id that is not a UUID, and a refused selection",
  async () => {
    const project = await createProject(server, { title: "Refused Selection Novel" });
    const { chapterIds: [first] } = await addVolume(project, ["Chapter A"]);
    const refused = [];
    for (const chapterIds of [null, ["not-a-uuid"], [first!, first!]]) {
      const { status, code } = await problemOf(project.send("exportHumanReadableManuscript",
        exportInput(project, chapterIds as string[])));
      refused.push({ status, code });
    }
    assert.deepEqual(refused, [{ status: 422, code: "invalid_request_shape" }, { status: 400, code: "invalid_request" },
      { status: 422, code: "export_selection_changed" }]);
  });

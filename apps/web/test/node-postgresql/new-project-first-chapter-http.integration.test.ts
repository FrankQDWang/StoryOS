// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/undo-latest-author-action-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { uuidV7 } from "../../src/client-identity.ts";
import * as client from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { TestProject, UUID_V7, archivedTables, authorEditInput, authorUndoInput, createChapterInput, deleteChapterInput, problemOf, serverForFile,
  settleOnce, updateChapterInput, type CommandInput, type TestServer, type TestStory } from "../support/http-harness.ts";

// The first Volume and the first Chapter of a new Project (ADR 0156).
const server: TestServer = serverForFile();
const TITLES = { volume_title: "第一卷", chapter_title: "第一章" };

/** One new Project. `send` sends the same command again with each call, and gives the answer and its text. */
function creation(title: string, first: { first_chapter?: client.FirstChapterInput } = { first_chapter: TITLES },
  projectId = uuidV7(), session = "session-a") {
  const keys = new TestProject(server, "", session);
  const key = keys.key();
  const input: client.CreateProjectInput = { title, ...first, ...keys.binding() };
  const command_schema = "storyos.command.create-project.request.v1";
  const options = () => {
    const sent = { body: "" };
    const fetchImpl: typeof fetch = async (request, init) => {
      const response = await server.fetch(session)(request, init);
      sent.body = await response.clone().text();
      return response;
    };
    return { baseUrl: server.baseUrl, fetchImpl, sent };
  };
  return { input, projectId, send: async (sentInput = input, idempotencyKey = key) => {
    const { sent, ...call } = options();
    const response = await client.createProject({ ...call, idempotencyKey, request: {
      command_schema, prospective_project_id: projectId, create_project_input: sentInput } });
    return { response, body: sent.body };
  } };
}

/** A new Project with its first Chapter, as the page makes it. */
async function newProject(title: string) {
  const created = creation(title);
  const first = await created.send();
  const { open } = first.response.project;
  if (open.kind !== "current_chapter") throw new Error("the new Project must open on its first Chapter");
  const project = new TestProject(server, created.projectId, "session-a");
  const call = { baseUrl: server.baseUrl, projectId: created.projectId, fetchImpl: project.fetchImpl };
  const tree = await client.getManuscriptTree(call);
  const story: TestStory = Object.assign(project, { volumeId: tree.volumes[0]!.volume_id,
    chapterIds: [open.current_chapter_id] });
  return { story, call, chapterId: open.current_chapter_id, created, first };
}

test("Create Project makes one Volume and one Chapter with no Author Action, and each repeat gives the first answer", async () => {
  const { story, call, chapterId, created, first } = await newProject("New Novel");
  assert.deepEqual(await created.send(), first);
  assert.equal(first.response.receipt.author_action_sequence, null);
  assert.deepEqual([first.response.receipt.authoritative_revision_ids, first.response.receipt.authoritative_commit_ids], [[], []]);
  assert.match(chapterId, UUID_V7);
  const tree = await client.getManuscriptTree(call);
  assert.deepEqual([tree.tree_revision, tree.author_undo_frontier_sequence, tree.volumes], ["1", undefined, [{
    volume_id: story.volumeId, title: "第一卷", order: "1",
    chapters: [{ chapter_id: chapterId, title: "第一章", order: "1" }] }]]);
  const session = await story.openEditorSession();
  assert.equal(session.author_undo_frontier_sequence ?? null, null);

  // The digest binds the titles, so the same key with other titles, or with none, is another command.
  const { first_chapter: _first, ...none } = created.input;
  for (const other of [none, { ...none, first_chapter: { ...TITLES, chapter_title: "序章" } }]) {
    assert.equal((await problemOf(created.send(other))).code, "idempotency_binding_conflict");
  }

  const removed = await story.send("deleteChapter", deleteChapterInput(story, chapterId, "1"));
  assert.equal(removed.response.effect.kind, "authoritative_applied");
  await server.restart();
  assert.deepEqual(await created.send(), first);
  assert.deepEqual((await client.getManuscriptTree({ ...call, baseUrl: server.baseUrl, fetchImpl: story.fetchImpl })).volumes
    .map((volume) => volume.chapters), [[]]);
});

test("Create Project with no first titles makes an empty Project", async () => {
  const created = creation("Empty Novel", {});
  assert.deepEqual((await created.send()).response.project.open, { kind: "empty" });
  const project = new TestProject(server, created.projectId, "session-a");
  assert.deepEqual((await client.getManuscriptTree({ baseUrl: server.baseUrl, projectId: created.projectId,
    fetchImpl: project.fetchImpl })).volumes, []);
});

test("Create Project refuses a first title that is empty or too long, and makes no Project", async () => {
  const projects = async () => (await client.listProjects({ baseUrl: server.baseUrl, fetchImpl: server.fetch("session-a") }))
    .projects.length;
  const before = await projects();
  for (const wrong of ["", "章".repeat(342)]) {
    for (const field of ["volume_title", "chapter_title"]) {
      const first_chapter = { ...TITLES, [field]: wrong };
      const refused = await problemOf(creation("Refused Novel", { first_chapter }).send());
      assert.deepEqual([refused.status, refused.code], [400, "invalid_request"]);
    }
  }
  assert.equal(await projects(), before);
});

test("Create Project refuses a key or a Project ID that is no UUID v7, and the Project ID of another User", async () => {
  const taken = creation("Taken Novel");
  const wrongKey = await problemOf(taken.send(undefined, "no-uuid"));
  assert.deepEqual([wrongKey.status, wrongKey.code], [400, "invalid_request"]);
  await taken.send();
  for (const [projectId, expected] of [
    ["7b0f4c1e-2d6a-4c55-9f0e-3a1b2c3d4e5f", [400, "invalid_request"]],
    [taken.projectId, [409, "project_exists"]],
  ] as const) {
    const refused = await problemOf(creation("Second Novel", {}, projectId, "session-b").send());
    assert.deepEqual([refused.status, refused.code], expected);
  }
});

type Act = (story: TestStory, chapterId: string, editorSessionId: string) => Promise<unknown>;
const acts: [string, Act][] = [
  ["the first text", async (story, chapterId, editorSessionId) => {
    const { chapter } = await client.getChapter({ baseUrl: server.baseUrl, projectId: story.projectId, chapterId,
      fetchImpl: story.fetchImpl });
    await story.send("applyAuthorEdit", authorEditInput(story, { chapterId, editorSessionId, sequence: 1,
      head: chapter.current_revision, from: 0, to: 0, text: "雨落在渡口。" }));
  }],
  ["a rename of the first Chapter", (story, id) => story.send("updateChapter", updateChapterInput(story, id, "序章", "1", "1"))],
  ["a new Chapter", (story) => story.send("createChapter", createChapterInput(story, story.volumeId, "第二章", "1"))],
  ["a delete of the first Chapter", (story, id) => story.send("deleteChapter", deleteChapterInput(story, id, "1"))],
];
test.each(acts)("the Undo of %s gives the new Project back, and the next Undo has nothing to take back", async (_name, act) => {
  const { story, call, chapterId } = await newProject("Undo To The Start Novel");
  const { editor_session_id: editorSessionId } = (await story.openEditorSession()).editor_session;
  const state = async () => {
    const { volumes } = await client.getManuscriptTree(call);
    const chapter = volumes[0]!.chapters.some((node) => node.chapter_id === chapterId)
      ? (await client.getChapter({ ...call, chapterId })).chapter.current_revision.blocks.map((block) => block.text) : null;
    return { volumes, text: chapter };
  };
  const undo = async () => story.send("undoLatestAuthorAction", authorUndoInput(story, { editorSessionId, expectedFrontier: "1",
    expectedRevisionId: (await client.getEditorSession({ ...call, editorSessionId })).base_snapshot
      .authoritative_head_revision_id }));
  const start = await state();
  await act(story, chapterId, editorSessionId);
  assert.notDeepEqual(await state(), start);
  const undone = await undo();
  if (undone.response.effect.kind !== "compensated") throw new Error("the act must go back");
  assert.equal(undone.response.effect.author_undo_frontier_sequence ?? null, null);
  assert.deepEqual(await state(), start);
  const next = await undo();
  assert.deepEqual(next.response.effect, { kind: "unavailable", reason: "no_frontier" });
  assert.deepEqual([await state(), (await client.getProject(call)).project.open],
    [start, { kind: "current_chapter", current_chapter_id: chapterId }]);
});

test("the first Chapter opens, takes its first text, and is in the statistics and the two exports", async () => {
  const { story, call, chapterId } = await newProject("First Text Novel");
  const chapter = async () => (await client.getChapter({ ...call, chapterId })).chapter;
  const readable = async () => {
    const input: CommandInput<"exportHumanReadableManuscript"> = { request: {
      command_schema: "storyos.command.export-human-readable-manuscript.request.v1",
      export_human_readable_manuscript_input: story.binding() } };
    const { effect } = (await story.send("exportHumanReadableManuscript", input)).response;
    if (effect.kind !== "admitted") throw new Error("the export must be admitted");
    await settleOnce();
    const read = await client.getHumanReadableManuscriptExport({ ...call, exportId: effect.export_id });
    if (read.status !== "ready") throw new Error("the export must be ready");
    return read.manuscript_utf8;
  };
  const characters = async () => (await client.getStatistics(call)).manuscript;
  const opened = await chapter();
  assert.deepEqual([opened.title, opened.current_revision.blocks.map((block) => block.text)], ["第一章", [""]]);
  assert.equal(await readable(), "# 第一卷\n\n## 第一章\n\n\n");
  const empty = await characters();

  const editorSessionId = (await story.openEditorSession()).editor_session.editor_session_id;
  const saved = await story.send("applyAuthorEdit", authorEditInput(story, { chapterId, editorSessionId, sequence: 1,
    head: opened.current_revision, from: 0, to: 0, text: "雨落在渡口。" }));
  assert.equal(saved.response.effect.kind, "authoritative_applied");
  assert.deepEqual((await chapter()).current_revision.blocks.map((block) => block.text), ["雨落在渡口。"]);
  assert.match(await readable(), /雨落在渡口。/u);
  assert.notDeepEqual(await characters(), empty);

  const table = await archivedTables(story);
  assert.deepEqual((table("manuscript_objects") as { object_kind: string; title: string }[])
    .map(({ object_kind, title }) => [object_kind, title]).sort(), [["chapter", "第一章"], ["volume", "第一卷"]]);
  assert.equal(table("author_action_entries").length, 1);
});

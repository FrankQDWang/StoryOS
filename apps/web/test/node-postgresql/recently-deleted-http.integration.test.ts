// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import * as client from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { authorEditInput, createStory, deleteChapterInput, serverForFile, settleOnce, type CommandInput, type TestServer }
  from "../support/http-harness.ts";

const server: TestServer = serverForFile();
const TEXT = "雨落在渡口。";

test("a restored Chapter is in the statistics and the export as before its delete", async () => {
  const story = await createStory(server, { title: "Restore Novel", chapters: ["第一章", "第二章"] });
  const [first = "", second = ""] = story.chapterIds;
  const call = { baseUrl: server.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const { chapter } = await client.getChapter({ ...call, chapterId: first });
  const editorSessionId = (await story.openEditorSession()).editor_session.editor_session_id;
  const saved = await story.send("applyAuthorEdit", authorEditInput(story, { chapterId: first, editorSessionId, sequence: 1,
    head: chapter.current_revision, from: 0, to: 0, text: TEXT }));
  assert.equal(saved.response.effect.kind, "authoritative_applied");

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
  /** What the author sees of the manuscript. */
  const manuscript = async () => {
    const tree = await client.getManuscriptTree(call);
    return { chapters: tree.volumes.flatMap((volume) => volume.chapters), characters: (await client.getStatistics(call)).manuscript,
      export: await readable(), deleted: tree.deleted?.chapters.map(({ chapter_id: id, title, character_count: count }) => [id, title, count]) };
  };
  const before = await manuscript();
  assert.deepEqual([before.chapters.length, before.export.includes(TEXT), before.deleted], [2, true, undefined]);

  const deleted = await story.send("deleteChapter", deleteChapterInput(story, first, await story.treeRevision()));
  assert.equal(deleted.response.effect.kind, "authoritative_applied");
  const without = await manuscript();
  assert.deepEqual([without.chapters.map((each) => each.chapter_id), without.export.includes(TEXT), without.deleted],
    [[second], false, [[first, "第一章", "6"]]]);
  assert.notDeepEqual(without.characters, before.characters);
  const { deleted: list } = await client.getManuscriptTree(call);
  assert.equal(list?.chapters[0]?.deleted_at, deleted.response.receipt.created_at);

  const input = async (): Promise<CommandInput<"restoreManuscriptObject">> => ({ path: { manuscriptObjectId: first }, request: {
    command_schema: "storyos.command.restore-manuscript-object.request.v1",
    restore_manuscript_object_input: { expected_tree_revision: await story.treeRevision(), ...story.binding() } } });
  const request = await input();
  const restored = await story.send("restoreManuscriptObject", request);
  assert.deepEqual(restored.response.effect, { kind: "authoritative_applied", manuscript_object_id: first, volume_id: story.volumeId,
    tree_revision: await story.treeRevision(), project_activity_position: (restored.response.effect as { project_activity_position: string })
      .project_activity_position });
  assert.deepEqual(await manuscript(), before);
  // The delete opened the second Chapter, and the restore keeps it open.
  assert.deepEqual(restored.response.project.open, { kind: "current_chapter", current_chapter_id: second });
  // Another tab restores it too. Its tree revision is the one from before the first restore.
  assert.deepEqual((await story.send("restoreManuscriptObject", request)).response.effect, { kind: "no_effect", reason: "not_removed" });
});

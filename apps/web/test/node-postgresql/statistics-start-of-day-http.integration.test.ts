// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "vitest";

import * as client from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { authorEditInput, authorUndoInput, createChapterInput, createStory, deleteChapterInput, problemOf, serverForFile, setCurrentChapterInput,
  updateChapterInput, type CommandInput, type TestServer } from "../support/http-harness.ts";

const server: TestServer = serverForFile();

test("getStatistics gives the count of the manuscript at each earlier instant, after each kind of change", async () => {
  /** Each instant between two acts, with the act before it and the count at that time. */
  const noted: { act: string; at: number; count: string }[] = [];
  const note = async (act: string, count: string) => {
    // The clock of the browser has milliseconds, and the clock of the store has parts of them.
    await wait(5);
    noted.push({ act, at: Date.now(), count });
    await wait(5);
  };
  await note("before the Project", "0");
  const story = await createStory(server, { title: "Day Novel", chapters: ["第一章", "第二章"] });
  const [first, second] = story.chapterIds as [string, string];
  const call = { baseUrl: server.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const { editor_session: { editor_session_id: editorSessionId } } = await story.openEditorSession();
  const head = async (chapterId: string) => (await client.getChapter({ ...call, chapterId })).chapter.current_revision;
  const count = async () => (await client.getStatistics(call)).manuscript.character_count;
  const open = async (chapterId: string, expectedCurrentChapterId: string) => story.send("setCurrentChapter",
    setCurrentChapterInput(story, editorSessionId, { chapterId, expectedCurrentChapterId,
      expectedTargetRevisionId: (await head(chapterId)).revision_id }));
  let sequence = 0;
  const save = async (chapterId: string, from: number, to: number, text: string) => story.send("applyAuthorEdit",
    authorEditInput(story, { chapterId, editorSessionId, sequence: sequence += 1, head: await head(chapterId), from, to, text }));
  type Settled = { response: { effect: { kind: string }; receipt: { author_action_sequence: string | null } } };
  const undo = async ({ response }: Settled) => story.send("undoLatestAuthorAction", authorUndoInput(story, { editorSessionId,
    expectedFrontier: response.receipt.author_action_sequence ?? "", expectedRevisionId: (await head(first)).revision_id }));
  const remove = async () => story.send("deleteChapter", deleteChapterInput(story, second, await story.treeRevision()));
  const restore = async () => {
    const input: CommandInput<"restoreManuscriptObject"> = { path: { manuscriptObjectId: second }, request: {
      command_schema: "storyos.command.restore-manuscript-object.request.v1",
      restore_manuscript_object_input: { expected_tree_revision: await story.treeRevision(), ...story.binding() } } };
    return story.send("restoreManuscriptObject", input);
  };
  const create = async () => story.send("createChapter", createChapterInput(story, story.volumeId, "第三章", await story.treeRevision()));
  const rename = async () => story.send("updateChapter", updateChapterInput(story, second, "渡口", "1", await story.treeRevision()));
  const act = async <Result extends Settled>(name: string, run: () => Promise<Result>) => {
    const settled = await run();
    assert.ok(["authoritative_applied", "compensated"].includes(settled.response.effect.kind), name);
    await note(name, await count());
    return settled;
  };

  await note("the empty Chapters", await count());
  await open(second, first);
  await act("a text of the second Chapter", () => save(second, 0, 0, "雨落在渡口。"));
  await open(first, second);
  await act("a text of the first Chapter", () => save(first, 0, 0, "林舟走了。"));
  await act("a shorter text", () => save(first, 0, 2, ""));
  const removed = await act("a delete", remove);
  await act("the Undo of the delete", () => undo(removed));
  await act("a second delete", remove);
  const restored = await act("a restore", restore);
  await act("the Undo of the restore", () => undo(restored));
  await act("a second restore", restore);
  const created = await act("a new Chapter", create);
  await act("the Undo of the new Chapter", () => undo(created));
  await act("a new title and place", rename);
  await open(second, first);
  await act("a text after the new place", () => save(second, 0, 0, "夜"));

  assert.deepEqual(noted.map((instant) => instant.count),
    ["0", "0", "6", "11", "9", "3", "9", "3", "9", "3", "9", "9", "9", "9", "10"]);
  const read = await Promise.all(noted.map(async ({ act, at }) => ({ act, at,
    count: (await client.getStatistics({ ...call, startOfDay: String(at) })).character_count_at_start_of_day })));
  assert.deepEqual(read, noted);

  assert.equal((await client.getStatistics(call)).character_count_at_start_of_day, null);
  const refused = await problemOf(client.getStatistics({ ...call, startOfDay: "2027-01-01T00:00:00Z" }));
  assert.deepEqual([refused.status, refused.code], [400, "invalid_request"]);
});

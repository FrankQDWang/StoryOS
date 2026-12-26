// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/update-chapter-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { activityStream, getChapter, getEditorSession, getManuscriptTree, getProject,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { UUID_V7, appliedVolume, assertForeignRefused, createStory, createVolumeInput, deleteChapterInput,
  deleteVolumeInput, problemOf, serverForFile } from "../support/http-harness.ts";
import type { CommandInput, TestProject, TestStory } from "../support/http-harness.ts";

// The Profile Probe of the ChapterSelection settlement profile.
const server = serverForFile();
const MISSING_CHAPTER = "018f0000-0000-7001-8000-00000000ffff";
const WRONG_HEAD = "018f0000-0000-7001-8000-00000000fffe";

function select(story: TestProject, editorSessionId: string, options: {
  chapterId: string; expectedCurrentChapterId: string; expectedTargetRevisionId: string;
}): CommandInput<"setCurrentChapter"> {
  return { request: {
    command_schema: "storyos.command.set-current-chapter.request.v1",
    set_current_chapter_input: {
      chapter_id: options.chapterId,
      expected_current_chapter_id: options.expectedCurrentChapterId,
      expected_target_revision_id: options.expectedTargetRevisionId,
      editor_session_id: editorSessionId,
      ...story.binding(),
    },
  } };
}

/** A Project with Chapters A and B, a writer Editor Session, and the Head Revision of each Chapter. */
async function twoChapterStory(title: string) {
  const story = await createStory(server, { title, chapters: ["Chapter A", "Chapter B"] });
  const session = await story.openEditorSession();
  const [chapterA = "", chapterB = ""] = story.chapterIds;
  const head = async (chapterId: string) => (await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
    chapterId, fetchImpl: story.fetchImpl })).chapter.current_revision.revision_id;
  return { story, editorSessionId: session.editor_session.editor_session_id, chapterA, chapterB,
    revisionA: await head(chapterA), revisionB: await head(chapterB) };
}

async function openProject(story: TestStory) {
  return (await getProject({ baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl })).project;
}

test("setCurrentChapter applies, replays, refuses, and conflicts", async () => {
  const { story, editorSessionId, chapterA, chapterB, revisionB } = await twoChapterStory("Current Probe Novel");
  const toB = { chapterId: chapterB, expectedCurrentChapterId: chapterA, expectedTargetRevisionId: revisionB };
  const applied = await story.send("setCurrentChapter", select(story, editorSessionId, toB));
  const { effect, receipt } = applied.response;
  assert.equal(applied.response.schema_id, "storyos.command.set-current-chapter.response.v1");
  assert.deepEqual([receipt.command_kind, receipt.result, receipt.author_action_sequence, receipt.authoritative_commit_ids],
    ["setCurrentChapter", "authoritative_applied", "4", []]);
  if (effect.kind !== "authoritative_applied") throw new Error("Set Current Chapter must apply");
  assert.equal(effect.current_chapter_id, chapterB);
  assert.match(effect.base_snapshot_id, UUID_V7);
  assert.deepEqual(applied.response.project.open, { kind: "current_chapter", current_chapter_id: chapterB });
  assert.deepEqual(await applied.command.send(), { response: applied.response, body: applied.body });
  assert.deepEqual((await openProject(story)).open, { kind: "current_chapter", current_chapter_id: chapterB });
  const editor = await getEditorSession({ baseUrl: story.baseUrl, projectId: story.projectId, editorSessionId,
    fetchImpl: story.fetchImpl });
  assert.deepEqual([editor.base_snapshot.chapter_id, editor.base_snapshot.authoritative_head_revision_id],
    [chapterB, revisionB]);

  const changed = select(story, editorSessionId, { ...toB, expectedTargetRevisionId: WRONG_HEAD });
  const { status, code } = await problemOf(applied.command.send({ request: changed.request }));
  assert.deepEqual({ status, code }, { status: 409, code: "idempotency_binding_conflict" });

  const stale = await story.send("setCurrentChapter", select(story, editorSessionId,
    { chapterId: chapterA, expectedCurrentChapterId: chapterA, expectedTargetRevisionId: revisionB }));
  assert.deepEqual(stale.response.effect, { kind: "conflicted", reason: "stale_current_chapter" });
  assert.equal(stale.response.receipt.author_action_sequence, null);
  const wrongHead = await story.send("setCurrentChapter", select(story, editorSessionId,
    { chapterId: chapterA, expectedCurrentChapterId: chapterB, expectedTargetRevisionId: WRONG_HEAD }));
  assert.deepEqual(wrongHead.response.effect, { kind: "conflicted", reason: "wrong_target_head" });
  const already = await story.send("setCurrentChapter", select(story, editorSessionId,
    { chapterId: chapterB, expectedCurrentChapterId: chapterB, expectedTargetRevisionId: revisionB }));
  assert.deepEqual(already.response.effect, { kind: "no_effect", reason: "already_current" });
  const missing = await story.send("setCurrentChapter", select(story, editorSessionId,
    { ...toB, chapterId: MISSING_CHAPTER, expectedCurrentChapterId: chapterB }));
  assert.deepEqual(missing.response.effect, { kind: "refused", reason: "invalid_chapter_join" });
  await assertForeignRefused(story, "setCurrentChapter", select(story, editorSessionId, toB));
});

test("setCurrentChapter replays its first acknowledgement after later changes and a Server restart", async () => {
  const { story, editorSessionId, chapterA, chapterB, revisionA, revisionB } = await twoChapterStory("Current Freeze Novel");
  const first = await story.send("setCurrentChapter", select(story, editorSessionId,
    { chapterId: chapterB, expectedCurrentChapterId: chapterA, expectedTargetRevisionId: revisionB }));
  assert.deepEqual([first.response.project.title, first.response.project.open],
    ["Current Freeze Novel", { kind: "current_chapter", current_chapter_id: chapterB }]);

  const back = await story.send("setCurrentChapter", select(story, editorSessionId,
    { chapterId: chapterA, expectedCurrentChapterId: chapterB, expectedTargetRevisionId: revisionA }));
  assert.equal(back.response.effect.kind, "authoritative_applied");
  const renamed = await story.send("updateProject", { request: {
    command_schema: "storyos.command.update-project.request.v1",
    update_project_input: { title: "Later Current Title", expected_project_revision: "1", ...story.binding() },
  } });
  assert.equal(renamed.response.effect.kind, "authoritative_applied");
  const later = await openProject(story);
  assert.deepEqual([later.title, later.open], ["Later Current Title", { kind: "current_chapter", current_chapter_id: chapterA }]);

  assert.deepEqual(await first.command.send(), { response: first.response, body: first.body });
  await server.restart();
  assert.deepEqual(await first.command.send(), { response: first.response, body: first.body });
});

test("deleteChapter removes a Chapter, honors deletion, and selects next then previous then empty", async () => {
  const story = await createStory(server, { title: "Delete Novel", chapters: ["Chapter A", "Chapter B", "Chapter C"] });
  const { baseUrl, projectId, fetchImpl } = story;
  const [chapterAId = "", chapterBId = "", chapterCId = ""] = story.chapterIds;
  const session = await story.openEditorSession();
  assert.equal(session.base_snapshot.chapter_id, chapterAId);
  // A second Editor Session of the Project (ADR 0107). A deletion of the Chapter of a base moves that base.
  const other = await story.openEditorSession();

  const removedB = (await story.send("deleteChapter", deleteChapterInput(story, chapterBId, "5"))).response;
  assert.equal(removedB.effect.kind, "authoritative_applied");
  assert.equal(removedB.receipt.command_kind, "deleteChapter");
  assert.match(removedB.command_id, UUID_V7);
  assert.equal(removedB.project.open.kind, "current_chapter");
  if (removedB.project.open.kind === "current_chapter") {
    assert.equal(removedB.project.open.current_chapter_id, chapterAId);
  }
  const treeAfterB = await getManuscriptTree({ baseUrl, projectId, fetchImpl });
  assert.deepEqual(
    treeAfterB.volumes[0]?.chapters.map((chapter) => chapter.title),
    ["Chapter A", "Chapter C"],
  );
  assert.equal((await problemOf(getChapter({ baseUrl, projectId, chapterId: chapterBId, fetchImpl }))).status, 404);

  const removedA = (await story.send("deleteChapter", deleteChapterInput(story, chapterAId, "6"))).response;
  assert.equal(removedA.effect.kind, "authoritative_applied");
  assert.equal(removedA.project.open.kind, "current_chapter");
  if (removedA.project.open.kind === "current_chapter") {
    assert.equal(removedA.project.open.current_chapter_id, chapterCId);
  }
  const headC = (await getChapter({ baseUrl, projectId, chapterId: chapterCId, fetchImpl })).chapter.current_revision;
  const bases = await Promise.all([session, other].map(async (opened) => (await getEditorSession({ baseUrl, projectId,
    editorSessionId: opened.editor_session.editor_session_id, fetchImpl })).base_snapshot));
  assert.deepEqual(bases.map((base) => [base.chapter_id, base.authoritative_head_revision_id]),
    [[chapterCId, headC.revision_id], [chapterCId, headC.revision_id]]);
  assert.notEqual(bases[0]?.snapshot_id, bases[1]?.snapshot_id);
  // Each base names a canonical Snapshot, so a browser with no stored Activity cursor starts the stream from it.
  for (const base of bases) {
    assert.equal(await activityStream({ baseUrl, projectId, snapshotId: base.snapshot_id,
      protocolRelease: "storyos.public.release.1", fetchImpl }), "");
  }

  const removedC = (await story.send("deleteChapter", deleteChapterInput(story, chapterCId, "7"))).response;
  assert.equal(removedC.effect.kind, "authoritative_applied");
  assert.equal(removedC.project.open.kind, "empty");
  const treeEmpty = await getManuscriptTree({ baseUrl, projectId, fetchImpl });
  assert.deepEqual(treeEmpty.volumes[0]?.chapters, []);
  const project = await getProject({ baseUrl, projectId, fetchImpl });
  assert.equal(project.project.open.kind, "empty");

  const already = (await story.send("deleteChapter", deleteChapterInput(story, chapterCId, "8"))).response;
  assert.equal(already.effect.kind, "no_effect");
  if (already.effect.kind === "no_effect") {
    assert.equal(already.effect.reason, "already_removed");
  }

  const stale = (await story.send("deleteChapter", deleteChapterInput(story, chapterAId, "7"))).response;
  assert.equal(stale.effect.kind, "conflicted");

  const foreign = await problemOf(story.as("session-b").send("deleteChapter", deleteChapterInput(story, chapterAId, "8")));
  assert.equal(foreign.status, 404);
});

test("a deletion keeps the base of each Editor Session whose Chapter stays, and its next Author Edit applies",
  async () => {
    const story = await createStory(server, { title: "Delete Keep Novel",
      chapters: ["Chapter A", "Chapter B", "Chapter C"] });
    const { baseUrl, projectId, fetchImpl } = story;
    const [chapterA = "", chapterB = "", chapterC = ""] = story.chapterIds;
    const onA = await story.openEditorSession();
    const onB = await story.openEditorSession();
    const revisionB = (await getChapter({ baseUrl, projectId, chapterId: chapterB, fetchImpl }))
      .chapter.current_revision.revision_id;
    // The second tab makes B current and deletes C. The first tab stays on A (ADR 0107).
    const selected = await story.send("setCurrentChapter", select(story, onB.editor_session.editor_session_id,
      { chapterId: chapterB, expectedCurrentChapterId: chapterA, expectedTargetRevisionId: revisionB }));
    assert.equal(selected.response.effect.kind, "authoritative_applied");
    const base = async (opened: typeof onA) => (await getEditorSession({ baseUrl, projectId,
      editorSessionId: opened.editor_session.editor_session_id, fetchImpl })).base_snapshot;
    const before = [await base(onA), await base(onB)];
    const removed = await story.send("deleteChapter", deleteChapterInput(story, chapterC, await story.treeRevision()));
    assert.equal(removed.response.effect.kind, "authoritative_applied");
    assert.deepEqual([await base(onA), await base(onB)], before);
    // A Volume deletion applies only to a Volume with no active Chapter, so it moves no base.
    const volume = appliedVolume((await story.send("createVolume",
      createVolumeInput(story, "Volume Empty", await story.treeRevision()))).response);
    const removedVolume = await story.send("deleteVolume",
      deleteVolumeInput(story, volume.volume_id, await story.treeRevision()));
    assert.equal(removedVolume.response.effect.kind, "authoritative_applied");
    assert.deepEqual([await base(onA), await base(onB)], before);

    const edit = await story.send("applyAuthorEdit", { request: {
      command_schema: "storyos.command.apply-author-edit.request.v2", ...story.binding(),
      editor_session_id: onA.editor_session.editor_session_id, chapter_id: chapterA,
      expected_authoritative_revision_id: onA.base_snapshot.authoritative_head_revision_id,
      expected_proposal_head_revision_ids: [], target_refs: onA.base_snapshot.target_refs,
      observed_ownership_partition: "authoritative", editor_contract_revision: "storyos.editor-contract.release-1.v3",
      undo_group_id: story.key(), completed_intent_record_id: story.key(), local_intent_sequence: "1",
      author_edit_units: [{ normalized_primitives: [{ kind: "replace_block_selection",
        manuscript_block_id: onA.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 0, to: 0, text: "甲" }],
        selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 0, to: 0 } }],
    } });
    assert.equal(edit.response.effect.kind, "authoritative_applied");
  });

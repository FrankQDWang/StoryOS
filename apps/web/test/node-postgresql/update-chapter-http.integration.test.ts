// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/acceptance-refusal-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { getChapter, getEditorSession, getManuscriptTree, getProject, listChapterOpenProposals, searchManuscript,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { UUID_V7, addVolume, appliedVolume, assertForeignRefused, authorEditInput, authorUndoInput, createChapterInput, createProject,
  createStory, createVolumeInput, deleteVolumeInput, drainLeftoverWork, openProposal, problemOf, serverForFile, updateChapterInput, updateVolumeInput,
} from "../support/http-harness.ts";
import type { TestStory } from "../support/http-harness.ts";
import { uuidV7 } from "../../src/client-identity.ts";

// The Profile Probe of the Structural settlement profile.
const server = serverForFile();
const MISSING_CHAPTER = "018f0000-0000-7001-8000-00000000ffff";
const MISSING_VOLUME = "018f0000-0000-7001-8000-00000000ffff";

async function openProject(story: TestStory) {
  return (await getProject({ baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl })).project;
}

test("updateChapter applies, replays, refuses, and conflicts", async () => {
  const story = await createStory(server, { title: "Chapter Probe Novel", chapters: ["Chapter A", "Chapter B"] });
  const [chapterId = ""] = story.chapterIds;
  const applied = await story.send("updateChapter", updateChapterInput(story, chapterId, "Chapter B", "2", "4"));
  const { effect, receipt } = applied.response;
  assert.equal(applied.response.schema_id, "storyos.command.update-chapter.response.v1");
  assert.deepEqual([receipt.command_kind, receipt.result, receipt.author_action_sequence],
    ["updateChapter", "authoritative_applied", "4"]);
  assert.equal(receipt.authoritative_commit_ids.length, 1);
  assert.match(receipt.authoritative_commit_ids[0] ?? "", UUID_V7);
  if (effect.kind !== "authoritative_applied") throw new Error("Update Chapter must apply");
  assert.match(effect.project_activity_position, /^[1-9][0-9]*$/);
  assert.deepEqual(effect, { kind: "authoritative_applied", chapter_id: chapterId, title: "Chapter B", order: "2",
    tree_revision: "5", project_activity_position: effect.project_activity_position });
  assert.deepEqual(applied.response.project.open, { kind: "current_chapter", current_chapter_id: chapterId });
  assert.deepEqual(await applied.command.send(), { response: applied.response, body: applied.body });

  const changed = updateChapterInput(story, chapterId, "Changed Retry", "2", "5");
  const { status, code } = await problemOf(applied.command.send({ request: changed.request }));
  assert.deepEqual({ status, code }, { status: 409, code: "idempotency_binding_conflict" });

  const stale = await story.send("updateChapter", updateChapterInput(story, chapterId, "Chapter B", "2", "4"));
  assert.deepEqual(stale.response.effect, { kind: "conflicted", reason: "stale_tree_revision" });
  assert.deepEqual([stale.response.receipt.authoritative_commit_ids, stale.response.receipt.author_action_sequence],
    [[], null]);
  const unchanged = await story.send("updateChapter", updateChapterInput(story, chapterId, "Chapter B", "2", "5"));
  assert.deepEqual(unchanged.response.effect, { kind: "no_effect", reason: "unchanged" });
  const invalidOrder = await story.send("updateChapter", updateChapterInput(story, chapterId, "Chapter B", "3", "5"));
  assert.deepEqual(invalidOrder.response.effect, { kind: "refused", reason: "invalid_order" });
  const missing = await story.send("updateChapter", updateChapterInput(story, MISSING_CHAPTER, "Chapter B", "1", "5"));
  assert.deepEqual(missing.response.effect, { kind: "refused", reason: "invalid_chapter_join" });
  assert.equal((await problemOf(story.send("updateChapter", updateChapterInput(story, chapterId, "", "2", "5")))).status, 400);
  await assertForeignRefused(story, "updateChapter", updateChapterInput(story, chapterId, "Stolen Chapter", "1", "5"));
});

test("updateChapter moves a Chapter with its text, its open Proposal, and its search matches, and an Undo takes it back", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Move Novel", chapters: ["Chapter A", "Chapter B"], assistance: true });
  const [chapterId = ""] = story.chapterIds;
  const { baseUrl, projectId, fetchImpl, volumeId: volumeA } = story;
  const session = await story.openEditorSession();
  const editorSessionId = session.editor_session.editor_session_id;
  const chapter = async () => (await getChapter({ baseUrl, projectId, chapterId, fetchImpl })).chapter;
  const typed = await story.send("applyAuthorEdit", authorEditInput(story, { chapterId, editorSessionId, sequence: 1,
    head: (await chapter()).current_revision, from: 0, to: 0, text: "渡口的船" }));
  assert.equal(typed.response.effect.kind, "authoritative_applied");
  await openProposal(story);
  const { volumeId: volumeB } = await addVolume(story, ["Chapter C"], "Volume B");
  const tree = () => getManuscriptTree({ baseUrl, projectId, fetchImpl });
  const outline = async () => (await tree()).volumes.map((volume) => [volume.title,
    volume.chapters.map(({ title, order }) => [title, order])]);
  const content = async () => ({ chapter: await chapter(),
    proposals: (await listChapterOpenProposals({ baseUrl, projectId, chapterId, fetchImpl })).proposals,
    matches: (await searchManuscript({ baseUrl, projectId, fetchImpl, request: { schema_id: "storyos.query.manuscript-search.request.v1",
      selection: "manuscript", query_text: "渡口", required_watermark: null } })).items });
  const before = { content: await content(), outline: await outline() };
  assert.deepEqual([before.content.proposals.length, before.content.matches.length], [1, 1]);
  const move = async (volumeId: unknown, order = "2") => {
    const input = updateChapterInput(story, chapterId, "Chapter A", order, (await tree()).tree_revision);
    Object.assign(input.request.update_chapter_input, { volume_id: volumeId });
    return input;
  };

  const foreign = await createStory(server, { title: "Other Novel" });
  const { response: { effect: gone } } = await story.send("createVolume", createVolumeInput(story, "Gone", (await tree()).tree_revision));
  assert.ok(gone.kind === "authoritative_applied");
  await story.send("deleteVolume", deleteVolumeInput(story, gone.volume_id, (await tree()).tree_revision));
  for (const [volumeId, order, reason] of [[MISSING_VOLUME, "1", "invalid_volume_join"], [gone.volume_id, "1", "invalid_volume_join"],
    [foreign.volumeId, "1", "invalid_volume_join"], [volumeB, "3", "invalid_order"]] as const) {
    const { response } = await story.send("updateChapter", await move(volumeId, order));
    assert.deepEqual(response.effect, { kind: "refused", reason });
  }
  const wrongForms: unknown[][] = [];
  for (const wrong of ["no-uuid", null]) {
    const { status, code } = await problemOf(story.send("updateChapter", await move(wrong)));
    wrongForms.push([status, code]);
  }
  assert.deepEqual(wrongForms, [[400, "invalid_request"], [422, "invalid_request_shape"]]);
  assert.deepEqual({ content: await content(), outline: await outline() }, before);

  const moved = await story.send("updateChapter", await move(volumeB));
  assert.equal(moved.response.effect.kind, "authoritative_applied");
  const after = [["Volume A", [["Chapter B", "1"]]], ["Volume B", [["Chapter C", "1"], ["Chapter A", "2"]]]];
  assert.deepEqual({ content: await content(), outline: await outline() }, { ...before, outline: after });
  assert.deepEqual(await moved.command.send(), { response: moved.response, body: moved.body });
  assert.deepEqual(await outline(), after);

  const frontier = (await getEditorSession({ baseUrl, projectId, editorSessionId, fetchImpl })).author_undo_frontier_sequence ?? "";
  assert.equal(frontier, moved.response.receipt.author_action_sequence);
  const undone = await story.send("undoLatestAuthorAction", authorUndoInput(story, { expectedFrontier: frontier,
    expectedRevisionId: before.content.chapter.current_revision.revision_id, editorSessionId }));
  assert.equal(undone.response.effect.kind, "authoritative_applied");
  assert.deepEqual({ content: await content(), outline: await outline() }, before);
  assert.equal((await tree()).volumes[0]?.volume_id, volumeA);
});

test("updateChapter replays its first acknowledgements after later changes and a Server restart", async () => {
  const story = await createStory(server, { title: "Chapter Freeze Novel", chapters: ["Chapter A", "Chapter B"] });
  const [chapterA = "", chapterB = ""] = story.chapterIds;
  const session = await story.openEditorSession();
  const applied = await story.send("updateChapter", updateChapterInput(story, chapterA, "Chapter A Renamed", "1", "4"));
  const unchanged = await story.send("updateChapter", updateChapterInput(story, chapterA, "Chapter A Renamed", "1", "5"));
  const stale = await story.send("updateChapter", updateChapterInput(story, chapterA, "Stale Chapter", "1", "3"));
  assert.deepEqual([applied, unchanged, stale].map(({ response }) =>
    [response.receipt.result, response.project.title, response.project.open]),
  [
    ["authoritative_applied", "Chapter Freeze Novel", { kind: "current_chapter", current_chapter_id: chapterA }],
    ["no_effect", "Chapter Freeze Novel", { kind: "current_chapter", current_chapter_id: chapterA }],
    ["conflicted", "Chapter Freeze Novel", { kind: "current_chapter", current_chapter_id: chapterA }],
  ]);

  const openedB = await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId, chapterId: chapterB,
    fetchImpl: story.fetchImpl });
  const switched = await story.send("setCurrentChapter", { request: {
    command_schema: "storyos.command.set-current-chapter.request.v1",
    set_current_chapter_input: { chapter_id: chapterB, expected_current_chapter_id: chapterA,
      expected_target_revision_id: openedB.chapter.current_revision.revision_id,
      editor_session_id: session.editor_session.editor_session_id, ...story.binding() },
  } });
  assert.equal(switched.response.effect.kind, "authoritative_applied");
  const renamed = await story.send("updateProject", { request: {
    command_schema: "storyos.command.update-project.request.v1",
    update_project_input: { title: "Later Chapter Title", expected_project_revision: "1", ...story.binding() },
  } });
  assert.equal(renamed.response.effect.kind, "authoritative_applied");
  const later = await openProject(story);
  assert.deepEqual([later.title, later.open], ["Later Chapter Title", { kind: "current_chapter", current_chapter_id: chapterB }]);

  for (const first of [applied, unchanged, stale]) {
    assert.deepEqual(await first.command.send(), { response: first.response, body: first.body });
  }
  await server.restart();
  assert.deepEqual(await applied.command.send(), { response: applied.response, body: applied.body });
});

test("createChapter places a new Chapter atomically beside its exact live anchor", async () => {
  const project = await createProject(server, { title: "Chapter placement" });
  const { baseUrl, projectId, fetchImpl } = project;
  const volume = await project.send("createVolume", createVolumeInput(project, "Volume", "1"));
  assert.ok(volume.response.effect.kind === "authoritative_applied");
  const volumeId = volume.response.effect.volume_id;
  const tree = () => getManuscriptTree({ baseUrl, projectId, fetchImpl })
    .then(({ correlation_id: _correlationId, ...facts }) => facts);
  const add = async (title: string, placement?: { kind: "before" | "after"; chapter_id: string }) => {
    const input = createChapterInput(project, volumeId, title, (await tree()).tree_revision);
    if (placement !== undefined) Object.assign(input.request.create_chapter_input, { placement });
    return { input, ...await project.send("createChapter", input) };
  };
  const first = await add("First");
  assert.ok(first.response.effect.kind === "authoritative_applied");
  const firstId = first.response.effect.chapter_id;
  const source = await getChapter({ baseUrl, projectId, chapterId: firstId, fetchImpl });
  const last = await add("Last");
  assert.ok(last.response.effect.kind === "authoritative_applied");
  const before = await add("Before last", { kind: "before", chapter_id: last.response.effect.chapter_id });
  assert.ok(before.response.effect.kind === "authoritative_applied");
  assert.equal(before.response.effect.order, "2");
  const after = await add("After first", { kind: "after", chapter_id: firstId });
  assert.ok(after.response.effect.kind === "authoritative_applied");
  assert.equal(after.response.effect.order, "2");
  const placed = await tree();
  assert.deepEqual(placed.volumes[0]?.chapters.map((chapter) => [chapter.title, chapter.order]),
    [["First", "1"], ["After first", "2"], ["Before last", "3"], ["Last", "4"]]);
  const replay = (await before.command.send()).response;
  assert.deepEqual(replay, before.response);
  assert.deepEqual(await tree(), placed);
  const preserved = await getChapter({ baseUrl, projectId, chapterId: firstId, fetchImpl });
  assert.deepEqual(preserved.chapter, source.chapter);
  assert.deepEqual((await getProject({ baseUrl, projectId, fetchImpl })).project, first.response.project);
  for (const anchor of [MISSING_VOLUME, volumeId]) {
    const refused = await add("Invalid anchor", { kind: "before", chapter_id: anchor });
    assert.deepEqual(refused.response.effect, { kind: "refused", reason: "invalid_placement" });
    assert.deepEqual(await tree(), placed);
  }
  const otherVolume = await project.send("createVolume", createVolumeInput(project, "Other Volume", placed.tree_revision));
  assert.ok(otherVolume.response.effect.kind === "authoritative_applied");
  const foreignAnchor = createChapterInput(project, otherVolume.response.effect.volume_id, "Wrong Volume anchor",
    (await tree()).tree_revision);
  Object.assign(foreignAnchor.request.create_chapter_input, { placement: { kind: "after", chapter_id: firstId } });
  const unchanged = await tree();
  const foreign = await project.send("createChapter", foreignAnchor);
  assert.deepEqual(foreign.response.effect, { kind: "refused", reason: "invalid_placement" });
  assert.deepEqual(await tree(), unchanged);
  const stale = await project.send("createChapter", { request: before.input.request, path: before.input.path });
  assert.deepEqual(stale.response.effect, { kind: "conflicted", reason: "stale_tree_revision" });
  assert.deepEqual(await tree(), unchanged);
});

test("a create gives back the IDs of the page, and refuses a used ID and a wrong form", async () => {
  const project = await createProject(server, { title: "Page IDs Novel" });
  const { baseUrl, projectId, fetchImpl } = project;
  // A wrong form is not of the type of the contract.
  const volume = (volume_id: unknown, revision: string) => {
    const input = createVolumeInput(project, "Volume", revision);
    Object.assign(input.request.create_volume_input, { volume_id });
    return input;
  };
  const chapter = (volumeId: string, identity: unknown, revision: string) => {
    const input = createChapterInput(project, volumeId, "Chapter", revision);
    Object.assign(input.request.create_chapter_input, { identity });
    return input;
  };
  const refused = async (call: Promise<unknown>) => {
    const { status, code } = await problemOf(call);
    return [status, code];
  };
  const [volumeId, chapter_id, first_block_id, other] = [uuidV7(), uuidV7(), uuidV7(), uuidV7()];
  const identity = { chapter_id, first_block_id };

  const volumeInput = volume(volumeId, "1");
  const createdVolume = await project.send("createVolume", volumeInput);
  assert.equal(appliedVolume(createdVolume.response).volume_id, volumeId);
  const chapterInput = chapter(volumeId, identity, "2");
  const createdChapter = await project.send("createChapter", chapterInput);
  assert.ok(createdChapter.response.effect.kind === "authoritative_applied");
  assert.equal(createdChapter.response.effect.chapter_id, chapter_id);
  const { current_revision } = (await getChapter({ baseUrl, projectId, chapterId: chapter_id, fetchImpl })).chapter;
  assert.deepEqual(current_revision.blocks.map((block) => block.manuscript_block_id), [first_block_id]);

  // The digest covers each ID, so the same key and the same body with one other ID is another command.
  const another = [409, "idempotency_binding_conflict"];
  const { create_volume_input, ...volumeRequest } = volumeInput.request;
  assert.deepEqual(await refused(createdVolume.command.send({ request: { ...volumeRequest,
    create_volume_input: { ...create_volume_input, volume_id: other } } })), another);
  const { create_chapter_input, ...chapterRequest } = chapterInput.request;
  for (const changed of [{ chapter_id: other }, { first_block_id: other }]) {
    assert.deepEqual(await refused(createdChapter.command.send({ request: { ...chapterRequest,
      create_chapter_input: { ...create_chapter_input, identity: { ...identity, ...changed } } } })), another);
  }

  const inUse = [409, "identity_exists"];
  assert.deepEqual(await refused(project.send("createVolume", volume(volumeId, "3"))), inUse);
  assert.deepEqual(await refused(project.send("createChapter", chapter(volumeId, identity, "3"))), inUse);

  const wrongId = [400, "invalid_request"];
  for (const wrong of ["no-uuid", other.toUpperCase(), "018f0000-0000-4001-8000-000000000001",
    "018f0000-0000-7001-0000-000000000001"]) {
    assert.deepEqual(await refused(project.send("createVolume", volume(wrong, "3"))), wrongId, wrong);
    for (const changed of [{ chapter_id: wrong }, { first_block_id: wrong }]) {
      const given = { chapter_id: other, first_block_id: other, ...changed };
      assert.deepEqual(await refused(project.send("createChapter", chapter(volumeId, given, "3"))), wrongId, JSON.stringify(given));
    }
  }
  // The contract does not have these shapes.
  const wrongShape = [422, "invalid_request_shape"];
  assert.deepEqual(await refused(project.send("createVolume", volume(null, "3"))), wrongShape);
  for (const given of [null, { chapter_id: other }, { first_block_id: other }]) {
    assert.deepEqual(await refused(project.send("createChapter", chapter(volumeId, given, "3"))), wrongShape, JSON.stringify(given));
  }
});

test("a zero expected Tree Revision or a zero order is an invalid request", async () => {
  const owned = await createProject(server, { title: "Zero Novel" });
  const invalidRequest = async (call: Promise<unknown>) => {
    const { status, code } = await problemOf(call);
    assert.deepEqual({ status, code }, { status: 400, code: "invalid_request" });
  };
  await invalidRequest(owned.send("createVolume", createVolumeInput(owned, "Volume Zero", "0")));
  const volume = await owned.send("createVolume", createVolumeInput(owned, "Volume A", "1"));
  if (volume.response.effect.kind !== "authoritative_applied") throw new Error("Create Volume must apply");
  await invalidRequest(owned.send("updateVolume",
    updateVolumeInput(owned, volume.response.effect.volume_id, "Volume A", "0", "2")));
  const tree = await getManuscriptTree({ baseUrl: owned.baseUrl, projectId: owned.projectId, fetchImpl: owned.fetchImpl });
  assert.equal(tree.tree_revision, "2");
});

test("deleteVolume removes an empty Volume, refuses a nonempty Volume, and honors deletion", async () => {
  const project = await createProject(server, { title: "Delete Volume Novel" });
  const { baseUrl, projectId, fetchImpl } = project;
  const volumeA = (await project.send("createVolume", createVolumeInput(project, "Volume A", "1"))).response;
  const volumeB = (await project.send("createVolume", createVolumeInput(project, "Volume B", "2"))).response;
  const volumeAId = appliedVolume(volumeA).volume_id;
  const volumeBId = appliedVolume(volumeB).volume_id;
  const chapter = (await project.send("createChapter", createChapterInput(project, volumeBId, "Chapter B", "3"))).response;
  assert.equal(chapter.effect.kind, "authoritative_applied");
  const treeBefore = await getManuscriptTree({ baseUrl, projectId, fetchImpl });
  assert.deepEqual(treeBefore.volumes.map((volume) => volume.title), ["Volume A", "Volume B"]);

  const refused = (await project.send("deleteVolume", deleteVolumeInput(project, volumeBId, "4"))).response;
  assert.equal(refused.effect.kind, "refused");
  if (refused.effect.kind === "refused") {
    assert.equal(refused.effect.reason, "nonempty_volume");
  }
  assert.deepEqual(refused.receipt.authoritative_commit_ids, []);
  assert.equal(refused.receipt.author_action_sequence, null);
  const treeAfterRefuse = await getManuscriptTree({ baseUrl, projectId, fetchImpl });
  assert.equal(treeAfterRefuse.tree_revision, treeBefore.tree_revision);
  assert.deepEqual(
    treeAfterRefuse.volumes.map((volume) => ({ title: volume.title, order: volume.order })),
    [
      { title: "Volume A", order: "1" },
      { title: "Volume B", order: "2" },
    ],
  );

  // The retry below has the same idempotency key and the same request.
  const removedInput = { ...deleteVolumeInput(project, volumeAId, "4"), key: project.key() };
  const removed = (await project.send("deleteVolume", removedInput)).response;
  assert.equal(removed.effect.kind, "authoritative_applied");
  assert.equal(removed.receipt.command_kind, "deleteVolume");
  assert.match(removed.command_id, UUID_V7);
  assert.equal(removed.receipt.authoritative_commit_ids.length, 1);
  assert.match(removed.receipt.authoritative_commit_ids[0] ?? "", UUID_V7);
  assert.equal(removed.receipt.author_action_sequence, "4");
  const treeAfterA = await getManuscriptTree({ baseUrl, projectId, fetchImpl });
  assert.deepEqual(
    treeAfterA.volumes.map((volume) => ({ title: volume.title, order: volume.order })),
    [{ title: "Volume B", order: "1" }],
  );

  const retried = (await project.send("deleteVolume", removedInput)).response;
  assert.equal(retried.effect.kind, "authoritative_applied");
  assert.equal(retried.command_id, removed.command_id);
  assert.deepEqual(
    retried.receipt.authoritative_commit_ids,
    removed.receipt.authoritative_commit_ids,
  );
  assert.equal(retried.receipt.author_action_sequence, "4");

  const alreadyRemoved = (await project.send("deleteVolume", deleteVolumeInput(project, volumeAId, "5"))).response;
  assert.equal(alreadyRemoved.effect.kind, "no_effect");
  if (alreadyRemoved.effect.kind === "no_effect") {
    assert.equal(alreadyRemoved.effect.reason, "already_removed");
  }
  assert.deepEqual(alreadyRemoved.receipt.authoritative_commit_ids, []);
  assert.equal(alreadyRemoved.receipt.author_action_sequence, null);

  const revived = (await project.send("createChapter", createChapterInput(project, volumeAId, "Revived", "5"))).response;
  assert.equal(revived.effect.kind, "refused");
  if (revived.effect.kind === "refused") {
    assert.equal(revived.effect.reason, "invalid_volume_join");
  }
  const treeAfterRevive = await getManuscriptTree({ baseUrl, projectId, fetchImpl });
  assert.equal(treeAfterRevive.tree_revision, treeAfterA.tree_revision);
  assert.deepEqual(treeAfterRevive.volumes.map((volume) => volume.title), ["Volume B"]);

  const foreign = await problemOf(project.as("session-b").send("deleteVolume", deleteVolumeInput(project, volumeBId, "5")));
  assert.equal(foreign.status, 404);
});

// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/set-current-chapter-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

import { getChapter, getEditorSession, getManuscriptTree, getProject, getProposal,
  listChapterOpenProposals } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UndoLatestAuthorActionResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { USER_A, UUID_V7, addVolume, assertForeignRefused, authorEditInput, authorUndoInput, createStory, drainLeftoverWork, openProposal,
  problemOf, serverForFile } from "../support/http-harness.ts";
import type { CommandInput, TestProject, TestStory } from "../support/http-harness.ts";

// The Profile Probe of the Author Undo compensation.
const server = serverForFile();

interface SequenceAlternative { readonly type: string; readonly pattern?: string }
const publishedReceipt = (JSON.parse(readFileSync(new URL(
  "../../../../generated/json-schema/storyos-public-release-1/undo-latest-author-action-response.schema.json",
  import.meta.url), "utf8")) as { $defs: { DomainReceipt: { required: string[];
  properties: { author_action_sequence: SequenceAlternative & { anyOf?: SequenceAlternative[] } } } } }).$defs.DomainReceipt;

/** Checks the Receipt sequence of one response body against the published Undo response schema. */
function assertPublishedReceiptSequence(body: string, expected: string | null) {
  const receipt = (JSON.parse(body) as { receipt: Record<string, unknown> }).receipt;
  assert.ok(Object.hasOwn(receipt, "author_action_sequence"));
  assert.ok(publishedReceipt.required.includes("author_action_sequence"));
  const sequence = receipt["author_action_sequence"];
  assert.equal(sequence, expected);
  const field = publishedReceipt.properties.author_action_sequence;
  const accepted = (field.anyOf ?? [field]).some((alternative) =>
    sequence === null ? alternative.type === "null"
      : alternative.type === "string" && typeof sequence === "string"
        && new RegExp(alternative.pattern ?? "").test(sequence));
  assert.ok(accepted, `the published schema refuses the Receipt sequence ${String(sequence)}`);
}

/** Deletes the one Chapter of a new Project and returns the input of the Undo of that deletion. */
async function deletedChapter(title: string) {
  const story = await createStory(server, { title });
  const [chapterId = ""] = story.chapterIds;
  const session = await story.openEditorSession();
  const removed = await story.send("deleteChapter", { request: {
    command_schema: "storyos.command.delete-chapter.request.v1",
    delete_chapter_input: { expected_tree_revision: "3", ...story.binding() },
  }, path: { chapterId } });
  assert.equal(removed.response.effect.kind, "authoritative_applied");
  assert.equal(removed.response.project.open.kind, "empty");
  const editorSessionId = session.editor_session.editor_session_id;
  const sessionFrontier = async () => (await getEditorSession({ baseUrl: story.baseUrl, projectId: story.projectId,
    editorSessionId, fetchImpl: story.fetchImpl })).author_undo_frontier_sequence ?? null;
  const expectedFrontier = await sessionFrontier();
  if (expectedFrontier === null) throw new Error("Delete Chapter must allocate an Author Action");
  assert.equal(expectedFrontier, removed.response.receipt.author_action_sequence);
  const options = { expectedFrontier, expectedRevisionId: session.base_snapshot.authoritative_head_revision_id,
    editorSessionId };
  return { story, chapterId, options, editorSessionId, sessionFrontier };
}

/** The stored answer of an Undo: the first one with no state of the Editor Session (ADR 0106). */
function storedForm({ response, body }: { response: UndoLatestAuthorActionResponse; body: string }) {
  const { editor_session_state: state, ...rest } = response;
  assert.ok(state != null, "the first answer has the state");
  const { editor_session_state: _state, ...stored } = JSON.parse(body) as Record<string, unknown>;
  return { response: rest, body: stored };
}
const sentAgain = async (command: { send: () => Promise<{ response: UndoLatestAuthorActionResponse; body: string }> }) => {
  const { response, body } = await command.send();
  return { response, body: JSON.parse(body) as Record<string, unknown> };
};

async function openProject(story: TestStory) {
  return (await getProject({ baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl })).project;
}

test("undoLatestAuthorAction compensates, replays, refuses, and conflicts", async () => {
  const { story, chapterId, options, sessionFrontier } = await deletedChapter("Undo Probe Novel");
  const compensated = await story.send("undoLatestAuthorAction", authorUndoInput(story, options));
  const { effect, receipt } = compensated.response;
  if (effect.kind !== "compensated") throw new Error("expected a Structure Compensation");
  assert.equal(effect.source_sequence, options.expectedFrontier);
  // After the Undo, the Editor Session frontier is the next older Author Action.
  assert.deepEqual([effect.author_undo_frontier_sequence, await sessionFrontier()], ["2", "2"]);
  // A Structure Compensation writes an Authoritative Commit and no Authoritative Revision.
  assert.match(effect.authoritative_commit_id ?? "", UUID_V7);
  assert.deepEqual([Object.hasOwn(effect, "authoritative_revision"), [effect.authoritative_commit_id]],
    [false, receipt.authoritative_commit_ids]);
  assert.deepEqual(compensated.response.project.open, { kind: "current_chapter", current_chapter_id: chapterId });
  assert.deepEqual(await sentAgain(compensated.command), storedForm(compensated));
  assert.deepEqual((await openProject(story)).open, { kind: "current_chapter", current_chapter_id: chapterId });

  const changed = authorUndoInput(story, options);
  const { status, code } = await problemOf(compensated.command.send({ request: changed.request }));
  assert.deepEqual({ status, code }, { status: 409, code: "idempotency_binding_conflict" });
  const stale = await story.send("undoLatestAuthorAction", authorUndoInput(story, options));
  assert.deepEqual(stale.response.effect,
    { kind: "conflicted", reason: "frontier_mismatch", current_author_undo_frontier_sequence: "2" });
  assert.deepEqual(stale.response.receipt.authoritative_commit_ids, []);
  // An Undo that changed nothing gives the state too, so the next press has the latest open action.
  assert.equal(stale.response.editor_session_state?.author_undo_frontier_sequence, "2");
  assertPublishedReceiptSequence(compensated.body, effect.author_action_sequence);
  assertPublishedReceiptSequence(stale.body, null);
  await assertForeignRefused(story, "undoLatestAuthorAction", authorUndoInput(story, options));
});

test("undoLatestAuthorAction replays its first acknowledgements after later changes and a Server restart", async () => {
  const { story, chapterId, options, editorSessionId } = await deletedChapter("Undo Freeze Novel");
  const compensated = await story.send("undoLatestAuthorAction", authorUndoInput(story, options));
  assert.equal(compensated.response.effect.kind, "compensated");
  const stale = await story.send("undoLatestAuthorAction", authorUndoInput(story, options));
  assert.equal(stale.response.effect.kind, "conflicted");

  const renamed = await story.send("updateProject", { request: {
    command_schema: "storyos.command.update-project.request.v1",
    update_project_input: { title: "Later Undo Title", expected_project_revision: "1", ...story.binding() },
  } });
  assert.equal(renamed.response.effect.kind, "authoritative_applied");
  const created = await story.send("createChapter", { request: {
    command_schema: "storyos.command.create-chapter.request.v1",
    create_chapter_input: { title: "Chapter B", expected_tree_revision: await story.treeRevision(), ...story.binding() },
  }, path: { volumeId: story.volumeId } });
  if (created.response.effect.kind !== "authoritative_applied") throw new Error("later Create Chapter must apply");
  const laterChapterId = created.response.effect.chapter_id;
  const openedLater = await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId, chapterId: laterChapterId,
    fetchImpl: story.fetchImpl });
  const switched = await story.send("setCurrentChapter", { request: {
    command_schema: "storyos.command.set-current-chapter.request.v1",
    set_current_chapter_input: { chapter_id: laterChapterId, expected_current_chapter_id: chapterId,
      expected_target_revision_id: openedLater.chapter.current_revision.revision_id, editor_session_id: editorSessionId,
      ...story.binding() },
  } });
  assert.equal(switched.response.effect.kind, "authoritative_applied");
  const later = await openProject(story);
  assert.deepEqual([later.title, later.open],
    ["Later Undo Title", { kind: "current_chapter", current_chapter_id: laterChapterId }]);

  for (const first of [compensated, stale]) assert.deepEqual(await sentAgain(first.command), storedForm(first));
  assert.equal(compensated.response.project.title, "Undo Freeze Novel");
  await server.restart();
  assert.deepEqual(await sentAgain(compensated.command), storedForm(compensated));
});

test("undoLatestAuthorAction of an Operation rejection opens the Operation again in a new Revision", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Undo Rejection Novel", assistance: true });
  const opened = (await openProposal(story)).proposal;
  const session = await story.openEditorSession();
  const head = (await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId, chapterId: story.chapterIds[0] ?? "",
    fetchImpl: story.fetchImpl })).chapter.current_revision.revision_id;
  const editorSessionId = session.editor_session.editor_session_id;
  const rejected = await story.send("rejectProposalOperations", { request: {
    command_schema: "storyos.command.reject-proposal-operations.request.v1",
    reject_proposal_operations_input: {
      proposal_revision_id: opened.revision_id,
      selected_pending_operation_ids: [opened.operation_id],
      expected_target_revisions: [head],
      rejection_reason: { kind: "author_declined", note: { kind: "omitted" } },
      editor_session_id: editorSessionId,
      ...story.binding(),
    },
  }, path: { proposalId: opened.proposal_id } });
  if (rejected.response.effect.kind !== "resolved") throw new Error("expected a rejection");
  const call = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const inspect = async () => (await getProposal({ ...call, proposalId: opened.proposal_id })).proposal;
  const listed = async () => (await listChapterOpenProposals({ ...call, chapterId: story.chapterIds[0] ?? "" })).proposals
    .map((entry) => [entry.proposal_id, entry.revision_id]);
  assert.equal((await inspect()).operation_resolution, "rejected");
  assert.deepEqual(await listed(), []);
  const readSession = await getEditorSession({ ...call, editorSessionId });
  assert.deepEqual([readSession.author_undo_frontier_sequence, readSession.author_undo_frontier_chapter_id],
    [rejected.response.effect.author_action_sequence, story.chapterIds[0]]);

  const undone = await story.send("undoLatestAuthorAction", authorUndoInput(story, {
    expectedFrontier: rejected.response.effect.author_action_sequence, expectedRevisionId: head, editorSessionId }));
  const { effect } = undone.response;
  if (effect.kind !== "compensated") throw new Error("expected a Proposal Compensation");
  assert.deepEqual([effect.source_sequence, Object.hasOwn(effect, "authoritative_revision"),
    Object.hasOwn(effect, "authoritative_commit_id")], [rejected.response.effect.author_action_sequence, false, false]);
  assertPublishedReceiptSequence(undone.body, effect.author_action_sequence);
  const revisionId = undone.response.proposal_revision_id;
  // The answer has what a read of the Editor Session then gives.
  const { schema_id: _schema, correlation_id: _correlation, project_scope: _scope, ...state } = await getEditorSession({ ...call, editorSessionId });
  assert.deepEqual(undone.response.editor_session_state, state);
  assert.notEqual(revisionId, opened.revision_id);
  // The card is the one from before the Rejection, on its new Revision with its own Validation Receipt.
  const { validation_receipt: receipt, ...card } = await inspect();
  const { validation_receipt: openedReceipt, ...openedCard } = opened;
  assert.deepEqual(card, { ...openedCard, revision_id: revisionId,
    revision_comparison: { ...openedCard.revision_comparison, candidate_revision_id: revisionId } });
  assert.equal(receipt.kind, openedReceipt.kind);
  assert.notDeepEqual(receipt, openedReceipt);
  assert.deepEqual(await listed(), [[opened.proposal_id, revisionId]]);
  assert.deepEqual(await sentAgain(undone.command), storedForm(undone));
});

/** Opens one Proposal, withdraws it as the author, and returns the facts of the withdrawal. */
async function withdrawnProposal(title: string) {
  const story = await createStory(server, { title, assistance: true });
  const chapter = async () => (await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
    chapterId: story.chapterIds[0] ?? "", fetchImpl: story.fetchImpl })).chapter;
  const before = await chapter();
  const proposal = (await openProposal(story)).proposal;
  const session = await story.openEditorSession();
  const withdrawn = (await story.send("withdrawProposal", { request: {
    command_schema: "storyos.command.withdraw-proposal.request.v1",
    withdraw_proposal_input: {
      cause: "author",
      proposal_revision_id: proposal.revision_id,
      expected_closure: "open",
      expected_target_revisions: [before.current_revision.revision_id],
      withdrawal_reason: { kind: "author_withdrew", note: { kind: "omitted" } },
      editor_session_id: session.editor_session.editor_session_id,
      ...story.binding(),
    },
  }, path: { proposalId: proposal.proposal_id } })).response;
  if (withdrawn.effect.kind !== "resolved" || withdrawn.effect.author_action_sequence === null) {
    throw new Error("expected an author withdrawal");
  }
  const withdrawalEventId = withdrawn.effect.closure_event_refs[0];
  if (withdrawalEventId === undefined) throw new Error("expected a withdrawal event");
  return {
    story,
    chapter,
    proposalId: proposal.proposal_id,
    proposalRevisionId: proposal.revision_id,
    chapterRevisionId: before.current_revision.revision_id,
    before,
    editorSessionId: session.editor_session.editor_session_id,
    withdrawalEventId,
    authorActionSequence: withdrawn.effect.author_action_sequence,
  };
}

test("root undo of an author withdrawal reopens the Proposal under the existing frontier", async () => {
  await drainLeftoverWork();
  const opened = await withdrawnProposal("Reopen Withdrawn Proposal Novel");
  const { story } = opened;
  const undoInput = authorUndoInput(story, { expectedFrontier: opened.authorActionSequence,
    expectedRevisionId: opened.chapterRevisionId, editorSessionId: opened.editorSessionId });
  const undone = (await story.send("undoLatestAuthorAction", undoInput)).response;
  assert.equal(undone.effect.kind, "compensated");
  if (undone.effect.kind !== "compensated") throw new Error("expected compensated undo");
  assert.equal(undone.effect.source_sequence, opened.authorActionSequence);
  assert.deepEqual([Object.hasOwn(undone.effect, "authoritative_revision"), Object.hasOwn(undone.effect, "authoritative_commit_id")],
    [false, false]);
  const inspected = (await getProposal({ baseUrl: story.baseUrl, projectId: story.projectId,
    proposalId: opened.proposalId, fetchImpl: story.fetchImpl })).proposal;
  assert.equal(inspected.closure, "open");
  assert.equal(inspected.validation, "valid");
  assert.equal(inspected.operation_resolution, "pending");
  assert.notEqual(inspected.revision_id, opened.proposalRevisionId);
  assert.deepEqual(await opened.chapter(), opened.before);
  const foreign = await problemOf(story.as("session-b").send("undoLatestAuthorAction", undoInput));
  assert.ok(foreign.status === 404 && !foreign.body.includes(USER_A));
});

/** Deletes a Chapter and gives the Author Action of the deletion. */
async function deleteChapter(story: TestStory, chapterId: string): Promise<string> {
  const { response } = await story.send("deleteChapter", { request: {
    command_schema: "storyos.command.delete-chapter.request.v1",
    delete_chapter_input: { expected_tree_revision: await story.treeRevision(), ...story.binding() },
  }, path: { chapterId } });
  assert.equal(response.effect.kind, "authoritative_applied");
  if (response.receipt.author_action_sequence === null) throw new Error("Delete Chapter must allocate an Author Action");
  return response.receipt.author_action_sequence;
}

test("a save that names an action takes it back, and each answer tells the page so", async () => {
  const story = await createStory(server, { title: "Undo By A Save Novel", chapters: ["Chapter A", "Chapter B"] });
  const [chapterId = "", removedId = ""] = story.chapterIds;
  const call = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const editorSessionId = (await story.openEditorSession()).editor_session.editor_session_id;
  const revision = async () => (await getChapter({ ...call, chapterId })).chapter.current_revision;
  const session = () => getEditorSession({ ...call, editorSessionId });
  const sessionFrontier = async () => (await session()).author_undo_frontier_sequence;
  await deleteChapter(story, removedId);
  const deletion = await sessionFrontier();
  // A command of the tree has no Chapter.
  assert.equal((await session()).author_undo_frontier_chapter_id ?? null, null);
  let sequence = 0;
  const edit = async (from: number, to: number, text: string, named?: string) => {
    const head = await revision();
    sequence += 1;
    return authorEditInput(story, { chapterId, editorSessionId, sequence, head, from, to, text, named });
  };
  const applied = (response: { effect: { kind: string; author_action_sequence?: string | null } }) => {
    assert.equal(response.effect.kind, "authoritative_applied");
    return response.effect.author_action_sequence ?? "";
  };
  const typed = await story.send("applyAuthorEdit", await edit(0, 0, "a"));
  const letter = applied(typed.response);
  // An ordinary save is the latest open action itself.
  assert.equal(typed.response.editor_session_state?.author_undo_frontier_sequence, letter);
  assert.deepEqual([typed.response.editor_session_state?.author_undo_frontier_chapter_id,
    (await session()).author_undo_frontier_chapter_id], [chapterId, chapterId]);

  const refused = await problemOf(story.send("applyAuthorEdit", await edit(0, 1, "", "first")));
  assert.deepEqual([refused.status, refused.code], [400, "invalid_request"]);
  const undone = await story.send("applyAuthorEdit", await edit(0, 1, "", letter));
  const own = applied(undone.response);
  assert.equal(undone.response.editor_session_state?.author_undo_frontier_sequence, deletion);
  assert.notEqual(own, deletion);
  // An exact retry gives the same action and no Editor Session, and the page then reads it.
  const retried = await undone.command.send();
  assert.deepEqual([applied(retried.response), retried.response.editor_session_state ?? null, await sessionFrontier()],
    [own, null, deletion]);

  const restored = await story.send("undoLatestAuthorAction", authorUndoInput(story, { expectedFrontier: deletion ?? "",
    expectedRevisionId: (await revision()).revision_id, editorSessionId }));
  assert.equal(restored.response.effect.kind, "compensated");
  assert.equal((await getChapter({ ...call, chapterId: removedId })).chapter.chapter_id, removedId);
});

/** An Undo with no Editor Session (ADR 0155). `one` adds only one of the two fields of the Editor Session. */
function undoWithNoEditor(project: TestProject, expectedFrontier: string,
  one: { expected_authoritative_revision_id?: string; editor_session_id?: string } = {}): CommandInput<"undoLatestAuthorAction"> {
  return { request: {
    command_schema: "storyos.command.undo-latest-author-action.request.v1",
    undo_latest_author_action_input: { expected_author_undo_frontier_sequence: expectedFrontier, ...one, ...project.binding() },
  } };
}

test("a Project with no Chapter gives its deleted only Chapter back with its text and no Editor Session", async () => {
  const story = await createStory(server, { title: "Undo In An Empty Novel" });
  const [chapterId = ""] = story.chapterIds;
  const call = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const tree = () => getManuscriptTree(call);
  const facts = async () => {
    const read = await tree();
    return { open: (await openProject(story)).open.kind, frontier: read.author_undo_frontier_sequence,
      volumes: read.volumes.map((volume) => volume.chapters.map((chapter) => chapter.chapter_id)) };
  };
  const undone = async (frontier: string) => story.send("undoLatestAuthorAction", undoWithNoEditor(story, frontier));
  // A restart of the Server gives another address.
  const chapter = async () => (await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId, chapterId,
    fetchImpl: story.fetchImpl })).chapter;
  const editorSessionId = (await story.openEditorSession()).editor_session.editor_session_id;
  const typed = await story.send("applyAuthorEdit", authorEditInput(story, { chapterId, editorSessionId, sequence: 1,
    head: (await chapter()).current_revision, from: 0, to: 0, text: "The kept text." }));
  if (typed.response.effect.kind !== "authoritative_applied") throw new Error("the Author Edit must apply");
  const edit = typed.response.receipt.author_action_sequence;
  const written = await chapter();
  assert.equal(written.current_revision.blocks[0]?.text, "The kept text.");
  // The tree of a Project with a Chapter does not have the field.
  assert.equal(Object.hasOwn(await tree(), "author_undo_frontier_sequence"), false);

  const deletion = await deleteChapter(story, chapterId);
  assert.deepEqual(await facts(), { open: "empty", frontier: deletion, volumes: [[]] });

  // One of the two fields alone is a malformed request.
  for (const one of [{ expected_authoritative_revision_id: story.key() }, { editor_session_id: story.key() }]) {
    const refused = await problemOf(story.send("undoLatestAuthorAction", undoWithNoEditor(story, deletion, one)));
    assert.deepEqual({ status: refused.status, code: refused.code }, { status: 400, code: "invalid_request" });
  }
  // Another tab changed the Project.
  const stale = await undone("1");
  assert.deepEqual(stale.response.effect,
    { kind: "conflicted", reason: "frontier_mismatch", current_author_undo_frontier_sequence: deletion });
  await assertForeignRefused(story, "undoLatestAuthorAction", undoWithNoEditor(story, deletion));
  assert.deepEqual(await facts(), { open: "empty", frontier: deletion, volumes: [[]] });

  const restored = await undone(deletion);
  const { effect, receipt } = restored.response;
  if (effect.kind !== "compensated") throw new Error("expected a Structure Compensation");
  assert.deepEqual([effect.source_sequence, effect.author_undo_frontier_sequence], [deletion, edit]);
  assert.deepEqual([receipt.expected_heads, receipt.prior_heads, receipt.resulting_heads], [[], [], []]);
  assertPublishedReceiptSequence(restored.body, effect.author_action_sequence);
  assert.deepEqual(await facts(), { open: "current_chapter", frontier: undefined, volumes: [[chapterId]] });
  // The same text and the same Head.
  assert.deepEqual(await chapter(), written);

  // The Project has a Chapter again, so it refuses a request with no Editor Session, and nothing changes.
  const gated = await undone(edit ?? "");
  assert.deepEqual(gated.response.effect, { kind: "unavailable", reason: "editor_session_required" });
  assertPublishedReceiptSequence(gated.body, null);
  assert.deepEqual(await facts(), { open: "current_chapter", frontier: undefined, volumes: [[chapterId]] });

  for (const first of [stale, restored, gated]) {
    assert.deepEqual(await first.command.send(), { response: first.response, body: first.body });
  }
  await server.restart();
  assert.deepEqual(await restored.command.send(), { response: restored.response, body: restored.body });
  assert.deepEqual([(await openProject(story)).open, await chapter()],
    [{ kind: "current_chapter", current_chapter_id: chapterId }, written]);
});

test("a late save to the deleted only Chapter is refused, and one Undo gives the Chapter back", async () => {
  const story = await createStory(server, { title: "Late Save Novel" });
  const [chapterId = ""] = story.chapterIds;
  const call = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const chapter = async () => (await getChapter({ ...call, chapterId })).chapter;
  const editorSessionId = (await story.openEditorSession()).editor_session.editor_session_id;
  const written = await chapter();
  const late = authorEditInput(story, { chapterId, editorSessionId, sequence: 1, head: written.current_revision,
    from: 0, to: 0, text: "Late text." });
  const deletion = await deleteChapter(story, chapterId);
  const refused = await story.send("applyAuthorEdit", late);
  assert.deepEqual([refused.response.effect, refused.response.receipt.author_action_sequence],
    [{ kind: "refused", reason: "target_mismatch" }, null]);
  assert.equal((await getManuscriptTree(call)).author_undo_frontier_sequence, deletion);
  const undone = await story.send("undoLatestAuthorAction", undoWithNoEditor(story, deletion));
  assert.equal(undone.response.effect.kind, "compensated");
  assert.deepEqual([(await openProject(story)).open, await chapter()],
    [{ kind: "current_chapter", current_chapter_id: chapterId }, written]);
});

test("a Project that never had a Chapter takes its Volumes back, and then has no action to take back", async () => {
  const story = await createStory(server, { title: "Undo Of Volumes Novel", chapters: [] });
  const call = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const facts = async () => {
    const read = await getManuscriptTree(call);
    return [read.author_undo_frontier_sequence, read.volumes.map((volume) => volume.volume_id)];
  };
  const undone = async (frontier: string) =>
    (await story.send("undoLatestAuthorAction", undoWithNoEditor(story, frontier))).response.effect;
  assert.deepEqual(await facts(), ["1", [story.volumeId]]);
  await story.send("deleteVolume", { request: {
    command_schema: "storyos.command.delete-volume.request.v1",
    delete_volume_input: { expected_tree_revision: await story.treeRevision(), ...story.binding() },
  }, path: { volumeId: story.volumeId } });
  assert.deepEqual(await facts(), ["2", []]);
  assert.equal((await undone("2")).kind, "compensated");
  assert.deepEqual(await facts(), ["1", [story.volumeId]]);
  assert.equal((await undone("1")).kind, "compensated");
  assert.deepEqual(await facts(), [undefined, []]);
  assert.deepEqual(await undone("1"), { kind: "unavailable", reason: "no_frontier" });
});

test("the Undo of a rename and a move of a Volume with no Editor Session gives the name and the place back", async () => {
  const story = await createStory(server, { title: "Undo Of A Volume Change Novel", chapters: [] });
  await addVolume(story, [], "Volume B");
  const call = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const volumes = async () => (await getManuscriptTree(call)).volumes;
  const before = await volumes();
  const changed = await story.send("updateVolume", { request: {
    command_schema: "storyos.command.update-volume.request.v1",
    update_volume_input: { title: "Renamed", order: "1", expected_tree_revision: await story.treeRevision(), ...story.binding() },
  }, path: { volumeId: before[1]?.volume_id ?? "" } });
  assert.deepEqual((await volumes()).map((volume) => volume.title), ["Renamed", "Volume A"]);
  const undone = await story.send("undoLatestAuthorAction",
    undoWithNoEditor(story, changed.response.receipt.author_action_sequence ?? ""));
  assert.equal(undone.response.effect.kind, "compensated");
  assert.deepEqual(await volumes(), before);
});

test("the Undo of a new Chapter in its editor and then the Undo with no Editor Session take one command each", async () => {
  const story = await createStory(server, { title: "Undo Out Of The Editor Novel", chapters: [] });
  const call = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const facts = async () => {
    const read = await getManuscriptTree(call);
    return [(await openProject(story)).open.kind, read.author_undo_frontier_sequence, read.volumes.length];
  };
  const created = await story.send("createChapter", { request: {
    command_schema: "storyos.command.create-chapter.request.v1",
    create_chapter_input: { title: "Chapter A", expected_tree_revision: await story.treeRevision(), ...story.binding() },
  }, path: { volumeId: story.volumeId } });
  const session = await story.openEditorSession();
  assert.deepEqual(await facts(), ["current_chapter", undefined, 1]);
  const inEditor = await story.send("undoLatestAuthorAction", authorUndoInput(story, {
    expectedFrontier: created.response.receipt.author_action_sequence ?? "",
    expectedRevisionId: session.base_snapshot.authoritative_head_revision_id,
    editorSessionId: session.editor_session.editor_session_id }));
  assert.equal(inEditor.response.effect.kind, "compensated");
  assert.deepEqual(await facts(), ["empty", "1", 1]);
  const next = await story.send("undoLatestAuthorAction", undoWithNoEditor(story, "1"));
  assert.equal(next.response.effect.kind, "compensated");
  assert.deepEqual(await facts(), ["empty", undefined, 0]);
});

test("a rejection of another tab after the delete does not apply, and the Undo with no Editor Session gives the Chapter back", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Undo Below A Rejection Novel", assistance: true });
  const [chapterId = ""] = story.chapterIds;
  const opened = (await openProposal(story)).proposal;
  const call = { baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl };
  const head = (await getChapter({ ...call, chapterId })).chapter.current_revision.revision_id;
  const editorSessionId = (await story.openEditorSession()).editor_session.editor_session_id;
  const deletion = await deleteChapter(story, chapterId);
  const rejected = await story.send("rejectProposalOperations", { request: {
    command_schema: "storyos.command.reject-proposal-operations.request.v1",
    reject_proposal_operations_input: {
      proposal_revision_id: opened.revision_id, selected_pending_operation_ids: [opened.operation_id],
      expected_target_revisions: [head], rejection_reason: { kind: "author_declined", note: { kind: "omitted" } },
      editor_session_id: editorSessionId, ...story.binding(),
    },
  }, path: { proposalId: opened.proposal_id } });
  assert.deepEqual(rejected.response.effect, { kind: "conflicted", reason: "changed_head" });
  assert.equal((await getManuscriptTree(call)).author_undo_frontier_sequence, deletion);
  const undone = await story.send("undoLatestAuthorAction", undoWithNoEditor(story, deletion));
  assert.equal(undone.response.effect.kind, "compensated");
  const kept = (await getProposal({ ...call, proposalId: opened.proposal_id })).proposal;
  assert.deepEqual([(await openProject(story)).open.kind, kept.closure, kept.operation_resolution],
    ["current_chapter", "open", "pending"]);
});

// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

import {
  getChapter,
  getProjectConversation,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type Conversation, type Input, message, refusal, run } from "../support/agent-run-http.ts";
import { queryStoryOSPostgres as queryPostgres, stopStoryOSServer } from "../support/node-integration.ts";
import {
  TestServer, type TestStory, createStory, drainLeftoverWork, id, inspectRun, restartServer, serverForFile,
  settleRun, startServer, steeringInputs,
} from "../support/http-harness.ts";

// 重新生成 is a form of createAgentRun, and a message can name the Run that it comes after (ADR 0138).
const FIXTURES = fileURLToPath(new URL("../../../../fixtures/skill-packages", import.meta.url));
const DIALOGUE = { name: "dialogue-style-guide",
  package_digest: "sha256:e03399e0385ea904f5c37265661480113ef0125e3c7f837cf04875d5cbe8178b" };
const server = serverForFile({ STORYOS_SKILLS_DIR: FIXTURES });

const version = (conversationId: string, runId: string): Partial<Input> =>
  ({ conversation: { kind: "version", conversation_id: conversationId, run_id: runId } });

const insertionPoint = (revisionId: string, blockId: string, offset: number): NonNullable<Input["insertion_point"]> =>
  ({ base_authoritative_revision_id: revisionId, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    point: { manuscript_block_id: blockId, offset } });

/** Inserts `text` at `offset` of the first paragraph and gives the new revision of the Chapter. */
async function edit(story: TestStory, session: Awaited<ReturnType<TestStory["openEditorSession"]>>,
  expected: string, offset: number, text: string, sequence: number) {
  const snapshot = session.base_snapshot;
  const edited = await story.send("applyAuthorEdit", { request: {
    command_schema: "storyos.command.apply-author-edit.request.v2", ...story.binding(),
    editor_session_id: session.editor_session.editor_session_id, chapter_id: snapshot.chapter_id,
    expected_authoritative_revision_id: expected, expected_proposal_head_revision_ids: [],
    target_refs: snapshot.target_refs, observed_ownership_partition: "authoritative",
    editor_contract_revision: "storyos.editor-contract.release-1.v3", undo_group_id: story.key(),
    completed_intent_record_id: story.key(), local_intent_sequence: String(sequence),
    author_edit_units: [{ normalized_primitives: [{ kind: "replace_block_selection",
      manuscript_block_id: snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: offset, to: offset, text }],
    selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: offset, to: offset } }],
  } });
  if (edited.response.effect.kind !== "authoritative_applied") throw new Error("expected an applied edit");
  return edited.response.effect.authoritative_revision.revision_id;
}

test("each other combination of the selection kind and the message fields gets the present invalid shape answer", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Shape Novel", assistance: true });
  const { author_message, working_target } = message(story, "Help.");
  const fields = { author_message, working_target, skill_selections: [DIALOGUE] };
  const pick = (names: (keyof typeof fields)[]) =>
    Object.fromEntries(names.map((name) => [name, fields[name]])) as Partial<Input>;
  const conversations: Conversation[] = [{ kind: "new" }, { kind: "existing", conversation_id: id("e1") },
    { kind: "existing", conversation_id: id("e1"), after_run_id: id("e2") }, { kind: "branch", run_id: id("e2") }];
  const cases = [
    ...[["author_message"], ["working_target"], ["skill_selections"], ["author_message", "working_target"],
      ["author_message", "skill_selections"], ["working_target", "skill_selections"],
      ["author_message", "working_target", "skill_selections"]].map((names) =>
      ({ ...version(id("e1"), id("e2")), ...pick(names as (keyof typeof fields)[]) })),
    ...conversations.flatMap((conversation) => [[], ["author_message"], ["working_target"], ["skill_selections"],
      ["author_message", "skill_selections"], ["working_target", "skill_selections"]].map((names) =>
      ({ conversation, ...pick(names as (keyof typeof fields)[]) }))),
    // The kind `new` has no other field.
    ...[{ after_run_id: id("e2") }, { conversation_id: id("e1") }].map((extra) =>
      ({ ...message(story, "Help."), conversation: { kind: "new" as const, ...extra } })),
    // The Insertion Point is a part of a message, and not of a version.
    { ...version(id("e1"), id("e2")), insertion_point: insertionPoint(id("e3"), id("e4"), 0) },
  ];

  const answers = [];
  for (const input of cases) answers.push(await refusal(story, input));

  assert.deepEqual(answers, cases.map(() => "422 invalid_request_shape"));
});

test("重新生成 admits a version with the message, the Working Target, and the Skills of the first version of the turn", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Version Novel", assistance: true });
  const chapterId = story.chapterIds[0] ?? "";
  const session = await story.openEditorSession();
  const first = await edit(story, session, session.base_snapshot.authoritative_head_revision_id, 0, "Rain fell.", 1);
  const reference = { kind: "chapter_text" as const, chapter_id: chapterId, base_authoritative_revision_id: first,
    coordinate_profile: "storyos.editor.utf16-code-unit.v1" as const,
    start: { manuscript_block_id: session.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, offset: 0 },
    end: { manuscript_block_id: session.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, offset: 4 } };
  const text = "What does this line need?";
  const blockId = reference.start.manuscript_block_id;
  // The Chapter of a request does not have the Block or the Revision of another Chapter, or a place after the end of the Block.
  const pointRefusals = [];
  for (const point of [insertionPoint(first, id("e4"), 0), insertionPoint(id("e3"), blockId, 0), insertionPoint(first, blockId, 11)]) {
    pointRefusals.push(await refusal(story, { ...message(story, text), insertion_point: point }));
  }
  const turn = await run(story, { conversation: { kind: "new" }, author_message: { text }, insertion_point: insertionPoint(first, blockId, 4),
    working_target: { kind: "selection_references", source_chapter_id: chapterId, references: [reference] },
    skill_selections: [DIALOGUE] }, false);
  const steered = await story.send("steerAgentRun", { request: {
    command_schema: "storyos.command.steer-agent-run.request.v1", steer_agent_run_input: {
      conversation_id: turn.conversationId, author_message: { text: "Steering of the first version." },
      ...story.binding() } }, path: { runId: turn.runId } });
  assert.equal(steered.response.effect.kind, "retained");
  assert.equal((await settleRun(story.baseUrl, story, turn.runId)).status, "completed");
  const counts = () => queryPostgres(`
    SELECT (SELECT count(*) FROM storyos.authoritative_revisions WHERE project_id = '${story.projectId}')::text || ' '
        || (SELECT count(*) FROM storyos.memory_entry_versions WHERE project_id = '${story.projectId}')::text;`);
  const before = await counts();
  const second = await run(story, version(turn.conversationId, turn.runId), false);
  const after = await counts();
  const retried = await second.command.send();
  assert.equal((await settleRun(story.baseUrl, story, second.runId)).status, "completed");
  const third = await run(story, version(turn.conversationId, turn.runId));
  const fourth = await run(story, version(turn.conversationId, third.runId));
  const read = async (runId: string) => {
    const inspected = await inspectRun(story.baseUrl, story, runId);
    return [steeringInputs(inspected).length, (inspected.context.selection_references ?? []).map((item) => item.availability.kind),
      inspected.context.selected.filter((item) => item.source_class === "skill_instruction").map((item) => item.source_version)];
  };
  const scopes = JSON.parse(await queryPostgres(`
    SELECT jsonb_agg(payload #> '{operation_requirement,writing_scope}' ORDER BY run_id)::text
      FROM storyos.operation_requirements WHERE project_id = '${story.projectId}' AND requirement_role = 'primary'
       AND decision_position = 0;`)) as unknown;
  const reads = await Promise.all([turn.runId, second.runId, third.runId, fourth.runId].map(read));
  // After a change of the paragraph, the Host refuses each Run with the reference before a model request.
  // So a version is refused before the admission, and a message keeps the answer of the Host.
  await edit(story, session, first, 10, " Again.", 2);
  const runCount = () => queryPostgres(`SELECT count(*)::text FROM storyos.agent_runs WHERE project_id = '${story.projectId}';`);
  const beforeChanged = await runCount();
  const changed = await refusal(story, version(turn.conversationId, fourth.runId));
  const afterChanged = await runCount();
  const sentAgain = await run(story, { conversation: { kind: "new" }, author_message: { text },
    working_target: { kind: "selection_references", source_chapter_id: chapterId, references: [reference] },
    skill_selections: [DIALOGUE] });
  const runs = [turn.runId, second.runId, third.runId, fourth.runId];
  const stored = JSON.parse(await queryPostgres(`
    SELECT jsonb_agg(jsonb_build_array(author_message, predecessor_run_id, version_of_run_id) ORDER BY run_id)::text
      FROM storyos.agent_runs WHERE run_id::text IN ('${runs.join("','")}');`)) as unknown;
  const conversation = await getProjectConversation({ baseUrl: story.baseUrl, projectId: story.projectId,
    conversationId: turn.conversationId, fetchImpl: story.fetchImpl });
  // The panel finds a lost answer by the Activity event of the admission, and Author Undo has no Author Action of it.
  const activity = JSON.parse(await queryPostgres(`
    SELECT jsonb_build_array(event.event_kind, admission.correlation_id, event.payload ->> 'run_id',
             (SELECT count(*) FROM storyos.author_action_entries AS entry WHERE entry.receipt_id = event.receipt_id))::text
      FROM storyos.project_activity_event_payloads AS event
      JOIN storyos.domain_receipts AS receipt USING (owner_user_id, project_id, receipt_id)
      JOIN storyos.author_command_admissions AS admission USING (owner_user_id, project_id, author_command_admission_id)
     WHERE event.payload ->> 'run_id' = '${second.runId}';`)) as unknown;

  assert.deepEqual(pointRefusals, ["422 invalid_chapter_join", "422 invalid_chapter_join", "422 invalid_chapter_join"]);
  // Each version has the point of the first one.
  assert.deepEqual(scopes, Array.from({ length: 4 }, () => ({ kind: "permitted_prefix", insertion_point: { chapter_id: chapterId,
    base_authoritative_revision_id: first, place: { kind: "caret", point: { manuscript_block_id: blockId, offset: 4 } } } })));
  assert.deepEqual(stored, [[text, null, null], ...runs.slice(1).map(() => [text, null, turn.runId])]);
  assert.deepEqual([third.status, fourth.status], ["completed", "completed"]);
  assert.deepEqual(retried.response, second.response);
  assert.equal(after, before);
  assert.deepEqual(reads, [[1, ["current"], [DIALOGUE.package_digest]],
    ...runs.slice(1).map(() => [0, ["current"], [DIALOGUE.package_digest]])]);
  assert.deepEqual([changed, afterChanged], ["422 working_target_unavailable", beforeChanged]);
  assert.deepEqual([sentAgain.status, ...await read(sentAgain.runId)],
    ["refused", 0, ["unavailable"], [DIALOGUE.package_digest]]);
  assert.deepEqual(conversation.runs.map((row) => [row.run_id, row.versions]), [[fourth.runId, runs]]);
  assert.deepEqual(activity, ["agent_run_created", second.response.correlation_id, second.runId, 0]);
});

test("a version of a turn with a passage of an earlier revision gets working_target_unavailable", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Passage Novel", assistance: true });
  const chapterId = story.chapterIds[0] ?? "";
  const session = await story.openEditorSession();
  const first = await edit(story, session, session.base_snapshot.authoritative_head_revision_id, 0, "Rain fell.", 1);
  const turn = await run(story, { conversation: { kind: "new" }, author_message: { text: "Shorten it." },
    working_target: { kind: "passage_collection", source_chapter_id: chapterId, targets: [{ chapter_id: chapterId,
      base_authoritative_revision_id: first,
      manuscript_block_ids: [session.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id] }] } });
  const admitted = await run(story, version(turn.conversationId, turn.runId));
  await edit(story, session, first, 10, " Again.", 2);
  const changed = await refusal(story, version(turn.conversationId, turn.runId));

  assert.deepEqual([turn.status, admitted.status, changed], ["completed", "completed",
    "422 working_target_unavailable"]);
});

test("a version of a cancelled Run is admitted with the Reasoning Effort of its request", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Cancel Novel", assistance: true });
  const cancelled = await run(story, message(story, "Help."), false);
  await story.send("cancelAgentRun", { path: { runId: cancelled.runId }, request: {
    command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding() } });
  const second = await run(story, { ...version(cancelled.conversationId, cancelled.runId), reasoning_effort: "low" });
  const stored = JSON.parse(await queryPostgres(`
    SELECT jsonb_agg(jsonb_build_array(status, reasoning_effort, predecessor_run_id, version_of_run_id)
             ORDER BY run_id)::text
      FROM storyos.agent_runs WHERE project_id = '${story.projectId}';`)) as unknown;

  assert.deepEqual(stored, [["cancelled", "medium", null, null], ["completed", "low", null, cancelled.runId]]);
  assert.equal(second.status, "completed");
});

test("a version and a message that name a Run get each refusal of the named Run", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Refusal Novel", assistance: true, chapters: ["One", "Two"] });
  const a1 = await run(story, message(story, "First."));
  const inA: Conversation = { kind: "existing", conversation_id: a1.conversationId };
  const a2 = await run(story, message(story, "Second.", inA));
  const b1 = await run(story, message(story, "Other."));
  const after = (runId: string): Conversation => ({ ...inA, after_run_id: runId });
  const named = [
    await refusal(story, version(a1.conversationId, b1.runId)),
    await refusal(story, message(story, "After the other.", after(b1.runId))),
    await refusal(story, version(a1.conversationId, a1.runId)),
    await refusal(story, message(story, "After the first.", after(a1.runId))),
    await refusal(story, version(id("e3"), a2.runId)),
    // The store gets the canonical form of each identity.
    await refusal(story, version(a1.conversationId, `urn:uuid:${a1.runId}`)),
    await refusal(story, message(story, "After the first.", after(`urn:uuid:${a1.runId}`))),
  ];
  const a3 = await run(story, message(story, "Third.", after(a2.runId)), false);
  // A following turn in work gets 409, and a live named Run gets `conversation_busy`.
  const live = [await refusal(story, version(a1.conversationId, a2.runId)),
    await refusal(story, version(a1.conversationId, a3.runId))];
  assert.equal((await settleRun(story.baseUrl, story, a3.runId)).status, "completed");
  const session = await story.openEditorSession();
  const moved = await story.send("setCurrentChapter", { request: {
    command_schema: "storyos.command.set-current-chapter.request.v1", set_current_chapter_input: {
      chapter_id: story.chapterIds[1] ?? "", expected_current_chapter_id: story.chapterIds[0] ?? "",
      expected_target_revision_id: (await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
        chapterId: story.chapterIds[1] ?? "", fetchImpl: story.fetchImpl })).chapter.current_revision.revision_id,
      editor_session_id: session.editor_session.editor_session_id, ...story.binding() } } });
  assert.equal(moved.response.effect.kind, "authoritative_applied");
  // With another open Chapter, a following turn and a missing Conversation keep their answers.
  const chapter = [
    await refusal(story, version(a1.conversationId, a1.runId)),
    await refusal(story, version(a1.conversationId, a3.runId)),
    await refusal(story, version(id("e3"), a2.runId)),
    await refusal(story, message(story, "Lost.", { kind: "existing", conversation_id: id("e4") })),
  ];
  const runs = await queryPostgres(`SELECT count(*)::text FROM storyos.agent_runs WHERE project_id = '${story.projectId}';`);

  assert.deepEqual(named, ["422 run_not_in_conversation", "422 run_not_in_conversation",
    "409 run_has_following_turn", "409 run_has_following_turn", "404 resource_unavailable",
    "409 run_has_following_turn", "409 run_has_following_turn"]);
  assert.deepEqual(live, ["409 run_has_following_turn", "422 conversation_busy"]);
  assert.deepEqual(chapter, ["409 run_has_following_turn", "422 invalid_chapter_join", "404 resource_unavailable",
    "404 resource_unavailable"]);
  assert.equal(runs, "4");
});

// The deployment no longer offers the Skill of the turn: a new version gets the refusal, and the
// same key of a version of before gets its stored answer.
test("a version of a turn whose Skill the deployment no longer offers gets skill_selection_unavailable", async () => {
  await drainLeftoverWork();
  const empty = mkdtempSync(join(tmpdir(), "storyos-skills-"));
  let started = await startServer({ extraEnv: { STORYOS_SKILLS_DIR: FIXTURES } });
  try {
    const story = await createStory(TestServer.at(started.baseUrl), { title: "Skill Novel", assistance: true });
    const turn = await run(story, { ...message(story, "Help."), skill_selections: [DIALOGUE] });
    const earlier = await run(story, version(turn.conversationId, turn.runId));
    started = await restartServer(started, { extraEnv: { STORYOS_SKILLS_DIR: empty } });
    const skill = await refusal(story, version(turn.conversationId, earlier.runId));
    const retried = await earlier.command.send();

    assert.equal(skill, "422 skill_selection_unavailable");
    assert.deepEqual(retried.response, earlier.response);
  } finally {
    await stopStoryOSServer(started.server);
    rmSync(empty, { recursive: true, force: true });
  }
  await drainLeftoverWork();
});

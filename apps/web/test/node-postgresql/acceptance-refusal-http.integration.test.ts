// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/reject-proposal-operations-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { test } from "vitest";
import { acceptProposal, getProposal, exportProjectArchive, getExportOperation,
  getChapter,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { BINDING, id, drainLeftoverWork, prepare,
  admitProse, reviseCandidate, seedAcceptanceCondition, settleOnce, USER_A } from "../support/acceptance.ts";
import { zipStoreFiles } from "../support/archive.ts";
import { UNUSED_NONCE, queryStoryOSPostgres, sessionFetch, requireStoryOSProtocolError, stopStoryOSServer } from "../support/node-integration.ts";
import { TestProject, TestServer, archivedTables, createStory, freshNamespace, openProposal, startServer } from "../support/http-harness.ts";

test("a refused Acceptance writes no row, and a refusal row of an earlier release stays readable", async () => {
  let started = await startServer();
  try {
    await drainLeftoverWork();
    const project = await prepare(started.baseUrl, id("f7300111"), "Refusal Evidence Novel", "e1");
    const base = { baseUrl: started.baseUrl, projectId: project.projectId, fetchImpl: project.fetchImpl };
    const run = await admitProse(started.baseUrl, project.fetchImpl, project.projectId, project.chapterId, id("e121"));
    if (run.decision.kind !== "prose_change" || run.decision.opened_proposal.kind !== "present") throw new Error("expected proposal");
    const options = { ...base, proposalId: run.decision.opened_proposal.proposal_id };
    const opened = await getProposal(options);
    const { session, revised } = await reviseCandidate(started.baseUrl, project.fetchImpl, project.projectId, opened, "e13");
    if (revised.proposal.validation_receipt.kind !== "present") throw new Error("expected validated candidate");
    const request = { command_schema: "storyos.command.accept-proposal.request.v1", accept_proposal_input: {
      ...BINDING, correlation_id: id("e151"), editor_session_id: session.editor_session.editor_session_id,
      proposal_revision_id: revised.proposal.revision_id,
      validation_receipt_id: revised.proposal.validation_receipt.validation_receipt_id,
      selected_operation_ids: [revised.proposal.operation_id],
      expected_authoritative_revision_id: revised.proposal.base_authoritative_revision_id,
    } };
    const state = async () => JSON.parse(await queryStoryOSPostgres(`SELECT json_build_object(
      'admissions', (SELECT count(*) FROM storyos.author_command_admissions WHERE project_id = '${project.projectId}' AND command_kind = 'acceptProposal'),
      'receipts', (SELECT count(*) FROM storyos.acceptance_receipts WHERE project_id = '${project.projectId}'),
      'refusals', (SELECT count(*) FROM storyos.acceptance_refusals WHERE project_id = '${project.projectId}'),
      'keys', (SELECT count(*) FROM storyos.command_idempotency WHERE project_id = '${project.projectId}' AND command_kind = 'acceptProposal')
    )::text`)) as unknown;

    // Another Client Session of the same author sends the Acceptance for the Editor Session of session-a.
    const refused = [["session-c", 409], ["session-c", 409], ["session-b", 404], [undefined, 401]] as const;
    for (const [handle, status] of refused) {
      await assert.rejects(acceptProposal({ ...options, fetchImpl: sessionFetch(started.baseUrl, handle), request,
        idempotencyKey: id("e152"), antiForgery: UNUSED_NONCE }), (error) => requireStoryOSProtocolError(error).status === status);
      assert.deepEqual(await state(), { admissions: 0, receipts: 0, refusals: 0, keys: 0 });
    }
    assert.deepEqual((await getProposal(options)).proposal, revised.proposal);

    // The row that the Server wrote before ADR 0165, with the Command Challenge that it binds.
    const refusal = { kind: "present", refusal_id: id("e153"), correlation_id: id("e151"), reason: "session_changed",
      boundary: "writer_session", command_schema: request.command_schema,
      refusal_profile_revision: "storyos.acceptance-refusal.fixed-fields.v1", ...BINDING,
      limit_profile_revision: "storyos.foundation.absolute.v1",
      challenge_rate_policy_revision: "storyos.project-command-challenge-rate.fixed-window.v1",
      recorded_at: "2026-12-01T00:00:00.000Z" };
    const { kind: _kind, ...columns } = refusal;
    const row = { owner_user_id: USER_A, project_id: project.projectId, proposal_id: options.proposalId,
      idempotency_key: id("e154"), command_kind: "acceptProposal", ...columns };
    const scope = `'${USER_A}', '${project.projectId}'`;
    const policy = `'${refusal.challenge_rate_policy_revision}'`;
    await queryStoryOSPostgres(`BEGIN;
      INSERT INTO storyos.project_command_challenge_rate_guards VALUES (${scope}, 1, ${policy});
      INSERT INTO storyos.project_command_challenge_rate_windows VALUES (${scope}, 1, ${policy}, '2026-12-01Z', 1);
      INSERT INTO storyos.command_idempotency VALUES (${scope}, 'acceptProposal', '${id("e154")}', 'digest');
      INSERT INTO storyos.project_command_challenges VALUES (${scope}, 'acceptProposal', '${id("e154")}', 'session', 1,
        'client', 'policy', 'limit', ${policy}, '2026-12-01Z', 'POST', 'route', 'schema', 'digest', 'nonce');
      INSERT INTO storyos.acceptance_refusals
      SELECT * FROM json_populate_record(NULL::storyos.acceptance_refusals, '${JSON.stringify(row)}');
      COMMIT`);
    const retained = { ...revised.proposal, latest_acceptance_refusal: refusal };
    assert.deepEqual((await getProposal(options)).proposal, retained);
    await stopStoryOSServer(started.server);
    started = await startServer();
    const reloaded = { ...options, baseUrl: started.baseUrl, fetchImpl: sessionFetch(started.baseUrl, "session-a") };
    assert.deepEqual((await getProposal(reloaded)).proposal, retained);
    assert.equal((await acceptProposal({ ...reloaded, request, idempotencyKey: id("e152"),
      antiForgery: UNUSED_NONCE })).effect.kind, "applied");
    assert.deepEqual((await getProposal(reloaded)).proposal.latest_acceptance_refusal, refusal);
    assert.deepEqual(await state(), { admissions: 1, receipts: 1, refusals: 1, keys: 2 });
    const story = new TestProject(TestServer.at(started.baseUrl), project.projectId, "session-a");
    const stored = JSON.parse(await queryStoryOSPostgres(`SELECT json_agg(refusal)::text
      FROM storyos.acceptance_refusals AS refusal WHERE project_id = '${project.projectId}'`)) as unknown;
    assert.deepEqual((await archivedTables(story))("acceptance_refusals"), stored);
  } finally {
    await stopStoryOSServer(started.server);
  }
});

// CODING_STANDARDS.md (Tests) records this exception. The recovery seed runs this test: it retains one altered-candidate Acceptance
// condition. No Rust adapter test alters a stored candidate, so this test changes the row with SQL.
test("acceptProposal retains altered_candidate across reload and refuses another attempt until revision", async () => {
  const server = await TestServer.start();
  try {
    await drainLeftoverWork();
    const story = await createStory(server, { title: "Altered Acceptance Novel", assistance: true });
    const chapter = async () => (await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
      chapterId: story.chapterIds[0] ?? "", fetchImpl: story.fetchImpl })).chapter;
    const before = await chapter();
    const opened = await openProposal(story);
    const { session, revised } = await reviseCandidate(story.baseUrl, story.fetchImpl, story.projectId, opened,
      freshNamespace());
    const proposal = revised.proposal;
    if (proposal.validation_receipt.kind !== "present") throw new Error("expected a Validation Receipt");
    const tampered = "Tampered narrator voice.";
    await queryStoryOSPostgres(`UPDATE storyos.proposal_revisions SET candidate_text = '${tampered}'
      WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${story.projectId}'::uuid
        AND revision_id = '${proposal.revision_id}'::uuid`);
    const acceptance = { request: {
      command_schema: "storyos.command.accept-proposal.request.v1" as const,
      accept_proposal_input: {
        proposal_revision_id: proposal.revision_id,
        validation_receipt_id: proposal.validation_receipt.validation_receipt_id,
        selected_operation_ids: [proposal.operation_id],
        expected_authoritative_revision_id: before.current_revision.revision_id,
        editor_session_id: session.editor_session.editor_session_id,
        ...story.binding(),
      },
    }, path: { proposalId: proposal.proposal_id } };
    const failed = await story.send("acceptProposal", acceptance);
    assert.deepEqual(failed.response.effect, { kind: "invalid", reason: "altered_candidate" });
    assert.deepEqual(failed.response.receipt.condition_refs, []);
    const comparison = proposal.revision_comparison;
    const expected = { ...proposal, validation: "invalid", condition_refs: [], candidate_text: tampered,
      revision_comparison: comparison.kind === "present" ? { ...comparison, spans: [{ base_from: 0, base_to: 0,
        candidate_from: 0, candidate_to: tampered.length, base_text: "", candidate_text: tampered }] } : comparison };
    const inspect = async () => (await getProposal({ baseUrl: story.baseUrl, projectId: story.projectId,
      proposalId: proposal.proposal_id, fetchImpl: story.fetchImpl })).proposal;
    assert.deepEqual(await inspect(), expected);
    const replayed = await Promise.all([0, 1].map(() => failed.command.send()));
    for (const replay of replayed) assert.deepEqual(replay, { response: failed.response, body: failed.body });

    const refused = await story.send("acceptProposal", { ...acceptance, request: { ...acceptance.request,
      accept_proposal_input: { ...acceptance.request.accept_proposal_input, ...story.binding() } } });
    assert.deepEqual(refused.response.effect, { kind: "refused", reason: "not_eligible" });
    await server.restart();
    assert.deepEqual(await inspect(), expected);
    assert.deepEqual(await chapter(), before);
    assert.equal((await inspect()).operation_resolution, "pending");
  } finally {
    await server.stop();
  }
});

test("the Project archive keeps a seeded Proposal Conflict condition after a later Revision", async () => {
  const server = await TestServer.start();
  try {
    await drainLeftoverWork();
    const story = await createStory(server, { title: "Proposal Conflict Condition Novel", assistance: true });
    const chapterId = story.chapterIds[0] ?? "";
    const chapter = async () => (await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
      chapterId, fetchImpl: story.fetchImpl })).chapter;
    const inspect = async (proposalId: string) => (await getProposal({ baseUrl: story.baseUrl,
      projectId: story.projectId, proposalId, fetchImpl: story.fetchImpl })).proposal;
    let before = await chapter();
    // openProposal refuses a decision that is not an opened prose change.
    const opened = await openProposal(story);
    assert.deepEqual(opened.proposal.source_condition, { kind: "absent" });
    const { session, revised } = await reviseCandidate(story.baseUrl, story.fetchImpl, story.projectId, opened,
      freshNamespace());
    if (revised.proposal.validation_receipt.kind !== "present") {
      throw new Error("expected validation receipt");
    }
    const headId = story.key();
    await queryStoryOSPostgres(`INSERT INTO storyos.authoritative_revisions
      SELECT owner_user_id, project_id, manuscript_object_id, '${headId}'::uuid, payload_id
      FROM storyos.authoritative_revisions WHERE project_id = '${story.projectId}'::uuid
        AND revision_id = '${before.current_revision.revision_id}'::uuid;
      INSERT INTO storyos.manuscript_revision_members
      SELECT owner_user_id, project_id, manuscript_object_id, '${headId}'::uuid,
        manuscript_block_id, block_order FROM storyos.manuscript_revision_members
      WHERE project_id = '${story.projectId}'::uuid
        AND revision_id = '${before.current_revision.revision_id}'::uuid;
      UPDATE storyos.authoritative_heads SET current_revision_id = '${headId}'::uuid
      WHERE project_id = '${story.projectId}'::uuid
        AND manuscript_object_id = '${chapterId}'::uuid`);
    before = await chapter();
    const { conflictRef, receiptId } = await seedAcceptanceCondition(story.baseUrl, story.fetchImpl,
      story.projectId, revised.proposal, session.editor_session.editor_session_id,
      before.current_revision.revision_id, "proposal_conflict", freshNamespace());
    const afterConflict = await inspect(revised.proposal.proposal_id);
    assert.equal(afterConflict.validation, "conflicted");
    assert.equal(afterConflict.revision_id, revised.proposal.revision_id);
    assert.deepEqual(afterConflict.source_condition, {
      kind: "proposal_conflict",
      proposal_conflict_ref: conflictRef,
    });
    await queryStoryOSPostgres(`UPDATE storyos.proposal_validation_conditions
      SET condition_kind = 'proposal_recovery_conflict'
      WHERE conflict_id = '${conflictRef}'::uuid`);
    assert.deepEqual((await inspect(revised.proposal.proposal_id)).source_condition, {
      kind: "proposal_recovery_conflict",
      proposal_recovery_conflict_ref: conflictRef,
    });
    await queryStoryOSPostgres(`UPDATE storyos.proposal_validation_conditions
      SET condition_kind = 'proposal_conflict'
      WHERE conflict_id = '${conflictRef}'::uuid`);
    assert.deepEqual((await inspect(revised.proposal.proposal_id)).source_condition, {
      kind: "proposal_conflict",
      proposal_conflict_ref: conflictRef,
    });
    // A candidate edit advances the current Proposal Revision. The archive keeps the condition
    // row of the earlier Revision unchanged. The test moved the Chapter Head with SQL, so the
    // edit names that current Head.
    const { revised: edited } = await reviseCandidate(story.baseUrl, story.fetchImpl, story.projectId,
      await getProposal({ baseUrl: story.baseUrl, projectId: story.projectId,
        proposalId: afterConflict.proposal_id, fetchImpl: story.fetchImpl }), freshNamespace(),
      { ...session, base_snapshot: { ...session.base_snapshot,
        authoritative_head_revision_id: before.current_revision.revision_id } });
    assert.notEqual(edited.proposal.revision_id, afterConflict.revision_id);
    assert.equal((await inspect(afterConflict.proposal_id)).revision_id, edited.proposal.revision_id);
    const archive = await story.send("exportProjectArchive", { request: {
      command_schema: "storyos.command.export-project-archive.request.v1",
      export_project_archive_input: { ...story.binding(), archive_profile: "storyos.project-export.v1",
        archive_path_profile: "storyos.archive-path.utf8-nfc-unicode-16.0.0.v1" },
    } });
    if (archive.response.effect.kind !== "admitted") throw new Error("expected admitted archive");
    const exportId = archive.response.effect.export_id;
    await settleOnce();
    assert.equal((await getExportOperation({ baseUrl: story.baseUrl, projectId: story.projectId, exportId,
      fetchImpl: story.fetchImpl })).status, "ready");
    const download = await story.fetchImpl(`${story.baseUrl}/api/v1/projects/${story.projectId}/exports/${exportId}`,
      { headers: { Accept: 'application/vnd.storyos.project-archive+zip; profile="storyos.project-export.v1"' } });
    assert.equal(download.status, 200);
    const files = zipStoreFiles(new Uint8Array(await download.arrayBuffer()));
    const conditions = JSON.parse(new TextDecoder().decode(files.get("canonical/proposal_validation_conditions.json")));
    assert.deepEqual(conditions, [{
      owner_user_id: USER_A,
      project_id: story.projectId,
      proposal_id: afterConflict.proposal_id,
      proposal_revision_id: afterConflict.revision_id,
      acceptance_receipt_id: receiptId,
      validation: "conflicted",
      conflict_id: conflictRef,
      condition_kind: "proposal_conflict",
    }]);
  } finally {
    await server.stop();
  }
});

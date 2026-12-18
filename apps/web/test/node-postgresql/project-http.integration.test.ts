// Verification: {"phase":"http-bootstrap","after":["apps/web/test/node-postgresql/protocol-http-host.integration.test.ts"]}
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, RequestOptions } from "node:http";
import { test } from "vitest";
import { promisify } from "node:util";

import {
  applyAuthorEdit, createEditorSession, createProject, createProjectChallenge,
  createProjectCommandChallenge, digestApplyAuthorEdit, digestCreateEditorSession,
  digestUpdateProject, getApplyAuthorEditOutcome, getChapter, getEditorSession, getManuscriptTree, getProject,
  listProjects, updateProject,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  ApplyAuthorEditRequest,
  ApplyAuthorEditEffect,
  CreateEditorSessionRequest,
  CreateProjectChallengeRequest,
  CreateProjectCommandChallengeRequest,
  DomainReceiptResult,
  UpdateProjectRequest,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { PROJECT_A, USER_A, USER_B, UUID_V7, challenged, createEmpty, freshNamespace, id, issueChallenge,
  problemCode, sanitizedProtocolFailure, startServer } from "../support/http-harness.ts";
import {
  queryStoryOSPostgres as queryPostgres,
  requireStoryOSProtocolError,
  sessionFetch as browserFetch,
  stopStoryOSServer as stopRealServer,
} from "../support/node-integration.ts";
import { SECURITY_POLICY_REVISION } from "../../src/client-identity.ts";

const CHAPTER_A = "018f0000-0000-7001-8000-000000000003";
const STALE_CHAPTER_A = "018f0000-0000-7001-8000-000000000006";
const UNKNOWN_CHAPTER = "018f0000-0000-7001-8000-00000000ffff";
const PROJECT_B = "018f0000-0000-7001-8000-000000000102";
const CHAPTER_B = "018f0000-0000-7001-8000-000000000103";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const execFileAsync = promisify(execFile);

async function responseSnapshot(response: Response): Promise<{ body: string; status: number }> {
  return { status: response.status, body: await response.text() };
}

async function projectAuthoritySnapshot() {
  const query = `
    SELECT json_build_object(
      'receipts', (SELECT count(*) FROM storyos.domain_receipts
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid),
      'admissions', (SELECT count(*) FROM storyos.author_command_admissions
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid
          AND command_kind = 'applyAuthorEdit'),
      'consumed_challenges', (SELECT count(*) FROM storyos.project_command_challenges
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid
          AND command_kind = 'applyAuthorEdit' AND consumed_at IS NOT NULL),
      'activities', (SELECT count(*) FROM storyos.project_activity_events
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid),
      'revision_envelopes', (SELECT count(*) FROM storyos.authoritative_revision_envelopes
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid),
      'commits', (SELECT count(*) FROM storyos.authoritative_commits
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid),
      'actions', (SELECT count(*) FROM storyos.author_action_entries
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid),
      'counter', (SELECT concat(author_action_sequence, '/', authoritative_commit_sequence,
        '/', project_activity_position) FROM storyos.scope_counters
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid),
      'zero_authority_activities', (SELECT count(*)
        FROM storyos.domain_receipts AS receipt
        JOIN storyos.project_activity_events AS activity
          ON (activity.owner_user_id, activity.project_id, activity.receipt_id) =
             (receipt.owner_user_id, receipt.project_id, receipt.receipt_id)
        WHERE receipt.owner_user_id = '${USER_A}'::uuid
          AND receipt.project_id = '${PROJECT_A}'::uuid
          AND receipt.result_kind <> 'authoritative_applied')
    )::text`;
  return JSON.parse(await queryPostgres(query));
}

function httpGet(
  url: string | URL,
  headers: NonNullable<RequestOptions["headers"]>,
): Promise<{ body: string; headers: IncomingHttpHeaders; status: number | undefined }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { headers }, (response) => {
      response.setEncoding("utf8");
      let body = "";
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({
        status: response.statusCode, body, headers: response.headers,
      }));
    });
    request.on("error", reject);
    request.end();
  });
}

function protocolFailure(error: unknown, status: number): boolean {
  return requireStoryOSProtocolError(error).status === status;
}

function createChallengeRequest(
  idempotencyKey: string,
  title: string,
  correlationId: string,
): CreateProjectChallengeRequest {
  return {
    command_schema: "storyos.command.create-project.request.v1",
    create_project_input: {
      title,
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: correlationId,
    },
    idempotency_key: idempotencyKey,
  };
}

function renameRequest(title: string, expectedProjectRevision: string, correlationId: string): UpdateProjectRequest {
  return {
    command_schema: "storyos.command.update-project.request.v1",
    update_project_input: {
      title,
      expected_project_revision: expectedProjectRevision,
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: correlationId,
    },
  };
}

async function projectEffectSnapshot() {
  return JSON.parse(await queryPostgres(`
    SELECT json_build_object(
      'projects', (SELECT count(*) FROM storyos.projects),
      'admissions', (SELECT count(*) FROM storyos.author_command_admissions),
      'receipts', (SELECT count(*) FROM storyos.domain_receipts),
      'activities', (SELECT count(*) FROM storyos.project_activity_events),
      'chapters', (SELECT count(*) FROM storyos.manuscript_objects)
    )::text`));
}

test("Project command challenges bind Origin, Scope, nonce, and idempotency on real PostgreSQL", async () => {
  const { baseUrl, server } = await startServer();
  const request: CreateProjectCommandChallengeRequest = {
    method: "PATCH",
    route_template: "/api/v1/projects/{project_id}",
    command_schema: "storyos.command.update-project.request.v1",
    canonical_command_digest: {
      algorithm: "sha256",
      profile: "storyos.command.updateProject.jcs.v1",
      value_hex_lowercase: "d".repeat(64),
    },
    idempotency_key: "018f0000-0000-7001-8000-000000000014",
  };
  try {
    const options = {
      baseUrl, projectId: PROJECT_A, request, fetchImpl: browserFetch(baseUrl, "session-a"),
    };
    const first = await createProjectCommandChallenge(options);
    const retry = await createProjectCommandChallenge(options);
    assert.deepEqual(retry, first);
    assert.match(first.nonce, /^[0-9a-f]{64}$/);
    assert.equal(first.limit_profile_revision, "storyos.foundation.absolute.v1");

    await assert.rejects(
      createProjectCommandChallenge({
        ...options,
        request: {
          ...request,
          canonical_command_digest: { ...request.canonical_command_digest, value_hex_lowercase: "e".repeat(64) },
        },
      }),
      (error) => protocolFailure(error, 409),
    );
    await assert.rejects(
      createProjectCommandChallenge({
        ...options,
        request: {
          ...request,
          idempotency_key: "018f0000-0000-7001-8000-000000000017",
          canonical_command_digest: { ...request.canonical_command_digest, profile: "storyos.command.other.jcs.v1" },
        },
      }),
      (error) => protocolFailure(error, 400),
    );
    const editorSession = await createProjectCommandChallenge({
      ...options,
      request: {
        method: "POST",
        route_template: "/api/v1/projects/{project_id}/editor-sessions",
        command_schema: "storyos.command.create-editor-session.request.v1",
        canonical_command_digest: {
          algorithm: "sha256",
          profile: "storyos.command.createEditorSession.jcs.v1",
          value_hex_lowercase: "f".repeat(64),
        },
        idempotency_key: "018f0000-0000-7001-8000-000000000018",
      },
    });
    assert.match(editorSession.nonce, /^[0-9a-f]{64}$/);
    await assert.rejects(
      createProjectCommandChallenge({
        ...options, projectId: PROJECT_B,
        request: { ...request, idempotency_key: "018f0000-0000-7001-8000-000000000015" },
      }),
      (error) => sanitizedProtocolFailure(error, 404, /Project B|secret/),
    );

    const refererOnly = await fetch(new URL(`/api/v1/projects/${PROJECT_A}/anti-forgery-challenges`, baseUrl), {
      method: "POST",
      headers: {
        referer: `${baseUrl}/projects/${PROJECT_A}`,
        cookie: "storyos_session=session-a",
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...request, idempotency_key: "018f0000-0000-7001-8000-000000000016" }),
    });
    assert.equal(refererOnly.status, 403);

  } finally {
    await stopRealServer(server);
  }
});

test("each Editor Session settles its own Author Edit and exact retries return one result", async () => {
  const { baseUrl, server } = await startServer({ sessions: {
    "session-a": USER_A, "session-a-alt": USER_A, "session-b": USER_B,
  } });
  const requests: readonly [CreateEditorSessionRequest, CreateEditorSessionRequest] = [
    {
      command_schema: "storyos.command.create-editor-session.request.v1",
      client_contract_revision: "storyos.web-client.release-1.v3",
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: "018f0000-0000-7001-8000-000000000020",
    },
    {
      command_schema: "storyos.command.create-editor-session.request.v1",
      client_contract_revision: "storyos.web-client.release-1.v3",
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: "018f0000-0000-7001-8000-000000000021",
    },
  ];
  const keys: readonly [string, string] = [
    "018f0000-0000-7001-8000-000000000022",
    "018f0000-0000-7001-8000-000000000023",
  ];
  try {
    assert.deepEqual(await digestCreateEditorSession(requests[0]), await digestCreateEditorSession({
      correlation_id: requests[0].correlation_id,
      security_policy_revision: requests[0].security_policy_revision,
      command_schema: requests[0].command_schema,
      client_contract_revision: requests[0].client_contract_revision,
    }));
    const challenges = await Promise.all(requests.map(async (request, index) => {
      const idempotencyKey = keys[index];
      assert.ok(idempotencyKey);
      return createProjectCommandChallenge({
        baseUrl, projectId: PROJECT_A, fetchImpl: browserFetch(baseUrl, "session-a"),
        request: {
          method: "POST",
          route_template: "/api/v1/projects/{project_id}/editor-sessions",
          command_schema: request.command_schema,
          canonical_command_digest: await digestCreateEditorSession(request),
          idempotency_key: idempotencyKey,
        },
      });
    }));
    const firstChallenge = challenges.at(0);
    assert.ok(firstChallenge);
    const sessionUrl = new URL(`/api/v1/projects/${PROJECT_A}/editor-sessions`, baseUrl);
    const refererOnly = await fetch(sessionUrl, {
      method: "POST",
      headers: { referer: `${baseUrl}/projects/${PROJECT_A}`, cookie: "storyos_session=session-a",
        "content-type": "application/json", "idempotency-key": keys[0],
        "x-storyos-anti-forgery": firstChallenge.nonce },
      body: JSON.stringify(requests[0]),
    });
    assert.equal(refererOnly.status, 403);
    const missingChallenge = await fetch(sessionUrl, {
      method: "POST",
      headers: { origin: baseUrl, cookie: "storyos_session=session-a",
        "content-type": "application/json", "idempotency-key": keys[0] },
      body: JSON.stringify(requests[0]),
    });
    assert.equal(missingChallenge.status, 400);
    await assert.rejects(createEditorSession({
      baseUrl, projectId: PROJECT_A, request: requests[0], idempotencyKey: keys[0],
      antiForgery: firstChallenge.nonce, fetchImpl: browserFetch(baseUrl, "session-b"),
    }), (error) => sanitizedProtocolFailure(error, 422, /Project A|Authoritative A/));
    const sessions = await Promise.all(requests.map((request, index) => {
      const idempotencyKey = keys[index];
      const challenge = challenges[index];
      assert.ok(idempotencyKey);
      assert.ok(challenge);
      return createEditorSession({
        baseUrl, projectId: PROJECT_A, request, idempotencyKey,
        antiForgery: challenge.nonce, fetchImpl: browserFetch(baseUrl, "session-a"),
      });
    }));
    // ADR 0107: the two Editor Sessions of one Project are both open, and each of them writes.
    assert.equal(new Set(sessions.map((session) => session.editor_session.editor_session_id)).size, 2);
    assert.deepEqual(sessions.map((session) => session.editor_session.disposition), ["open", "open"]);
    const currentIndex = 0;
    const currentSession = sessions[currentIndex];
    const currentRequest = requests[currentIndex];
    const currentKey = keys[currentIndex];
    const currentChallenge = challenges[currentIndex];
    assert.ok(currentSession);
    assert.ok(currentRequest);
    assert.ok(currentKey);
    assert.ok(currentChallenge);
    assert.deepEqual(await createEditorSession({
      baseUrl, projectId: PROJECT_A, request: currentRequest,
      idempotencyKey: currentKey, antiForgery: currentChallenge.nonce,
      fetchImpl: browserFetch(baseUrl, "session-a"),
    }), currentSession);
    const read = await getEditorSession({
      baseUrl, projectId: PROJECT_A,
      editorSessionId: currentSession.editor_session.editor_session_id,
      fetchImpl: browserFetch(baseUrl, "session-a"),
    });
    const { schema_id: createSchema, correlation_id: createCorrelation, ...created } = currentSession;
    const { schema_id: readSchema, correlation_id: readCorrelation, ...readPayload } = read;
    assert.deepEqual(readPayload, created);
    assert.equal(createSchema, "storyos.command.create-editor-session.response.v2");
    assert.equal(readSchema, "storyos.query.editor-session.response.v2");
    assert.match(createCorrelation, UUID);
    assert.match(readCorrelation, UUID);
    await assert.rejects(getEditorSession({
      baseUrl, projectId: PROJECT_A,
      editorSessionId: currentSession.editor_session.editor_session_id,
      fetchImpl: browserFetch(baseUrl, "session-b"),
    }), (error) => sanitizedProtocolFailure(error, 404, /Project A|Authoritative A/));
    await assert.rejects(createEditorSession({
      baseUrl, projectId: PROJECT_A,
      request: { ...currentRequest, correlation_id: "018f0000-0000-7001-8000-000000000099" },
      idempotencyKey: currentKey, antiForgery: currentChallenge.nonce,
      fetchImpl: browserFetch(baseUrl, "session-a"),
    }), (error) => protocolFailure(error, 422));

    const authorEditRequest: ApplyAuthorEditRequest = {
      command_schema: "storyos.command.apply-author-edit.request.v2",
      client_contract_revision: "storyos.web-client.release-1.v3",
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: "018f0000-0000-7001-8000-000000000024",
      editor_session_id: currentSession.editor_session.editor_session_id,
      chapter_id: currentSession.base_snapshot.chapter_id,
      expected_authoritative_revision_id:
        currentSession.base_snapshot.authoritative_head_revision_id,
      expected_proposal_head_revision_ids:
        currentSession.base_snapshot.proposal_head_revision_ids,
      target_refs: currentSession.base_snapshot.target_refs,
      observed_ownership_partition:
        currentSession.base_snapshot.observed_ownership_partition,
      editor_contract_revision: "storyos.editor-contract.release-1.v3",
      undo_group_id: "018f0000-0000-7001-8000-000000000025",
      completed_intent_record_id: "018f0000-0000-7001-8000-000000000026",
      local_intent_sequence: "1",
      author_edit_units: [{
        normalized_primitives: [{ kind: "replace_block_selection",
          manuscript_block_id: currentSession.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 15, to: 15, text: "x" }],
        selection_snapshot: {
          coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 15, to: 15,
        },
      }, {
        normalized_primitives: [{ kind: "replace_block_selection",
          manuscript_block_id: currentSession.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 15, to: 16, text: "!" }],
        selection_snapshot: {
          coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 15, to: 16,
        },
      }],
    };
    const emptyAuthority = {
      receipts: 0,
      admissions: 0,
      consumed_challenges: 0,
      activities: 0,
      revision_envelopes: 0,
      commits: 0,
      actions: 0,
      counter: null,
      zero_authority_activities: 0,
    };
    const firstAuthorEditUnit = authorEditRequest.author_edit_units.at(0);
    assert.ok(firstAuthorEditUnit);
    const firstAuthorEditPrimitive = firstAuthorEditUnit.normalized_primitives.at(0);
    assert.ok(firstAuthorEditPrimitive);
    const limitCases: Array<{
      author_edit_units: ApplyAuthorEditRequest["author_edit_units"];
      code: string;
      name: string;
      status: number;
      suffix: string;
    }> = [
      {
        name: "unit count",
        status: 422,
        code: "command_target_refused",
        suffix: "080",
        author_edit_units: Array.from({ length: 241 }, () => firstAuthorEditUnit),
      },
      {
        name: "primitive count",
        status: 422,
        code: "command_target_refused",
        suffix: "081",
        author_edit_units: [{
          ...firstAuthorEditUnit,
          // One more than the 2,000 primitives of one Author Edit (ADR 0136).
          normalized_primitives: Array.from(
            { length: 2_001 }, () => firstAuthorEditPrimitive,
          ),
        }],
      },
      {
        name: "wire body bytes",
        status: 413,
        code: "payload_too_large",
        suffix: "082",
        author_edit_units: [{
          normalized_primitives: [{
            kind: "replace_block_selection", manuscript_block_id: currentSession.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id,
            from: 15, to: 15, text: "x".repeat(1048576),
          }],
          selection_snapshot: {
            coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 15, to: 15,
          },
        }],
      },
    ];
    for (const limitCase of limitCases) {
      const request: ApplyAuthorEditRequest = {
        ...authorEditRequest,
        correlation_id: `018f0000-0000-7001-8000-000000000${limitCase.suffix}`,
        undo_group_id: `018f0000-0000-7001-8000-000000000${String(
          Number(limitCase.suffix) + 10,
        ).padStart(3, "0")}`,
        completed_intent_record_id:
          `018f0000-0000-7001-8000-000000000${String(
            Number(limitCase.suffix) + 20,
          ).padStart(3, "0")}`,
        author_edit_units: limitCase.author_edit_units,
      };
      const idempotencyKey =
        `018f0000-0000-7001-8000-000000000${String(
          Number(limitCase.suffix) + 30,
        ).padStart(3, "0")}`;
      const challenge = await issueChallenge(baseUrl, browserFetch(baseUrl, "session-a"), PROJECT_A, "POST",
        "/api/v1/projects/{project_id}/manuscript/author-edits", request.command_schema,
        await digestApplyAuthorEdit(request), idempotencyKey);
      await assert.rejects(applyAuthorEdit({
        baseUrl, projectId: PROJECT_A, request, idempotencyKey,
        antiForgery: challenge.nonce, fetchImpl: browserFetch(baseUrl, "session-a"),
      }), (error) => protocolFailure(error, limitCase.status) && problemCode(error) === limitCase.code,
      limitCase.name);
      assert.deepEqual(await projectAuthoritySnapshot(), emptyAuthority, limitCase.name);
    }
    const authorEditKey = "018f0000-0000-7001-8000-000000000027";
    const authorEditChallenge = await createProjectCommandChallenge({
      baseUrl, projectId: PROJECT_A, fetchImpl: browserFetch(baseUrl, "session-a"),
      request: {
        method: "POST",
        route_template: "/api/v1/projects/{project_id}/manuscript/author-edits",
        command_schema: authorEditRequest.command_schema,
        canonical_command_digest: await digestApplyAuthorEdit(authorEditRequest),
        idempotency_key: authorEditKey,
      },
    });
    let pendingOutcomeResponse: Response | undefined;
    const pendingOutcome = await getApplyAuthorEditOutcome({
      baseUrl, projectId: PROJECT_A, idempotencyKey: authorEditKey,
      antiForgery: authorEditChallenge.nonce,
      fetchImpl: async (url, options) => {
        pendingOutcomeResponse = await browserFetch(baseUrl, "session-a")(url, options);
        return pendingOutcomeResponse;
      },
    });
    const { correlation_id: pendingQueryCorrelation, ...pendingOutcomePayload } = pendingOutcome;
    assert.match(pendingQueryCorrelation, UUID);
    assert.notEqual(pendingQueryCorrelation, authorEditRequest.correlation_id);
    assert.ok(pendingOutcomeResponse);
    assert.equal(pendingOutcomeResponse.headers.get("cache-control"), "no-store");
    assert.deepEqual(pendingOutcomePayload, {
      schema_id: "storyos.query.apply-author-edit-outcome.response.v2",
      project_scope: { owner_user_id: USER_A, project_id: PROJECT_A },
      outcome: {
        outcome_kind: "still_unknown",
        observation: {
          observation_kind: "challenge_issued",
          expires_at: authorEditChallenge.expires_at,
        },
      },
    });
    assert.deepEqual(await projectAuthoritySnapshot(), emptyAuthority);
    const pendingOutcomeUrl = new URL(
      `/api/v1/projects/${PROJECT_A}/manuscript/author-edit-outcomes/${authorEditKey}`,
      baseUrl,
    );
    const refererOnlyOutcome = await fetch(pendingOutcomeUrl, {
      headers: {
        referer: `${baseUrl}/projects/${PROJECT_A}?panel=journal`,
        cookie: "storyos_session=session-a",
        "x-storyos-anti-forgery": authorEditChallenge.nonce,
      },
    });
    assert.equal(refererOnlyOutcome.status, 200);
    assert.equal(refererOnlyOutcome.headers.get("cache-control"), "no-store");
    assert.equal((await refererOnlyOutcome.json()).outcome.outcome_kind, "still_unknown");
    const hostileOrigin = await fetch(pendingOutcomeUrl, {
      headers: {
        origin: "https://attacker.invalid",
        referer: `${baseUrl}/projects/${PROJECT_A}`,
        cookie: "storyos_session=session-a",
        "x-storyos-anti-forgery": authorEditChallenge.nonce,
      },
    });
    assert.equal(hostileOrigin.status, 403);
    assert.equal(hostileOrigin.headers.get("cache-control"), "no-store");
    assert.equal((await hostileOrigin.json()).code, "request_site_refused");
    const unauthenticatedOutcome = await fetch(pendingOutcomeUrl, {
      headers: {
        origin: baseUrl,
        "x-storyos-anti-forgery": authorEditChallenge.nonce,
      },
    });
    assert.equal(unauthenticatedOutcome.status, 401);
    assert.equal(unauthenticatedOutcome.headers.get("cache-control"), "no-store");
    assert.equal((await unauthenticatedOutcome.json()).code, "authentication_required");
    const unavailableCases = [
      {
        url: pendingOutcomeUrl,
        headers: {
          origin: baseUrl,
          cookie: "storyos_session=session-a",
          "x-storyos-anti-forgery": "0".repeat(64),
        },
      },
      {
        url: new URL(
          `/api/v1/projects/${PROJECT_A}/manuscript/author-edit-outcomes/`
            + "018f0000-0000-7001-8000-000000000121",
          baseUrl,
        ),
        headers: {
          origin: baseUrl,
          cookie: "storyos_session=session-a",
          "x-storyos-anti-forgery": authorEditChallenge.nonce,
        },
      },
      {
        url: pendingOutcomeUrl,
        headers: {
          origin: baseUrl,
          cookie: "storyos_session=session-a-alt",
          "x-storyos-anti-forgery": authorEditChallenge.nonce,
        },
      },
      {
        url: new URL(
          `/api/v1/projects/${PROJECT_B}/manuscript/author-edit-outcomes/${authorEditKey}`,
          baseUrl,
        ),
        headers: {
          origin: baseUrl,
          cookie: "storyos_session=session-b",
          "x-storyos-anti-forgery": authorEditChallenge.nonce,
        },
      },
    ];
    const unavailableProblem = {
      schema_id: "storyos.problem.v1",
      code: "resource_unavailable",
      message: "The requested resource is unavailable.",
    };
    for (const unavailableCase of unavailableCases) {
      const response = await fetch(unavailableCase.url, { headers: unavailableCase.headers });
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const problemBody = await response.json();
      assert.deepEqual(problemBody, unavailableProblem);
      assert.ok(!JSON.stringify(problemBody).includes(authorEditChallenge.nonce));
      assert.ok(!JSON.stringify(problemBody).includes(authorEditKey));
    }
    for (const invalidProof of [undefined, "A".repeat(64)]) {
      const headers = new Headers({ origin: baseUrl, cookie: "storyos_session=session-a" });
      if (invalidProof !== undefined) headers.set("x-storyos-anti-forgery", invalidProof);
      const response = await fetch(pendingOutcomeUrl, { headers });
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("cache-control"), "no-store");
      await response.arrayBuffer();
    }
    const repeatedProof = await httpGet(pendingOutcomeUrl, {
      origin: baseUrl,
      cookie: "storyos_session=session-a",
      "x-storyos-anti-forgery": [authorEditChallenge.nonce, authorEditChallenge.nonce],
    });
    assert.equal(repeatedProof.status, 400);
    assert.equal(repeatedProof.headers["cache-control"], "no-store");
    const wrongMethod = await fetch(pendingOutcomeUrl, {
      method: "POST",
      headers: {
        origin: baseUrl,
        cookie: "storyos_session=session-a",
        "x-storyos-anti-forgery": authorEditChallenge.nonce,
      },
    });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("cache-control"), "no-store");
    assert.deepEqual(await wrongMethod.json(), {
      schema_id: "storyos.problem.v1",
      code: "method_not_allowed",
      message: "The request method is not allowed.",
    });
    assert.deepEqual(await projectAuthoritySnapshot(), emptyAuthority);
    const rejectedKey = "018f0000-0000-7001-8000-000000000120";
    const rejectedChallenge = await createProjectCommandChallenge({
      baseUrl, projectId: PROJECT_A, fetchImpl: browserFetch(baseUrl, "session-a"),
      request: {
        method: "POST",
        route_template: "/api/v1/projects/{project_id}/manuscript/author-edits",
        command_schema: authorEditRequest.command_schema,
        canonical_command_digest: await digestApplyAuthorEdit(authorEditRequest),
        idempotency_key: rejectedKey,
      },
    });
    const postgresContainer = process.env.STORYOS_TEST_POSTGRES_CONTAINER;
    assert.ok(postgresContainer, "run through scripts/verify-project-scope.sh");
    await execFileAsync("docker", [
      "exec", postgresContainer, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres",
      "-c", `UPDATE storyos.project_command_challenges
        SET expires_at = clock_timestamp() - interval '1 second'
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid
          AND command_kind = 'applyAuthorEdit' AND idempotency_key = '${rejectedKey}'::uuid`,
    ]);
    const rejectedOutcome = await getApplyAuthorEditOutcome({
      baseUrl, projectId: PROJECT_A, idempotencyKey: rejectedKey,
      antiForgery: rejectedChallenge.nonce, fetchImpl: browserFetch(baseUrl, "session-a"),
    });
    const { correlation_id: rejectedCorrelation, ...rejectedPayload } = rejectedOutcome;
    assert.match(rejectedCorrelation, UUID);
    assert.deepEqual(rejectedPayload, {
      schema_id: "storyos.query.apply-author-edit-outcome.response.v2",
      project_scope: { owner_user_id: USER_A, project_id: PROJECT_A },
      outcome: {
        outcome_kind: "rejected",
        reason: "challenge_expired_unconsumed",
      },
    });
    assert.deepEqual(await projectAuthoritySnapshot(), emptyAuthority);
    const authorEditUrl = new URL(
      `/api/v1/projects/${PROJECT_A}/manuscript/author-edits`, baseUrl,
    );
    const refererOnlyAuthorEdit = await fetch(authorEditUrl, {
      method: "POST",
      headers: {
        referer: `${baseUrl}/projects/${PROJECT_A}`,
        cookie: "storyos_session=session-a",
        "content-type": "application/json",
        "idempotency-key": authorEditKey,
        "x-storyos-anti-forgery": authorEditChallenge.nonce,
      },
      body: JSON.stringify(authorEditRequest),
    });
    assert.equal(refererOnlyAuthorEdit.status, 403);
    const authorEditOptions = {
      baseUrl,
      projectId: PROJECT_A,
      request: authorEditRequest,
      idempotencyKey: authorEditKey,
      antiForgery: authorEditChallenge.nonce,
      fetchImpl: browserFetch(baseUrl, "session-a"),
    };
    await assert.rejects(applyAuthorEdit({
      ...authorEditOptions,
      fetchImpl: async (url, options) => {
        const response = await browserFetch(baseUrl, "session-a")(url, options);
        await response.arrayBuffer();
        throw new Error("simulated acknowledgement delivery loss");
      },
    }), /simulated acknowledgement delivery loss/);
    let committedOutcomeResponse: Response | undefined;
    const committedOutcome = await getApplyAuthorEditOutcome({
      baseUrl, projectId: PROJECT_A, idempotencyKey: authorEditKey,
      antiForgery: authorEditChallenge.nonce,
      fetchImpl: async (url, options) => {
        committedOutcomeResponse = await browserFetch(baseUrl, "session-a")(url, options);
        return committedOutcomeResponse;
      },
    });
    assert.ok(committedOutcomeResponse);
    assert.equal(committedOutcomeResponse.headers.get("cache-control"), "no-store");
    assert.match(committedOutcome.correlation_id, UUID);
    assert.notEqual(committedOutcome.correlation_id, authorEditRequest.correlation_id);
    if (committedOutcome.outcome.outcome_kind !== "committed") {
      throw new Error("the lost acknowledgement did not settle as committed");
    }
    const settlement = committedOutcome.outcome.response;
    assert.equal(settlement.correlation_id, authorEditRequest.correlation_id);
    assert.equal(settlement.receipt.result, "authoritative_applied");
    if (settlement.effect.kind !== "authoritative_applied") {
      throw new Error("the settled Author Edit was not authoritative");
    }
    assert.equal(settlement.effect.authoritative_revision.body, "Authoritative A!");
    assert.equal(settlement.completed_intent_record_id,
      authorEditRequest.completed_intent_record_id);
    assert.deepEqual(await applyAuthorEdit(authorEditOptions), settlement);
    const authorityAfterLostAcknowledgement = await projectAuthoritySnapshot();
    const repeatedCommitted = await getApplyAuthorEditOutcome({
      baseUrl, projectId: PROJECT_A, idempotencyKey: authorEditKey,
      antiForgery: authorEditChallenge.nonce, fetchImpl: browserFetch(baseUrl, "session-a"),
    });
    if (repeatedCommitted.outcome.outcome_kind !== "committed") {
      throw new Error("the repeated outcome did not stay committed");
    }
    assert.deepEqual(repeatedCommitted.outcome.response, settlement);
    assert.deepEqual(await projectAuthoritySnapshot(), authorityAfterLostAcknowledgement);
    // An Author Edit admitted before ADR 0107 has the v1 request form, whose payload names a writer generation. The
    // statements give the stored rows that form and the digest of its payload, and the outcome stays readable.
    const rowOf = `owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid
      AND idempotency_key = '${authorEditKey}'::uuid`;
    const storedPayload = JSON.parse(await queryPostgres(`SELECT command_payload::text
      FROM storyos.author_command_admissions WHERE ${rowOf}`)) as Record<string, unknown>;
    const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
      : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)
        .sort(([left], [right]) => left < right ? -1 : 1).map(([key, entry]) => [key, sorted(entry)])) : value;
    const digestOf = (payload: Record<string, unknown>) => `sha256:storyos.command.applyAuthorEdit.jcs.v1:${
      createHash("sha256").update(JSON.stringify(sorted(payload))).digest("hex")}`;
    assert.equal(digestOf(storedPayload), await queryPostgres(`SELECT canonical_command_digest
      FROM storyos.author_command_admissions WHERE ${rowOf}`));
    const storedForm = (payload: Record<string, unknown>) => {
      const digest = digestOf(payload);
      return queryPostgres(`WITH challenge AS (
        UPDATE storyos.project_command_challenges SET command_schema = '${String(payload.command_schema)}',
          canonical_command_digest = '${digest}' WHERE ${rowOf} RETURNING 1
      ), idempotency AS (
        UPDATE storyos.command_idempotency SET canonical_command_digest = '${digest}'
         WHERE ${rowOf} AND command_kind = 'applyAuthorEdit' RETURNING 1
      ), receipt AS (
        UPDATE storyos.domain_receipts SET command_digest = '${digest}' WHERE ${rowOf} RETURNING 1
      ) UPDATE storyos.author_command_admissions SET command_schema = '${String(payload.command_schema)}',
          canonical_command_digest = '${digest}',
          command_payload = '${JSON.stringify(payload).replaceAll("'", "''")}'::jsonb
        FROM challenge, idempotency, receipt WHERE ${rowOf}`);
    };
    const earlierPayload = { ...storedPayload, command_schema: "storyos.command.apply-author-edit.request.v1",
      writer_generation: "1" };
    await storedForm(earlierPayload);
    const earlierForm = await getApplyAuthorEditOutcome({
      baseUrl, projectId: PROJECT_A, idempotencyKey: authorEditKey,
      antiForgery: authorEditChallenge.nonce, fetchImpl: browserFetch(baseUrl, "session-a"),
    });
    // The Receipt names the digest of the v1 request.
    const { receipt } = repeatedCommitted.outcome.response;
    assert.deepEqual(earlierForm.outcome, { outcome_kind: "committed", response: {
      ...repeatedCommitted.outcome.response, receipt: { ...receipt, command_digest: { ...receipt.command_digest,
        value_hex_lowercase: digestOf(earlierPayload).split(":").at(-1) } } } });
    await storedForm(storedPayload);

    const outcomeRequests: Array<{
      effect: ApplyAuthorEditEffect;
      expected: DomainReceiptResult;
      request: ApplyAuthorEditRequest;
    }> = [
      {
        expected: "conflicted",
        effect: {
          kind: "conflicted",
          reason: "stale_authoritative_head",
          current_authoritative_revision_id: settlement.effect.authoritative_revision.revision_id,
        },
        request: {
          ...authorEditRequest,
          correlation_id: "018f0000-0000-7001-8000-000000000040",
          undo_group_id: "018f0000-0000-7001-8000-000000000041",
          completed_intent_record_id: "018f0000-0000-7001-8000-000000000042",
          local_intent_sequence: "2",
        },
      },
      {
        expected: "no_effect",
        effect: { kind: "no_effect", reason: "content_unchanged" },
        request: {
          ...authorEditRequest,
          correlation_id: "018f0000-0000-7001-8000-000000000043",
          expected_authoritative_revision_id: settlement.effect.authoritative_revision.revision_id,
          undo_group_id: "018f0000-0000-7001-8000-000000000044",
          completed_intent_record_id: "018f0000-0000-7001-8000-000000000045",
          local_intent_sequence: "3",
          author_edit_units: [{
            normalized_primitives: [{ kind: "replace_block_selection",
              manuscript_block_id: currentSession.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 16, to: 16, text: "" }],
            selection_snapshot: {
              coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 16, to: 16,
            },
          }],
        },
      },
      {
        expected: "refused",
        effect: { kind: "refused", reason: "invalid_selection" },
        request: {
          ...authorEditRequest,
          correlation_id: "018f0000-0000-7001-8000-000000000046",
          expected_authoritative_revision_id: settlement.effect.authoritative_revision.revision_id,
          undo_group_id: "018f0000-0000-7001-8000-000000000047",
          completed_intent_record_id: "018f0000-0000-7001-8000-000000000048",
          local_intent_sequence: "4",
          author_edit_units: [{
            normalized_primitives: [{ kind: "replace_block_selection",
              manuscript_block_id: currentSession.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 16, to: 16, text: "?" }],
            selection_snapshot: {
              coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 16, to: 15,
            },
          }],
        },
      },
    ];
    for (const [index, outcome] of outcomeRequests.entries()) {
      const idempotencyKey = `018f0000-0000-7001-8000-00000000005${index}`;
      const challenge = await createProjectCommandChallenge({
        baseUrl, projectId: PROJECT_A, fetchImpl: browserFetch(baseUrl, "session-a"),
        request: {
          method: "POST",
          route_template: "/api/v1/projects/{project_id}/manuscript/author-edits",
          command_schema: outcome.request.command_schema,
          canonical_command_digest: await digestApplyAuthorEdit(outcome.request),
          idempotency_key: idempotencyKey,
        },
      });
      const options = {
        baseUrl, projectId: PROJECT_A, request: outcome.request, idempotencyKey,
        antiForgery: challenge.nonce, fetchImpl: browserFetch(baseUrl, "session-a"),
      };
      const result = await applyAuthorEdit(options);
      assert.equal(result.receipt.result, outcome.expected);
      assert.deepEqual(result.effect, outcome.effect);
      assert.deepEqual(result.receipt.authoritative_revision_ids, []);
      assert.deepEqual(result.receipt.authoritative_commit_ids, []);
      assert.equal(result.receipt.author_action_sequence, null);
      assert.deepEqual(await applyAuthorEdit(options), result);
      const authorityBeforeOutcomeRead = await projectAuthoritySnapshot();
      const queried = await getApplyAuthorEditOutcome({
        baseUrl, projectId: PROJECT_A, idempotencyKey,
        antiForgery: challenge.nonce, fetchImpl: browserFetch(baseUrl, "session-a"),
      });
      assert.match(queried.correlation_id, UUID);
      assert.notEqual(queried.correlation_id, result.correlation_id);
      if (queried.outcome.outcome_kind !== "committed") {
        throw new Error("the settled zero-authority outcome was unavailable");
      }
      assert.deepEqual(queried.outcome.response, result);
      assert.deepEqual(await projectAuthoritySnapshot(), authorityBeforeOutcomeRead);
    }

    const unknownKey = rejectedKey;
    const unknownAdmission = "018f0000-0000-7001-8000-000000000065";
    const unknownCommand = "018f0000-0000-7001-8000-000000000066";
    const unknownChallenge = rejectedChallenge;
    await queryPostgres(`WITH challenge AS (
      UPDATE storyos.project_command_challenges SET consumed_at = clock_timestamp(), expires_at = clock_timestamp() + interval '5 minutes'
       WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid AND command_kind = 'applyAuthorEdit' AND idempotency_key = '${unknownKey}'::uuid RETURNING consumed_at, expires_at
    ), progress AS (
      UPDATE storyos.command_idempotency SET outcome_kind = 'in_progress'
       WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid AND command_kind = 'applyAuthorEdit' AND idempotency_key = '${unknownKey}'::uuid RETURNING 1
    ), source AS (
      SELECT admission FROM storyos.author_command_admissions AS admission
       WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid AND idempotency_key = '${authorEditKey}'::uuid
    ) INSERT INTO storyos.author_command_admissions
      SELECT (jsonb_populate_record(NULL::storyos.author_command_admissions,
        to_jsonb(source.admission) || jsonb_build_object(
          'author_command_admission_id', '${unknownAdmission}', 'command_id', '${unknownCommand}',
          'idempotency_key', '${unknownKey}', 'challenge_consumed_at', challenge.consumed_at,
          'challenge_expires_at', challenge.expires_at))).* FROM source, challenge, progress`);
    await queryPostgres(`UPDATE storyos.author_command_admissions
      SET command_payload = command_payload - 'author_edit_units'
      WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid
        AND author_command_admission_id = '${unknownAdmission}'::uuid`);
    const unknownOptions = {
      baseUrl, projectId: PROJECT_A, idempotencyKey: unknownKey,
      antiForgery: unknownChallenge.nonce, fetchImpl: browserFetch(baseUrl, "session-a"),
    };
    const unknownObservationCount = () => queryPostgres(`SELECT count(*)
      FROM storyos.author_command_admission_outcome_unknown_observations
      WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${PROJECT_A}'::uuid
        AND author_command_admission_id = '${unknownAdmission}'::uuid`);
    assert.equal(await unknownObservationCount(), "0");
    await queryPostgres(`INSERT INTO storyos.author_command_admission_outcome_unknown_observations
      (owner_user_id, project_id, observation_id, author_command_admission_id, last_provable_boundary, reason)
      VALUES ('${USER_A}'::uuid, '${PROJECT_A}'::uuid, '018f0000-0000-7001-8000-000000000067'::uuid, '${unknownAdmission}'::uuid,
       'admission_committed', 'acknowledgement_missing')`);
    assert.equal(await unknownObservationCount(), "1");
    const authorityBeforeObservation = await projectAuthoritySnapshot();
    const unknownBefore = await getApplyAuthorEditOutcome(unknownOptions);
    assert.deepEqual(unknownBefore.outcome, {
      outcome_kind: "requires_reconfirmation",
      command_id: unknownCommand,
      author_command_admission_id: unknownAdmission,
      reconfirmation_reason: "direct_edit_intent_unrecoverable",
    });
    assert.equal(await unknownObservationCount(), "1");
    const unknownAfter = await getApplyAuthorEditOutcome(unknownOptions);
    assert.deepEqual(unknownAfter.outcome, unknownBefore.outcome);
    assert.deepEqual(await projectAuthoritySnapshot(), authorityBeforeObservation);

    // The other Editor Session names the current Revision, and its Author Edit applies.
    const otherSession = sessions[1];
    assert.ok(otherSession);
    const otherRequest = (ns: string, expectedRevision: string, sequence: string): ApplyAuthorEditRequest => ({
      ...authorEditRequest,
      correlation_id: `018f0000-0000-7001-8000-0000000000${ns}0`,
      editor_session_id: otherSession.editor_session.editor_session_id,
      expected_authoritative_revision_id: expectedRevision,
      undo_group_id: `018f0000-0000-7001-8000-0000000000${ns}1`,
      completed_intent_record_id: `018f0000-0000-7001-8000-0000000000${ns}2`,
      local_intent_sequence: sequence,
      author_edit_units: [{
        normalized_primitives: [{ kind: "replace_block_selection",
          manuscript_block_id: otherSession.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 0, to: 0, text: "y" }],
        selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 0, to: 0 },
      }],
    });
    async function sendOther(request: ApplyAuthorEditRequest, idempotencyKey: string, nonce?: string) {
      const challenge = await createProjectCommandChallenge({
        baseUrl, projectId: PROJECT_A, fetchImpl: browserFetch(baseUrl, "session-a"),
        request: {
          method: "POST",
          route_template: "/api/v1/projects/{project_id}/manuscript/author-edits",
          command_schema: request.command_schema,
          canonical_command_digest: await digestApplyAuthorEdit(request),
          idempotency_key: idempotencyKey,
        },
      });
      return applyAuthorEdit({
        baseUrl, projectId: PROJECT_A, request, idempotencyKey,
        antiForgery: nonce ?? challenge.nonce, fetchImpl: browserFetch(baseUrl, "session-a"),
      });
    }
    const firstRevision = settlement.effect.authoritative_revision.revision_id;
    const otherApplied = await sendOther(otherRequest("7", firstRevision, "1"),
      "018f0000-0000-7001-8000-000000000073");
    if (otherApplied.effect.kind !== "authoritative_applied") throw new Error("the other Editor Session did not apply");
    assert.equal(otherApplied.receipt.result, "authoritative_applied");
    const secondRevision = otherApplied.effect.authoritative_revision.revision_id;
    assert.notEqual(secondRevision, firstRevision);
    // The first run gives the Editor Session state that a read right after it gives (ADR 0106).
    const { schema_id: _otherSchema, correlation_id: _otherCorrelation, project_scope: _otherScope, ...otherRead } =
      await getEditorSession({ baseUrl, projectId: PROJECT_A,
        editorSessionId: otherSession.editor_session.editor_session_id, fetchImpl: browserFetch(baseUrl, "session-a") });
    assert.equal(otherApplied.editor_session_state?.base_snapshot.authoritative_head_revision_id, secondRevision);
    assert.deepEqual(otherApplied.editor_session_state, otherRead);

    // The same Editor Session names the earlier Revision, and the Server refuses the stale head.
    const staleRequest = otherRequest("8", firstRevision, "2");
    await assert.rejects(sendOther(staleRequest, "018f0000-0000-7001-8000-000000000083", "0".repeat(64)),
      (error) => protocolFailure(error, 422) && problemCode(error) === "challenge_invalid");
    const stale = await sendOther(staleRequest, "018f0000-0000-7001-8000-000000000084");
    assert.equal(stale.receipt.result, "conflicted");
    assert.deepEqual(stale.effect, {
      kind: "conflicted",
      reason: "stale_authoritative_head",
      current_authoritative_revision_id: secondRevision,
    });
  } finally {
    await stopRealServer(server);
  }
});

test("the real challenge endpoint returns a sanitized rate refusal with retry time", async () => {
  const { baseUrl, server } = await startServer();
  const request: CreateProjectCommandChallengeRequest = {
    method: "PATCH",
    route_template: "/api/v1/projects/{project_id}",
    command_schema: "storyos.command.update-project.request.v1",
    canonical_command_digest: {
      algorithm: "sha256",
      profile: "storyos.command.updateProject.jcs.v1",
      value_hex_lowercase: "a".repeat(64),
    },
    idempotency_key: "018f0000-0000-7001-8000-000000000900",
  };
  try {
    const options = {
      baseUrl, projectId: PROJECT_B, request, fetchImpl: browserFetch(baseUrl, "session-b"),
    };
    const results = await Promise.allSettled(Array.from({ length: 21 }, (_, offset) =>
      createProjectCommandChallenge({
        ...options,
        request: {
          ...request,
          idempotency_key: `018f0000-0000-7001-8000-${String(900 + offset).padStart(12, "0")}`,
          canonical_command_digest: {
            ...request.canonical_command_digest,
            value_hex_lowercase: (offset % 16).toString(16).repeat(64),
          },
        },
      })));
    const refusals = results.filter((result) => result.status === "rejected");
    assert.ok(refusals.length >= 1);
    for (const refusal of refusals) {
      const error = refusal.reason;
      const protocolError = requireStoryOSProtocolError(error);
      assert.equal(protocolError.status, 429);
      assert.match(String(protocolError.retryAfterSeconds), /^(?:[1-9]|[1-5][0-9]|60)$/);
      assert.deepEqual(JSON.parse(protocolError.responseBody ?? "{}"), {
        schema_id: "storyos.problem.v1",
        code: "challenge_rate_limited",
        message: "The command challenge rate limit is exceeded.",
      });
      assert.doesNotMatch(
        protocolError.responseBody ?? "",
        new RegExp(`${USER_B}|${PROJECT_B}|nonce|sha256`),
      );
    }
  } finally {
    await stopRealServer(server);
  }
});

test("a sensitive Project read accepts same-origin Referer paths and queries", async () => {
  const { baseUrl, server } = await startServer();
  try {
    for (const referer of [
      `${baseUrl}?view=project`,
      `${baseUrl}/projects/${PROJECT_A}?view=editor`,
    ]) {
      const response = await fetch(new URL(`/api/v1/projects/${PROJECT_A}`, baseUrl), {
        headers: { referer, cookie: "storyos_session=session-a" },
      });

      assert.equal(response.status, 200, referer);
      assert.match(await response.text(), /Project A/, referer);
    }
  } finally {
    await stopRealServer(server);
  }
});

test("hostile Origin and Referer inputs refuse without Project disclosure", async () => {
  const { baseUrl, server } = await startServer();
  const url = new URL(`/api/v1/projects/${PROJECT_A}`, baseUrl);
  const cookie = "storyos_session=session-a";
  try {
    const foreignPort = new URL(baseUrl);
    foreignPort.port = foreignPort.port === "65535" ? "65534" : String(Number(foreignPort.port) + 1);
    const sameOriginReferer = `${baseUrl}/projects/${PROJECT_A}`;
    const hostileHeaders: Array<readonly [string, HeadersInit]> = [
      ["missing Origin and Referer", { cookie }],
      ["normalized Origin path", { origin: `${baseUrl}/foo/..`, cookie }],
      ["invalid Origin with valid Referer", {
        origin: `${baseUrl}/%story`, referer: sameOriginReferer, cookie,
      }],
      ["empty Origin with valid Referer", { origin: "", referer: sameOriginReferer, cookie }],
      ["different non-default port", { origin: foreignPort.origin, cookie }],
      ["cross-origin Referer", { referer: "https://foreign.example/project", cookie }],
      ["relative Referer", { referer: "/relative/project", cookie }],
      ["invalid Referer port", { referer: "http://127.0.0.1:99999/project", cookie }],
      ["malformed IPv6 Referer", { referer: "http://[::1/project", cookie }],
      ["userinfo Referer", { referer: baseUrl.replace("://", "://user@"), cookie }],
      ["fragment Referer", { referer: `${baseUrl}/project#fragment`, cookie }],
      ["opaque Referer", { referer: "data:text/plain,story", cookie }],
      ["non-HTTP Referer", { referer: "ftp://example.com/project", cookie }],
      ["backslash recovery", { referer: baseUrl.replace("://", ":\\\\"), cookie }],
      ["missing slashes recovery", { referer: baseUrl.replace("://", ":"), cookie }],
      ["invalid percent escape", { referer: `${baseUrl}/%story`, cookie }],
      ["unencoded at-sign", { referer: baseUrl.replace("://", "://user@name@"), cookie }],
    ];
    const cases: Array<readonly [
      string,
      { body: string; status: number | undefined },
    ]> = [];
    for (const [name, headers] of hostileHeaders) {
      cases.push([name, await responseSnapshot(await fetch(url, { headers }))]);
    }
    cases.push(
      ["non-UTF-8 Origin with valid Referer", await responseSnapshot(await fetch(url, {
        headers: {
          origin: `${baseUrl}${String.fromCharCode(0x80)}`,
          referer: sameOriginReferer,
          cookie,
        },
      }))],
      ["repeated Origin fields", await httpGet(url, [
        "origin", baseUrl,
        "origin", "https://foreign.example",
        "cookie", cookie,
      ])],
      ["repeated Referer fields", await httpGet(url, [
        "referer", `${baseUrl}/one`,
        "referer", `${baseUrl}/two`,
        "cookie", cookie,
      ])],
    );

    for (const [name, response] of cases) {
      assert.equal(response.status, 403, name);
      assert.doesNotMatch(response.body, /Project A|Authoritative A|018f0000-0000-7001/, name);
    }
  } finally {
    await stopRealServer(server);
  }
});

test("invalid bootstrap User identity prevents the Server from becoming ready", async () => {
  await assert.rejects(
    startServer({ sessions: { "session-invalid": "not-a-uuid" } }),
    /StoryOS Server exited with 1/,
  );
});

test("each User opens only their own Project and current Chapter, and other reads use non-oracular errors", async () => {
  const { baseUrl, server } = await startServer();
  try {
    const projectA = await getProject({
      baseUrl, projectId: PROJECT_A, fetchImpl: browserFetch(baseUrl, "session-a"),
    });
    assert.equal(projectA.project_scope.owner_user_id, USER_A);
    assert.deepEqual(projectA.project.open, { kind: "current_chapter", current_chapter_id: CHAPTER_A });
    assert.equal((await getChapter({
      baseUrl, projectId: PROJECT_A, chapterId: CHAPTER_A, fetchImpl: browserFetch(baseUrl, "session-a"),
    })).chapter.chapter_id, CHAPTER_A);
    const projectB = await getProject({
      baseUrl, projectId: PROJECT_B, fetchImpl: browserFetch(baseUrl, "session-b"),
    });
    assert.equal(projectB.project_scope.owner_user_id, USER_B);
    assert.deepEqual(projectB.project.open, { kind: "current_chapter", current_chapter_id: CHAPTER_B });
    const chapterB = await getChapter({
      baseUrl, projectId: PROJECT_B, chapterId: CHAPTER_B, fetchImpl: browserFetch(baseUrl, "session-b"),
    });
    assert.equal(chapterB.chapter.chapter_id, CHAPTER_B);
    assert.equal(chapterB.chapter.current_revision.body, "Authoritative B secret");
    await assert.rejects(
      getProject({ baseUrl, projectId: PROJECT_A, fetchImpl: browserFetch(baseUrl) }),
      (error) => protocolFailure(error, 401),
    );
    await assert.rejects(
      getProject({
        baseUrl, projectId: PROJECT_B, fetchImpl: browserFetch(baseUrl, "session-a"),
      }),
      (error) => sanitizedProtocolFailure(error, 404, /Project B|secret/),
    );
    const stale = await getChapter({
      baseUrl,
      projectId: PROJECT_A,
      chapterId: STALE_CHAPTER_A,
      fetchImpl: browserFetch(baseUrl, "session-a"),
    });
    assert.equal(stale.chapter.chapter_id, STALE_CHAPTER_A);
    assert.equal(stale.chapter.title, "Stale Chapter A");
    assert.equal(stale.chapter.current_revision.body, "Stale A");
    await assert.rejects(
      getChapter({
        baseUrl,
        projectId: PROJECT_A,
        chapterId: UNKNOWN_CHAPTER,
        fetchImpl: browserFetch(baseUrl, "session-a"),
      }),
      (error) => sanitizedProtocolFailure(error, 404, /Stale|body|ffff/),
    );
    const refusedOrigin = await fetch(new URL(`/api/v1/projects/${PROJECT_A}`, baseUrl), {
      headers: { origin: "https://foreign.example", cookie: "storyos_session=session-a" },
    });
    assert.equal(refusedOrigin.status, 403);
    assert.doesNotMatch(await refusedOrigin.text(), /Project A|Authoritative/);
  } finally {
    await stopRealServer(server);
  }
});

test("createProject replays its creation evidence after rename and restart", async () => {
  const ns = freshNamespace();
  let { baseUrl, server } = await startServer();
  try {
    const responseBodies: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const response = await browserFetch(baseUrl, "session-a")(input, init);
      if (response.ok && response.url.endsWith("/api/v1/projects")) {
        responseBodies.push(await response.clone().text());
      }
      return response;
    };
    const idempotencyKey = id(`${ns}0503`);
    const challengeInput = createChallengeRequest(idempotencyKey, "Original Novel", "018f0000-0000-7001-8000-000000000510");
    const challenge = await createProjectChallenge({ baseUrl, fetchImpl, request: challengeInput });
    const projectId = challenge.prospective_project_id;
    const request = {
      command_schema: challengeInput.command_schema,
      prospective_project_id: projectId,
      create_project_input: challengeInput.create_project_input,
    };
    const submitCreate = () => createProject({
      baseUrl, fetchImpl, idempotencyKey, antiForgery: challenge.nonce, request,
    });
    const first = await submitCreate();
    const firstBody = responseBodies[0];
    assert.ok(firstBody);
    const renameRequest: UpdateProjectRequest = {
      command_schema: "storyos.command.update-project.request.v1",
      update_project_input: {
        ...challengeInput.create_project_input,
        title: "Current Novel",
        expected_project_revision: "1",
      },
    };
    const renameKey = id(`${ns}0504`);
    const renameChallenge = await createProjectCommandChallenge({
      baseUrl, fetchImpl, projectId,
      request: {
        method: "PATCH",
        route_template: "/api/v1/projects/{project_id}",
        command_schema: renameRequest.command_schema,
        canonical_command_digest: await digestUpdateProject(renameRequest),
        idempotency_key: renameKey,
      },
    });
    await updateProject({
      baseUrl, fetchImpl, projectId, idempotencyKey: renameKey,
      antiForgery: renameChallenge.nonce, request: renameRequest,
    });
    assert.deepEqual(await submitCreate(), first);
    assert.equal(responseBodies.at(-1), firstBody);
    await stopRealServer(server);
    ({ baseUrl, server } = await startServer());
    assert.deepEqual(await submitCreate(), first);
    assert.equal(responseBodies.at(-1), firstBody);
    const current = await getProject({ baseUrl, fetchImpl, projectId });
    assert.equal(current.project.title, "Current Novel");
  } finally {
    await stopRealServer(server);
  }
});

test("createProjectChallenge replays, conflicts, isolates Users, and creates no Project", async () => {
  const ns = freshNamespace();
  const { baseUrl, server } = await startServer();
  const before = await projectEffectSnapshot();
  const request = createChallengeRequest(id(`${ns}0301`), "Prospective Novel", "018f0000-0000-7001-8000-000000000310");
  try {
    const options = { baseUrl, request, fetchImpl: browserFetch(baseUrl, "session-a") };
    const first = await createProjectChallenge(options);
    const retry = await createProjectChallenge(options);
    assert.deepEqual(retry, first);
    assert.match(first.prospective_project_id, UUID_V7);
    assert.equal(first.canonical_command_digest.algorithm, "sha256");
    assert.equal(first.canonical_command_digest.profile, "storyos.command.createProject.jcs.v1");
    assert.match(first.canonical_command_digest.value_hex_lowercase, /^[0-9a-f]{64}$/);
    assert.match(first.nonce, /^[0-9a-f]{64}$/);
    assert.equal(first.limit_profile_revision, "storyos.foundation.absolute.v1");

    await assert.rejects(
      createProjectChallenge({
        ...options,
        request: createChallengeRequest(id(`${ns}0301`), "Changed Title", "018f0000-0000-7001-8000-000000000310"),
      }),
      (error) => protocolFailure(error, 409),
    );

    const foreign = await createProjectChallenge({
      baseUrl,
      request: createChallengeRequest(id(`${ns}0301`), "Prospective Novel", "018f0000-0000-7001-8000-000000000310"),
      fetchImpl: browserFetch(baseUrl, "session-b"),
    });
    assert.notEqual(foreign.prospective_project_id, first.prospective_project_id);
    assert.notEqual(foreign.nonce, first.nonce);
    assert.doesNotMatch(JSON.stringify(foreign), new RegExp(first.prospective_project_id));
    assert.doesNotMatch(JSON.stringify(foreign), new RegExp(first.nonce));

    assert.deepEqual(await projectEffectSnapshot(), before);
  } finally {
    await stopRealServer(server);
  }
});

test("createProjectChallenge refuses a missing Origin without disclosing User identity", async () => {
  const ns = freshNamespace();
  const { baseUrl, server } = await startServer();
  try {
    const response = await fetch(new URL("/api/v1/anti-forgery-challenges", baseUrl), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "storyos_session=session-a",
        host: new URL(baseUrl).host,
      },
      body: JSON.stringify(createChallengeRequest(id(`${ns}0302`), "Prospective Novel", "018f0000-0000-7001-8000-000000000310")),
    });
    const body = await response.text();
    assert.equal(response.status, 403);
    assert.doesNotMatch(body, new RegExp(USER_A));
    assert.doesNotMatch(body, /nonce/);
  } finally {
    await stopRealServer(server);
  }
});

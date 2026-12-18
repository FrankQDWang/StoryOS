// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/accept-proposal-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { test } from "vitest";
import { createEditorSession, createProjectCommandChallenge, digestCreateEditorSession, getChapter, StoryOSProtocolError,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateEditorSessionRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { sendAuthorEdit } from "../support/acceptance.ts";
import { requireStoryOSProtocolError, stopStoryOSServer as stopRealServer } from "../support/node-integration.ts";
import { BINDING, challenged, freshNamespace, id, prepare, startServer } from "../support/http-harness.ts";

const AUTHOR_EDIT_CAPACITY = 120;

// The new Project gives this test its own Author Edit rate window, so other tests cannot use its units.
test("the real Server refuses Author Edit Challenge requests with HTTP 429 and Retry-After after the class capacity", async () => {
  const started = await startServer();
  try {
    const prepared = await prepare(started.baseUrl, id("b7a00001"), "Author Edit Rate Novel", "b7b0000");
    const challenge = (index: number) => createProjectCommandChallenge({
      baseUrl: started.baseUrl, projectId: prepared.projectId, fetchImpl: prepared.fetchImpl,
      request: {
        method: "POST",
        route_template: "/api/v1/projects/{project_id}/manuscript/author-edits",
        command_schema: "storyos.command.apply-author-edit.request.v2",
        canonical_command_digest: { algorithm: "sha256", profile: "storyos.command.applyAuthorEdit.jcs.v1",
          value_hex_lowercase: (index % 16).toString(16).repeat(64) },
        idempotency_key: id(`b7c${index.toString(16).padStart(5, "0")}`),
      },
    });
    // A fixed window can admit two windows of capacity near a window boundary.
    let issued = 0;
    let refusal: StoryOSProtocolError | undefined;
    while (refusal === undefined && issued <= 2 * AUTHOR_EDIT_CAPACITY) {
      try {
        await challenge(issued);
        issued += 1;
      } catch (error) {
        refusal = requireStoryOSProtocolError(error);
      }
    }
    assert.ok(refusal !== undefined, `no refusal after ${issued} Author Edit Challenge requests`);
    assert.ok(issued >= AUTHOR_EDIT_CAPACITY && issued <= 2 * AUTHOR_EDIT_CAPACITY, `issued ${issued}`);
    assert.deepEqual({
      status: refusal.status,
      retryAfter: /^(?:[1-9]|[1-5][0-9]|60)$/.test(String(refusal.retryAfterSeconds)),
      body: JSON.parse(refusal.responseBody ?? "{}"),
    }, {
      status: 429,
      retryAfter: true,
      body: { schema_id: "storyos.problem.v1", code: "challenge_rate_limited",
        message: "The command challenge rate limit is exceeded." },
    });

    // The shared class has its own counter (ADR 0038).
    const shared = await createProjectCommandChallenge({
      baseUrl: started.baseUrl, projectId: prepared.projectId, fetchImpl: prepared.fetchImpl,
      request: {
        method: "PATCH",
        route_template: "/api/v1/projects/{project_id}",
        command_schema: "storyos.command.update-project.request.v1",
        canonical_command_digest: { algorithm: "sha256", profile: "storyos.command.updateProject.jcs.v1",
          value_hex_lowercase: "a".repeat(64) },
        idempotency_key: id("b7d00001"),
      },
    });
    assert.match(shared.nonce, /^[0-9a-f]{64}$/);
  } finally {
    await stopRealServer(started.server);
  }
});

// ADR 0126: the first line of a paragraph goes through the wire, and the Chapter read gives the key only for a Block
// with a value.
test("the first-line edit sets the first line of one paragraph, and the Chapter read gives it", async () => {
  const started = await startServer();
  const ns = freshNamespace();
  try {
    const prepared = await prepare(started.baseUrl, id(`${ns}11`), "First Line Novel", `${ns}2`);
    const { projectId, fetchImpl, chapterId } = prepared;
    const sessionRequest: CreateEditorSessionRequest = {
      command_schema: "storyos.command.create-editor-session.request.v1", ...BINDING, correlation_id: id(`${ns}31`) };
    const session = await challenged(started.baseUrl, fetchImpl, projectId, "POST",
      "/api/v1/projects/{project_id}/editor-sessions", sessionRequest.command_schema,
      await digestCreateEditorSession(sessionRequest), id(`${ns}32`),
      (antiForgery) => createEditorSession({ baseUrl: started.baseUrl, projectId, fetchImpl,
        idempotencyKey: id(`${ns}32`), antiForgery, request: sessionRequest }));
    const context = { prepared, session };
    const written = await sendAuthorEdit(started, context, { kind: "replace_block_selection",
      manuscript_block_id: session.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 0, to: 0,
      text: "Rain fell.Wind rose." }, { kind: "authoritative" }, "1", `${ns}40`);
    if (written.effect.kind !== "authoritative_applied") throw new Error("expected written prose");
    const split = await sendAuthorEdit(started, context, { kind: "split_block", offset: "Rain fell.".length,
      manuscript_block_id: written.effect.authoritative_revision.blocks[0]!.manuscript_block_id,
      new_manuscript_block_id: id(`${ns}50`) }, { kind: "authoritative" }, "2", `${ns}41`);
    if (split.effect.kind !== "authoritative_applied") throw new Error("expected two paragraphs");
    const [first, second] = split.effect.authoritative_revision.blocks;
    const set = await sendAuthorEdit(started, context, { kind: "set_first_line",
      manuscript_block_id: second!.manuscript_block_id, first_line: "flush" }, { kind: "authoritative" }, "3",
      `${ns}42`);
    const chapter = (await getChapter({ baseUrl: started.baseUrl, projectId, chapterId, fetchImpl })).chapter;
    assert.deepEqual({
      effect: set.effect.kind,
      blocks: chapter.current_revision.blocks,
    }, {
      effect: "authoritative_applied",
      blocks: [
        { manuscript_block_id: first!.manuscript_block_id, block_kind: "paragraph", text: "Rain fell." },
        { manuscript_block_id: second!.manuscript_block_id, block_kind: "paragraph", text: "Wind rose.",
          first_line: "flush" },
      ],
    });
  } finally {
    await stopRealServer(started.server);
  }
});

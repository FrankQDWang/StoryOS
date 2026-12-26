// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";
import { createEditorSession, digestCreateEditorSession, getChapter,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateEditorSessionRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { sendAuthorEdit } from "../support/acceptance.ts";
import { BINDING, challenged, freshNamespace, id, prepare, serverForFile } from "../support/http-harness.ts";

// ADR 0126: the first line of a paragraph goes through the wire, and the Chapter read gives the key only for a Block
// with a value.
const server = serverForFile();

test("the first-line edit sets the first line of one paragraph, and the Chapter read gives it", async () => {
  const ns = freshNamespace();
  const prepared = await prepare(server.baseUrl, id(`${ns}11`), "First Line Novel", `${ns}2`);
  const { projectId, fetchImpl, chapterId } = prepared;
  const sessionRequest: CreateEditorSessionRequest = {
    command_schema: "storyos.command.create-editor-session.request.v1", ...BINDING, correlation_id: id(`${ns}31`) };
  const session = await challenged(server.baseUrl, fetchImpl, projectId, "POST",
    "/api/v1/projects/{project_id}/editor-sessions", sessionRequest.command_schema,
    await digestCreateEditorSession(sessionRequest), id(`${ns}32`),
    (antiForgery) => createEditorSession({ baseUrl: server.baseUrl, projectId, fetchImpl,
      idempotencyKey: id(`${ns}32`), antiForgery, request: sessionRequest }));
  const context = { prepared, session };
  const written = await sendAuthorEdit(server, context, { kind: "replace_block_selection",
    manuscript_block_id: session.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 0, to: 0,
    text: "Rain fell.Wind rose." }, { kind: "authoritative" }, "1", `${ns}40`);
  if (written.effect.kind !== "authoritative_applied") throw new Error("expected written prose");
  const split = await sendAuthorEdit(server, context, { kind: "split_block", offset: "Rain fell.".length,
    manuscript_block_id: written.effect.authoritative_revision.blocks[0]!.manuscript_block_id,
    new_manuscript_block_id: id(`${ns}50`) }, { kind: "authoritative" }, "2", `${ns}41`);
  if (split.effect.kind !== "authoritative_applied") throw new Error("expected two paragraphs");
  const [first, second] = split.effect.authoritative_revision.blocks;
  const set = await sendAuthorEdit(server, context, { kind: "set_first_line",
    manuscript_block_id: second!.manuscript_block_id, first_line: "flush" }, { kind: "authoritative" }, "3", `${ns}42`);
  const chapter = (await getChapter({ baseUrl: server.baseUrl, projectId, chapterId, fetchImpl })).chapter;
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
});

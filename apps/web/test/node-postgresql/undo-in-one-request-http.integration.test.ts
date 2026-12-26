// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { getEditorSession, getManuscriptTree, undoLatestAuthorAction,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UndoLatestAuthorActionRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { authorUndoInput, createStory, deleteChapterInput, freshNamespace, id, problemCode, problemOf, serverForFile,
} from "../support/http-harness.ts";
import type { TestStory } from "../support/http-harness.ts";
import { queryStoryOSPostgres, requireStoryOSProtocolError, withChallengeBudget } from "../support/node-integration.ts";
import { NOTHING_STORED, fillRateWindow, named, storedCommand } from "../support/stored-command.ts";

// ADR 0160: an Author Undo with no anti-forgery header gets its Command Challenge from the Server.
const server = serverForFile();

const scope = ({ baseUrl, projectId, fetchImpl }: TestStory) => ({ baseUrl, projectId, fetchImpl });
const send = (story: TestStory, idempotencyKey: string, request: UndoLatestAuthorActionRequest) =>
  undoLatestAuthorAction({ ...scope(story), idempotencyKey, request });
const refusal = async (response: Promise<unknown>) => {
  const { status, code } = await problemOf(response);
  return [status, code];
};
/** One hour goes by for the Challenge of `key`, and for the copy of its times in the Admission. */
const hourLater = (story: TestStory, key: string) => queryStoryOSPostgres(`WITH admission AS (
    UPDATE storyos.author_command_admissions SET challenge_consumed_at = challenge_consumed_at - interval '1 hour',
      challenge_expires_at = challenge_expires_at - interval '1 hour'
    WHERE project_id = '${story.projectId}'::uuid AND idempotency_key = '${key}'::uuid)
  UPDATE storyos.project_command_challenges SET consumed_at = consumed_at - interval '1 hour',
    expires_at = expires_at - interval '1 hour', issued_at = issued_at - interval '1 hour'
  WHERE project_id = '${story.projectId}'::uuid AND idempotency_key = '${key}'::uuid`);

/** A Project whose latest act is its one Chapter, and the Undo of that act from the editor of the Chapter. */
async function withEditor(title: string) {
  const story = await createStory(server, { title });
  const { base_snapshot: base, editor_session: session } = await story.openEditorSession();
  const editorSessionId = session.editor_session_id;
  const { author_undo_frontier_sequence: frontier } = await getEditorSession({ ...scope(story), editorSessionId });
  const { request } = authorUndoInput(story, { editorSessionId, expectedFrontier: frontier!,
    expectedRevisionId: base.authoritative_head_revision_id });
  return { story, request };
}
/** A Project whose latest act is the delete of its one Chapter, and the Undo of that act with no Editor Session. */
async function withNoChapter(title: string) {
  const story = await createStory(server, { title });
  await story.send("deleteChapter", deleteChapterInput(story, story.chapterIds[0]!, await story.treeRevision()));
  const { author_undo_frontier_sequence: frontier } = await getManuscriptTree(scope(story));
  const request: UndoLatestAuthorActionRequest = { command_schema: "storyos.command.undo-latest-author-action.request.v1",
    undo_latest_author_action_input: { expected_author_undo_frontier_sequence: frontier!, ...story.binding() } };
  return { story, request };
}
const changed = (request: UndoLatestAuthorActionRequest, fields: object) => ({ ...request,
  undo_latest_author_action_input: { ...request.undo_latest_author_action_input, ...fields } });

// The first Undo of the second row gives the Chapter back, and then an Undo needs an Editor Session (ADR 0155).
test.each([["an Editor Session", withEditor, "conflicted"], ["no Chapter", withNoChapter, "unavailable"]] as const)(
  "an Undo with no header gives the Receipts and the rows of an Undo with a Challenge request, with %s", async (_name, prepare, later) => {
    const forms = [];
    for (const form of ["with a Challenge request", "with no header"] as const) {
      const { story, request } = await prepare("One Request Undo Novel");
      const undo = async () => {
        const command = form === "with no header" ? undefined : await story.challenge("undoLatestAuthorAction", { request });
        const key = command?.key ?? story.key();
        const again = () => command === undefined ? send(story, key, request) : command.send().then(({ response }) => response);
        // The harness sets the count to 0 before each Challenge request.
        const response = await (command === undefined ? withChallengeBudget(story.projectId, again) : again());
        const stored = await storedCommand(story, key);
        assert.ok(Object.values(stored).every((row) => row !== null));
        // The second send gives the stored Receipt and counts nothing, also after the end of the Challenge.
        assert.deepEqual(await again(), response);
        assert.deepEqual(await storedCommand(story, key), stored);
        await hourLater(story, key);
        assert.deepEqual(await again(), response);
        assert.deepEqual(await refusal(send(story, key, changed(request, { expected_author_undo_frontier_sequence: "9" }))),
          [409, "idempotency_binding_conflict"]);
        return { response, stored };
      };
      const [applied, second] = [await undo(), await undo()];
      assert.deepEqual([applied.response.effect.kind, second.response.effect.kind], ["compensated", later]);
      forms.push(named([applied, second]));
    }
    assert.deepEqual(forms[1], forms[0]);
  });

test("a malformed Undo writes no row and counts nothing", async () => {
  const { story, request } = await withEditor("Malformed Undo Novel");
  for (const fields of [{ expected_author_undo_frontier_sequence: "0" }, { editor_session_id: undefined },
    { expected_authoritative_revision_id: undefined }, { editor_session_id: "no-id" }]) {
    const key = story.key();
    assert.deepEqual(await refusal(send(story, key, changed(request, fields))), [400, "invalid_request"], JSON.stringify(fields));
    assert.deepEqual(await storedCommand(story, key), NOTHING_STORED);
  }
  // A header that is there must be correct.
  for (const antiForgery of ["", "a".repeat(63), `${"a".repeat(64)}, ${"a".repeat(64)}`]) {
    const key = story.key();
    assert.deepEqual(await refusal(undoLatestAuthorAction({ ...scope(story), idempotencyKey: key, antiForgery, request })),
      [400, "invalid_request"], antiForgery);
    assert.deepEqual(await storedCommand(story, key), NOTHING_STORED);
  }
});

test("an Undo at the rate limit gets the refusal of a Challenge request, and a known key goes on", async () => {
  const { story, request } = await withEditor("Full Window Undo Novel");
  // The Challenge of a page from before the change.
  const { key: known } = await story.challenge("undoLatestAuthorAction", { request });
  await fillRateWindow(story);
  const key = story.key();
  const error = requireStoryOSProtocolError(await send(story, key, request).catch((reason: unknown) => reason));
  assert.deepEqual([error.status, problemCode(error)], [429, "challenge_rate_limited"]);
  assert.match(String(error.retryAfterSeconds), /^(?:[1-9]|[1-5][0-9]|60)$/);
  const { issued, ...refused } = await storedCommand(story, key);
  assert.deepEqual(refused, { challenge: null, key: null, admission: null });
  assert.equal((await send(story, known, request)).effect.kind, "compensated");
  assert.equal((await storedCommand(story, known)).issued, issued);
});

test("an Undo whose Challenge ended with no use is refused", async () => {
  const { story, request } = await withEditor("Late Undo Novel");
  const { key } = await story.challenge("undoLatestAuthorAction", { request });
  await hourLater(story, key);
  assert.deepEqual(await refusal(send(story, key, request)), [422, "challenge_invalid"]);
});

test("an Undo for a Project that is not there or of another User gives 404", async () => {
  const { story, request } = await withEditor("Missing Project Undo Novel");
  for (const target of [{ ...scope(story), projectId: id(`${freshNamespace()}01`) },
    { ...scope(story), fetchImpl: server.fetch("session-b") }]) {
    assert.deepEqual(await refusal(undoLatestAuthorAction({ ...target, idempotencyKey: story.key(), request })),
      [404, "resource_unavailable"]);
  }
});

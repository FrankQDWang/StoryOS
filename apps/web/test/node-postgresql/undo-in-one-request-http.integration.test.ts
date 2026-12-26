// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { getEditorSession, getManuscriptTree, undoLatestAuthorAction,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UndoLatestAuthorActionRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { authorUndoInput, createStory, deleteChapterInput, freshNamespace, id, problemOf, serverForFile,
} from "../support/http-harness.ts";
import type { TestStory } from "../support/http-harness.ts";
import { NOTHING_STORED, named, storedCommand } from "../support/stored-command.ts";

// ADR 0165: an Author Undo is one request with no Command Challenge.
const server = serverForFile();

const scope = ({ baseUrl, projectId, fetchImpl }: TestStory) => ({ baseUrl, projectId, fetchImpl });
const send = (story: TestStory, idempotencyKey: string, request: UndoLatestAuthorActionRequest) =>
  undoLatestAuthorAction({ ...scope(story), idempotencyKey, request });
const refusal = async (response: Promise<unknown>) => {
  const { status, code } = await problemOf(response);
  return [status, code];
};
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
  "an Undo ignores the header of an old page, and each repeat gives its stored Receipt, with %s", async (_name, prepare, later) => {
    const forms = [];
    for (const header of [{ antiForgery: "0".repeat(64) }, {}]) {
      const { story, request } = await prepare("One Request Undo Novel");
      const undo = async () => {
        const key = story.key();
        const again = () => undoLatestAuthorAction({ ...scope(story), idempotencyKey: key, request, ...header });
        const response = await again();
        const stored = await storedCommand(story, key);
        assert.ok(stored.key !== null && stored.admission !== null);
        assert.deepEqual(await again(), response);
        assert.deepEqual(await storedCommand(story, key), stored);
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

test("a malformed Undo writes no row", async () => {
  const { story, request } = await withEditor("Malformed Undo Novel");
  for (const fields of [{ expected_author_undo_frontier_sequence: "0" }, { editor_session_id: undefined },
    { expected_authoritative_revision_id: undefined }, { editor_session_id: "no-id" }]) {
    const key = story.key();
    assert.deepEqual(await refusal(send(story, key, changed(request, fields))), [400, "invalid_request"], JSON.stringify(fields));
    assert.deepEqual(await storedCommand(story, key), NOTHING_STORED);
  }
});

test("an Undo for a Project that is not there or of another User gives 404", async () => {
  const { story, request } = await withEditor("Missing Project Undo Novel");
  for (const target of [{ ...scope(story), projectId: id(`${freshNamespace()}01`) },
    { ...scope(story), fetchImpl: server.fetch("session-b") }]) {
    assert.deepEqual(await refusal(undoLatestAuthorAction({ ...target, idempotencyKey: story.key(), request })),
      [404, "resource_unavailable"]);
  }
});

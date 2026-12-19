// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import {
  listChapterOpenProposals,
  type CreateAgentRunRequest,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type TestStory, createStory, drainLeftoverWork, inspectRun, problemOf, serverForFile, settleRun } from
  "../support/http-harness.ts";

// The admission of a 重新生成 of R closes each open change of R and frees its paragraphs (ADR 0139).
const server = serverForFile();
const REVISE = "Revise this passage: keep the voice.";

type Input = CreateAgentRunRequest["create_agent_run_input"];

function request(story: TestStory, input: Partial<Input>): CreateAgentRunRequest {
  return { command_schema: "storyos.command.create-agent-run.request.v2", create_agent_run_input: {
    conversation: { kind: "new" }, instruction: { kind: "absent" }, cause: { kind: "author_request" },
    ...story.binding(), ...input } };
}

/** The Proposal that the decision of the Run opened, with the closure of its location now. */
async function opened(story: TestStory, runId: string) {
  const read = await inspectRun(story.baseUrl, story, runId);
  if (read.decision.kind !== "prose_change") throw new Error("expected a prose change");
  const location = read.decision.locations?.[0];
  if (location?.outcome.kind !== "opened") throw new Error("expected an opened location");
  return { proposalId: location.outcome.proposal_id, blockId: location.manuscript_block_id,
    closure: location.current?.closure };
}

test("重新生成 closes the open changes of the replaced answer, also at the exact retry, and frees their paragraphs", async () => {
  await drainLeftoverWork();
  const story = await createStory(server, { title: "Supersede Novel", assistance: true });
  const chapterId = story.chapterIds[0] ?? "";
  const session = await story.openEditorSession();
  const snapshot = session.base_snapshot;
  await story.send("applyAuthorEdit", { request: {
    command_schema: "storyos.command.apply-author-edit.request.v2", ...story.binding(),
    editor_session_id: session.editor_session.editor_session_id, chapter_id: chapterId,
    expected_authoritative_revision_id: snapshot.authoritative_head_revision_id, expected_proposal_head_revision_ids: [],
    target_refs: snapshot.target_refs, observed_ownership_partition: "authoritative",
    editor_contract_revision: "storyos.editor-contract.release-1.v3", undo_group_id: story.key(),
    completed_intent_record_id: story.key(), local_intent_sequence: "1",
    author_edit_units: [{ normalized_primitives: [{ kind: "replace_block_selection",
      manuscript_block_id: snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 0, to: 0,
      text: "Rain fell on the pier." }],
    selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from: 0, to: 0 } }],
  } });
  const send = (input: Partial<Input>) => story.send("createAgentRun", { request: request(story, input) });
  const admittedRun = (effect: Awaited<ReturnType<typeof send>>["response"]["effect"]) => {
    if (effect.kind !== "admitted") throw new Error("expected admitted");
    return effect;
  };
  const replaced = admittedRun((await send({ author_message: { text: REVISE },
    working_target: { kind: "current_chapter", chapter_id: chapterId } })).response.effect);
  await settleRun(story.baseUrl, story, replaced.run_id);
  const change = await opened(story, replaced.run_id);
  const open = async () => (await listChapterOpenProposals({ baseUrl: story.baseUrl, projectId: story.projectId,
    chapterId, fetchImpl: story.fetchImpl })).proposals.map((entry) => entry.proposal_id);
  // A refused version closes nothing.
  const other = admittedRun((await send({ author_message: { text: "Help." },
    working_target: { kind: "current_chapter", chapter_id: chapterId } })).response.effect);
  await settleRun(story.baseUrl, story, other.run_id);
  const before = await open();
  const refused = await problemOf(send({ conversation: { kind: "version",
    conversation_id: replaced.conversation_id, run_id: other.run_id } }));
  const afterRefusal = await open();

  const version = await send({ conversation: { kind: "version", conversation_id: replaced.conversation_id,
    run_id: replaced.run_id } });
  const retried = await version.command.send();
  const closedAtAdmission = await opened(story, replaced.run_id);
  const versionRun = admittedRun(version.response.effect);
  await settleRun(story.baseUrl, story, versionRun.run_id);
  const freed = await opened(story, versionRun.run_id);

  assert.deepEqual(before, [change.proposalId]);
  assert.equal(`${refused.status} ${refused.code ?? ""}`, "422 run_not_in_conversation");
  assert.deepEqual(afterRefusal, before);
  assert.deepEqual(admittedRun(version.response.effect).closed_proposal_ids, [change.proposalId]);
  assert.deepEqual(retried.response, version.response);
  assert.equal(closedAtAdmission.closure, "superseded");
  // The new Run opens a Proposal for the freed paragraph, and only that Proposal is open.
  assert.deepEqual([freed.blockId, freed.closure], [change.blockId, "open"]);
  assert.deepEqual(await open(), [freed.proposalId]);
});

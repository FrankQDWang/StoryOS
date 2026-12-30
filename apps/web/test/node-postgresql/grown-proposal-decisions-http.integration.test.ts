// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/grow-block-proposal-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "vitest";
import { acceptProposal, createEditorSession,
  getChapter, getEditorSession, getProposal,
  undoLatestAuthorAction, withdrawProposal } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, CreateAgentRunRequest, CreateEditorSessionRequest, GetChapterResponse,
  GetProposalResponse, SelectionReference, UndoLatestAuthorActionRequest, WithdrawProposalRequest,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { queryStoryOSPostgres as queryPostgres } from "../support/node-integration.ts";
import { BINDING, USER_A, admitProse, candidateTextReference, drainLeftoverWork, id, prepare,
  readProposal, reviseCandidate, sendAuthorEdit } from "../support/acceptance.ts";
import type { Started } from "../support/acceptance.ts";
import { inspectFirstRunStep, postRun, serverForFile, settleRun } from "../support/http-harness.ts";

const started = serverForFile();

// ADR 0071: the author accepts, withdraws, and undoes around a grown Proposal as one unit.
const SENTENCES = ["Rain fell.", "Wind rose.", "Night came."];
const GROW = "make these lines one tight scene. SCRIPT:grow_proposal";
type Proposal = GetProposalResponse["proposal"];
type Chapter = GetChapterResponse["chapter"];

/** A Chapter with one Block for each sentence, and the editor session of its writer. */
async function seedChapter(started: Started) {
  const ns = `bb${randomBytes(2).toString("hex")}`;
  const prepared = await prepare(started.baseUrl, id(`${ns}11`), "Grown decisions", `${ns}2`);
  const { projectId, fetchImpl } = prepared;
  const sessionRequest: CreateEditorSessionRequest = { command_schema: "storyos.command.create-editor-session.request.v1",
    ...BINDING, correlation_id: id(`${ns}31`) };
  const session = await createEditorSession({ baseUrl: started.baseUrl, projectId, fetchImpl, idempotencyKey: id(`${ns}32`),
    request: sessionRequest });
  const context = { prepared, session };
  let written = await sendAuthorEdit(started, context, { kind: "replace_block_selection",
    manuscript_block_id: session.base_snapshot.materialized_revision.blocks[0]!.manuscript_block_id, from: 0, to: 0,
    text: SENTENCES.join("") }, { kind: "authoritative" }, "1", `${ns}40`);
  for (const [index, sentence] of SENTENCES.slice(0, -1).entries()) {
    if (written.effect.kind !== "authoritative_applied") throw new Error("expected written prose");
    written = await sendAuthorEdit(started, context, { kind: "split_block", offset: sentence.length,
      manuscript_block_id: written.effect.authoritative_revision.blocks[index]!.manuscript_block_id,
      new_manuscript_block_id: id(`${ns}5${index}`) }, { kind: "authoritative" }, String(index + 2), `${ns}4${index + 1}`);
  }
  return { ...prepared, ns, session, chapter: await readChapter(started, prepared) };
}

type Seeded = Awaited<ReturnType<typeof seedChapter>>;

async function readChapter(started: Started, seeded: { projectId: string; chapterId: string; fetchImpl: typeof fetch }) {
  const { projectId, chapterId, fetchImpl } = seeded;
  return (await getChapter({ baseUrl: started.baseUrl, projectId, chapterId, fetchImpl })).chapter;
}

/** Sends one Agent request and settles its Run. */
async function request(started: Started, seeded: Seeded, text: string, key: string, references?: SelectionReference[]) {
  const { projectId, fetchImpl, chapterId } = seeded;
  const body: CreateAgentRunRequest = {
    command_schema: "storyos.command.create-agent-run.request.v2",
    create_agent_run_input: { conversation: { kind: "new" }, author_message: { text },
      working_target: references ? { kind: "selection_references", source_chapter_id: chapterId, references }
        : { kind: "current_chapter", chapter_id: chapterId },
      instruction: { kind: "absent" }, cause: { kind: "author_request" }, ...BINDING, correlation_id: key },
  };
  const created = await postRun(started.baseUrl, fetchImpl, projectId, key, body);
  if (created.effect.kind !== "admitted") throw new Error("expected admitted");
  const run = await settleRun(started.baseUrl, { projectId, fetchImpl }, created.effect.run_id);
  return run;
}

/** Author Undo of the latest open Author Action. */
async function undoLatest(started: Started, seeded: Seeded, key: string) {
  const session = await getEditorSession({ baseUrl: started.baseUrl, projectId: seeded.projectId,
    fetchImpl: seeded.fetchImpl, editorSessionId: seeded.session.editor_session.editor_session_id });
  const body: UndoLatestAuthorActionRequest = { command_schema: "storyos.command.undo-latest-author-action.request.v1",
    undo_latest_author_action_input: { expected_author_undo_frontier_sequence: session.author_undo_frontier_sequence!,
      expected_authoritative_revision_id: seeded.chapter.current_revision.revision_id,
      editor_session_id: seeded.session.editor_session.editor_session_id, ...BINDING, correlation_id: id(`${key}1`) } };
  return undoLatestAuthorAction({ baseUrl: started.baseUrl, projectId: seeded.projectId,
    fetchImpl: seeded.fetchImpl, idempotencyKey: id(`${key}2`), request: body });
}

/** Opens a Block Proposal on the first Block. */
async function openProposal(started: Started, seeded: Seeded) {
  const run = await request(started, seeded, "Revise this passage: keep the voice.", id(`${seeded.ns}61`));
  if (run.decision.kind !== "prose_change" || run.decision.opened_proposal.kind !== "present") {
    throw new Error("expected opened prose");
  }
  return { run, proposal: await readProposal(started, seeded, run.decision.opened_proposal.proposal_id) };
}

/** A reference from the start of the second Block to its end. */
function secondBlockReference(chapter: Chapter): SelectionReference {
  const block = chapter.current_revision.blocks[1]!.manuscript_block_id;
  return { kind: "chapter_text", chapter_id: chapter.chapter_id,
    base_authoritative_revision_id: chapter.current_revision.revision_id,
    coordinate_profile: "storyos.editor.utf16-code-unit.v1", start: { manuscript_block_id: block, offset: 0 },
    end: { manuscript_block_id: block, offset: SENTENCES[1]!.length } };
}

/** Grows the Proposal over the second Block and returns the growth Run and the grown Proposal. */
async function grow(started: Started, seeded: Seeded, before: Proposal) {
  const run = await request(started, seeded, GROW, id(`${seeded.ns}71`),
    [candidateTextReference(before), secondBlockReference(seeded.chapter)]);
  const grown = await readProposal(started, seeded, before.proposal_id);
  assert.deepEqual(grown.operations.map((operation) => operation.manuscript_block_id),
    seeded.chapter.current_revision.blocks.slice(0, 2).map((block) => block.manuscript_block_id));
  return { run, grown };
}

async function acceptOperations(started: Started, seeded: Seeded, proposal: Proposal, operationIds: string[], key: string) {
  if (proposal.validation_receipt.kind !== "present") throw new Error("expected a Validation Receipt");
  const body: AcceptProposalRequest = { command_schema: "storyos.command.accept-proposal.request.v1",
    accept_proposal_input: { proposal_revision_id: proposal.revision_id,
      validation_receipt_id: proposal.validation_receipt.validation_receipt_id, selected_operation_ids: operationIds,
      expected_authoritative_revision_id: seeded.chapter.current_revision.revision_id,
      editor_session_id: seeded.session.editor_session.editor_session_id, ...BINDING, correlation_id: id(`${key}1`) } };
  return acceptProposal({ baseUrl: started.baseUrl,
    projectId: seeded.projectId, proposalId: proposal.proposal_id, fetchImpl: seeded.fetchImpl,
    idempotencyKey: id(`${key}2`), request: body });
}

test("accept all of a grown Proposal applies each Operation, and a part of it is refused", async () => {
  await drainLeftoverWork();
  const seeded = await seedChapter(started);
  const { proposal: before } = await openProposal(started, seeded);
  const { grown } = await grow(started, seeded, before);
  const operationIds = grown.operations.map((operation) => operation.operation_id);
  const baseTexts = async () => (await readProposal(started, seeded, grown.proposal_id)).operations
    .map((operation) => operation.base_text);
  assert.deepEqual(await baseTexts(), SENTENCES.slice(0, 2));
  const part = await acceptOperations(started, seeded, grown, [grown.operation_id], `${seeded.ns}81`);
  assert.deepEqual(part.effect, { kind: "refused", reason: "incomplete_bundle_closure" });
  const all = await acceptOperations(started, seeded, grown, [...operationIds].sort(), `${seeded.ns}82`);
  assert.equal(all.effect.kind, "applied");
  assert.deepEqual((await readChapter(started, seeded)).current_revision.blocks.map((block) => block.text),
    [...grown.operations.map((operation) => operation.candidate_text), SENTENCES[2]]);
  assert.deepEqual((await readProposal(started, seeded, grown.proposal_id)).operations
    .map(({ resolution, reservation_state }) => ({ resolution, reservation_state })),
    operationIds.map(() => ({ resolution: "applied", reservation_state: "resolved" })));
  // The text of the base Revision, and not the text of the Chapter now (#2565).
  assert.deepEqual(await baseTexts(), SENTENCES.slice(0, 2));
});

test("a withdrawal closes all of a grown Proposal in one step", async () => {
  await drainLeftoverWork();
  const seeded = await seedChapter(started);
  const { proposal: before } = await openProposal(started, seeded);
  const { grown } = await grow(started, seeded, before);
  const key = `${seeded.ns}81`;
  const body: WithdrawProposalRequest = { command_schema: "storyos.command.withdraw-proposal.request.v1",
    withdraw_proposal_input: { cause: "author", proposal_revision_id: grown.revision_id, expected_closure: "open",
      expected_target_revisions: [seeded.chapter.current_revision.revision_id],
      withdrawal_reason: { kind: "author_withdrew", note: { kind: "omitted" } },
      editor_session_id: seeded.session.editor_session.editor_session_id, ...BINDING, correlation_id: id(`${key}1`) } };
  const withdrawn = await withdrawProposal({ baseUrl: started.baseUrl,
    projectId: seeded.projectId, proposalId: grown.proposal_id, fetchImpl: seeded.fetchImpl,
    idempotencyKey: id(`${key}2`), request: body });
  assert.equal(withdrawn.effect.kind, "resolved");
  // The Operations stay pending and keep their reservations, as for each withdrawn Proposal. Only an open Proposal
  // names the Run of a text.
  assert.ok(grown.operations.every((operation) => operation.text_run_id !== undefined));
  assert.deepEqual(await readProposal(started, seeded, grown.proposal_id), { ...grown, closure: "withdrawn",
    operations: grown.operations.map(({ text_run_id: _, ...operation }) => operation) });
  assert.deepEqual(await readChapter(started, seeded), seeded.chapter);
});

test("after a growth, Author Undo of an earlier candidate edit is a Barrier", async () => {
  await drainLeftoverWork();
  const seeded = await seedChapter(started);
  const { proposal: opened } = await openProposal(started, seeded);
  const edited = await sendAuthorEdit(started, { prepared: seeded, session: seeded.session }, { kind: "replace_selection", from: 0, to: 4, text: "Hold" },
    { kind: "targeted", proposal: opened }, "4", `${seeded.ns}65`);
  assert.equal(edited.effect.kind, "proposal_revised");
  const before = await readProposal(started, seeded, opened.proposal_id);
  const { grown } = await grow(started, seeded, before);
  const undone = await undoLatest(started, seeded, `${seeded.ns}91`);
  assert.deepEqual(undone.effect, { kind: "unavailable", reason: "barrier" });
  assert.deepEqual(await readProposal(started, seeded, grown.proposal_id), grown);
});

test("after 重新生成 of a growth, ⌘Z takes back the edit of the candidate that stayed", async () => {
  await drainLeftoverWork();
  const seeded = await seedChapter(started);
  const { proposal: before } = await openProposal(started, seeded);
  const { run, grown } = await grow(started, seeded, before);
  const edited = await sendAuthorEdit(started, { prepared: seeded, session: seeded.session }, { kind: "replace_selection", from: 0, to: 4, text: "Hold" },
    { kind: "targeted", proposal: grown }, "4", `${seeded.ns}65`);
  assert.equal(edited.effect.kind, "proposal_revised");
  const key = id(`${seeded.ns}81`);
  const version = await postRun(started.baseUrl, seeded.fetchImpl, seeded.projectId, key, {
    command_schema: "storyos.command.create-agent-run.request.v2",
    create_agent_run_input: { conversation: { kind: "version", conversation_id: run.conversation_id, run_id: run.run_id },
      instruction: { kind: "absent" }, cause: { kind: "author_request" }, ...BINDING, correlation_id: key } });
  assert.equal(version.effect.kind, "admitted");
  const state = async () => {
    const read = await readProposal(started, seeded, grown.proposal_id);
    return [read.bundle_policy, read.operations.map(({ candidate_text, resolution }) => [candidate_text, resolution])];
  };
  const [changed, joined] = grown.operations.map((operation) => operation.candidate_text);
  const out = [joined, "rejected"];
  assert.deepEqual(await state(), ["none", [[changed!.replace(/^.{4}/u, "Hold"), "pending"], out]]);
  assert.equal((await undoLatest(started, seeded, `${seeded.ns}91`)).effect.kind, "compensated");
  assert.deepEqual(await state(), ["none", [[changed, "pending"], out]]);
  await drainLeftoverWork();
});

test("the reads show the joinable blocks of a crossing selection and the atomic bundle of the growth", async () => {
  await drainLeftoverWork();
  const seeded = await seedChapter(started);
  const { run: opening, proposal: before } = await openProposal(started, seeded);
  assert.equal("joinable_block_ids" in opening.context, false);
  assert.equal(before.bundle_policy, "none");
  const { run, grown } = await grow(started, seeded, before);
  assert.equal(grown.bundle_policy, "atomic");
  // The first RunStep grows the Proposal, so its context shows the joinable Block (ADR 0091).
  assert.deepEqual((await inspectFirstRunStep(started.baseUrl, seeded, run.run_id)).context.joinable_block_ids,
    [seeded.chapter.current_revision.blocks[1]!.manuscript_block_id]);
});

test("undo acceptance requires a reversal proposal when the authoritative head has drifted", async () => {
  await drainLeftoverWork();
  const prepared = await prepare(started.baseUrl, id(`1309e1${randomBytes(2).toString("hex")}`), "Undo Acceptance Reversal Novel", "e4");
  const accepted = await acceptOpened(started.baseUrl, prepared, "ec");
  await queryPostgres(`UPDATE storyos.authoritative_heads SET current_revision_id = '${accepted.beforeRevision}'::uuid
    WHERE owner_user_id = '${USER_A}'::uuid AND project_id = '${prepared.projectId}'::uuid
      AND manuscript_object_id = '${prepared.chapterId}'::uuid
      AND current_revision_id = '${accepted.chapterRevision}'::uuid`);
  const undone = await sendUndo(started.baseUrl, prepared, accepted.sessionId, accepted.frontier,
    accepted.beforeRevision, id("e196"), id("e197"));
  assert.equal(undone.effect.kind, "reversal_required");
  assert.equal(undone.receipt.result, "proposal_revised");
  if (undone.effect.kind !== "reversal_required") throw new Error("expected reversal");
  assert.equal(undone.effect.source_sequence, accepted.frontier);
  assert.equal(undone.proposal_id, undone.effect.proposal_id);
  // The stored answer has no state of the Editor Session (ADR 0106).
  const { editor_session_state: state, ...stored } = undone.response;
  assert.equal(state?.author_undo_frontier_sequence, undone.effect.author_action_sequence);
  assert.deepEqual(await undoLatestAuthorAction({
    baseUrl: started.baseUrl, projectId: prepared.projectId, fetchImpl: prepared.fetchImpl,
    idempotencyKey: id("e197"), request: undone.request,
  }), stored);
  const chapter = await getChapter({ baseUrl: started.baseUrl, projectId: prepared.projectId,
    chapterId: prepared.chapterId, fetchImpl: prepared.fetchImpl });
  assert.equal(chapter.chapter.current_revision.revision_id, accepted.beforeRevision);
  const reversal = await getProposal({ baseUrl: started.baseUrl, projectId: prepared.projectId,
    proposalId: undone.effect.proposal_id, fetchImpl: prepared.fetchImpl });
  assert.equal(reversal.proposal.kind, "reversal");
  assert.equal(reversal.proposal.operation_resolution, "pending");
  assert.equal(reversal.proposal.candidate_text, accepted.beforeBody);
});

async function acceptOpened(baseUrl: string, prepared: Awaited<ReturnType<typeof prepare>>, ns: string) {
  const before = await getChapter({ baseUrl, projectId: prepared.projectId, chapterId: prepared.chapterId,
    fetchImpl: prepared.fetchImpl });
  const queried = await admitProse(baseUrl, prepared.fetchImpl, prepared.projectId, prepared.chapterId, id(`${ns}8`));
  if (queried.decision.kind !== "prose_change" || queried.decision.opened_proposal.kind !== "present") {
    throw new Error("expected an opened prose proposal");
  }
  const opened = await getProposal({ baseUrl, projectId: prepared.projectId,
    proposalId: queried.decision.opened_proposal.proposal_id, fetchImpl: prepared.fetchImpl });
  const { session, revised } = await reviseCandidate(baseUrl, prepared.fetchImpl, prepared.projectId, opened, ns);
  if (revised.proposal.validation_receipt.kind !== "present") throw new Error("expected receipt");
  const accepted = await sendAccept(baseUrl, prepared, {
    proposalId: revised.proposal.proposal_id, proposalRevisionId: revised.proposal.revision_id,
    validationReceiptId: revised.proposal.validation_receipt.validation_receipt_id,
    operationId: revised.proposal.operation_id, expectedHead: before.chapter.current_revision.revision_id,
    sessionId: session.editor_session.editor_session_id, correlationId: id(`${ns}9`), idempotencyKey: id(`${ns}a`),
  });
  if (accepted.effect.kind !== "applied") throw new Error("expected applied");
  return {
    sessionId: session.editor_session.editor_session_id,
    frontier: accepted.effect.author_action_sequence,
    chapterRevision: accepted.effect.authoritative_revision.revision_id,
    commitId: accepted.effect.authoritative_commit_id,
    receiptId: accepted.receipt.receipt_id,
    proposalId: revised.proposal.proposal_id,
    proposalRevisionId: revised.proposal.revision_id,
    beforeBody: before.chapter.current_revision.body,
    beforeRevision: before.chapter.current_revision.revision_id,
  };
}

async function sendAccept(baseUrl: string, prepared: Awaited<ReturnType<typeof prepare>>, input: {
  proposalId: string; proposalRevisionId: string; validationReceiptId: string; operationId: string;
  expectedHead: string; sessionId: string; correlationId: string; idempotencyKey: string;
}) {
  const request: AcceptProposalRequest = {
    command_schema: "storyos.command.accept-proposal.request.v1",
    accept_proposal_input: {
      proposal_revision_id: input.proposalRevisionId,
      validation_receipt_id: input.validationReceiptId,
      selected_operation_ids: [input.operationId],
      expected_authoritative_revision_id: input.expectedHead,
      editor_session_id: input.sessionId,
      ...BINDING,
      correlation_id: input.correlationId,
    },
  };
  return acceptProposal({
    baseUrl, projectId: prepared.projectId, proposalId: input.proposalId, fetchImpl: prepared.fetchImpl,
    idempotencyKey: input.idempotencyKey, request,
  });
}

function undoBody(sessionId: string, frontier: string, expectedHead: string, correlationId: string): UndoLatestAuthorActionRequest {
  return {
    command_schema: "storyos.command.undo-latest-author-action.request.v1",
    undo_latest_author_action_input: {
      expected_author_undo_frontier_sequence: frontier,
      expected_authoritative_revision_id: expectedHead,
      editor_session_id: sessionId,
      ...BINDING,
      correlation_id: correlationId,
    },
  };
}

async function sendUndo(baseUrl: string, prepared: Awaited<ReturnType<typeof prepare>>, sessionId: string,
  frontier: string, expectedHead: string, correlationId: string, idempotencyKey: string) {
  const request = undoBody(sessionId, frontier, expectedHead, correlationId);
  const response = await undoLatestAuthorAction({ baseUrl, projectId: prepared.projectId,
    fetchImpl: prepared.fetchImpl, idempotencyKey, request });
  return { ...response, request, response };
}

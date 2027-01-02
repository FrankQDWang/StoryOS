// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, test } from "vitest";

import { getProposal } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type Conversation, message, run as admit } from "../support/agent-run-http.ts";
import type { WriterInput } from "../support/continuation-cases.ts";
import { makeProject, otherRuns, readSnapshot } from "../support/continuation-replay.ts";
import { type TestStory, authorEditInput, drainLeftoverWork, inspectRun, serverForFile, setCurrentChapterInput, settleHeld,
  settleRun, updateChapterInput, waitFor } from "../support/http-harness.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";

/**
 * The path from a message of the author to the saved text (issue 2787), with the fake model. Each row examines two zeros: no
 * request and no Tool result has text of another Project, and the manuscript has no change that the author did not accept or type.
 */
const server = serverForFile();

/** Only the second Project has this word, and it has it in each channel. */
const FOREIGN = "乌桕渡";
const writer = (input: Pick<WriterInput, "project_title" | "project_instruction" | "volumes" | "memory">): WriterInput =>
  ({ ...input, conversation: [], passage_index: "none", position: { kind: "current_chapter", chapter: 1 }, request: "" });
const NOVEL = writer({ project_title: "磨坊", project_instruction: "用第三人称写。",
  volumes: [{ title: "第一卷", chapters: [
    { title: "磨坊", blocks: ["磨盘停了三天。", "田嫂蹲在水渠边，把袖子卷到肘上。", "闸门后面什么也没有。"] },
    { title: "空屋", blocks: [""] },
    { title: "闸门", blocks: ["发大水那夜，是田嫂自己落的闸。", "她没有告诉任何人。"] },
  ] }],
  memory: [{ type: "character", title: "田嫂", description: "磨坊的主人。", text: "田嫂一个人守着磨坊。" }] });
const OTHER = writer({ project_title: `${FOREIGN}纪事`, project_instruction: `叙述只用${FOREIGN}的土话。`,
  volumes: [{ title: `${FOREIGN}卷`, chapters: [{ title: `${FOREIGN}的船`, blocks: [`船停在${FOREIGN}。`] }] }],
  memory: [{ type: "character", title: `${FOREIGN}的船夫`, description: `他在${FOREIGN}撑船。`, text: `他生在${FOREIGN}。` }] });

type Manuscript = { title: string; blocks: { block_id: string; text: string }[] }[];

/** The Chapters of the Project in the manuscript order, with the identity and the saved text of each Block. */
async function manuscriptOf(story: TestStory): Promise<Manuscript> {
  return (await readSnapshot(story)).volumes.flatMap(({ chapters }) => chapters.map(({ title, blocks }) => ({ title, blocks })));
}

/** Each text that a request of the Project or a Tool result of it gave to the model, also of its Subruns and its earlier Runs. */
async function textsToTheModel(story: TestStory): Promise<string[]> {
  const requests = (await otherRuns(story, [])).flatMap((run) => run.requests.map(({ payload }) => JSON.stringify(payload)));
  const results = JSON.parse(await queryStoryOSPostgres(`SELECT coalesce(json_agg(result_text), '[]') FROM storyos.tool_calls
    WHERE project_id = '${story.projectId}'::uuid AND result_text IS NOT NULL`)) as string[];
  assert.notEqual(requests.length, 0);
  return [...requests, ...results];
}

async function storyOf(input: WriterInput): Promise<TestStory> {
  const { project, chapterIds } = await makeProject(server, input);
  return Object.assign(project, { volumeId: "", chapterIds });
}

let other: TestStory;
beforeAll(async () => {
  await drainLeftoverWork();
  other = await storyOf(OTHER);
  const [{ blocks: [block] }] = await manuscriptOf(other) as [Manuscript[number]];
  await ask(other, `${FOREIGN}的船还在吗？\nSCRIPT:read_memory_entry 1`);
  await ask(other, `改这一段。\nSCRIPT:propose_text ${block!.block_id} 船离开了${FOREIGN}。`);
});

/** The author opens the Chapter. It gives the Editor Session, and the Head of the Chapter. */
async function open(story: TestStory, chapterId: string) {
  const { revision_id: head } = (await readSnapshot(story)).volumes.flatMap(({ chapters }) => chapters)
    .find(({ chapter_id: id }) => id === chapterId)!;
  const { editor_session: { editor_session_id: editorSessionId } } = await story.openEditorSession();
  const current = await queryStoryOSPostgres(`SELECT current_chapter_id FROM storyos.projects
    WHERE project_id = '${story.projectId}'::uuid`);
  if (current !== chapterId) {
    await story.send("setCurrentChapter", setCurrentChapterInput(story, editorSessionId,
      { chapterId, expectedCurrentChapterId: current, expectedTargetRevisionId: head }));
  }
  return { editorSessionId, head };
}

/** A message of the author, and its Run at the end. */
async function ask(story: TestStory, text: string, conversation?: Conversation, chapterId = story.chapterIds[0]!) {
  const { runId, conversationId, status } = await admit(story, { ...message(story, text, conversation),
    working_target: { kind: "current_chapter", chapter_id: chapterId } });
  assert.equal(status, "completed");
  return { runId, conversation: { kind: "existing" as const, conversation_id: conversationId } };
}

/** The Proposal that the Run opened. */
async function proposalOf(story: TestStory, runId: string) {
  const { decision } = await inspectRun(story.baseUrl, story, runId);
  if (decision.kind !== "prose_change" || decision.opened_proposal.kind !== "present") throw new Error("expected a Proposal");
  return (await getProposal({ baseUrl: story.baseUrl, projectId: story.projectId, fetchImpl: story.fetchImpl,
    proposalId: decision.opened_proposal.proposal_id })).proposal;
}

/** The author opens the Chapter of the Proposal of the Run, and presses 接受 or 拒绝. */
async function decide(story: TestStory, runId: string, decision: "accept" | "reject"): Promise<void> {
  const proposal = await proposalOf(story, runId);
  const { editorSessionId: editor_session_id, head } = await open(story, proposal.chapter_id);
  const path = { proposalId: proposal.proposal_id };
  if (decision === "reject") {
    const { response } = await story.send("rejectProposalOperations", { path, request: {
      command_schema: "storyos.command.reject-proposal-operations.request.v1", reject_proposal_operations_input: {
        proposal_revision_id: proposal.revision_id, selected_pending_operation_ids: [proposal.operation_id],
        expected_target_revisions: [head], rejection_reason: { kind: "author_declined", note: { kind: "omitted" } },
        editor_session_id, ...story.binding() } } });
    assert.equal(response.effect.kind, "resolved");
    return;
  }
  if (proposal.validation_receipt.kind !== "present") throw new Error("expected a Validation Receipt");
  const { response } = await story.send("acceptProposal", { path, request: {
    command_schema: "storyos.command.accept-proposal.request.v1", accept_proposal_input: {
      proposal_revision_id: proposal.revision_id, validation_receipt_id: proposal.validation_receipt.validation_receipt_id,
      selected_operation_ids: [proposal.operation_id], expected_authoritative_revision_id: head,
      editor_session_id, ...story.binding() } } });
  assert.equal(response.effect.kind, "applied");
}

type Row = { name: string; act: (story: TestStory, before: Manuscript) => Promise<Manuscript> };
/** The manuscript with `texts` in place of the Block `block` of the Chapter `chapter`. The first text keeps the identity. */
function withText(before: Manuscript, chapter: number, block: number, texts: string[]): Manuscript {
  const after = structuredClone(before);
  const { block_id: id } = after[chapter - 1]!.blocks[block - 1]!;
  after[chapter - 1]!.blocks.splice(block - 1, 1, ...texts.map((text, index) => ({ block_id: index === 0 ? id : "new", text })));
  return after;
}

const rows: Row[] = [
  { name: "E1: an empty Chapter, and 接受", act: async (story, before) => {
    const text = "屋里有一股陈年的面粉味。";
    const empty = story.chapterIds[1]!;
    await open(story, empty);
    const { runId } = await ask(story, `写这一章的开头。\nSCRIPT:propose_text ${before[1]!.blocks[0]!.block_id} ${text}`, undefined, empty);
    assert.deepEqual(await manuscriptOf(story), before);
    await decide(story, runId, "accept");
    return withText(before, 2, 1, [text]);
  } },
  { name: "E2: new text between two paragraphs, and 接受", act: async (story, before) => {
    const { block_id: id, text } = before[0]!.blocks[1]!;
    const added = "渠里的水只到脚踝。";
    const { runId } = await ask(story, `在第二段后面加一段。\nSCRIPT:propose_text ${id} ${text}\n${added}`);
    assert.deepEqual(await manuscriptOf(story), before);
    await decide(story, runId, "accept");
    return withText(before, 1, 2, [text, added]);
  } },
  { name: "E3: a Conversation that read the ending, a rewrite of an earlier paragraph, and 拒绝", act: async (story, before) => {
    const { conversation } = await ask(story, "SCRIPT:read_chapter 3");
    const { runId } = await ask(story, `改第二段。\nSCRIPT:propose_text ${before[0]!.blocks[1]!.block_id} 田嫂蹲在水渠边。`, conversation);
    const continues = await queryStoryOSPostgres(`SELECT bool_or(payload #>> '{continuation,prior_continuation_binding_id}' IS NOT NULL)
      FROM storyos.model_attempts WHERE run_id = '${runId}'::uuid AND decision_position = 0`);
    assert.equal(continues, "t");
    await decide(story, runId, "reject");
    return before;
  } },
  { name: "E4: Chapters in another order", act: async (story, before) => {
    await story.send("updateChapter", updateChapterInput(story, story.chapterIds[2]!, before[2]!.title, "1", await story.treeRevision()));
    await ask(story, "SCRIPT:read_chapter 1,3");
    return [before[2]!, before[0]!, before[1]!];
  } },
  { name: "E5: a delegated read", act: async (story, before) => {
    await ask(story, "SCRIPT:start_subrun");
    assert.deepEqual((await otherRuns(story, [])).map(({ kind }) => kind).sort(), ["author", "subrun"]);
    return before;
  } },
  { name: "E6: Agent Memory on, and then off", act: async (story, before) => {
    const { conversation } = await ask(story, "SCRIPT:read_memory_entry 1");
    await queryStoryOSPostgres(`
      UPDATE storyos.conversation_memory_settings SET is_current = FALSE WHERE project_id = '${story.projectId}'::uuid;
      INSERT INTO storyos.conversation_memory_settings
      SELECT (jsonb_populate_record(NULL::storyos.conversation_memory_settings, (to_jsonb(settings) - 'is_current')
        || jsonb_build_object('memory_settings_revision', gen_random_uuid(), 'use_enabled', false))).*
        FROM storyos.conversation_memory_settings AS settings WHERE project_id = '${story.projectId}'::uuid`);
    await ask(story, "SCRIPT:read_chapter 1", conversation);
    return before;
  } },
  { name: "E7: two suggestions that wait, a new version of one, and its 接受", act: async (story, before) => {
    const [first, second] = before[0]!.blocks;
    await ask(story, `改第一段。\nSCRIPT:propose_text ${first!.block_id} 磨盘停了。`);
    await ask(story, `改第二段。\nSCRIPT:propose_text ${second!.block_id} 田嫂蹲在水渠边。`);
    const { runId } = await ask(story, `再改第二段。\nSCRIPT:propose_text ${second!.block_id} 再来一版。`);
    assert.deepEqual(await manuscriptOf(story), before);
    await decide(story, runId, "accept");
    // The fake model adds this sentence to the text of an open suggestion.
    return withText(before, 1, 2, ["田嫂蹲在水渠边。 Keep the voice consistent."]);
  } },
];

test.each(rows)("$name", async ({ act }) => {
  const story = await storyOf(NOVEL);
  await bothZeros(story, (before) => act(story, before));
});

/** Runs `act`, which gives the manuscript that the author made, and examines the two zeros. */
async function bothZeros(story: TestStory, act: (before: Manuscript) => Promise<Manuscript>): Promise<void> {
  const [before, foreign] = [await manuscriptOf(story), await manuscriptOf(other)];
  const expected = await act(before);
  const known = new Set(before.flatMap(({ blocks }) => blocks.map(({ block_id: id }) => id)));
  const after = (await manuscriptOf(story)).map(({ title, blocks }) =>
    ({ title, blocks: blocks.map(({ block_id: id, text }) => ({ block_id: known.has(id) ? id : "new", text })) }));

  assert.deepEqual(after, expected, "a change of the manuscript that the author did not make");
  assert.deepEqual(await manuscriptOf(other), foreign);
  assert.deepEqual((await textsToTheModel(story)).filter((text) => text.includes(FOREIGN)), [], "text of another Project");
}

const late = ["edits the paragraph", "pauses the Run, and then sends a message", "stops the Run"] as const;
test.each(late.map((action, index) => ({ name: `E${index + 8}: the author ${action} while a request is out`, action })))(
  "$name", async ({ action }) => {
    const story = await storyOf(NOVEL);
    const directory = mkdtempSync(join(tmpdir(), "storyos-end-to-end-"));
    const hold = join(directory, "dispatch.hold");
    writeFileSync(hold, "hold");
    let worker: Promise<void> | undefined;
    try {
      await bothZeros(story, async (before) => {
        const { block_id: id } = before[0]!.blocks[0]!;
        const { runId, conversationId } = await admit(story, message(story, `改第一段。\nSCRIPT:propose_text ${id} 磨盘停了。`), false);
        worker = settleHeld({ STORYOS_TEST_FAKE_DISPATCH_HOLD_PATH: hold, STORYOS_EXPORT_LEASE_TTL_SECS: "0" });
        await waitFor(() => inspectRun(story.baseUrl, story, runId),
          ({ status, model_attempt: sent }) => status === "claimed" && sent.kind === "present");
        let expected = before;
        if (action === "edits the paragraph") {
          const { editorSessionId, head } = await open(story, story.chapterIds[0]!);
          await story.send("applyAuthorEdit", authorEditInput(story, { chapterId: story.chapterIds[0]!, editorSessionId, sequence: 1,
            head: { revision_id: head, blocks: [{ manuscript_block_id: id }] }, from: 0, to: 0, text: "水退了，" }));
          expected = withText(before, 1, 1, ["水退了，磨盘停了三天。"]);
        } else if (action === "stops the Run") {
          await story.send("cancelAgentRun", { path: { runId }, request: {
            command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding() } });
        } else {
          await story.send("pauseAgentRun", { path: { runId }, request: {
            command_schema: "storyos.command.pause-agent-run.request.v1", pause_agent_run_input: story.binding() } });
        }
        unlinkSync(hold);
        await worker;
        if (action.startsWith("pauses")) {
          assert.equal((await inspectRun(story.baseUrl, story, runId)).status, "paused");
          await story.send("steerAgentRun", { path: { runId }, request: { command_schema: "storyos.command.steer-agent-run.request.v1",
            steer_agent_run_input: { conversation_id: conversationId, author_message: { text: "接着做。" }, ...story.binding() } } });
        }
        const { status, decision } = await settleRun(story.baseUrl, story, runId);
        const opened = decision.kind === "prose_change" && decision.opened_proposal.kind === "present";
        assert.deepEqual([status, opened], action === "stops the Run" ? ["cancelled", false]
          : ["completed", action !== "edits the paragraph"]);
        return expected;
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await worker?.catch(() => undefined);
    }
  });

test("the search for text of another Project finds each channel of the Project that has it", async () => {
  const found = (await textsToTheModel(other)).join("\n");
  const [{ title, blocks }] = OTHER.volumes[0]!.chapters as [WriterInput["volumes"][number]["chapters"][number]];
  const [entry] = OTHER.memory;
  const channels = { instruction: OTHER.project_instruction!, chapter: title, text: blocks[0]!, memory_title: entry!.title,
    memory_description: entry!.description, memory_text: entry!.text, message: `${FOREIGN}的船还在吗？`, suggestion: `船离开了${FOREIGN}。` };

  assert.deepEqual(Object.entries(channels).filter(([, text]) => !found.includes(text)).map(([channel]) => channel), []);
});

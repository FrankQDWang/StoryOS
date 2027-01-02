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
import { type TestStory, authorEditInput, drainLeftoverWork, inspectRun, rejection, serverForFile, setCurrentChapterInput,
  settleHeld, settleRun, updateChapterInput, waitFor } from "../support/http-harness.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";

/**
 * The path from a message of the author to the saved text (issue 2787), with the fake model. Each row examines two zeros: no
 * request and no Tool result has text of another Project, and the manuscript has no change that the author did not accept or type.
 */
const server = serverForFile();

/** Only the second Project has this word. It has it in each channel, and no channel has the words of another one. */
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
  volumes: [{ title: `${FOREIGN}卷`, chapters: [{ title: `${FOREIGN}的晨雾`, blocks: [`船停在${FOREIGN}。`] }] }],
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

/** The results of the Tool Calls of this function in the Run, with the text that the model got. */
async function readsOf(runId: string, functionName: string): Promise<string> {
  return queryStoryOSPostgres(`SELECT coalesce(string_agg(result_text, ' '), '') FROM storyos.tool_calls
    WHERE run_id = '${runId}'::uuid AND function_name = '${functionName}' AND state = 'settled'`);
}

const QUESTION = `${FOREIGN}还下雨吗？`;
let other: TestStory;
beforeAll(async () => {
  await drainLeftoverWork();
  other = await makeProject(server, OTHER);
  await ask(other, `${QUESTION}\nSCRIPT:read_memory_entry 1`);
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
  if (decision === "reject") {
    const { response } = await story.send("rejectProposalOperations", rejection({ story, opened: proposal, editorSessionId: editor_session_id,
      before: { current_revision: { revision_id: head } } }));
    assert.equal(response.effect.kind, "resolved");
    return;
  }
  if (proposal.validation_receipt.kind !== "present") throw new Error("expected a Validation Receipt");
  const { response } = await story.send("acceptProposal", { path: { proposalId: proposal.proposal_id }, request: {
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
    const { runId: earlier, conversation } = await ask(story, "SCRIPT:read_chapter 3");
    assert.match(await readsOf(earlier, "read_chapter"), /是田嫂自己落的闸/u);
    const { runId } = await ask(story, `改第二段。\nSCRIPT:propose_text ${before[0]!.blocks[1]!.block_id} 田嫂蹲在水渠边。`, conversation);
    const continues = await queryStoryOSPostgres(`SELECT bool_or(payload #>> '{continuation,prior_continuation_binding_id}' IS NOT NULL)
      FROM storyos.model_attempts WHERE run_id = '${runId}'::uuid AND decision_position = 0`);
    assert.equal(continues, "t");
    await decide(story, runId, "reject");
    return before;
  } },
  { name: "E4: Chapters in another order", act: async (story, before) => {
    await story.send("updateChapter", updateChapterInput(story, story.chapterIds[2]!, before[2]!.title, "1", await story.treeRevision()));
    const { runId } = await ask(story, "SCRIPT:read_chapter 1");
    assert.match(await readsOf(runId, "read_chapter"), /是田嫂自己落的闸/u);
    return [before[2]!, before[0]!, before[1]!];
  } },
  { name: "E5: a delegated read", act: async (story, before) => {
    await ask(story, "SCRIPT:start_subrun");
    const subruns = (await otherRuns(story, [])).filter(({ kind }) => kind === "subrun");
    assert.equal(subruns.length, 1);
    assert.match(await readsOf(subruns[0]!.run_id, "read_chapter"), /磨盘停了三天/u);
    return before;
  } },
  { name: "E6: Agent Memory on, and then off", act: async (story, before) => {
    const { runId: on, conversation } = await ask(story, "SCRIPT:read_memory_entry 1");
    assert.match(await readsOf(on, "read_memory_entry"), /田嫂一个人守着磨坊/u);
    await queryStoryOSPostgres(`
      UPDATE storyos.conversation_memory_settings SET is_current = FALSE WHERE project_id = '${story.projectId}'::uuid;
      INSERT INTO storyos.conversation_memory_settings
      SELECT (jsonb_populate_record(NULL::storyos.conversation_memory_settings, (to_jsonb(settings) - 'is_current')
        || jsonb_build_object('memory_settings_revision', gen_random_uuid(), 'use_enabled', false))).*
        FROM storyos.conversation_memory_settings AS settings WHERE project_id = '${story.projectId}'::uuid`);
    const { runId: off } = await ask(story, "SCRIPT:read_chapter 1", conversation);
    assert.deepEqual(await Promise.all([on, off].map(async (runId) => {
      const { captured_memory_settings: settings } = await inspectRun(story.baseUrl, story, runId);
      return settings.kind === "available" && settings.use_enabled;
    })), [true, false]);
    return before;
  } },
  { name: "E7: two suggestions that wait, a new version of one, and its 接受", act: async (story, before) => {
    const [first, second] = before[0]!.blocks;
    const one = await ask(story, `改第一段。\nSCRIPT:propose_text ${first!.block_id} 磨盘停了。`);
    const two = await ask(story, `改第二段。\nSCRIPT:propose_text ${second!.block_id} 田嫂蹲在水渠边。`);
    const waiting = await Promise.all([one, two].map((each) => proposalOf(story, each.runId)));
    assert.deepEqual(waiting.map(({ closure, operation_resolution: resolution }) => [closure, resolution]), [["open", "pending"], ["open", "pending"]]);
    assert.notEqual(waiting[0]!.proposal_id, waiting[1]!.proposal_id);
    const { runId } = await ask(story, `再改第二段。\nSCRIPT:propose_text ${second!.block_id} 再来一版。`);
    assert.deepEqual(await manuscriptOf(story), before);
    await decide(story, runId, "accept");
    // The fake model adds this sentence to the text of an open suggestion.
    return withText(before, 1, 2, ["田嫂蹲在水渠边。 Keep the voice consistent."]);
  } },
];

test.each(rows)("$name", async ({ act }) => {
  const story = await makeProject(server, NOVEL);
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

type LateRow = {
  name: string;
  /** What the author does while the request is out. It gives the manuscript that the author made. */
  act: (story: TestStory, before: Manuscript, runId: string) => Promise<Manuscript>;
  /** What follows the late answer. */
  then?: (story: TestStory, runId: string, conversationId: string) => Promise<void>;
  ended: { status: string; suggestion: boolean };
};
const lateRows: LateRow[] = [
  { name: "E8: the author edits the paragraph", ended: { status: "completed", suggestion: false }, act: async (story, before) => {
    const chapterId = story.chapterIds[0]!;
    const { editorSessionId, head } = await open(story, chapterId);
    await story.send("applyAuthorEdit", authorEditInput(story, { chapterId, editorSessionId, sequence: 1, from: 0, to: 0, text: "水退了，",
      head: { revision_id: head, blocks: [{ manuscript_block_id: before[0]!.blocks[0]!.block_id }] } }));
    return withText(before, 1, 1, ["水退了，磨盘停了三天。"]);
  } },
  { name: "E9: the author pauses the Run, and then sends a message", ended: { status: "completed", suggestion: true },
    act: async (story, before, runId) => {
      await story.send("pauseAgentRun", { path: { runId }, request: {
        command_schema: "storyos.command.pause-agent-run.request.v1", pause_agent_run_input: story.binding() } });
      return before;
    },
    then: async (story, runId, conversationId) => {
      assert.equal((await inspectRun(story.baseUrl, story, runId)).status, "paused");
      await story.send("steerAgentRun", { path: { runId }, request: { command_schema: "storyos.command.steer-agent-run.request.v1",
        steer_agent_run_input: { conversation_id: conversationId, author_message: { text: "接着做。" }, ...story.binding() } } });
    } },
  { name: "E10: the author stops the Run", ended: { status: "cancelled", suggestion: false },
    act: async (story, before, runId) => {
      await story.send("cancelAgentRun", { path: { runId }, request: {
        command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: story.binding() } });
      return before;
    },
    // A stop can leave work for a request that is out.
    then: drainLeftoverWork },
];

test.each(lateRows)("$name while a request is out", async ({ act, then, ended }) => {
  const story = await makeProject(server, NOVEL);
  const directory = mkdtempSync(join(tmpdir(), "storyos-end-to-end-"));
  const hold = join(directory, "dispatch.hold");
  writeFileSync(hold, "hold");
  let worker: Promise<void> | undefined;
  try {
    await bothZeros(story, async (before) => {
      const text = `改第一段。\nSCRIPT:propose_text ${before[0]!.blocks[0]!.block_id} 磨盘停了。`;
      const { runId, conversationId } = await admit(story, message(story, text), false);
      worker = settleHeld({ STORYOS_TEST_FAKE_DISPATCH_HOLD_PATH: hold, STORYOS_EXPORT_LEASE_TTL_SECS: "0" });
      await waitFor(() => inspectRun(story.baseUrl, story, runId),
        ({ status, model_attempt: sent }) => status === "claimed" && sent.kind === "present");
      const expected = await act(story, before, runId);
      unlinkSync(hold);
      await worker;
      await then?.(story, runId, conversationId);
      const { status, decision } = await settleRun(story.baseUrl, story, runId);
      assert.deepEqual({ status, suggestion: decision.kind === "prose_change" && decision.opened_proposal.kind === "present" }, ended);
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
  const channels = Object.entries({ instruction: OTHER.project_instruction!, chapter_title: title, chapter_text: blocks[0]!,
    memory_title: entry!.title, memory_description: entry!.description, memory_text: entry!.text, message: QUESTION });

  assert.deepEqual(channels.filter(([channel, text]) => channels.some(([each, words]) => each !== channel && words.includes(text))), []);
  assert.deepEqual(channels.filter(([, text]) => !found.includes(text)).map(([channel]) => channel), []);
});

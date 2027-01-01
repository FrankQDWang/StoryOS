// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { getProjectConversation, type GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";

import { message, run as admit } from "../support/agent-run-http.ts";
import { createStory, drainLeftoverWork, inspectRun, serverForFile, settleHeld, settleRun, timelineSubruns, waitFor,
} from "../support/http-harness.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";

const server = serverForFile();
const NOTES = ["先查第二章的雾,同时读第一章。", "第一章没有雾,再读第二章。"];

// The Run read gives the work of a Run as one list in time order, and the stored start and end times of the Run.
test("the Run read gives the Run Timeline in the order of the RunSteps and the calls, with the times of the Run",
  async () => {
    await drainLeftoverWork();
    const story = await createStory(server, { title: "Run Timeline Novel", assistance: true, chapters: ["Chapter A", "Fog"] });
    // RunStep 0 starts a Subrun and then reads Chapter 1, and RunStep 1 reads Chapter 2. Each response has a text beside
    // its calls, which is one Work Note before its first call (ADR 0172). The Subrun call comes first, so only the call
    // positions put it before the read. The Worker holds at the first request of the Subrun, and the input comes then.
    // The hold file is in a folder of this test only.
    const { runId, conversationId } = await admit(story, message(story, `SCRIPT:read_chapter subrun,1|${NOTES[0]};2|${NOTES[1]}`), false);
    const holds = mkdtempSync(join(tmpdir(), "storyos-2497-"));
    const hold = join(holds, "dispatch.hold");
    let working: GetAgentRunResponse;
    let steeringId = "";
    try {
      writeFileSync(hold, "hold");
      const worker = settleHeld({ STORYOS_TEST_FAKE_DISPATCH_HOLD_PATH: hold, STORYOS_TEST_FAKE_DISPATCH_HOLD_FROM: "2" });
      await waitFor(() => inspectRun(story.baseUrl, story, runId), (run) => timelineSubruns(run)[0]?.state === "working");
      const sent = await story.send("steerAgentRun", { request: {
        command_schema: "storyos.command.steer-agent-run.request.v1", steer_agent_run_input: {
          conversation_id: conversationId, author_message: { text: "Keep the fog." }, ...story.binding() } },
        path: { runId } });
      if (sent.response.effect.kind !== "retained") throw new Error("expected a retained input");
      steeringId = sent.response.effect.steering_input_id;
      working = await inspectRun(story.baseUrl, story, runId);
      unlinkSync(hold);
      await worker;
    } finally {
      rmSync(holds, { recursive: true, force: true });
    }
    const settled = await settleRun(story.baseUrl, story, runId);
    const reads = (await queryStoryOSPostgres(`
      SELECT string_agg(tool_call_id::text || ':' || decision_position::text, ' ' ORDER BY decision_position, call_position)
        FROM storyos.tool_calls WHERE run_id = '${runId}'::uuid AND function_name = 'read_chapter'`)).split(" ");
    const calls = reads.map((read) => read.split(":")[0]);
    const subrunCall = await queryStoryOSPostgres(`
      SELECT tool_call_id::text FROM storyos.tool_calls
       WHERE run_id = '${runId}'::uuid AND function_name = 'start_subrun'`);
    const times = await queryStoryOSPostgres(`
      SELECT to_char(receipt.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || ' '
             || to_char(run.ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        FROM storyos.agent_runs AS run JOIN storyos.domain_receipts AS receipt USING (owner_user_id, project_id, receipt_id)
       WHERE run.run_id = '${runId}'::uuid`);
    // The snapshot and the Model Attempt of RunStep 1, which read the input.
    const [snapshot, attempt] = (await queryStoryOSPostgres(`
      SELECT requirement.input_snapshot_id::text || ' ' || attempt.model_attempt_id::text
        FROM storyos.operation_requirements AS requirement
        JOIN storyos.model_attempts AS attempt USING (owner_user_id, project_id, run_id, decision_position)
       WHERE requirement.run_id = '${runId}'::uuid AND requirement.requirement_role = 'primary'
         AND requirement.decision_position = 1 AND attempt.attempt_role = 'decision'`)).split(" ");

    const read = (index: number, number: number) => ({ kind: "tool_use", tool_call_id: calls[index], tool_use: {
      kind: "chapter_read", state: "done", number, chapter_id: story.chapterIds[number - 1],
      title: number === 1 ? "第1章 Chapter A" : "第2章 Fog" } });
    const subrun = (state: string) => ({ kind: "subrun", subrun: { ...timelineSubruns(settled)[0], state } });
    const note = (index: number, call: string | undefined) => ({ kind: "work_note", tool_call_id: call, text: NOTES[index] });
    const [first, second] = [note(0, subrunCall), note(1, calls[1])];
    /** The Steering Input as an item of the Run Timeline, with the RunStep that read it, or with no reader. An input
     * that no RunStep read has no snapshot key and no Model Attempt key. */
    type Reader = { snapshot: string | undefined; attempt: string | undefined } | "unread";
    const steering = (reader: Reader) => ({ kind: "steering_input", steering_input: { steering_input_id: steeringId,
      input_position: "1", author_message: "Keep the fog.",
      ...(reader === "unread" ? {} : { input_snapshot_id: reader.snapshot, model_attempt_id: reader.attempt }) } });
    assert.deepEqual([settled.status, reads.map((read) => read.split(":")[1])], ["completed", ["0", "1"]]);
    // While the Subrun works, the read after it has not started, and the input that no RunStep read is the last item.
    // The Run Timeline has the note of the stored call, so the Run Preview does not give it a second time.
    assert.deepEqual([working.status, working.timeline, working.run_preview],
      ["claimed", [first, subrun("working"), steering("unread")], undefined]);
    assert.equal(working.ended_at, undefined);
    // The input comes after the note of RunStep 0 and before the note of RunStep 1, which read it.
    assert.deepEqual(settled.timeline,
      [first, subrun("completed"), read(0, 1), steering({ snapshot, attempt }), second, read(1, 2)]);
    assert.equal([settled.started_at, settled.ended_at].join(" "), times);
    assert.ok(Date.parse(settled.started_at) < Date.parse(settled.ended_at ?? ""));
    // The Conversation read gives the same list and times for the Run, so a turn keeps its form at a reload. Its
    // Steering Input has no snapshot and no Model Attempt, because the panel reads neither.
    const conversation = await getProjectConversation({ baseUrl: story.baseUrl, projectId: story.projectId,
      fetchImpl: story.fetchImpl, conversationId });
    const row = conversation.runs.find((item) => item.run_id === runId);
    assert.deepEqual([row?.created_at, row?.ended_at, row?.timeline],
      [settled.started_at, settled.ended_at,
        [first, subrun("completed"), read(0, 1), steering("unread"), second, read(1, 2)]]);
  });

// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { test } from "vitest";

import { message, run as admit } from "../support/agent-run-http.ts";
import { createStory, drainLeftoverWork, inspectRun, serverForFile, settleOnce, settleRun } from "../support/http-harness.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";

const server = serverForFile();

// The Run read gives the work of a Run as one list in time order, and the stored start and end times of the Run.
test("the Run read gives the Run Timeline in the order of the RunSteps and the calls, with the times of the Run",
  async () => {
    await drainLeftoverWork();
    const story = await createStory(server, { title: "Run Timeline Novel", assistance: true, chapters: ["Chapter A", "Fog"] });
    // RunStep 0 reads Chapter 1 and starts a Subrun, and the Run waits for the Subrun. RunStep 1 reads Chapter 2.
    const { runId, conversationId } = await admit(story, message(story, "SCRIPT:read_chapter 1,subrun;2"), false);
    await settleOnce();
    const sent = await story.send("steerAgentRun", { request: {
      command_schema: "storyos.command.steer-agent-run.request.v1", steer_agent_run_input: {
        conversation_id: conversationId, author_message: { text: "Keep the fog." }, ...story.binding() } },
      path: { runId } });
    assert.equal(sent.response.effect.kind, "retained");
    const waiting = await inspectRun(story.baseUrl, story, runId);
    const settled = await settleRun(story.baseUrl, story, runId);
    const calls = (await queryStoryOSPostgres(`
      SELECT string_agg(tool_call_id::text, ' ' ORDER BY decision_position, call_position) FROM storyos.tool_calls
       WHERE run_id = '${runId}'::uuid AND function_name = 'read_chapter'`)).split(" ");
    const times = await queryStoryOSPostgres(`
      SELECT to_char(receipt.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || ' '
             || to_char(run.ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        FROM storyos.agent_runs AS run JOIN storyos.domain_receipts AS receipt USING (owner_user_id, project_id, receipt_id)
       WHERE run.run_id = '${runId}'::uuid`);

    const read = (index: number, number: number) => ({ kind: "tool_use", tool_call_id: calls[index], tool_use: {
      kind: "chapter_read", state: "done", number, chapter_id: story.chapterIds[number - 1],
      title: number === 1 ? "Chapter A" : "Fog" } });
    const subrun = (state: string) => ({ kind: "subrun", subrun: { ...settled.subruns?.[0], state } });
    const steering = (input: (typeof settled.steering_inputs)[number] | undefined) => ({ kind: "steering_input",
      steering_input: input });
    assert.deepEqual([settled.status, calls.length, settled.steering_inputs.map((input) => input.input_position)],
      ["completed", 2, ["1"]]);
    // While no RunStep read the input, it is the last item.
    assert.deepEqual([waiting.status, waiting.timeline],
      ["waiting", [read(0, 1), subrun("working"), steering(waiting.steering_inputs[0])]]);
    assert.equal(waiting.ended_at, undefined);
    // The input comes before the read of RunStep 1, which read it.
    assert.deepEqual(settled.timeline,
      [read(0, 1), subrun("completed"), steering(settled.steering_inputs[0]), read(1, 2)]);
    assert.deepEqual([settled.started_at, settled.ended_at].join(" "), times);
    assert.ok(Date.parse(settled.started_at) < Date.parse(settled.ended_at ?? ""));
  });

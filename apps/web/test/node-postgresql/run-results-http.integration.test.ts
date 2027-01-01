// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/derived-decision-kinds-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

import { listMemoryEntries } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { stopStoryOSServer as stopRealServer, queryStoryOSPostgres as queryPostgres } from "../support/node-integration.ts";
import { PROSE, TestServer, admitRun, createStory, drainLeftoverWork, freshNamespace, id, inspectRun, postRun,
  prepare, runRequest, settleHeld, settleOnce, settleRun, startServer, timelineToolUses, waitFor } from "../support/http-harness.ts";
import { fakeExaMcp } from "../support/research-journey-fakes.ts";

const ADVISORY = "This passage is inspectable Host-fake advice. It is not Authoritative State.";
// The Worker takes the test-only research key from its process environment and reads no env file (ADR 0050).
const WORKER_ENV = { STORYOS_EXA_API_KEY: "test-only-exa-key" };
// The fake records the Research Artifact in one RunStep, then makes the Proposal in the next RunStep.
const RESEARCH_THEN_PROPOSAL = "SCRIPT:submit_research propose web_search "
  + '{"summary":"The tides of 1890.","claims":[{"text":"The tide rose at ten.","citations":["$SOURCE"]}]}';

test("the Run read gives each result in the order in which the model made them", async () => {
  const mcp = await fakeExaMcp(fileURLToPath(new URL("../../../..", import.meta.url)));
  const started = await startServer();
  try {
    await drainLeftoverWork();
    const ns = freshNamespace();
    const prepared = await prepare(started.baseUrl, id(`${ns}c0`), "Results Novel", `${ns}d`);
    const created = await admitRun(started.baseUrl, prepared, id(`${ns}e1`), RESEARCH_THEN_PROPOSAL);
    await queryPostgres(`
      UPDATE storyos.processing_destination_identity_evidence_revisions SET endpoint = '${mcp.base}'
       WHERE project_id = '${prepared.projectId}'::uuid AND evidence_kind = 'mcp_remote_boundary'`);
    await settleOnce(WORKER_ENV);
    const run = await inspectRun(started.baseUrl, prepared, created.effect.run_id);
    assert.equal(run.status, "completed");

    const [researchArtifactId, researchDecisionId] = (await queryPostgres(`
      SELECT research_artifact_id::text || '|' || decision_id::text FROM storyos.research_artifacts
       WHERE run_id = '${created.effect.run_id}'::uuid`)).split("|");
    // The derived decision keeps the Proposal for a client that reads one kind.
    assert.ok(run.decision.kind === "prose_change" && run.decision.opened_proposal.kind === "present");
    const proposalId = run.decision.opened_proposal.proposal_id;
    assert.deepEqual(run.results?.map((result) => result.kind), ["research_artifact", "proposal", "answer"]);
    const [research, proposal, answer] = run.results ?? [];
    assert.ok(research?.kind === "research_artifact" && proposal?.kind === "proposal");
    assert.deepEqual([research.decision_id, research.research_artifact_id], [researchDecisionId, researchArtifactId]);
    // Each of them has the call that made it (ADR 0177).
    assert.equal(await queryPostgres(`SELECT string_agg(function_name, ',' ORDER BY decision_position, call_position) FROM storyos.tool_calls
      WHERE tool_call_id IN ('${research.tool_call_id}'::uuid, '${proposal.tool_call_id}'::uuid)`), "submit_research,propose_edit");
    assert.deepEqual([proposal.decision_id, proposal.proposal_id, proposal.locations],
      [run.decision.decision_id, proposalId, run.decision.locations]);
    assert.deepEqual(proposal.locations.map((location) => [location.chapter_id, location.candidate_text]),
      [[prepared.chapterId, PROSE]]);
    assert.ok(answer?.kind === "answer");
    assert.equal(answer.text, ADVISORY);
    // The `finish` call is in the response of the Proposal, so the two results have one Decision (ADR 0111).
    assert.equal(answer.decision_id, proposal.decision_id);

    // The web search of the Run Timeline names the ToolCall of each source of the search.
    const snapshots = JSON.parse(await queryPostgres(`
      SELECT coalesce(json_agg(json_build_object('tool_call_id', tool_call_id, 'kind', snapshot.kind, 'locator', snapshot.locator,
               'title', snapshot.title) ORDER BY call.decision_position, call.call_position, snapshot.entry_position), '[]')
        FROM storyos.source_snapshots AS snapshot
        JOIN storyos.tool_calls AS call USING (owner_user_id, project_id, tool_call_id)
       WHERE snapshot.run_id = '${created.effect.run_id}'::uuid`)) as { tool_call_id: string; kind: string;
      locator: string; title: string | null }[];
    const searches = (run.timeline ?? []).filter((item) => item.kind === "tool_use")
      .filter((item) => item.tool_use.kind === "web_search");
    assert.equal(searches.length, 1);
    assert.ok(snapshots.length > 0);
    assert.deepEqual(new Set(snapshots.map((source) => source.tool_call_id)),
      new Set([searches[0]?.tool_call_id]));
    // The web search gives each search result of its Source Snapshots, in their order, for its chips (#2502).
    const search = searches[0]?.tool_use;
    assert.deepEqual(search?.kind === "web_search" ? search.sources : undefined, snapshots
      .filter((source) => source.kind === "search_result")
      .map((source) => ({ url: source.locator, ...(source.title === null ? {} : { title: source.title }) })));

    // The calls that recorded the Artifact and made the Proposal are done steps at the places of their calls (issue 2547).
    const calls = (await queryPostgres(`
      SELECT string_agg(tool_call_id::text || ' ' || function_name, ',' ORDER BY decision_position, call_position)
        FROM storyos.tool_calls WHERE run_id = '${created.effect.run_id}'::uuid AND function_name <> 'finish'`)).split(",");
    const kinds: Record<string, string> = { web_search: "web_search", submit_research: "research_result",
      propose_edit: "change_proposal" };
    assert.deepEqual(calls.map((call) => call.split(" ")[1]), ["web_search", "submit_research", "propose_edit"]);
    assert.deepEqual((run.timeline ?? []).map((item) => item.kind === "tool_use"
      ? [item.tool_call_id, item.tool_use.kind, item.tool_use.state] : item.kind),
    calls.map((call) => [call.split(" ")[0], kinds[call.split(" ")[1] ?? ""], "done"]));
    assert.deepEqual((run.timeline ?? []).slice(1).map((item) => item.kind === "tool_use" ? item.tool_use : item.kind),
      [{ kind: "research_result", state: "done" }, { kind: "change_proposal", state: "done" }]);

    // A read of one Model Attempt gives the Decision of its RunStep and no results of the Run. The last RunStep made
    // the Proposal and the `finish` call, so its Decision is the tool request.
    const last = await inspectRun(started.baseUrl, prepared, created.effect.run_id,
      run.model_attempt.kind === "present" ? run.model_attempt.model_attempt_id : "");
    assert.equal(last.decision.kind, "tool_request");
    assert.equal(last.results, undefined);
  } finally {
    await stopRealServer(started.server);
    await mcp.close();
  }
});

// Each settled `write_memory` call is a result of its own Run, in the Scope of its Project (ADR 0094).
test("the Run read of a Project gives only the Memory writes of its own Run, also after a cancel", async () => {
  await drainLeftoverWork();
  const started = await startServer();
  try {
    const server = TestServer.at(started.baseUrl);
    /** Admits one Run in `story` that writes the entry `title`, and gives its identity. */
    const admitted = async (story: Awaited<ReturnType<typeof createStory>>, title: string) => {
      const create = { type: "other", title, description: "一条记忆。", text: `${title}会再出现。` };
      const request = runRequest(story.chapterIds[0] ?? "", story.key(), `SCRIPT:write_memory create ${JSON.stringify(create)}`);
      const created = await postRun(started.baseUrl, story.fetchImpl, story.projectId, story.key(), request);
      assert.equal(created.effect.kind, "admitted");
      return created.effect.kind === "admitted" ? created.effect.run_id : "";
    };
    /** Creates one Project, and admits and settles one Run that writes the entry `title`. */
    const written = async (title: string) => {
      const story = await createStory(server, { title: `${title} Novel`, assistance: true, chapters: ["Chapter A"] });
      return { story, run: await settleRun(started.baseUrl, story, await admitted(story, title)) };
    };
    const bell = await written("铜铃");
    const boat = await written("林舟");

    for (const [{ story, run }, title] of [[bell, "铜铃"], [boat, "林舟"]] as const) {
      assert.equal(run.status, "completed");
      assert.deepEqual(run.results?.map((result) => result.kind), ["memory_write", "answer"]);
      const [write] = run.results ?? [];
      // The entry of the Project with the title, and the Decision of the response with the call.
      const entry = (await listMemoryEntries({ baseUrl: started.baseUrl, projectId: story.projectId,
        fetchImpl: story.fetchImpl })).entries.find((item) => item.title === title);
      const decisionId = await queryPostgres(`SELECT decision_id::text FROM storyos.tool_calls
        WHERE run_id = '${run.run_id}'::uuid AND function_name = 'write_memory'`);
      assert.deepEqual(write, { kind: "memory_write", decision_id: decisionId, action: "create",
        memory_entry_id: entry?.memory_entry_id, entry_type: "other", title, current: true });
      // A Memory write gives no decision kind: the public decision stays the final answer.
      assert.equal(run.decision.kind, "advisory");
    }
    // The other Project has no such Run.
    await assert.rejects(inspectRun(started.baseUrl, boat.story, bell.run.run_id));

    // A later Run reads the entry and names it with its sentence in its `finish` call (ADR 0131). The Run read gives
    // the use with the number of the sentence, and the read step gives the entry.
    const rows = [{ entry: 1, sentence: "铜铃会再出现。" }];
    const used = await postRun(started.baseUrl, bell.story.fetchImpl, bell.story.projectId, bell.story.key(),
      runRequest(bell.story.chapterIds[0] ?? "", bell.story.key(),
        `SCRIPT:read_memory_entry 1\nSCRIPT:used_memory ${JSON.stringify(rows)}`));
    assert.equal(used.effect.kind, "admitted");
    const usedRun = await settleRun(started.baseUrl, bell.story, used.effect.kind === "admitted" ? used.effect.run_id : "");
    const entry = (await listMemoryEntries({ baseUrl: started.baseUrl, projectId: bell.story.projectId,
      fetchImpl: bell.story.fetchImpl })).entries.find((item) => item.title === "铜铃");
    const finishDecision = await queryPostgres(`SELECT decision_id::text FROM storyos.tool_calls
      WHERE run_id = '${usedRun.run_id}'::uuid AND function_name = 'finish'`);
    assert.deepEqual([usedRun.results?.filter((result) => result.kind === "memory_use"),
      timelineToolUses(usedRun).filter((use) => use.kind === "memory_read")], [
      [{ kind: "memory_use", decision_id: finishDecision, memory_entry_id: entry?.memory_entry_id, entry_type: "other",
        title: "铜铃", sentence: "铜铃会再出现。", sentence_number: 1, current: true }],
      [{ kind: "memory_read", state: "done", title: "铜铃", memory_entry_id: entry?.memory_entry_id }],
    ]);

    // The author cancels a Run after its write settled. The hold files are in a folder of this test only (#1619).
    const holds = mkdtempSync(join(tmpdir(), "storyos-1577-"));
    const [dispatchHold, streamHold] = [join(holds, "dispatch.hold"), join(holds, "stream.hold")];
    try {
      const runId = await admitted(bell.story, "海雾");
      const cancel = bell.story.prepare("cancelAgentRun", { path: { runId }, request: {
        command_schema: "storyos.command.cancel-agent-run.request.v1", cancel_agent_run_input: bell.story.binding() } });
      writeFileSync(dispatchHold, "hold");
      writeFileSync(streamHold, "hold");
      const worker = settleHeld({ STORYOS_TEST_FAKE_DISPATCH_HOLD_PATH: dispatchHold,
        STORYOS_TEST_FAKE_STREAM_HOLD_PATH: streamHold });
      const read = () => inspectRun(started.baseUrl, bell.story, runId);
      // The Worker waits at the first request, then at the end of its stream.
      await waitFor(read, (run) => run.status === "claimed" && run.model_attempt.kind === "present");
      unlinkSync(dispatchHold);
      await waitFor(read, (run) => run.items.length > 0);
      // The next request waits, and the first response runs its write.
      writeFileSync(dispatchHold, "hold");
      unlinkSync(streamHold);
      await waitFor(read, (run) => run.results?.some((result) => result.kind === "memory_write") === true);
      assert.equal((await cancel.send()).response.effect.kind, "applied");
      unlinkSync(dispatchHold);
      await worker;
      const cancelled = await settleRun(started.baseUrl, bell.story, runId);
      assert.equal(cancelled.status, "cancelled");
      assert.deepEqual(cancelled.results?.map((result) => result.kind === "memory_write"
        ? [result.action, result.title] : result.kind), [["create", "海雾"]]);
    } finally {
      rmSync(holds, { recursive: true, force: true });
    }
  } finally {
    await stopRealServer(started.server);
  }
  await drainLeftoverWork();
});

// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { commandResult, output } from "../support/agent-trace.ts";
import { message, run as admit } from "../support/agent-run-http.ts";
import { TestServer, authorEditInput, createStory, drainLeftoverWork, inspectRun, runWorker, setCurrentChapterInput,
  startServer } from "../support/http-harness.ts";
import { stopStoryOSServer } from "../support/node-integration.ts";

const SOURCE = "Mara hid the brass key under the quay stone.";
// This Block alone fits in a result, and the Block with its header does not. The Chapter has a second Block.
const END = "The last gull went home.";
const LONG = ("The tide turned at the quay. " + "Gulls cried. ".repeat(2_500)).slice(0, 31_980 - END.length) + END;
const LAST = "Night fell.";
// The answer of the fake model to a message with no change.
const ADVISORY_TEXT = "This passage is inspectable Host-fake advice. It is not Authoritative State.";
const PROSE = /Mara|brass|quay|tide|Gulls|cried|gull|Night|Chapter A|Source/;

interface Call { tool_call_id: string; attempt_id: string; state: string; refusal: string | null;
  returned: { chapter_id: string; revision_id: string; blocks: string; parts: { block: number; chars: number }[] }[];
  delivery: { request: string; form: string; attempt_id: string } | null }

test("the manuscript evidence keeps the delivery of a passage and the claim of the draft apart, with no prose", async () => {
  await drainLeftoverWork();
  const root = mkdtempSync("/tmp/storyos-trace-");
  const directory = join(root, "reader");
  const started = await startServer({ extraEnv: { STORYOS_AGENT_TRACE_DIR: directory } });
  try {
    const story = await createStory(TestServer.at(started.baseUrl),
      { title: "Evidence Novel", chapters: ["Source", "Long", "Chapter A"], assistance: true });
    const head = async (chapterId: string) => (await getChapter({ baseUrl: story.baseUrl, projectId: story.projectId,
      fetchImpl: story.fetchImpl, chapterId })).chapter.current_revision;
    const { editor_session: { editor_session_id: editorSessionId } } = await story.openEditorSession();
    const [source, long, now] = story.chapterIds as [string, string, string];
    let expectedCurrentChapterId = source;
    for (const [index, [chapterId, text]] of ([[long, LONG + LAST], [source, SOURCE], [now, ""]] as const).entries()) {
      const before = await head(chapterId);
      await story.send("setCurrentChapter", setCurrentChapterInput(story, editorSessionId,
        { chapterId, expectedCurrentChapterId, expectedTargetRevisionId: before.revision_id }));
      expectedCurrentChapterId = chapterId;
      if (text) {
        const edit = authorEditInput(story, { chapterId, editorSessionId, sequence: index + 1, head: before, from: 0, to: 0, text });
        if (chapterId === long) {
          edit.request.author_edit_units[0]!.normalized_primitives.push({ kind: "split_block", offset: LONG.length,
            manuscript_block_id: before.blocks[0]!.manuscript_block_id, new_manuscript_block_id: story.key() });
        }
        await story.send("applyAuthorEdit", edit);
      }
    }
    const block = (await head(now)).blocks[0]!.manuscript_block_id;
    const { revision_id: sourceRevision, blocks: [passage] } = await head(source);
    const logs: string[] = [];
    const draft = async (text: string) => {
      const { runId } = await admit(story, { ...message(story, text),
        working_target: { kind: "current_chapter", chapter_id: now } }, false);
      logs.push(await runWorker(["--once"], { extraEnv: { STORYOS_LOG: "debug" } }));
      assert.equal((await inspectRun(story.baseUrl, story, runId)).status, "completed");
      return runId;
    };
    const search = "SCRIPT:search_manuscript brass key\n";
    const reversed = await draft(`${search}SCRIPT:propose_text ${block} Mara never hid the brass key.`);
    const kept = await draft(`${search}SCRIPT:propose_text ${passage!.manuscript_block_id} Mara hid the brass key.`);
    const reads = await draft("SCRIPT:read_chapter 2,9;2:2-null");

    const claims = join(root, "claims.json");
    const longRevision = (await head(long)).revision_id;
    writeFileSync(claims, JSON.stringify({ claims: [
      { id: "key-hidden", chapter_id: source, revision_id: sourceRevision, block: 1, source: "Mara hid the brass key",
        agrees: ["Mara hid the brass key"], contradicts: ["never hid the brass key"] },
      { id: "second", chapter_id: long, revision_id: longRevision, block: 1, source: "The tide turned",
        agrees: [ADVISORY_TEXT], contradicts: ["tide did not turn"] },
      { id: "third", chapter_id: long, revision_id: longRevision, block: 1, source: END,
        agrees: [ADVISORY_TEXT], contradicts: [] },
    ] }));
    const outputs: string[] = [];
    const read = (...args: string[]) => {
      outputs.push(output(directory, story, "manuscript", ...args, "--text"));
      const json = output(directory, story, "manuscript", ...args);
      outputs.push(json);
      return JSON.parse(json);
    };

    // Criterion 4: the passage arrives in both Runs, and only the draft is different.
    const checked = (run: string) => read(run, "--claims", claims).claims;
    const [call] = read(reversed).calls as [Call];
    const claim = { id: "key-hidden", delivery: "delivered", tool_call_id: call.tool_call_id, source: "confirmed" };
    assert.deepEqual(checked(reversed), [{ ...claim, draft: "contradicts", claim: "incorrect" },
      ...["second", "third"].map((id) => ({ id, delivery: "not_returned", tool_call_id: null, source: "not_delivered",
        draft: "silent", claim: "not_checked" }))]);
    const [keptCall] = read(kept).calls as [Call];
    assert.deepEqual(checked(kept)[0], { ...claim, tool_call_id: keptCall.tool_call_id, draft: "agrees", claim: "correct" });

    // Criterion 1: one Block, from the search to the request that had it. Nothing states a citation.
    const path = read(reversed, "--block", `${source}:1`);
    const place = { tool_call_id: call.tool_call_id, attempt_id: call.attempt_id };
    assert.deepEqual([path.citation, path.events], ["not_stated", [
      { stage: "returned", position: 0, ...place, revision_id: sourceRevision },
      { stage: "delivery", position: 1, ...place, request: "sent", request_attempt_id: call.delivery?.attempt_id, form: "exact" },
    ]]);
    const drafted = read(reversed, "--block", `${now}:1`);
    assert.deepEqual(drafted.events.map((event: { stage: string }) => event.stage), ["opening", "draft"]);

    // Criterion 3: the turns, the time of the first paragraph, and a cost with its basis.
    const record = read(reversed);
    assert.deepEqual([record.model_turns, record.cost.charge, record.cost.charge_basis, record.cost.model_requests],
      [2, null, "no_recorded_price", 2]);
    assert.ok(record.first_paragraph.change_us > 0);
    const text = output(directory, story, "manuscript", reversed, "--text");
    assert.match(text, /\ncharge unknown basis=no_recorded_price$/m);

    // Criterion 5: a cut result and a refused call give their numbers and no text.
    const evidence = read(reads);
    const [cut, refused] = evidence.calls as [Call, Call];
    assert.deepEqual([cut.returned[0]?.blocks, cut.returned[0]?.parts[0]?.block, cut.delivery?.form, refused.state,
      refused.returned], ["", 1, "excerpt", "refused", []]);
    assert.equal(evidence.batches[0].given.new, cut.returned[0]?.parts[0]?.chars);
    const stages = (block: number) => read(reads, "--block", `${long}:${block}`).events
      .map((event: { stage: string; expands?: string[] }) => [event.stage, ...event.expands ?? []]);
    assert.deepEqual(stages(1), [["cut"], ["delivery"]]);
    assert.deepEqual(stages(2), [["omitted"], ["returned"], ["expansion", cut.tool_call_id], ["delivery"]]);
    // The answer is the draft of this Run. The words of the third claim are after the cut.
    const part = { delivery: "part_delivered", tool_call_id: cut.tool_call_id, draft: "agrees" };
    assert.deepEqual(checked(reads).slice(1), [{ id: "second", ...part, source: "confirmed", claim: "correct" },
      { id: "third", ...part, source: "not_found", claim: "not_checked" }]);
    outputs.push(output(directory, story, "calls", reads), output(directory, story, "steps", reads));
    for (const line of [...outputs, ...logs]) assert.doesNotMatch(line, PROSE);

    const refusedInputs = [["--block", `${source}:0`], ["--block", `${source}:1`, "--block", `${now}:1`]];
    for (const args of refusedInputs) {
      const result = commandResult(directory, story, "manuscript", [reversed, ...args]);
      assert.deepEqual([result.status, result.stdout, result.stderr], [1, "", "Agent Trace unavailable.\n"]);
    }
    // A private Block is of a Revision that the evidence of the Run names.
    const text1 = JSON.parse(output(directory, story, "item", reversed, "block", sourceRevision, "1")).content;
    const other = commandResult(directory, story, "item", [reversed, "block", longRevision, "1"]);
    assert.deepEqual([text1, other.status, other.stdout], [SOURCE, 1, ""]);
    const denied = commandResult(directory, story, "manuscript", [reversed], { session: "session-other" });
    assert.deepEqual([denied.status, denied.stdout, denied.stderr], [1, "", "Agent Trace unavailable.\n"]);
  } finally {
    await stopStoryOSServer(started.server);
    rmSync(root, { recursive: true });
  }
});

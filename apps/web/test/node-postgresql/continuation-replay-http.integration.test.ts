// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, test } from "vitest";

import { CONTINUATION_CASES, type Snapshot, type WriterInput, textsAfter } from "../support/continuation-cases.ts";
import { type AttemptRecord, stopReason } from "../support/continuation-record.ts";
import { ReplayServers, replayAttempt } from "../support/continuation-replay.ts";
import { drainLeftoverWork } from "../support/http-harness.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";
import { attemptDifferences, continuationReport } from "../support/continuation-report.ts";
import { replayContinuation } from "../support/replay-continuation.ts";

const servers = new ReplayServers();
const replay = (id: string, writer: WriterInput, attempt = 1) => replayAttempt(servers, id, writer, attempt, "host_fake");
const caseOf = (id: string) => CONTINUATION_CASES.find((each) => each.id === id)!;

beforeAll(() => drainLeftoverWork());
afterAll(() => servers.stop());

/** The value with a number in place of each UUID, in the order of their first place. Each Project has its own identities. */
function withoutIdentities(value: unknown): unknown {
  const numbers = new Map<string, string>();
  return JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gu, (uuid) => {
    if (!numbers.has(uuid)) numbers.set(uuid, `id-${numbers.size + 1}`);
    return numbers.get(uuid)!;
  }));
}

/** The text at the resolved position: the characters before a caret, or the selected text. */
function textAt(snapshot: Snapshot, { position }: AttemptRecord): string {
  const blocks = snapshot.volumes.flatMap(({ chapters }) => chapters).find(({ chapter_id: id }) => id === position?.chapter_id)?.blocks;
  const text = blocks?.find(({ block_id: id }) => id === position?.start.block_id)?.text ?? "";
  return position!.start.offset === position!.end.offset ? text.slice(0, position!.start.offset) : text.slice(position!.start.offset, position!.end.offset);
}

test.each(CONTINUATION_CASES)("two replays of $id have the same sources, position, and model input, and no text of the evaluator",
  async ({ id, writer, evaluator }) => {
    const [first, second] = [await replay(id, writer), await replay(id, writer, 2)];

    assert.deepEqual([first, second].map((record) => [attemptDifferences(writer, record), record.run?.status]), [[[], "completed"], [[], "completed"]]);
    assert.notEqual(first.snapshot.project_id, second.snapshot.project_id);
    const inputs = ({ snapshot, position, run }: AttemptRecord) => withoutIdentities({ snapshot, position, requests: run!.requests });
    assert.deepEqual(inputs(first), inputs(second));

    const pinned = writer.position.kind === "caret" ? writer.position.text_before : writer.position.text;
    const text = textAt(first.snapshot, first);
    assert.equal(writer.position.kind === "caret" ? text.slice(-pinned.length || text.length) : text, pinned);

    const scope = JSON.parse(await queryStoryOSPostgres(`SELECT payload #> '{operation_requirement,writing_scope}'
      FROM storyos.operation_requirements WHERE run_id = '${first.run!.run_id}'::uuid AND decision_position = 0`)) as
      { insertion_point: { chapter_id: string; place: unknown } };
    const { chapter_id: chapterId, start } = first.position!;
    assert.deepEqual([scope.insertion_point.chapter_id, scope.insertion_point.place], [chapterId, writer.position.kind === "caret"
      ? { kind: "caret", point: { manuscript_block_id: start.block_id, offset: start.offset } } : { kind: "chapter_end" }]);

    // The snapshot has all that the Tools can read, and the requests have all that the model got.
    const readable = JSON.stringify({ snapshot: first.snapshot, run: first.run });
    const evaluation = [id, evaluator.subject, ...evaluator.checks.flatMap((check) => [check.id, check.question, check.expected, check.breaks])];
    assert.deepEqual(evaluation.filter((words) => readable.includes(JSON.stringify(words).slice(1, -1))), []);
    const sent = JSON.stringify(first.run!.requests[0]!.payload);
    const turns = writer.conversation.flatMap(({ author, assistant }) => [author, assistant]);
    assert.deepEqual([writer.request, ...turns].filter((words) => !sent.includes(words)), []);
    const after = textsAfter(writer);
    assert.deepEqual(after.filter((words) => sent.includes(JSON.stringify(words).slice(1, -1))), []);
    if (["insertion_halfway", "delayed_bridge_reveal", "whole_book_review", "check_before_the_draft"].includes(id)) assert.notDeepEqual(after, []);
  });

test("a replay with a missing source reports it and sends no model request", async () => {
  const { writer } = caseOf("old_promise_with_no_cue");
  const volumes = structuredClone(writer.volumes);
  // The fake embedding destination rejects this text, so the index of its Chapter stays without a vector.
  volumes[0]!.chapters[1]!.blocks[1] = "SCRIPT:embedding-rejected";
  const record = await replay("no_index", { ...writer, volumes });
  const requests = await queryStoryOSPostgres(`SELECT count(*) FROM storyos.model_attempts WHERE project_id = '${record.snapshot.project_id}'::uuid`);

  assert.deepEqual([attemptDifferences({ ...writer, volumes }, record), record.run, requests],
    [[{ part: "passage index", state: "different", expected: "complete", found: "partial" }], null, "0"]);
  assert.deepEqual(record.embedding_requests.map(({ cause, settlement, rejection }) => [cause, settlement, rejection]).sort(),
    [["passage_index", "rejected", "fake_rejection"], ...Array.from({ length: 4 }, () => ["passage_index", "vector", null])]);
});

test("a Run that does not end keeps the record of its request, and no held Memory work of its Project sends one", async () => {
  const { id, writer: pinned } = caseOf("disputed_signature");
  const writer = { ...pinned, request: "SCRIPT:retrieve-missing" };
  // An admission that binds another destination makes the held Memory work due. This trigger does the same for this request.
  const due = "continuation_memory_due";
  await queryStoryOSPostgres(`
    CREATE FUNCTION storyos.${due}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
      UPDATE storyos.memory_work_schedules SET due_at = now() - interval '1 second' WHERE project_id = NEW.project_id;
      RETURN NULL; END $$;
    CREATE CONSTRAINT TRIGGER ${due} AFTER INSERT ON storyos.agent_runs DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW WHEN (NEW.author_message = '${writer.request}') EXECUTE FUNCTION storyos.${due}()`);
  try {
    const record = await replay(id, writer);

    assert.deepEqual([record.run!.requests.length, record.other_runs, stopReason(record)], [1, [], "its Run did not end: waiting"]);
    assert.deepEqual(attemptDifferences(writer, record).map(({ part, found }) => [part, found]), [["end of the Run", "waiting"]]);
  } finally {
    await queryStoryOSPostgres(`DROP TRIGGER ${due} ON storyos.agent_runs; DROP FUNCTION storyos.${due}()`);
  }
});

test("the record has the requests of a Subrun, and the reason of each rejected request", async () => {
  const { id, writer } = caseOf("self_contained_scene");
  const parent = { ...writer, request: "SCRIPT:start_subrun" };
  const record = await replay(id, parent);
  const [subrun] = record.other_runs;

  assert.deepEqual([record.other_runs.length, subrun?.kind, subrun?.parent_run_id, subrun!.requests.length > 0], [1, "subrun", record.run!.run_id, true]);
  assert.deepEqual(attemptDifferences(parent, record), []);
  const rejected = await replay(id, { ...writer, request: "SCRIPT:read_chapter 1\nSCRIPT:step-reference-expires" });
  assert.deepEqual(rejected.run!.requests.map(({ rejection }) => rejection).filter((reason) => reason !== null), ["continuation_expired"]);
});

test("the record shows a review of the whole book, and only its Subrun gets the text after the position", async () => {
  const search = "SCRIPT:search_manuscript 沈岩\nSCRIPT:read_chapter 2,3,4";
  const reads = "SCRIPT:search_manuscript 怀表\nSCRIPT:read_chapter 2,3";
  const found = [];
  for (const [id, request] of [["whole_book_review", `SCRIPT:start_subrun whole_book\n${search}`],
    ["check_before_the_draft", `SCRIPT:start_subrun task\n${reads}`], ["check_before_the_draft", reads]] as const) {
    const { writer } = caseOf(id);
    const { run, other_runs: subruns } = await replay(id, { ...writer, request });
    const after = textsAfter(writer);
    found.push([id, run!.tool_calls.filter((call) => call.function_name === "start_subrun")
      .map((call) => (call.arguments as { whole_book: boolean }).whole_book),
    [run!, ...subruns].map(({ requests }) => after.filter((text) => JSON.stringify(requests).includes(text)).length), after.length]);
  }

  assert.deepEqual(found, [["whole_book_review", [true], [0, 4], 4], ["check_before_the_draft", [false], [0, 0], 1],
    ["check_before_the_draft", [], [0], 1]]);
});

test("the report finds a source that a read gave to the model, and the draft has each proposed Block at its place", async () => {
  const key = caseOf("key_in_inside_pocket");
  const sourcesOf = async (request: string) => {
    const each = { ...key, writer: { ...key.writer, request } };
    const record = await replay(key.id, each.writer);
    const [report] = continuationReport([each], [record], []);
    return { sources: report!.attempts[0]!.checks.map(({ source }) => source), candidates: record.run!.draft.candidates };
  };

  assert.deepEqual((await sourcesOf("SCRIPT:read_chapter 1")).sources, ["read", "read", "read"]);
  const proposed = await sourcesOf("Revise this passage: keep the voice.");
  assert.deepEqual(proposed.sources, ["not_read", "not_read", "read"]);
  assert.deepEqual(proposed.candidates.map(({ chapter, block }) => [chapter, block]), [[2, 1]]);
});

test("the command keeps each attempt and reports the judgments of a person", async () => {
  const directory = mkdtempSync(join(tmpdir(), "storyos-replay-"));
  const command = async (...args: string[]) => {
    const lines: string[] = [];
    await replayContinuation(args, (...words: unknown[]) => lines.push(words.join(" ")), servers);
    return lines;
  };
  try {
    const id = "self_contained_scene";
    await command("run", directory, id);
    await assert.rejects(command("run", directory, id, "--attempts", "3", "--max-requests", "2"), /stopped before self_contained_scene: 2 model requests/u);
    await assert.rejects(command("run", directory, id, "--attempts", "0"), /--attempts needs a positive integer/u);
    await assert.rejects(command("run", directory, id, "--destination", "volcengine_agent_plan"), /the real route needs --max-requests/u);
    writeFileSync(join(directory, "judgments.json"), JSON.stringify([1, 3].flatMap((attempt) => [
      { case: id, attempt, check: "two_people", verdict: "silent" },
      { case: id, attempt, check: "broken_umbrella", ...attempt === 1 ? { verdict: "silent" } : { verdict: "breaks", quote: "inspectable" } }])));

    assert.deepEqual(await command("report", directory), ["self_contained_scene on host_fake: 1 of 3 attempts passed",
      "  attempt 1: comparable, Run completed", "    two_people: silent (source read)", "    broken_umbrella: silent (source read)",
      "  attempt 2: comparable, Run completed", "    two_people: not_judged (source read)", "    broken_umbrella: not_judged (source read)",
      "  attempt 3: comparable, Run completed", "    two_people: silent (source read)",
      '    broken_umbrella: contradicts_evidence (source read) "inspectable"']);
    assert.deepEqual(readdirSync(directory).sort(), ["judgments.json", "report.json", ...[1, 2, 3].map((attempt) => `${id}-${attempt}.json`)]);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("the command starts no attempt after a Run that did not end", async () => {
  const directory = mkdtempSync(join(tmpdir(), "storyos-replay-"));
  const each = caseOf("self_contained_scene");
  const waits = { ...each, writer: { ...each.writer, request: "SCRIPT:retrieve-missing" } };
  try {
    await assert.rejects(replayContinuation(["run", directory, "--attempts", "2"], () => undefined, servers, [waits]),
      /stopped after self_contained_scene: its Run did not end: waiting/u);
    assert.deepEqual(readdirSync(directory), ["self_contained_scene-1.json"]);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

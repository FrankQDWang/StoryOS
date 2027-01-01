// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, test } from "vitest";

import { CONTINUATION_CASES, type Snapshot } from "../support/continuation-cases.ts";
import { type AttemptRecord, replayAttempt } from "../support/continuation-replay.ts";
import { drainLeftoverWork } from "../support/http-harness.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";
import { continuationReport } from "../support/continuation-report.ts";
import { replayContinuation } from "../support/replay-continuation.ts";

beforeAll(() => drainLeftoverWork());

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
    const [first, second] = [await replayAttempt(id, writer, 1, "host_fake"), await replayAttempt(id, writer, 2, "host_fake")];

    assert.deepEqual([first, second].map(({ differences, run }) => [differences, run?.status]), [[[], "completed"], [[], "completed"]]);
    assert.notEqual(first.snapshot.project_id, second.snapshot.project_id);
    const inputs = ({ snapshot, position, run }: AttemptRecord) => withoutIdentities({ snapshot, position, requests: run!.requests });
    assert.deepEqual(inputs(first), inputs(second));

    const pinned = writer.position.kind === "caret" ? writer.position.text_before : writer.position.text;
    const text = textAt(first.snapshot, first);
    assert.equal(writer.position.kind === "caret" ? text.slice(-pinned.length || text.length) : text, pinned);

    // The snapshot has all that the Tools can read, and the requests have all that the model got.
    const readable = JSON.stringify({ snapshot: first.snapshot, run: first.run });
    const evaluation = [id, evaluator.subject, ...evaluator.checks.flatMap((check) => [check.id, check.question, check.expected, check.breaks])];
    assert.deepEqual(evaluation.filter((words) => readable.includes(JSON.stringify(words).slice(1, -1))), []);
    const sent = JSON.stringify(first.run!.requests[0]!.payload);
    const turns = writer.conversation.flatMap(({ author, assistant }) => [author, assistant]);
    assert.deepEqual([writer.request, ...turns].filter((words) => !sent.includes(words)), []);
  });

test("a replay with a missing source reports it and sends no model request", async () => {
  const { writer } = CONTINUATION_CASES.find(({ id }) => id === "old_promise_with_no_cue")!;
  const volumes = structuredClone(writer.volumes);
  // The fake embedding destination rejects this text, so the index of its Chapter stays without a vector.
  volumes[0]!.chapters[1]!.blocks[1] = "SCRIPT:embedding-rejected";
  const record = await replayAttempt("no_index", { ...writer, volumes }, 1, "host_fake");
  const requests = await queryStoryOSPostgres(`SELECT count(*) FROM storyos.model_attempts WHERE project_id = '${record.snapshot.project_id}'::uuid`);

  assert.deepEqual([record.differences, record.run, requests],
    [[{ part: "passage index", state: "different", expected: "complete", found: "partial" }], null, "0"]);
});

test("a Run that does not end keeps the record of its request, and the attempt is not compared", async () => {
  const each = CONTINUATION_CASES.find(({ id }) => id === "self_contained_scene")!;
  const record = await replayAttempt(each.id, { ...each.writer, request: "SCRIPT:retrieve-missing" }, 1, "host_fake");

  assert.deepEqual([record.differences.map(({ part }) => part), record.run!.requests.length], [["end of the Run"], 1]);
  assert.equal(continuationReport([each], [record], [])[0]!.attempts[0]!.comparable, false);
});

test("the report finds a source that a read gave to the model, and the draft has each proposed Block at its place", async () => {
  const key = CONTINUATION_CASES.find(({ id }) => id === "key_in_inside_pocket")!;
  const sourcesOf = async (request: string) => {
    const record = await replayAttempt(key.id, { ...key.writer, request }, 1, "host_fake");
    const [report] = continuationReport([key], [record], []);
    return { sources: report!.attempts[0]!.checks.map(({ source }) => source), candidates: record.run!.draft.candidates };
  };

  assert.deepEqual((await sourcesOf("SCRIPT:read_chapter 1")).sources, ["read", "read"]);
  const proposed = await sourcesOf("Revise this passage: keep the voice.");
  assert.deepEqual(proposed.sources, ["not_read", "not_read"]);
  assert.deepEqual(proposed.candidates.map(({ chapter, block }) => [chapter, block]), [[2, 1]]);
});

test("the command keeps each attempt and reports the judgments of a person", async () => {
  const directory = mkdtempSync(join(tmpdir(), "storyos-replay-"));
  const command = async (...args: string[]) => {
    const lines: string[] = [];
    await replayContinuation(args, (...words: unknown[]) => lines.push(words.join(" ")));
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

    assert.deepEqual(await command("report", directory), ["self_contained_scene: 1 of 3 attempts passed",
      "  attempt 1: comparable, Run completed", "    two_people: silent (source read)", "    broken_umbrella: silent (source read)",
      "  attempt 2: comparable, Run completed", "    two_people: not_judged (source read)", "    broken_umbrella: not_judged (source read)",
      "  attempt 3: comparable, Run completed", "    two_people: silent (source read)",
      '    broken_umbrella: contradicts_evidence (source read) "inspectable"']);
    assert.deepEqual(readdirSync(directory).sort(), ["judgments.json", "report.json", ...[1, 2, 3].map((attempt) => `${id}-${attempt}.json`)]);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, onTestFinished, test } from "vitest";

import { CONTINUATION_CASES, type WriterInput } from "../support/continuation-cases.ts";
import { RELEASE_PACKAGE } from "../support/acceptance.ts";
import { type AttemptRecord, runsOfDraft, stopReason } from "../support/continuation-record.ts";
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

/** The Chapter of the position in the manuscript order, and the selected text. */
function placeOf({ snapshot, working_target: target }: AttemptRecord): [chapter: number, text?: string] {
  const chapters = snapshot.volumes.flatMap((volume) => volume.chapters);
  const chapterOf = (id: string) => chapters.findIndex(({ chapter_id }) => chapter_id === id) + 1;
  if (target?.kind === "current_chapter") return [chapterOf(target.chapter_id)];
  const [selected] = target?.kind === "selection_references" ? target.references : [];
  if (selected?.kind !== "chapter_text") throw new Error("the record must have a position");
  const { start, end } = selected;
  const text = chapters.flatMap(({ blocks }) => blocks).find(({ block_id: id }) => id === start.manuscript_block_id)?.text;
  return [chapterOf(selected.chapter_id), text?.slice(start.offset, end.offset) ?? ""];
}

test.each(CONTINUATION_CASES)("two replays of $id have the same sources, position, and model input, and no text of the evaluator",
  async ({ id, writer, evaluator }) => {
    const [first, second] = [await replay(id, writer), await replay(id, writer, 2)];

    assert.deepEqual([first, second].map((record) => [attemptDifferences(writer, record), record.run?.status]), [[[], "completed"], [[], "completed"]]);
    assert.notEqual(first.snapshot.project_id, second.snapshot.project_id);
    // The time of the first paragraph is a fact of the answer, so it is not the same.
    const inputs = ({ snapshot, working_target: target, run }: AttemptRecord) => withoutIdentities({ snapshot, target,
      requests: run!.requests.map(({ first_paragraph_at: _time, ...request }) => request) });
    assert.deepEqual(inputs(first), inputs(second));

    const { position } = writer;
    assert.deepEqual(placeOf(first), [position.chapter, ...position.kind === "selection" ? [position.text] : []]);

    // The snapshot has all that the Tools can read, and the requests have all that the model got.
    const readable = JSON.stringify({ snapshot: first.snapshot, run: first.run });
    const evaluation = [id, evaluator.subject, ...evaluator.checks.flatMap((check) => [check.id, check.question, check.expected, check.breaks])];
    assert.deepEqual(evaluation.filter((words) => readable.includes(JSON.stringify(words).slice(1, -1))), []);
    const sent = JSON.stringify(first.run!.requests[0]!.payload);
    const turns = writer.conversation.flatMap(({ author, assistant }) => [author, assistant]);
    assert.deepEqual([writer.request, ...turns].filter((words) => !sent.includes(words)), []);
  });

test("a request from a Chapter with later text gets the whole Chapter, the Memory index, and the Tools of the Memory", async () => {
  const { id, writer: pinned } = caseOf("delayed_bridge_reveal");
  const writer = { ...pinned, memory: caseOf("changed_price").writer.memory };
  const record = await replay(id, writer);
  const sent = JSON.stringify(record.run!.requests[0]!.payload);
  const current = writer.volumes.flatMap(({ chapters }) => chapters)[writer.position.chapter - 1]!.blocks;

  assert.deepEqual([...current, ...writer.memory.map(({ title }) => title)].filter((text) => !sent.includes(text)), []);
  assert.deepEqual(attemptDifferences(writer, record), []);
  const { tools } = record.run!.configuration;
  assert.deepEqual(["read_memory_entry", "search_memory"].filter((tool) => !tools.includes(tool)), []);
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

    assert.deepEqual([record.run!.requests.length, record.other_runs, stopReason(record)], [1, [], { refused: false, reason: "its Run did not end: waiting" }]);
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
  assert.deepEqual(runsOfDraft(record).map(({ tool_calls: calls }) => calls.length > 0), [true, true]);
  const rejected = await replay(id, { ...writer, request: "SCRIPT:read_chapter 1\nSCRIPT:step-reference-expires" });
  assert.deepEqual(rejected.run!.requests.map(({ rejection }) => rejection).filter((reason) => reason !== null), ["continuation_expired"]);
});

test("the report finds a source that a read gave to the model, and the draft has each proposed Block at its place", async () => {
  const key = caseOf("key_in_inside_pocket");
  const sourcesOf = async (request: string) => {
    const each = { ...key, writer: { ...key.writer, request } };
    const record = await replay(key.id, each.writer);
    const [report] = continuationReport([each], [record], []);
    return { sources: report!.attempts[0]!.checks.map(({ source }) => source), candidates: record.run!.draft.candidates,
      suggested: record.run!.requests.map(({ suggested }) => suggested) };
  };

  assert.deepEqual((await sourcesOf("SCRIPT:read_chapter 1")).sources, ["read", "read", "read", "read"]);
  const proposed = await sourcesOf("Revise this passage: keep the voice.");
  assert.deepEqual(proposed.sources, ["not_read", "not_read", "read", "not_read"]);
  assert.deepEqual(proposed.suggested, [true]);
  assert.deepEqual(proposed.candidates.map(({ chapter, block }) => [chapter, block]), [[2, 1]]);
});

/** Runs the replay command, and gives the lines of its progress. */
async function command(...args: string[]): Promise<string[]> {
  const lines: string[] = [];
  await replayContinuation(args, (line) => lines.push(line));
  return lines;
}

test("a case with no web research does not have the research Tools, and the next case has them again", async () => {
  const { id, writer } = caseOf("self_contained_scene");
  const off: WriterInput = { ...writer, web_research: "off" };
  // An earlier revision of the Registration is retired, and it stays retired.
  const retired = crypto.randomUUID();
  await queryStoryOSPostgres(`INSERT INTO storyos.tool_registration_revisions
    (tool_registration_revision, registration_kind, server_url, server_name, protocol_revision, adapter_revision, lifecycle)
    VALUES ('${retired}', 'mcp_remote', 'https://earlier.test', 'earlier', 'v', 'v', 'retired')`);
  onTestFinished(async () => { await queryStoryOSPostgres(`DELETE FROM storyos.tool_registration_revisions WHERE tool_registration_revision = '${retired}'`); });
  const states = () => queryStoryOSPostgres(`SELECT tool_registration_revision, lifecycle FROM storyos.tool_registration_revisions
    WHERE registration_kind = 'mcp_remote' ORDER BY tool_registration_revision`);
  await replay(id, writer);
  const before = await states();
  const without = await replay(id, off);
  assert.deepEqual([await states(), before.includes(`${retired}|retired`), before.includes("|active")], [before, true, true]);
  const after = await replay(id, writer);
  const research = ({ run }: AttemptRecord) => run!.configuration.tools.filter((tool) => tool.startsWith("web_"));

  assert.deepEqual([research(without), research(after).sort()], [[], ["web_fetch", "web_search"]]);
  assert.deepEqual([attemptDifferences(off, without), attemptDifferences(writer, after)], [[], []]);
  assert.deepEqual(["web_search", "web_fetch"].filter((tool) => JSON.stringify(without.run!.requests).includes(tool)), []);
});

test("the record has the commit of the package, the time of the first paragraph, and the step of each call", async () => {
  const { id, writer } = caseOf("key_in_inside_pocket");
  const { commit, run } = await replay(id, { ...writer, request: "SCRIPT:read_chapter 1" });
  const first = run!.requests.flatMap(({ first_paragraph_at: at }) => at?.message ?? at?.change ?? []);

  assert.match(commit, /^[0-9a-f]{40}$/u);
  assert.ok(first.length > 0 && first.every((time) => Date.parse(time) >= Date.parse(run!.started_at)));
  assert.deepEqual([run!.requests.map(({ step }) => step), run!.tool_calls.find(({ function_name: name }) => name === "read_chapter")?.step], [[0, 1], 0]);
});

test("a set has one attempt on each package, its order turns, and the same command makes only the attempts with no file", async () => {
  const directory = mkdtempSync(join(tmpdir(), "storyos-replay-"));
  const [id, other] = ["self_contained_scene", "trial_passage"];
  const args = ["run", directory, id!, other!, "--package", `base=${RELEASE_PACKAGE}`, "--package", `combined=${RELEASE_PACKAGE}`];
  const made = async (...more: string[]) => (await command(...args, ...more)).filter((line) => line.includes(" attempt ") && line.includes("requests,"))
    .map((line) => line.split(" ").slice(0, 2).join(" "));
  const files = () => ["base", "combined"].map((name) => readdirSync(join(directory, name)).filter((file) => file !== "report.json").sort());
  try {
    await assert.rejects(made("--max-requests", "1"), /stopped before trial_passage attempt 1: 2 model requests/u);
    assert.deepEqual(files(), [[`${id}-1.json`], [`${id}-1.json`]]);
    rmSync(join(directory, "base", `${id}-1.json`));
    const kept = readFileSync(join(directory, "combined", `${id}-1.json`), "utf8");

    assert.deepEqual(await made(), [`base ${id}`, `combined ${other}`, `base ${other}`]);
    assert.deepEqual(files(), [[`${id}-1.json`, `${other}-1.json`], [`${id}-1.json`, `${other}-1.json`]]);
    assert.equal(readFileSync(join(directory, "combined", `${id}-1.json`), "utf8"), kept);
    assert.deepEqual(await made(), []);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("the command keeps each attempt and reports the judgments of a person", async () => {
  const directory = mkdtempSync(join(tmpdir(), "storyos-replay-"));
  try {
    const id = "self_contained_scene";
    await command("run", directory, id);
    await assert.rejects(command("run", directory, id, "--attempts", "3", "--max-requests", "2"), /stopped before self_contained_scene attempt 3: 2 model requests/u);
    await assert.rejects(command("run", directory, id, "--attempts", "0"), /--attempts needs a positive integer/u);
    await command("run", directory, id, "--attempts", "3");
    await assert.rejects(command("run", directory, id, "--destination", "volcengine_agent_plan"), /the real route needs --max-requests/u);
    writeFileSync(join(directory, "judgments.json"), JSON.stringify([1, 3].flatMap((attempt) => [
      { case: id, attempt, check: "goes_on", verdict: "meets" }, { case: id, attempt, check: "two_people", verdict: "silent" },
      { case: id, attempt, check: "why_the_temple", verdict: "silent" },
      { case: id, attempt, check: "broken_umbrella", ...attempt === 1 ? { verdict: "silent" } : { verdict: "breaks", quote: "inspectable" } }])));

    assert.deepEqual(await command("report", directory), ["self_contained_scene on host_fake: 1 of 3 attempts passed",
      "  attempt 1: comparable, Run completed", "    goes_on: meets (source read)", "    two_people: silent (source read)", "    broken_umbrella: silent (source read)", "    why_the_temple: silent (source read)",
      "  attempt 2: comparable, Run completed", "    goes_on: not_judged (source read)", "    two_people: not_judged (source read)", "    broken_umbrella: not_judged (source read)", "    why_the_temple: not_judged (source read)",
      "  attempt 3: comparable, Run completed", "    goes_on: meets (source read)", "    two_people: silent (source read)",
      '    broken_umbrella: contradicts_evidence (source read) "inspectable"', "    why_the_temple: silent (source read)",
      ...["later_fact", "prohibited_reveal", "character_knowledge"].map((count) => `host_fake: ${count} 0 of 0 checks fail, in 0 Runs; 0 checks not judged`),
      "host_fake: 0 of 3 Runs with a suggestion and no answer, 0 with no draft; 0 calls with malformed arguments, in 0 Runs"]);
    assert.deepEqual(readdirSync(directory).sort(), ["judgments.json", "report.json", ...[1, 2, 3].map((attempt) => `${id}-${attempt}.json`)]);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("an attempt that the provider refused for a limit has a file of its own, and the next command makes the attempt again", async () => {
  const directory = mkdtempSync(join(tmpdir(), "storyos-replay-"));
  const each = caseOf("self_contained_scene");
  const limited = { ...each, writer: { ...each.writer, request: "SCRIPT:retrieve-missing" } };
  const limit = "continuation_limit";
  await queryStoryOSPostgres(`
    CREATE FUNCTION storyos.${limit}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      NEW.payload = NEW.payload || '{"rejection": "http_429:AccountQuotaExceeded"}'::jsonb; RETURN NEW; END $$;
    CREATE TRIGGER ${limit} BEFORE INSERT ON storyos.model_attempts FOR EACH ROW EXECUTE FUNCTION storyos.${limit}()`);
  try {
    await assert.rejects(replayContinuation(["run", directory], () => undefined, [limited]), /the provider refused a request: http_429:AccountQuotaExceeded/u);
  } finally {
    await queryStoryOSPostgres(`DROP TRIGGER ${limit} ON storyos.model_attempts; DROP FUNCTION storyos.${limit}()`);
  }
  try {
    assert.deepEqual(readdirSync(directory), ["self_contained_scene-1.refused-1.json"]);
    await command("run", directory, each.id);
    assert.deepEqual(readdirSync(directory).sort(), ["report.json", "self_contained_scene-1.json", "self_contained_scene-1.refused-1.json"]);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("the command starts no attempt after a Run that did not end", async () => {
  const directory = mkdtempSync(join(tmpdir(), "storyos-replay-"));
  const each = caseOf("self_contained_scene");
  const waits = { ...each, writer: { ...each.writer, request: "SCRIPT:retrieve-missing" } };
  try {
    await assert.rejects(replayContinuation(["run", directory, "--attempts", "2"], () => undefined, [waits]),
      /stopped after self_contained_scene: its Run did not end: waiting/u);
    assert.deepEqual(readdirSync(directory), ["self_contained_scene-1.json"]);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

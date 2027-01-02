// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, test } from "vitest";

import type { AttemptRecord } from "../support/continuation-record.ts";
import { textsOf } from "../support/continuation-report.ts";
import { drainLeftoverWork } from "../support/http-harness.ts";
import { type Question, requestsOfRecord } from "../support/memory-losses.ts";
import type { Chapter } from "../support/memory-manuscript.ts";
import type { PartRecord } from "../support/memory-replay.ts";
import { queryStoryOSPostgres } from "../support/node-integration.ts";
import { replayMemory } from "../support/replay-memory.ts";

const directory = mkdtempSync(join(tmpdir(), "storyos-memory-"));
// The Worker does the work of each Project, so the work that earlier files left ends first.
beforeAll(async () => {
  await drainLeftoverWork();
  await queryStoryOSPostgres(`UPDATE storyos.memory_work_schedules SET due_at = NULL;
    UPDATE storyos.passage_index_work SET completed_generation = mark_generation`);
});
afterAll(() => rmSync(directory, { recursive: true }));

/** The fake model records one observation of this Chapter, and its pass makes one entry of it. */
const noted = (title: string, text: string): string => {
  const operation = { action: "create", entry: null, entries: null, type: "character", title, description: text, text, observations: [1], reason: null };
  return `SCRIPT:capture record_memory_observations ${JSON.stringify({ observations: [
    { kind: "observation", entry: null, reason: null, type: "character", title, text: `${text}\nSCRIPT:operation ${JSON.stringify(operation)}` }] })}`;
};
const MANUSCRIPT: Chapter[] = [
  { title: "一", blocks: ["船在天亮以前离开了码头。"] },
  { title: "二", blocks: ["岑禾把旧伞收进了箱子里。", noted("阿榆", "阿榆在船上认字。")] },
  { title: "三", blocks: ["老鲁在桥头买了两个热烧饼。"] },
  { title: "四", blocks: ["祝三娘把油壶交给了岑禾。", noted("祝三娘", "岑禾答应祝三娘去点灯。")] },
];
const command = async (args: string[], manuscript = MANUSCRIPT, target = directory) => {
  const lines: string[] = [];
  const [name, ...rest] = args;
  await replayMemory([name!, target, ...rest], (line) => lines.push(line), manuscript);
  return lines;
};
const read = <Kind>(name: string, target = directory) => JSON.parse(readFileSync(join(target, name), "utf8")) as Kind;
const chapter = (number: number) => read<PartRecord>(`chapter-00${number}.json`);
const textOf = (record: PartRecord | AttemptRecord) => requestsOfRecord(record).flatMap(({ payload }) => textsOf(payload)).join("\n");

test("each Chapter has the work of its day, and the model gets no later Chapter", async () => {
  await command(["chapters", "--to", "2"]);
  // Another command goes on from the copy of the last Chapter.
  await command(["chapters", "--to", "4"]);

  assert.deepEqual([1, 2, 3, 4].map(chapter).map(({ stopped, runs, captures, passes, versions, entries }) => ({ stopped, kinds: runs.map(({ kind }) => kind),
    captures: captures.map(({ outcome }) => outcome), passes: passes.map(({ outcome }) => outcome), written: versions.map(({ title }) => title), entries })), [
    { stopped: null, kinds: ["memory_capture"], captures: ["no_observation"], passes: [], written: [], entries: 0 },
    { stopped: null, kinds: ["memory_capture", "memory_consolidation"], captures: ["observations_recorded"], passes: ["applied"], written: ["阿榆"], entries: 1 },
    { stopped: null, kinds: ["memory_capture"], captures: ["no_observation"], passes: [], written: [], entries: 1 },
    { stopped: null, kinds: ["memory_capture", "memory_consolidation"], captures: ["observations_recorded"], passes: ["applied"], written: ["祝三娘"], entries: 2 },
  ]);
  for (const number of [1, 2, 3, 4]) {
    const record = chapter(number);
    assert.ok(textOf(record).includes(MANUSCRIPT[number - 1]!.blocks[0]!));
    assert.ok(MANUSCRIPT.slice(number).every(({ blocks }) => !textOf(record).includes(blocks[0]!)));
    assert.ok(record.runs.every(({ milliseconds }) => milliseconds > 0));
    assert.ok(record.embedding_requests.some(({ settlement }) => settlement === "vector"));
  }
  // Only the last copy stays.
  assert.deepEqual(readdirSync(directory).filter((name) => name.endsWith(".dump")), ["chapter-004.dump"]);
});

test("each attempt of a scene has the same manuscript and the same Memory, and the report follows the event", async () => {
  // Each of the two characters can send two requests and the successor of one.
  await assert.rejects(command(["scenes", "--attempts", "1", "--max-requests", "11"]), /stopped before position-004: 6 model requests/u);
  await command(["scenes", "--attempts", "1"]);

  const position = read<PartRecord>("position-004.json");
  assert.deepEqual(new Set(position.runs.map(({ kind }) => kind)), new Set(["intent_pass"]));
  const scenes = readdirSync(directory).filter((name) => name.startsWith("scene-")).map((name) => read<AttemptRecord>(name));
  assert.equal(scenes.length, 5);
  const before = ({ snapshot }: AttemptRecord) => ({ memory: snapshot.memory, chapters: snapshot.volumes.flatMap((volume) => volume.chapters).slice(0, -1) });
  for (const scene of scenes) {
    assert.deepEqual(before(scene), { memory: position.snapshot!.memory, chapters: position.snapshot!.volumes.flatMap((volume) => volume.chapters) });
    assert.deepEqual(scene.other_runs, []);
    assert.ok(textOf(scene).includes("祝三娘"));
  }

  // The questions about the entries of an event come after the answers about its observations, and then those about a wrong fact.
  const counts: number[] = [];
  for (let round = 0; round < 3; round += 1) {
    await command(["questions"]);
    const questions = read<Question[]>("questions.json");
    counts.push(questions.filter(({ id }) => id.endsWith(":snow_lamp")).length);
    writeFileSync(join(directory, "answers.json"), JSON.stringify(questions.map(({ id, items }) =>
      ({ id, yes: id.endsWith(":snow_lamp") && !id.startsWith("changed") ? items.map(({ key }) => ({ key, quote: "祝三娘" })) : [], unsure: [] }))));
  }
  assert.deepEqual(counts, [1, 2, 3]);
  await command(["report"]);
  const { events, unanswered_questions: open } = read<{ events: { event: string; lost_at: string | null; stages: Record<string, { state: string }>;
    scenes: { stages: Record<string, { state: string }> }[] }[]; unanswered_questions: string[] }>("report.json");
  const states = (stages: Record<string, { state: string }>) => Object.values(stages).map(({ state }) => state);
  const lamp = events.find(({ event }) => event === "snow_lamp")!;
  assert.deepEqual(open, []);
  assert.deepEqual(states(lamp.stages), ["present", "present", "present"]);
  assert.deepEqual(lamp.scenes.map(({ stages }) => states(stages)), [["present", "absent", "not_reached", "not_reached", "absent"]]);
  assert.equal(events.find(({ event }) => event === "fathers_knife")!.lost_at, "extraction");
});

/** Does `work` with a directory of its own and with one fault, which `turn` starts and ends. The copies have the trigger, and the table of another schema says whether it acts. */
async function withFault(on: string, body: string, work: (target: string, turn: (on: boolean) => Promise<unknown>) => Promise<void>): Promise<void> {
  const target = mkdtempSync(join(tmpdir(), "storyos-memory-"));
  const tables = on.split(" ");
  await queryStoryOSPostgres(`CREATE FUNCTION storyos.replay_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF to_regclass('public.replay_fault') IS NULL THEN RETURN NEW; END IF;
      ${body}
      RETURN NEW; END $$;
    ${tables.map((table) => `CREATE TRIGGER replay_fault BEFORE INSERT OR UPDATE ON storyos.${table} FOR EACH ROW EXECUTE FUNCTION storyos.replay_fault();`).join("\n")}`);
  try {
    await work(target, (fault) => queryStoryOSPostgres(fault ? "CREATE TABLE public.replay_fault ()" : "DROP TABLE public.replay_fault"));
  } finally {
    await queryStoryOSPostgres(`DROP TABLE IF EXISTS public.replay_fault;
      ${tables.map((table) => `DROP TRIGGER replay_fault ON storyos.${table};`).join("\n")} DROP FUNCTION storyos.replay_fault()`);
    rmSync(target, { recursive: true });
  }
}

test("a background Run that sends no request is in the record of its Chapter", () =>
  withFault("context_assembly_manifests", "NEW.sufficiency = 'blocked';", async (target, turn) => {
    await command(["chapters", "--to", "1"], MANUSCRIPT, target);
    await turn(true);
    await command(["chapters", "--to", "2"], MANUSCRIPT, target);
    const { runs, captures } = read<PartRecord>("chapter-002.json", target);
    assert.deepEqual(runs.map(({ kind, status, refusal, requests }) => ({ kind, status, refusal, requests })), [{ kind: "memory_capture", status: "refused", refusal: "blocked_context", requests: [] }]);
    assert.deepEqual(captures.map(({ run_id: run, outcome }) => ({ run, outcome })), [{ run: runs[0]!.run_id, outcome: "failed" }]);
    await command(["report"], MANUSCRIPT, target);
    const { background } = read<{ background: { runs_with_no_request: unknown } }>("report.json", target);
    assert.deepEqual(background.runs_with_no_request, { "memory_capture: blocked_context": 1 });
  }));

// The fake model gives its answer, and the store then says that the connection failed.
test.each([
  { name: "a request that did not leave", on: "model_attempts", body: `NEW.payload = NEW.payload || '{"submission": "not_submitted"}'::jsonb;` },
  { name: "a request with no complete answer", on: "agent_runs", body: "IF NEW.status = 'completed' THEN NEW.status = 'waiting'; END IF;" },
])("a failed connection is no loss: $name", ({ on, body }) => withFault(on, body, async (target, turn) => {
  const manuscript = [MANUSCRIPT[0]!, MANUSCRIPT[2]!];
  await command(["chapters", "--to", "1"], manuscript, target);
  await turn(true);
  await assert.rejects(command(["chapters", "--to", "2"], manuscript, target), /stopped after chapter-002: the connection to the model failed/u);
  await assert.rejects(command(["scenes", "--attempts", "1"], manuscript, target), /stopped after scene-001-first_snow-1: the connection to the model failed/u);
  await turn(false);
  await command(["chapters", "--to", "2"], manuscript, target);
  assert.deepEqual(readdirSync(target).filter((name) => name.startsWith("chapter-002")), ["chapter-002.dump", "chapter-002.json", "chapter-002.stopped-1.json"]);
}));

// Such a search settles with the list of exact terms, and its Run completes.
test("a search by meaning whose question did not leave stops its scene", () => withFault("context_assembly_manifests",
  `NEW.payload = replace(NEW.payload::text, '"继续写。"', '"SCRIPT:hybrid_search_manuscript SCRIPT:embedding-not-submitted 谁买了烧饼？|烧饼"')::jsonb;`, async (target, turn) => {
    const manuscript = MANUSCRIPT.slice(0, 1);
    await command(["chapters", "--to", "1"], manuscript, target);
    await turn(true);
    await assert.rejects(command(["scenes", "--attempts", "1"], manuscript, target), /stopped after scene-001-first_snow-1: the connection to the model failed/u);
    const { run, embedding_requests: embeddings } = read<AttemptRecord>("scene-001-first_snow-1.stopped-1.json", target);
    assert.deepEqual([run!.status, embeddings.filter(({ cause }) => cause === "search_question").map(({ settlement }) => settlement)], ["completed", ["not_submitted"]]);
  }));

test("a part whose copy or whose passage index fails has a record, and the command goes again", async () => {
  const target = mkdtempSync(join(tmpdir(), "storyos-memory-"));
  const rejected = [MANUSCRIPT[0]!, { title: "二", blocks: ["岑禾把旧伞收进了箱子里。SCRIPT:embedding-rejected"] }];
  await command(["chapters", "--to", "1"], MANUSCRIPT, target);
  await assert.rejects(command(["chapters", "--to", "2"], rejected, target), /stopped after chapter-002: the passage index is not complete/u);
  // The Worker does not take the Chapter again before its quiet time passed.
  assert.equal(read<PartRecord>("chapter-002.stopped-1.json", target).embedding_requests.length, 5);

  mkdirSync(join(target, "chapter-002.dump"));
  await assert.rejects(command(["chapters", "--to", "2"], MANUSCRIPT, target), /stopped after chapter-002: the copy failed/u);
  assert.equal(requestsOfRecord(read<PartRecord>("chapter-002.stopped-2.json", target)).length, 2);
  rmdirSync(join(target, "chapter-002.dump"));
  await command(["chapters", "--to", "2"], MANUSCRIPT, target);

  // Another destination or another package is another run.
  const change = (more: Partial<PartRecord>) => writeFileSync(join(target, "chapter-002.json"), JSON.stringify({ ...read<PartRecord>("chapter-002.json", target), ...more }));
  const { commit } = read<PartRecord>("chapter-002.json", target);
  assert.match(commit, /^[0-9a-f]{40}$/u);
  change({ commit: "another" });
  await assert.rejects(command(["chapters", "--to", "3"], MANUSCRIPT, target), new RegExp(`chapter-002.json is from another run: the commit another, and now ${commit}`, "u"));
  change({ commit, destination: "volcengine_agent_plan" });
  await assert.rejects(command(["chapters", "--to", "3"], MANUSCRIPT, target), /chapter-002.json is from another run: the destination volcengine_agent_plan, and now host_fake/u);
  rmSync(target, { recursive: true });
});

test("a refusal of the provider is no loss: the next command does the Chapter again from the copy before it", () => {
  // The pass gets an answer with no call, so it fails.
  const observation = { kind: "observation", entry: null, reason: null, type: "character", title: "阿榆", text: "阿榆在船上认字。\nSCRIPT:no-call" };
  const manuscript = [MANUSCRIPT[0]!, { title: "二", blocks: ["岑禾把旧伞收进了箱子里。",
    `SCRIPT:capture record_memory_observations ${JSON.stringify({ observations: [observation] })}`] }, MANUSCRIPT[2]!];
  return withFault("model_attempts agent_runs", `
      IF TG_TABLE_NAME = 'model_attempts' THEN
        IF TG_OP = 'INSERT' THEN NEW.payload = NEW.payload || '{"rejection": "http_429:AccountQuotaExceeded"}'::jsonb; END IF;
      ELSIF TG_OP = 'UPDATE' AND NEW.status = 'completed' THEN NEW.status = 'refused'; END IF;`, async (target, turn) => {
    await command(["chapters", "--to", "1"], manuscript, target);
    await turn(true);
    await assert.rejects(command(["chapters", "--to", "2"], manuscript, target), /stopped after chapter-002: the provider refused a request: http_429:AccountQuotaExceeded/u);
    await turn(false);
    await command(["chapters", "--to", "3"], manuscript, target);

    const [refused, again] = ["chapter-002.stopped-1.json", "chapter-002.json"].map((name) => read<PartRecord>(name, target)) as [PartRecord, PartRecord];
    // With no refusal, the failed pass is a result of the model. It goes one time in each Chapter.
    const outcomes = [refused, again, read<PartRecord>("chapter-003.json", target)].map(({ passes }) => passes.map(({ outcome }) => outcome));
    assert.deepEqual(outcomes, [[], ["failed"], ["failed"]]);
    assert.ok(again.runs.every(({ run_id: id }) => id !== refused.runs[0]!.run_id));
    assert.deepEqual(refused.story.chapter_ids.slice(0, 1), again.story.chapter_ids.slice(0, 1));
    await command(["report"], manuscript, target);
    const { costs, counts } = read<{ costs: { stopped: { background: { requests: number } } }; counts: { extraction: unknown } }>("report.json", target);
    assert.equal(costs.stopped.background.requests, 1);
    assert.deepEqual(counts.extraction, { missing: { count: "unknown", of: 0, not_judged: 1 }, events_with_no_settled_capture: 0, spurious: { count: "unknown", of: 0, not_judged: 1 }, unsure: 0 });
  });
});

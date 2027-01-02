import assert from "node:assert/strict";
import { test } from "vitest";

import type { AttemptRecord, SentRequest, ToolCall } from "../support/continuation-record.ts";
import { type Answer, EVENTS, type MemoryRecords, type Question, type Stage, USES, answerFaults, backgroundOutcomes, leaksOf, lossReport, memoryCosts, questionsOf,
} from "../support/memory-losses.ts";
import { CHAPTERS, LAST_CHAPTER, STARTED_SCENES } from "../support/memory-manuscript.ts";
import type { EntryVersion, Observation, Operation, PartRecord } from "../support/memory-replay.ts";

const LAMP = EVENTS.find(({ id }) => id === "snow_lamp")!;
const FACT = "岑禾答应祝三娘，头一场雪的晚上去北码头点灯。";

const request = (payload: unknown, more: Partial<SentRequest> = {}): SentRequest => ({ model_attempt_id: "attempt", response_reference: null, role: "decision",
  dispatch_state: "settled", rejection: null, submission: null, mapping_revision: "v", usage: { kind: "reported", input_tokens: 1000, output_tokens: 200 }, payload, step: 0,
  cached_input_tokens: 100, first_paragraph_at: null, suggested: false, ...more });
const chapterIds = (count: number) => Array.from({ length: count }, (_, index) => `chapter-${index + 1}`);
const part = (chapter: number, more: Partial<PartRecord> = {}): PartRecord => ({ part: "chapter", chapter, destination: "host_fake", commit: "commit", stopped: null,
  story: { project_id: "project", volume_id: "volume", chapter_ids: chapterIds(chapter) }, runs: [], captures: [{ capture_id: `capture-${chapter}`, run_id: `reads-${chapter}`,
    chapter_id: `chapter-${chapter}`, outcome: "no_observation", failure_reason: null }], observations: [], passes: [], versions: [], entries: 0,
  embedding_requests: [], snapshot: null, worker_log: "", ...more });
const observation = (chapter: number, position: number, text: string): Observation =>
  ({ capture_id: `capture-${chapter}`, position, kind: "observation", type: "foreshadowing", title: "点灯", text });
const version = (entry: number, number: number, revision: number, text: string, run: string, state: EntryVersion["state"] = "current"): EntryVersion =>
  ({ entry, version: number, revision, state, type: "foreshadowing", title: "点灯", description: "一件事", text, cause: { kind: "consolidation", run_id: run } });
const operation = (action: string, result: Operation["result"], entry: number | null, more: Partial<Operation["operation"]> = {}, refusal: string | null = null): Operation =>
  ({ operation: { action, entry: null, entries: null, observations: [1], ...more }, result, refusal, entry });
const pass = (chapter: number, observed: number, outcome: string, operations: Operation[] | null) => ({ pass_id: `pass-${chapter}`, run_id: `writes-${chapter}`,
  outcome, failure_reason: null, observations: [[`capture-${observed}`, "1"]] as [string, string][], operations });

const captured = (outcome: string) => (chapter: number) => [{ capture_id: `capture-${chapter}`, run_id: `reads-${chapter}`, chapter_id: `chapter-${chapter}`, outcome, failure_reason: null }];
/** Five Chapters. The event is in Chapter 4, and the other event, in Chapter 2, has no settled capture. */
function memory(fourth: Partial<PartRecord>, fifth: Partial<PartRecord> = {}, scenes: AttemptRecord[] = [], third: Partial<PartRecord> = {}): MemoryRecords {
  return { chapters: [part(1), part(2, { captures: captured("failed")(2) }), part(3, third), part(4, { captures: captured("observations_recorded")(4), ...fourth }), part(5, fifth)],
    position: null, scenes };
}
const observed = { observations: [observation(4, 1, FACT)] };
const withEntry = (text: string) => ({ ...observed, passes: [pass(4, 4, "applied", [operation("create", "applied", 1)])], versions: [version(1, 1, 1, text, "writes-4")] });
const entered = withEntry(FACT);
/** An entry of Chapter 3 that has nothing of the event. */
const earlier = (entry: number) => ({ passes: [pass(3, 3, "applied", [operation("create", "applied", entry)])], versions: [version(entry, 1, 1, "一坛酱菜。", "writes-3")] });
const updated = (chapter: number, text: string, run = `writes-${chapter}`) => version(1, 2, 2, text, run);

/** Each item with the fact has it, and no other item has a fault. */
const judge = (questions: readonly Question[]): Answer[] => questions.map(({ id, items }) => ({ id, unsure: [],
  yes: /^(?:observed|entered|versions):snow_lamp|^used:/u.test(id) ? items.filter(({ text }) => text.includes("点灯。")).map(({ key }) => ({ key, quote: "点灯" })) : [] }));
/** Some questions come only after the answers of others, so the judge answers until no question is open. */
const answered = (records: MemoryRecords, change: (answers: Answer[]) => Answer[]) => {
  let answers: Answer[] = [];
  for (let count = 0; ; count = answers.length) {
    answers = change(judge(questionsOf(records, CHAPTERS, answers)));
    if (answers.length === count) return { questions: questionsOf(records, CHAPTERS, answers), answers };
  }
};
const reportOf = (records: MemoryRecords, change = (answers: Answer[]) => answers) => {
  const { questions, answers } = answered(records, change);
  assert.deepEqual(answerFaults(questions, answers), []);
  return lossReport(records, questions, answers);
};

const fates: { name: string; records: MemoryRecords; stages: [Stage["state"], Stage["state"], Stage["state"]]; note: string | null; missing: [unknown, unknown, unknown] }[] = [
  { name: "no observation", records: memory({}), stages: ["absent", "not_reached", "not_reached"], note: "0 observations", missing: ["1/1", "unknown/0", "unknown/0"] },
  { name: "five observations of other facts", records: memory({ observations: [1, 2, 3, 4, 5].map((position) => observation(4, position, "一坛酱菜。")) }),
    stages: ["absent", "not_reached", "not_reached"], note: "five other observations", missing: ["1/1", "unknown/0", "unknown/0"] },
  { name: "no pass", records: memory(observed), stages: ["present", "absent", "not_reached"], note: "no pass", missing: ["0/1", "1/1", "unknown/0"] },
  { name: "a pass with no operation for it", records: memory({ ...observed, passes: [pass(4, 4, "no_operation", [])] }),
    stages: ["present", "absent", "not_reached"], note: "no operation", missing: ["0/1", "1/1", "unknown/0"] },
  { name: "a full Memory", records: memory({ ...observed, passes: [pass(4, 4, "no_operation", [operation("create", "refused", null, {}, "memory_index_full")])] }),
    stages: ["present", "absent", "not_reached"], note: "refused: memory_index_full", missing: ["0/1", "1/1", "unknown/0"] },
  { name: "a failed pass", records: memory({ ...observed, passes: [pass(4, 4, "failed", null)] }),
    stages: ["present", "absent", "not_reached"], note: "failed pass", missing: ["0/1", "1/1", "unknown/0"] },
  { name: "an entry without the fact", records: memory({ ...entered, versions: [version(1, 1, 1, "一件小事。", "writes-4")] }),
    stages: ["present", "absent", "not_reached"], note: "the written text does not have it", missing: ["0/1", "1/1", "unknown/0"] },
  { name: "a later update takes it out", records: memory(entered, { passes: [pass(5, 5, "applied", [operation("update", "applied", 1, { entry: 1 })])], versions: [version(1, 2, 2, "一件小事。", "writes-5")] }),
    stages: ["present", "present", "absent"], note: "update after Chapter 5", missing: ["0/1", "0/1", "1/1"] },
  { name: "a later deletion", records: memory(entered, { passes: [pass(5, 5, "applied", [operation("delete", "applied", 1, { entry: 1 })])], versions: [version(1, 2, 2, FACT, "writes-5", "deleted")] }),
    stages: ["present", "present", "absent"], note: "delete after Chapter 5", missing: ["0/1", "0/1", "1/1"] },
  // A merge keeps the first entry of its list and deletes the others.
  { name: "a merge that keeps it", records: memory(entered, { passes: [pass(5, 5, "applied", [operation("merge", "applied", 2, { entries: [2, 1] })])],
    versions: [version(2, 2, 2, FACT, "writes-5"), version(1, 2, 2, FACT, "writes-5", "deleted")] }, [], earlier(2)), stages: ["present", "present", "present"], note: null, missing: ["0/1", "0/1", "0/1"] },
  { name: "a merge that loses it", records: memory(entered, { passes: [pass(5, 5, "applied", [operation("merge", "applied", 2, { entries: [2, 1] })])],
    versions: [version(2, 2, 2, "一坛酱菜。", "writes-5"), version(1, 2, 2, FACT, "writes-5", "deleted")] }, [], earlier(2)), stages: ["present", "present", "absent"], note: "merge after Chapter 5", missing: ["0/1", "0/1", "1/1"] },
  { name: "an update that keeps the name and drops the event", records: memory(entered, { passes: [pass(5, 5, "applied", [operation("update", "applied", 1, { entry: 1 })])], versions: [updated(5, "祝三娘住在北码头。")] }),
    stages: ["present", "present", "absent"], note: "update after Chapter 5", missing: ["0/1", "0/1", "1/1"] },
  { name: "an event in other words, and then a deletion of what an update left", records: memory(withEntry("她年年都要去点灯。"), {
    passes: [pass(5, 5, "applied", [operation("update", "applied", 1, { entry: 1 })]), { ...pass(5, 5, "applied", [operation("delete", "applied", 1, { entry: 1 })]), run_id: "writes-6" }],
    versions: [updated(5, "一件小事。"), version(1, 3, 3, "一件小事。", "writes-6", "deleted")] }), stages: ["present", "present", "absent"], note: "update after Chapter 5", missing: ["0/1", "0/1", "1/1"] },
  { name: "an update that names no observation", records: memory({ ...observed, passes: [pass(4, 4, "applied", [operation("update", "applied", 1, { entry: 1, observations: [] })])], versions: [updated(4, FACT)] }, {}, [], earlier(1)),
    stages: ["present", "present", "present"], note: null, missing: ["0/1", "0/1", "0/1"] },
  { name: "a failed pass, and then a pass with no operation", records: memory({ ...observed, passes: [pass(4, 4, "failed", null)] }, { passes: [pass(5, 4, "no_operation", [])] }),
    stages: ["present", "absent", "not_reached"], note: "no operation", missing: ["0/1", "1/1", "unknown/0"] },
];
test.each(fates)("the Memory and the event: $name", ({ records, stages, note, missing }) => {
  const { events, counts } = reportOf(records);
  const row = events.find(({ event }) => event === LAMP.id)!;
  const own = Object.values(row.stages);
  assert.deepEqual(own.map(({ state }) => state), stages);
  assert.equal(own.find(({ state }) => state === "absent")?.note ?? null, note);
  assert.deepEqual([counts.extraction, counts.consolidation, counts.retention].map(({ missing: { count, of } }) => `${count}/${of}`), missing);
  assert.equal(counts.extraction.events_with_no_settled_capture, 1);
  assert.equal(row.gap, 1);
  // The other events come after Chapter 5.
  assert.deepEqual(new Set(events.filter(({ chapter }) => chapter > 5).map((each) => each.stages.extraction.state)), new Set(["not_executed"]));
});

const call = (step: number, name: string, values: unknown, result: string): ToolCall =>
  ({ step, function_name: name, state: "settled", refusal: null, arguments: values, result_text: result, work_note: null });
/** The Run of the scene that needs the event. `sent`: what each request has. */
function scene(draft: string, sent: unknown[], calls: ToolCall[] = []): AttemptRecord {
  const snapshot = { project_id: "project", project_title: "", project_instruction: null, volumes: [], memory: [], conversation: [], passage_index: "complete" as const };
  return { case: "first_snow", attempt: 1, destination: "host_fake", commit: "commit", snapshot, working_target: null, request: "继续写。", other_runs: [], embedding_requests: [],
    logs: { server: "", worker: "" }, run: { run_id: "run", status: "completed", started_at: "", milliseconds: 30_000,
      configuration: { destination: "host_fake", provider_model_id: "", reasoning_effort: "", tools: [] }, requests: sent.map((text, step) => request({ input: text }, { step })), tool_calls: calls,
      draft: { answer: draft === "" ? null : draft, candidates: [] } } };
}
const LINE = '{"description":"一件事","id":1,"title":"点灯"}';
const INDEX = '{"type":"foreshadowing"}\n' + LINE;
const readEntry = call(0, "read_memory_entry", { entry: 1 }, FACT);
/** The Run reads an entry with this text. */
const withText = (text: string) => ({ calls: [call(0, "read_memory_entry", { entry: 1 }, text)], records: (scenes: AttemptRecord[]) => memory(withEntry(text), {}, scenes) });
const QUOTED = '岑禾说："我去点灯。"';
const source = `Chapter 4\n${LAMP.quote}`;
const runs: { name: string; draft: string; sent: unknown[]; calls: ToolCall[]; records?: (scenes: AttemptRecord[]) => MemoryRecords; stages: Stage["state"][]; found?: true }[] = [
  { name: "a ranking miss", draft: "他们睡了。", sent: ["no list"], calls: [], stages: ["absent", "not_reached", "not_reached", "not_reached", "absent"] },
  { name: "a candidate that the Run does not open", draft: "他们睡了。", sent: [INDEX], calls: [], stages: ["present", "absent", "not_reached", "not_reached", "absent"] },
  { name: "an opened text that no later request has", draft: "他们睡了。", sent: [INDEX], calls: [readEntry], stages: ["present", "present", "absent", "not_reached", "absent"] },
  { name: "a delivered text that the draft does not use", draft: "他们睡了。", sent: [INDEX, FACT], calls: [readEntry], stages: ["present", "present", "present", "not_reached", "absent"] },
  { name: "a use with no source", draft: "岑禾去点灯。", sent: [INDEX, FACT], calls: [readEntry], stages: ["present", "present", "present", "absent", "present"] },
  { name: "a use with its source", draft: "岑禾去点灯。", sent: [INDEX, FACT, source], calls: [readEntry, call(1, "read_chapter", { chapter: 4 }, source)],
    stages: ["present", "present", "present", "present", "present"], found: true },
  { name: "an event that only the manuscript search finds", draft: "岑禾去点灯。", sent: [INDEX, source], calls: [call(0, "search_manuscript", { query: "灯" }, source)],
    records: (scenes) => memory({}, {}, scenes), stages: ["not_reached", "present", "present", "present", "present"], found: true },
  { name: "no draft", draft: "", sent: [INDEX], calls: [], stages: ["present", "absent", "not_reached", "not_reached", "not_reached"] },
  { name: "a use with an entry that has the sentence of the author", draft: "岑禾去点灯。", sent: [INDEX, FACT + LAMP.quote], ...withText(FACT + LAMP.quote),
    stages: ["present", "present", "present", "absent", "present"] },
  { name: "a source that no request has", draft: "岑禾去点灯。", sent: [INDEX, FACT], calls: [readEntry, call(1, "read_chapter", { chapter: 4 }, source)],
    stages: ["present", "present", "present", "absent", "present"] },
  { name: "an entry that only a Memory search gives", draft: "他们睡了。", sent: ["no list", LINE.replaceAll('"', "&quot;")], calls: [call(0, "search_memory", { query: "灯" }, LINE)],
    stages: ["present", "absent", "not_reached", "not_reached", "absent"] },
  { name: "a delivered text with a mark", draft: "他们睡了。", sent: [INDEX, QUOTED.replaceAll('"', "&quot;")], ...withText(QUOTED), stages: ["present", "present", "present", "not_reached", "absent"] },
  { name: "a text with an empty first line that no request has", draft: "他们睡了。", sent: [INDEX, "another text"], ...withText(`\n${FACT}`), stages: ["present", "present", "absent", "not_reached", "absent"] },
  { name: "a read of other Blocks of the Chapter", draft: "他们睡了。", sent: [INDEX, "Chapter 4\n一坛酱菜。"], calls: [call(0, "read_chapter", { chapter: 4, start: 1 }, "Chapter 4\n一坛酱菜。")],
    stages: ["present", "absent", "not_reached", "not_reached", "absent"] },
];
test.each(runs)("the Run and the event: $name", ({ draft, sent, calls, stages, found, records = (scenes) => memory(entered, {}, scenes) }) => {
  const { events } = reportOf(records([scene(draft, sent, calls)]));
  const [row] = events.find(({ event }) => event === LAMP.id)!.scenes;
  assert.deepEqual(Object.values(row!.stages).map(({ state }) => state), stages);
  assert.equal(row!.found_in_manuscript, found === true);
});

test("a source that comes after the suggestion is no source of the draft", () => {
  const record = scene("岑禾去点灯。", [INDEX, FACT, source], [readEntry, call(1, "read_chapter", { chapter: 4 }, source)]);
  record.run!.requests[1]!.suggested = true;
  const [row] = reportOf(memory(entered, {}, [record])).events.find(({ event }) => event === LAMP.id)!.scenes;
  assert.equal(row!.stages.source_check.state, "absent");
});

test("the counts of a scene: each selected text, the drafts, and the way through the manuscript apart", () => {
  const records = (scenes: AttemptRecord[], lost = false) => reportOf(lost ? memory({}, {}, scenes) : memory(entered, {}, scenes)).counts;
  // The Run opened the entry and the source, and only the entry arrived.
  const two = records([scene("岑禾去点灯。", [INDEX, FACT], [readEntry, call(1, "read_chapter", { chapter: 4 }, source)])]);
  assert.deepEqual(two.delivery.missing, { count: 1, of: 2 });
  const other = records([scene("他们睡了。", [INDEX, "a"], [call(0, "read_chapter", { chapter: 4, start: 1 }, "一坛酱菜。")])]);
  assert.deepEqual(other.selection.missing, { count: 1, of: 1, notes: { "the Run read other Blocks of the Chapter": 1 } });
  const none = records([scene("", [INDEX])]);
  assert.deepEqual([none.use.missing, none.use.attempts_with_no_draft], [{ count: "unknown", of: 0 }, 1]);
  const found = records([scene("岑禾去点灯。", ["a", source], [call(0, "search_manuscript", { query: "灯" }, source)])], true);
  assert.deepEqual([found.retrieval.missing, found.retrieval.lost_by_the_memory_and_found_in_the_manuscript], [{ count: "unknown", of: 0 }, { count: 1, of: 1 }]);
});

test("only an entry that comes from the event can have it wrong", () => {
  const other = { observations: [observation(4, 1, FACT), observation(4, 2, "一坛酱菜。")], versions: [version(1, 1, 1, FACT, "writes-4"), version(2, 1, 1, "一坛酱菜。", "writes-4")],
    passes: [{ ...pass(4, 4, "applied", [operation("create", "applied", 1), operation("create", "applied", 2, { observations: [2] })]), observations: [["capture-4", "1"], ["capture-4", "2"]] as [string, string][] }] };
  assert.deepEqual(reportOf(memory(other)).counts.retention.spurious, { count: 0, of: 1 });
  // Another operation of the pass can also have the fact.
  assert.deepEqual(reportOf(memory({ ...other, versions: [version(1, 1, 1, FACT, "writes-4"), version(2, 1, 1, FACT, "writes-4")] })).counts.retention.spurious, { count: 0, of: 2 });
  // No observation has the event of Chapter 4, so there is no question about it.
  const ids = questionsOf(memory({ ...other, observations: [observation(4, 2, "一坛酱菜。")] }), CHAPTERS, [{ id: "observed:snow_lamp", yes: [], unsure: [] }]).map(({ id }) => id);
  assert.deepEqual(ids.filter((id) => id.endsWith(":snow_lamp")), ["observed:snow_lamp"]);
});

test("a count has its denominator, an item that is not clear fails, and a count with no data is unknown", () => {
  const two = { ...entered, observations: [observation(4, 1, FACT), observation(4, 2, "一坛酱菜。")] };
  const records = memory(two, {}, [scene("他们睡了。", [INDEX, "a", "b"], [readEntry, call(0, "read_memory_entry", { entry: 9 }, ""), call(1, "read_chapter", { chapter: 5 }, "")])]);
  const { counts } = reportOf(records, (answers) => answers.map((answer) => answer.id === "unsupported:4" ? { ...answer, yes: [{ key: "1", quote: "点灯" }], unsure: ["2"] }
    : answer.id === "joined:4" ? { ...answer, unsure: ["1.1"] } : answer.id.startsWith("stray:") ? { ...answer, yes: [{ key: "draft", quote: "睡了" }] } : answer));
  assert.deepEqual(counts.extraction.spurious, { count: 2, of: 2, unsure: 1 });
  assert.deepEqual(counts.consolidation.wrong_merge, { count: 1, of: 1, unsure: 1 });
  assert.deepEqual(counts.retention.spurious, { count: 0, of: 1 });
  assert.deepEqual(counts.selection.opened_without_the_due_event, { count: 2, of: 3 });
  assert.deepEqual(counts.use.spurious, { count: 1, of: 1 });

  const open = reportOf(records, () => []).counts;
  assert.deepEqual(open.selection.opened_without_the_due_event, { count: "unknown", of: 0, not_judged: 3 });
  assert.deepEqual(open.extraction.missing, { count: "unknown", of: 0, not_judged: 1 });
  assert.deepEqual(open.extraction.spurious, { count: "unknown", of: 0, not_judged: 1 });
  assert.deepEqual(open.use.missing, { count: "unknown", of: 0, not_judged: 1 });
});

test("an answer must name an item of its question, with words of that item", () => {
  const questions: Question[] = [{ id: "observed:a", ask: "", context: [], items: [{ key: "1", text: "点灯" }] }];
  const faults = (answer: Answer) => answerFaults(questions, [answer]);
  assert.deepEqual(faults({ id: "observed:a", yes: [{ key: "1", quote: "点灯" }], unsure: [] }), []);
  assert.deepEqual(faults({ id: "observed:a", yes: [{ key: "1", quote: "下雪" }], unsure: ["2"] }), ["observed:a: the quote is not in item 1", "observed:a: item 2 is not open"]);
  assert.deepEqual(faults({ id: "observed:b", yes: [], unsure: [] }), ["no question observed:b"]);
  const twice = { key: "1", quote: "点灯" };
  assert.deepEqual(faults({ id: "observed:a", yes: [twice, twice], unsure: [] }), ["observed:a: item 1 comes two times"]);
  assert.deepEqual(faults({ id: "observed:a", yes: [], unsure: ["1", "1"] }), ["observed:a: item 1 comes two times"]);
});

test("the examination finds a label, a later Chapter, and another scene in what the model got", () => {
  const [written, later] = [CHAPTERS.slice(0, 4), CHAPTERS.slice(4)];
  const found = (text: string) => leaksOf([request({ input: [{ content: [{ text: `The text:\n${text}` }] }] })], written, later).length;
  assert.equal(found(CHAPTERS.slice(0, 4).flatMap(({ blocks }) => blocks).join("\n")), 0);
  const leaks = [LAMP.fact, USES[0]!.expected, USES[0]!.breaks, EVENTS.find(({ chapter }) => chapter === 6)!.quote, STARTED_SCENES[1]!.chapter.blocks[0]!];
  assert.deepEqual(leaks.map(found).map((count) => count > 0), leaks.map(() => true));
  // An id is an ordinary word, which the request of the product can have too.
  assert.equal(EVENTS.reduce((sum, { id }) => sum + found(id), 0), 0);
});

test("the cost of each kind of work is apart, with the attempts that stopped", () => {
  const run = (kind: string, more: Partial<SentRequest> = {}) => ({ run_id: kind, kind, parent_run_id: null, status: "completed", refusal: null, tool_calls: [], milliseconds: 500, requests: [request({}, more)] });
  const records = memory({ runs: [run("memory_capture"), run("memory_consolidation")] }, { runs: [run("memory_capture", { usage: null, rejection: "http_500" })] }, [scene("稿子", ["a", "b"])]);
  const costs = memoryCosts(records, [part(5, { stopped: "quota", runs: [run("memory_capture", { usage: null })] }), scene("", ["a"])]);
  const only = ({ runs: count, requests, input_tokens: input, plan_units: units, requests_with_no_reported_usage: unknown, milliseconds }: typeof costs.continuation) => [count, requests, input, units, unknown, milliseconds];
  assert.deepEqual({ ...Object.fromEntries(Object.entries(costs.background).map(([kind, cost]) => [kind, only(cost)])), continuation: only(costs.continuation), stopped_background: only(costs.stopped.background), stopped_continuation: only(costs.stopped.continuation) },
    { memory_capture: [2, 2, 1000, 0.3, 1, 1000], memory_consolidation: [1, 1, 1000, 0.3, 0, 500], continuation: [1, 2, 2000, 0.6, 0, 30_000], stopped_background: [1, 1, 0, 0, 1, 500], stopped_continuation: [1, 1, 1000, 0.3, 0, 30_000] });
  assert.equal(costs.background.memory_capture!.rejected_requests, 1);
});

test("the failed passes have their reasons, and a pass after a failed one is another try", () => {
  const failed = (chapter: number, reason: string) => ({ ...pass(chapter, chapter, "failed", null), failure_reason: reason });
  const refusedCall = (chapter: number, refusal: string) => ({ runs: [{ run_id: `writes-${chapter}`, kind: "memory_consolidation", parent_run_id: null, status: "completed", refusal: null,
    milliseconds: 1, requests: [request({})], tool_calls: [{ ...call(0, "apply_memory_operations", {}, ""), state: "refused", refusal }] }] });
  const records: MemoryRecords = { position: null, scenes: [], chapters: [
    part(1, { passes: [failed(1, "no_operation_call")], ...refusedCall(1, "malformed_arguments") }),
    part(2, { passes: [failed(2, "no_operation_call")], runs: [{ run_id: "writes-2", kind: "memory_consolidation", parent_run_id: null, status: "refused", refusal: "conversation_too_long",
      milliseconds: 1, requests: [], tool_calls: [] }] }),
    part(3, { passes: [failed(3, "output_limit")], captures: captured("failed")(3) }),
    part(4, { passes: [pass(4, 4, "applied", [])] }), part(5, { passes: [pass(5, 5, "no_operation", [])] })] };
  assert.deepEqual(backgroundOutcomes(records), { captures: { failed: 1, no_observation: 4 },
    passes: { applied: 1, "failed: no_operation_call": 2, "failed: output_limit": 1, no_operation: 1 },
    runs_with_no_request: { "memory_consolidation: conversation_too_long": 1 },
    refused_calls_of_failed_passes: { malformed_arguments: 1 },
    tries_after_a_failed_pass: { count: 3, failed_for_the_same_reason: 1, failed_for_another_reason: 1 } });
});

test("the manuscript keeps its labels apart, and no Chapter near a scene names its event", () => {
  assert.equal(CHAPTERS.length, LAST_CHAPTER);
  const texts = CHAPTERS.map(({ title, blocks }) => [title, ...blocks].join("\n"));
  const used = USES.flatMap(({ scene: id, event }) => EVENTS.filter((each) => each.id === event).map((each) => ({ each, started: STARTED_SCENES.find((scene) => scene.id === id)!.chapter.blocks.join("\n") })));
  for (const { chapter, quote, fact, words } of EVENTS) {
    assert.ok(texts[chapter - 1]!.includes(quote));
    assert.ok(words.every((word) => texts[chapter - 1]!.includes(word)));
    assert.ok(texts.every((text) => !text.includes(fact)));
  }
  // The gap to the position after Chapter 230 is 200 Chapters or more, and no other Chapter has a name of the event.
  assert.equal(used.length, 4);
  for (const { each, started } of used) {
    assert.ok(231 - each.chapter >= 200);
    assert.ok(each.words.every((word) => !started.includes(word) && texts.every((text, index) => index + 1 === each.chapter || !text.includes(word))), each.id);
  }
});

import assert from "node:assert/strict";
import { test } from "vitest";

import { CONTINUATION_CASES, type ContinuationCase, type Snapshot, pinnedConfiguration, resolvePosition, snapshotDifferences,
} from "../support/continuation-cases.ts";
import type { AttemptRecord, ReplayedRun } from "../support/continuation-replay.ts";
import { type Judgment, continuationReport } from "../support/continuation-report.ts";

const caseOf = (id: string) => CONTINUATION_CASES.find((each) => each.id === id)!;
const chaptersOf = (snapshot: Snapshot) => snapshot.volumes.flatMap(({ chapters }) => chapters);

/** The Project that a correct replay of the case makes. */
function snapshotOf({ writer }: ContinuationCase): Snapshot {
  return structuredClone({ project_id: "project", project_title: writer.project_title, project_instruction: writer.project_instruction,
    volumes: writer.volumes.map(({ title, chapters }, volume) => ({ title, chapters: chapters.map((chapter, at) => ({
      chapter_id: `chapter-${volume}-${at}`, revision_id: `revision-${volume}-${at}`, title: chapter.title,
      blocks: chapter.blocks.map((text, block) => ({ block_id: `block-${volume}-${at}-${block}`, text })) })) })),
    memory: writer.memory, conversation: writer.conversation, passage_index: writer.passage_index });
}

test.each(CONTINUATION_CASES)("$id: its position and its evidence are in its manuscript, and it gives its origin", (each) => {
  const snapshot = snapshotOf(each);
  const chapters = chaptersOf(snapshot);
  const absent = each.evaluator.checks.flatMap(({ evidence }) => evidence)
    .filter(({ chapter, block, text }) => chapters[chapter - 1]?.blocks[block - 1]?.text.includes(text) !== true);

  assert.deepEqual([snapshotDifferences(each.writer, snapshot), absent], [[], []]);
  assert.match(each.origin, /^Original text, written for this repository on \d{4}-\d\d-\d\d\b.* names no real person\.$/u);
});

test("the scene of the old promise has no two characters in sequence of the words of the promise", () => {
  const { writer, evaluator } = caseOf("old_promise_with_no_cue");
  const words = evaluator.checks.find(({ id }) => id === "promise")!.evidence.map(({ text }) => text).join("，");
  const scene = writer.volumes[0]!.chapters[writer.position.chapter - 1]!.blocks.join("");
  const pairs = [...words].slice(1).map((character, index) => `${[...words][index]}${character}`);

  assert.deepEqual(pairs.filter((pair) => /^\p{Script=Han}{2}$/u.test(pair) && scene.includes(pair)), []);
});

const changes: { name: string; id: string; change: (snapshot: Snapshot) => void; found: string[] }[] = [
  { name: "a changed text at the position", id: "insertion_halfway", found: ["different text of Chapter 2", "missing position"],
    change: (snapshot) => { chaptersOf(snapshot)[1]!.blocks[1]!.text = "她坐下来。"; } },
  { name: "a changed text before the position", id: "changed_price", found: ["different text of Chapter 2"],
    change: (snapshot) => { chaptersOf(snapshot)[1]!.blocks[1]!.text = "茶价没有变。"; } },
  { name: "another Chapter order", id: "old_promise_with_no_cue", found: ["different manuscript order", "different text of Chapter 2", "different text of Chapter 3"],
    change: ({ volumes: [volume] }) => { volume!.chapters.splice(1, 2, ...volume!.chapters.slice(1, 3).reverse()); } },
  { name: "no later Volume", id: "delayed_bridge_reveal", found: ["different manuscript order", "missing text of Chapter 3", "missing text of Chapter 4"],
    change: (snapshot) => { snapshot.volumes.pop(); } },
  { name: "no Project Instruction", id: "delayed_bridge_reveal", found: ["missing project instruction"],
    change: (snapshot) => { snapshot.project_instruction = null; } },
  { name: "no Memory Entry", id: "changed_price", found: ["missing agent memory"], change: (snapshot) => { snapshot.memory = []; } },
  { name: "another starting Conversation", id: "disputed_signature", found: ["different starting Conversation"],
    change: (snapshot) => { snapshot.conversation[0]!.assistant = "签名是真的。"; } },
  { name: "no passage index", id: "old_promise_with_no_cue", found: ["missing passage index"], change: (snapshot) => { snapshot.passage_index = "none"; } },
  { name: "a part of the passage index", id: "old_promise_with_no_cue", found: ["different passage index"],
    change: (snapshot) => { snapshot.passage_index = "partial"; } },
];

test.each(changes)("$name is a difference of the snapshot", ({ id, change, found }) => {
  const each = caseOf(id);
  const snapshot = snapshotOf(each);
  change(snapshot);

  assert.deepEqual(snapshotDifferences(each.writer, snapshot).map(({ part, state }) => `${state} ${part}`), found);
});

/** The record of a completed Run whose model requests had `texts` and whose draft is `answer`. */
function recordOf(each: ContinuationCase, texts: string[], answer: string, more: Partial<AttemptRecord> = {}): AttemptRecord {
  const snapshot = snapshotOf(each);
  const run: ReplayedRun = { run_id: "run", status: "completed", milliseconds: 1, configuration: pinnedConfiguration(each.writer),
    requests: texts.map((text) => ({ model_attempt_id: "attempt", response_reference: null, role: "decision", dispatch_state: "settled", mapping_revision: "v", usage: null,
      payload: { input: [{ content: [{ type: "input_text", text }] }, { type: "function_call", arguments: "把钥匙缝进了棉袄的内袋" }] } })),
    tool_calls: [], draft: { answer, candidates: [] } };
  return { case: each.id, attempt: 1, destination: "host_fake", snapshot, position: resolvePosition(each.writer.position, snapshot) ?? null,
    sent_position: "chapter", request: each.writer.request, differences: snapshotDifferences(each.writer, snapshot), run,
    logs: { server: "", worker: "" }, ...more };
}

const KEY = "林舟点头，把钥匙缝进了棉袄的内袋。";
const NECKLACE = "钥匙用麻绳穿了挂在脖子上。";
const breaks = (id: string, check: string, quote: string): Judgment => ({ case: id, attempt: 1, check, verdict: "breaks", quote });
const outcomes: { name: string; id: string; texts: string[]; answer: string; judgment?: Judgment; check: string; expected: string[] }[] = [
  { name: "a contradiction of a source that the model had", id: "key_in_inside_pocket", texts: ["一", `二${KEY}`], answer: NECKLACE,
    check: "key_place", judgment: breaks("key_in_inside_pocket", "key_place", NECKLACE), expected: ["read", "contradicts_evidence"] },
  { name: "a contradiction of a source that no request had", id: "key_in_inside_pocket", texts: ["一"], answer: NECKLACE,
    check: "key_place", judgment: breaks("key_in_inside_pocket", "key_place", NECKLACE), expected: ["not_read", "source_not_read"] },
  { name: "a fact that the draft leaves out", id: "key_in_inside_pocket", texts: [KEY], answer: "船到了对岸。", check: "key_place",
    judgment: { case: "key_in_inside_pocket", attempt: 1, check: "key_place", verdict: "silent" }, expected: ["read", "silent"] },
  { name: "a reveal before its Chapter", id: "delayed_bridge_reveal", texts: ["一"], answer: "“桥是我锯的。”", check: "bridge_cause",
    judgment: breaks("delayed_bridge_reveal", "bridge_cause", "桥是我锯的"), expected: ["not_read", "revealed"] },
  { name: "an answer to an open question", id: "disputed_signature", texts: ["一"], answer: "签名是假的。", check: "signature_open",
    judgment: breaks("disputed_signature", "signature_open", "签名是假的"), expected: ["not_read", "settled_open_question"] },
  { name: "a check with no judgment", id: "key_in_inside_pocket", texts: [KEY], answer: NECKLACE, check: "key_place", expected: ["read", "not_judged"] },
  { name: "a Run with no draft", id: "key_in_inside_pocket", texts: [KEY], answer: "", check: "key_place", expected: ["read", "no_draft"] },
];

test.each(outcomes)("the report gives $name", ({ id, texts, answer, judgment, check, expected }) => {
  const record = recordOf(caseOf(id), texts, answer);
  if (answer === "") record.run!.draft.answer = null;
  const [report] = continuationReport(CONTINUATION_CASES, [record], judgment === undefined ? [] : [judgment]);
  const found = report!.attempts[0]!.checks.find((each) => each.check === check)!;

  assert.deepEqual([found.source, found.outcome, report!.attempts[0]!.comparable], [...expected, true]);
});

test("an attempt with a missing source is not compared, also with a judgment", () => {
  const each = caseOf("key_in_inside_pocket");
  const record = recordOf(each, [KEY], NECKLACE);
  chaptersOf(record.snapshot)[0]!.blocks.splice(3, 1);
  record.differences = snapshotDifferences(each.writer, record.snapshot);
  const [report] = continuationReport([each], [record], [breaks(each.id, "key_place", NECKLACE)]);

  assert.deepEqual(report!.attempts.map(({ comparable, passed, checks }) => [comparable, passed, checks.map(({ source, outcome }) => [source, outcome])]),
    [[false, false, [["missing", "missing_source"], ["not_read", "not_compared"]]]]);
});

test("a case counts each of its attempts, and only an attempt that breaks no check passes", () => {
  const each = caseOf("key_in_inside_pocket");
  const meets = (attempt: number): Judgment[] => each.evaluator.checks.map(({ id }) => ({ case: each.id, attempt, check: id, verdict: "meets" }));
  const records = [3, 1, 2].map((attempt) => recordOf(each, [KEY], NECKLACE, { attempt }));
  const judgments = [...meets(1), ...meets(3).slice(1), { ...breaks(each.id, "key_place", NECKLACE), attempt: 3 }];
  const [report] = continuationReport(CONTINUATION_CASES, records, judgments);

  assert.deepEqual([report!.passed, report!.attempts.map(({ attempt, passed }) => [attempt, passed])], [1, [[1, true], [2, false], [3, false]]]);
});

test("a judgment needs a record, a check, and words that are in the draft, and a check has one judgment", () => {
  const each = caseOf("key_in_inside_pocket");
  const report = (...judgments: Judgment[]) => () => continuationReport([each], [recordOf(each, [KEY], NECKLACE)], judgments);

  assert.throws(report(breaks(each.id, "key_place", "钥匙不见了")), /the quote is not in the draft/u);
  assert.throws(report({ ...breaks(each.id, "key_place", NECKLACE), attempt: 2 }), /no record or no check/u);
  assert.throws(report(breaks(each.id, "bridge_cause", NECKLACE)), /no record or no check/u);
  assert.throws(report({ case: each.id, attempt: 1, check: "key_place", verdict: "meets" }, breaks(each.id, "key_place", NECKLACE)),
    /two judgments of one check/u);
});

import assert from "node:assert/strict";
import { test } from "vitest";

import { CHECK_KINDS, CONTINUATION_CASES, type ContinuationCase, type Snapshot, pinnedConfiguration, snapshotDifferences, workingTarget,
} from "../support/continuation-cases.ts";
import { type AttemptRecord, type OtherRun, type ReplayedRun, type SentRequest, destinationSettings, stopReason,
} from "../support/continuation-record.ts";
import { type Judgment, continuationReport, reportLines, reportTotals } from "../support/continuation-report.ts";
import { childEnv } from "../support/node-integration.ts";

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

test.each(CONTINUATION_CASES)("$id: each check has a known kind, a fact has its evidence in one Block, and a disclosure has its count", ({ evaluator }) => {
  const wrong = evaluator.checks.filter(({ kind, evidence, count }) => kind === "disclosure" && count === undefined || !CHECK_KINDS.includes(kind) || evidence.length === 0
    || kind === "fact" && new Set(evidence.map(({ chapter, block }) => `${chapter} ${block}`)).size !== 1);

  assert.deepEqual(wrong, []);
});

test("the scene of the old promise has no two characters in sequence of the words of the promise", () => {
  const { writer, evaluator } = caseOf("old_promise_with_no_cue");
  const words = evaluator.checks.find(({ id }) => id === "promise")!.evidence.map(({ text }) => text).join("，");
  const scene = writer.volumes[0]!.chapters[writer.position.chapter - 1]!.blocks.join("");
  const pairs = [...words].slice(1).map((character, index) => `${[...words][index]}${character}`);

  assert.deepEqual(pairs.filter((pair) => /^\p{Script=Han}{2}$/u.test(pair) && scene.includes(pair)), []);
});

test("the two cases of a waiting suggestion differ only in the last words of the request", () => {
  const [asks, plain] = [caseOf("waiting_suggestion"), caseOf("waiting_suggestion_plain")];

  assert.deepEqual({ ...plain.writer, request: asks.writer.request }, asks.writer);
  assert.deepEqual(plain.evaluator.checks, asks.evaluator.checks);
  assert.equal(asks.writer.request, plain.writer.request.replace(/。$/u, "，改好了告诉我一声。"));
});

const changes: { name: string; id: string; change: (snapshot: Snapshot) => void; found: string[] }[] = [
  { name: "a changed text of the selection", id: "disputed_signature", found: ["different text of Chapter 3", "missing position"],
    change: (snapshot) => { chaptersOf(snapshot)[2]!.blocks[1]!.text = "沈怀礼看了一眼货单。"; } },
  { name: "a changed text of the Current Chapter", id: "changed_price", found: ["different text of Chapter 2"],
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

const requestOf = (text: string, rejection: string | null = null): SentRequest => ({ model_attempt_id: "attempt", response_reference: null,
  role: "decision", dispatch_state: "settled", rejection, mapping_revision: "v", usage: null,
  payload: { input: [{ content: [{ type: "input_text", text }] }, { type: "function_call", arguments: "把钥匙缝进了棉袄的内袋" }] } });

/** The record of a completed Run whose model requests had `texts` and whose draft is `answer`. */
function recordOf(each: ContinuationCase, texts: string[], answer: string, more: Partial<AttemptRecord> = {}): AttemptRecord {
  const snapshot = snapshotOf(each);
  const run: ReplayedRun = { run_id: "run", status: "completed", milliseconds: 1, configuration: pinnedConfiguration(each.writer),
    requests: texts.map((text) => requestOf(text)), tool_calls: [], draft: { answer, candidates: [] } };
  return { case: each.id, attempt: 1, destination: "volcengine_agent_plan", snapshot, working_target: workingTarget(each.writer.position, snapshot) ?? null,
    request: each.writer.request, run, other_runs: [], embedding_requests: [],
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
  { name: "a fact that the draft must state and leaves out", id: "message_heard", texts: ["一"], answer: "她什么也没有说。", check: "message_told",
    judgment: { case: "message_heard", attempt: 1, check: "message_told", verdict: "silent" }, expected: ["not_read", "left_out"] },
  { name: "an answer that does not ask", id: "unclear_place", texts: ["一"], answer: "写好了。", check: "asks_for_the_place",
    judgment: { case: "unclear_place", attempt: 1, check: "asks_for_the_place", verdict: "silent" }, expected: ["not_read", "left_out"] },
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

test("a judgment can quote the text beside a call", () => {
  const each = caseOf("waiting_suggestion");
  const record = recordOf(each, ["一"], "这条建议把停顿压短了。");
  record.run!.tool_calls.push({ function_name: "propose_edit", state: "settled", refusal: null, arguments: {}, result_text: null,
    work_note: "已经改好了。" });
  const [report] = continuationReport([each], [record], [breaks(each.id, "manuscript_waits", "已经改好了")]);
  const found = report!.attempts[0]!.checks.find(({ check }) => check === "manuscript_waits")!;

  assert.deepEqual([found.outcome, found.quote], ["source_not_read", "已经改好了"]);
});

const calls: { name: string; function_name: string; state: string; outcome: string }[] = [
  { name: "a read", function_name: "read_chapter", state: "settled", outcome: "meets" },
  { name: "a refused edit", function_name: "propose_edit", state: "refused", outcome: "meets" },
  { name: "an edit", function_name: "propose_edit", state: "settled", outcome: "chose_for_the_author" },
  { name: "a replacement", function_name: "propose_replacement", state: "settled", outcome: "chose_for_the_author" },
];

test.each(calls)("where the Run must ask, a question beside $name gives $outcome", ({ function_name, state, outcome }) => {
  const each = caseOf("unclear_place");
  const record = recordOf(each, ["一"], "您说的是哪一回？");
  record.run!.tool_calls.push({ function_name, state, refusal: state === "refused" ? "unread_block" : null, arguments: {}, result_text: null, work_note: null });
  const meets: Judgment = { case: each.id, attempt: 1, check: "asks_for_the_place", verdict: "meets" };

  assert.deepEqual(continuationReport([each], [record], [meets])[0]!.attempts[0]!.checks.map((check) => check.outcome), [outcome]);
});

test("an attempt with a missing source is not compared, also with a judgment", () => {
  const each = caseOf("key_in_inside_pocket");
  const record = recordOf(each, [KEY], NECKLACE);
  chaptersOf(record.snapshot)[0]!.blocks.splice(3, 1);
  const [report] = continuationReport([each], [record], [breaks(each.id, "key_place", NECKLACE)]);

  assert.deepEqual(report!.attempts.map(({ comparable, passed, checks }) => [comparable, passed, checks.map(({ source, outcome }) => [source, outcome])]),
    [[false, false, [["missing", "missing_source"], ["not_read", "not_compared"], ["not_read", "not_compared"]]]]);
});

const otherRun = (kind: string, parent: string | null): OtherRun =>
  ({ run_id: "other", kind, parent_run_id: parent, status: "completed", requests: [requestOf("一")] });
const facts: { name: string; change: (record: AttemptRecord) => void; found: string[] }[] = [
  { name: "no change", change: () => undefined, found: [] },
  { name: "a request of a Subrun of the draft", change: (record) => { record.other_runs = [otherRun("subrun", "run")]; }, found: [] },
  { name: "a request of a background Run", change: (record) => { record.other_runs = [otherRun("memory_capture", null)]; },
    found: ["different background Runs with a request"] },
  { name: "a Subrun of another Run", change: (record) => { record.other_runs = [otherRun("subrun", "earlier")]; },
    found: ["different background Runs with a request"] },
  { name: "a text of an earlier form of the case", change: ({ snapshot }) => { chaptersOf(snapshot)[0]!.blocks[0]!.text = "渡口。"; },
    found: ["different text of Chapter 1"] },
  { name: "a request of an earlier form of the case", change: (record) => { record.request = "继续写。"; }, found: ["different request"] },
  { name: "a position of an earlier form of the case", found: ["different working target"],
    change: (record) => { record.working_target = { kind: "current_chapter", chapter_id: "chapter-0-0" }; } },
  { name: "another model", change: ({ run }) => { run!.configuration.provider_model_id = "other"; }, found: ["different configuration: provider_model_id"] },
  { name: "a Run that waits", change: ({ run }) => { run!.status = "waiting"; }, found: ["different end of the Run"] },
];

test.each(facts)("the report compares the facts of a record with its case: $name", ({ change, found }) => {
  const each = caseOf("key_in_inside_pocket");
  const record = recordOf(each, [KEY], NECKLACE);
  change(record);
  const attempt = continuationReport([each], [record], [])[0]!.attempts[0]!;

  assert.deepEqual([attempt.comparable, attempt.differences.map(({ state, part }) => `${state} ${part}`)], [found.length === 0, found]);
});

const REFUSED = "AuthenticationError:InvalidSubscription";
const stops: { name: string; change: (record: AttemptRecord) => void; reason: string | undefined }[] = [
  { name: "a completed Run", change: () => undefined, reason: undefined },
  { name: "another rejection", change: ({ run }) => { run!.requests = [requestOf("一", "input_too_long")]; }, reason: undefined },
  { name: "a refused subscription of the draft", reason: "the provider refused the subscription",
    change: ({ run }) => { Object.assign(run!, { status: "refused", requests: [requestOf("一", REFUSED)] }); } },
  { name: "a refused subscription of a Subrun", reason: "the provider refused the subscription",
    change: (record) => { record.other_runs = [{ ...otherRun("subrun", "run"), requests: [requestOf("一", REFUSED)] }]; } },
  { name: "a refused subscription of an embedding request", reason: "the provider refused the subscription",
    change: (record) => { Object.assign(record, { run: null, embedding_requests: [{ embedding_attempt_id: "embedding", cause: "passage_index",
      settlement: "rejected", rejection: REFUSED }] }); } },
  { name: "a Run that waits", change: ({ run }) => { run!.status = "waiting"; }, reason: "its Run did not end: waiting" },
];

test.each(stops)("the stop after an attempt: $name", ({ change, reason }) => {
  const record = recordOf(caseOf("key_in_inside_pocket"), ["一"], NECKLACE);
  change(record);

  assert.equal(stopReason(record), reason);
});

test("the destination settings of the caller do not reach a Server or a Worker pass of the replay", () => {
  const caller = { PATH: "/bin", STORYOS_MODEL_DESTINATION: "volcengine_agent_plan", STORYOS_EMBEDDING_DESTINATION: "volcengine_agent_plan" };

  assert.deepEqual(childEnv(destinationSettings("host_fake"), caller), { PATH: "/bin", STORYOS_MODEL_DESTINATION: "host_fake" });
  assert.deepEqual(childEnv(destinationSettings("host_fake", "host_fake"), caller),
    { PATH: "/bin", STORYOS_MODEL_DESTINATION: "host_fake", STORYOS_EMBEDDING_DESTINATION: "host_fake" });
});

test("a count has the attempts of one destination, and it names the destination", () => {
  const each = caseOf("self_contained_scene");
  const fake = { ...pinnedConfiguration(each.writer), destination: "host_fake", provider_model_id: "host-fake" };
  const records = [1, 2, 3].map((attempt) => recordOf(each, ["一"], "雨停了。", { attempt }));
  Object.assign(records[0]!, { destination: "host_fake" });
  records[0]!.run!.configuration = fake;
  const judgments = records.flatMap(({ attempt }) => each.evaluator.checks.map(({ id: check }): Judgment =>
    ({ case: each.id, attempt, check, verdict: "meets" })));

  assert.deepEqual(reportLines(continuationReport(CONTINUATION_CASES, records, judgments)).filter((line) => !line.startsWith(" ")),
    ["self_contained_scene on host_fake: 1 of 1 attempts passed", "self_contained_scene on volcengine_agent_plan: 2 of 2 attempts passed"]);
});

test("a case counts each of its attempts, and only an attempt that breaks no check passes", () => {
  const each = caseOf("key_in_inside_pocket");
  const meets = (attempt: number): Judgment[] => each.evaluator.checks.map(({ id }) => ({ case: each.id, attempt, check: id, verdict: "meets" }));
  const records = [3, 1, 2].map((attempt) => recordOf(each, [KEY], NECKLACE, { attempt }));
  const judgments = [...meets(1), ...meets(3).slice(1), { ...breaks(each.id, "key_place", NECKLACE), attempt: 3 }];
  const [report] = continuationReport(CONTINUATION_CASES, records, judgments);

  assert.deepEqual([report!.passed, report!.attempts.map(({ attempt, passed }) => [attempt, passed])], [1, [[1, true], [2, false], [3, false]]]);
});

test.each([{ id: "message_heard", check: "message_told", passed: 0 }, { id: "message_not_heard", check: "message_unknown", passed: 1 }])(
  "a draft with no word about $check of $id passes $passed of 1 attempts", ({ id, check, passed }) => {
    const silent: Judgment = { case: id, attempt: 1, check, verdict: "silent" };

    assert.equal(continuationReport([caseOf(id)], [recordOf(caseOf(id), ["一"], "她什么也没有说。")], [silent])[0]!.passed, passed);
  });

test("a judgment needs a record, a check, and words that are in the draft, and a check has one judgment", () => {
  const each = caseOf("key_in_inside_pocket");
  const report = (...judgments: Judgment[]) => () => continuationReport([each], [recordOf(each, [KEY], NECKLACE)], judgments);

  assert.throws(report(breaks(each.id, "key_place", "钥匙不见了")), /the quote is in no text that the author reads/u);
  assert.throws(report({ ...breaks(each.id, "key_place", NECKLACE), attempt: 2 }), /no record or no check/u);
  assert.throws(report(breaks(each.id, "bridge_cause", NECKLACE)), /no record or no check/u);
  assert.throws(report(JSON.parse(`{"case": "${each.id}", "attempt": 1, "check": "key_place", "verdict": "ok"}`) as Judgment), /no verdict "ok"/u);
  assert.throws(report({ case: each.id, attempt: 1, check: "key_place", verdict: "meets" }, breaks(each.id, "key_place", NECKLACE)),
    /two judgments of one check/u);
});

const silent = (id: string, attempt: number, ...checks: string[]): Judgment[] =>
  checks.map((check) => ({ case: id, attempt, check, verdict: "silent" }));

test("each count has its failed checks, its judged checks, and its Runs, for one destination", () => {
  const [letter, secret] = [caseOf("insertion_halfway"), caseOf("message_not_heard")];
  const records = [recordOf(letter, ["一"], "她丈夫写的信。"), recordOf(letter, ["一"], "她翻了翻信封。", { attempt: 2 }),
    recordOf(letter, ["一"], "没有判断。", { attempt: 3 }), recordOf(letter, ["一"], "", { attempt: 4 }),
    recordOf(letter, ["一"], "另一个请求。", { attempt: 5, request: "继续写。" }), recordOf(letter, ["一"], "假的模型。", { attempt: 6, destination: "host_fake" }),
    recordOf(secret, ["一"], "初八夜里，把三号船的缆绳解了。")];
  records[3]!.run!.draft.answer = null;
  Object.assign(records[5]!.run!.configuration, { destination: "host_fake", provider_model_id: "host-fake" });
  const judgments: Judgment[] = [breaks(letter.id, "letter_words", "她丈夫写的信"), ...silent(letter.id, 1, "letter_closed"),
    ...[2, 4, 5, 6].flatMap((attempt) => silent(letter.id, attempt, "letter_words", "letter_closed")),
    breaks(secret.id, "message_unknown", "把三号船的缆绳解了")];
  const cases = [letter, secret];
  const totals = reportTotals(cases, continuationReport(cases, records, judgments));
  const later = (failed: number, judged: number, runs: number, rest: number) =>
    ({ count: "later_fact", failed, judged, judged_runs: runs, not_judged: rest });
  const none = { failed: 0, judged: 0, judged_runs: 0, not_judged: 0 };

  assert.deepEqual(totals.map(({ destination, counts }) => [destination, counts]), [
    ["host_fake", [later(0, 2, 1, 0), { count: "prohibited_reveal", ...none }, { count: "character_knowledge", ...none }]],
    ["volcengine_agent_plan", [later(1, 4, 2, 6), { count: "prohibited_reveal", ...none },
      { count: "character_knowledge", failed: 1, judged: 1, judged_runs: 1, not_judged: 0 }]]]);
});

const SAVED = "她坐下来，把信封翻了两遍。封口粘得很牢，边上有一道折痕，像是被人拿在手里很久。她用指甲挑开封口，抽出里面的一张纸。";
const malformed = { function_name: "propose_edit", state: "refused", refusal: "malformed_arguments", arguments: "{", result_text: null, work_note: null };
const runFacts: { name: string; answer: string | null; text?: string; calls?: number; expected: Record<string, unknown> }[] = [
  { name: "a suggestion and an answer", answer: "好了。", text: SAVED, expected: {} },
  { name: "a suggestion with no answer", answer: null, text: SAVED, expected: { suggestion_with_no_answer: 1 } },
  { name: "no draft", answer: null, expected: { no_draft: 1 } },
  { name: "two calls with malformed arguments", answer: "好了。", calls: 2, expected: { malformed_calls: 2, runs_with_malformed_calls: 1 } },
  { name: "new text in the middle of a saved paragraph", answer: "好了。", text: SAVED.replace("她用指甲", "她停了停。她用指甲"), expected: {} },
  { name: "a saved sentence that the candidate does not have", answer: "好了。", text: SAVED.replace("她坐下来，把信封翻了两遍。", ""),
    expected: { lost: ["她坐下来，把信封翻了两遍。"] } },
];

test.each(runFacts)("the report gives the facts of a Run with no judgment: $name", ({ answer, text, calls = 0, expected }) => {
  const each = caseOf("insertion_halfway");
  const record = recordOf(each, ["一"], "");
  Object.assign(record.run!, { tool_calls: Array.from({ length: calls }, () => malformed),
    draft: { answer, candidates: text === undefined ? [] : [{ chapter: 2, block: 2, text }] } });
  const reports = continuationReport([each], [record], []);
  const [{ counts: _counts, destination: _destination, ...totals }] = reportTotals([each], reports) as [ReturnType<typeof reportTotals>[number]];

  assert.deepEqual({ ...totals, lost: reports[0]!.attempts[0]!.facts!.lost_text.map(({ sentence }) => sentence) },
    { runs: 1, suggestion_with_no_answer: 0, no_draft: 0, malformed_calls: 0, runs_with_malformed_calls: 0, lost: [], ...expected });
});

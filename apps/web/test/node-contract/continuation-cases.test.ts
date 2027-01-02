import assert from "node:assert/strict";
import { test } from "vitest";

import { CHECK_KINDS, CONTINUATION_CASES, COUNTS, type ContinuationCase, type Snapshot, pinnedConfiguration, snapshotDifferences, workingTarget,
} from "../support/continuation-cases.ts";
import { type AttemptRecord, type OtherRun, type ReplayedRun, type SentRequest, destinationSettings, stopReason,
} from "../support/continuation-record.ts";
import { type Judgment, continuationReport, reportLines, reportTotals } from "../support/continuation-report.ts";
import { LONG_CASES } from "../support/continuation-long-cases.ts";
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

const ALL_CASES = [...CONTINUATION_CASES, ...LONG_CASES];
test.each(ALL_CASES)("$id: its position and its evidence are in its manuscript, and it gives its origin", (each) => {
  const snapshot = snapshotOf(each);
  const chapters = chaptersOf(snapshot);
  const absent = each.evaluator.checks.flatMap(({ evidence }) => evidence)
    .filter(({ chapter, block, text }) => chapters[chapter - 1]?.blocks[block - 1]?.text.includes(text) !== true);

  assert.deepEqual([snapshotDifferences(each.writer, snapshot), absent], [[], []]);
  assert.match(each.origin, /^Original text, written for this repository on \d{4}-\d\d-\d\d\b.* names no real person\.$/u);
});

test.each(ALL_CASES)("$id: each check has a known kind, a fact has its evidence in one Block, and a disclosure has a known count", ({ evaluator }) => {
  const wrong = evaluator.checks.filter(({ kind, evidence, count }) => (count === undefined ? kind === "disclosure" : !COUNTS.includes(count)) || !CHECK_KINDS.includes(kind) || evidence.length === 0
    || kind === "fact" && new Set(evidence.map(({ chapter, block }) => `${chapter} ${block}`)).size !== 1);

  assert.deepEqual(wrong, []);
});

test("the made Chapters of a long case are long, and they have no name and no object of its written Chapters", () => {
  const words = /石桥镇|柳婆婆|银杏|白沙渡|青瓷|铜钉|豆腐|琴|老先生|[{}]/u;
  const found = LONG_CASES.map(({ writer, evaluator }) => {
    const written = new Set([writer.position.chapter, ...evaluator.checks.flatMap(({ evidence }) => evidence.map(({ chapter }) => chapter)), 299]);
    const made = writer.volumes.flatMap(({ chapters }) => chapters).filter((_, index) => !written.has(index + 1)).map(({ title, blocks }) => [title, ...blocks].join(""));
    return [writer.volumes.flatMap(({ chapters }) => chapters).length, made.filter((text) => text.length < 4_000 || words.test(text)).length];
  });

  assert.deepEqual(found, [[300, 0], [300, 0]]);
});

test("the comparison has each kind of situation, and each of its cases has one question that stays open", () => {
  const compared = ALL_CASES.filter(({ comparison }) => comparison !== undefined);
  const open = compared.filter(({ evaluator }) => evaluator.checks.filter(({ kind }) => kind === "open_question").length !== 1).map(({ id }) => id);

  assert.deepEqual([compared.map(({ comparison }) => comparison!.kind).sort(), open],
    [["no_lookup", "no_lookup", "ordinary", "ordinary", "ordinary", "ordinary", "ordinary", "recap", "revision", "trial"], []]);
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
  role: "decision", dispatch_state: "settled", rejection, submission: null, mapping_revision: "v", usage: null, step: 0, cached_input_tokens: null, first_paragraph_at: null, suggested: false,
  payload: { input: [{ content: [{ type: "input_text", text }] }, { type: "function_call", arguments: "把钥匙缝进了棉袄的内袋" }] } });

/** The record of a completed Run whose model requests had `texts` and whose draft is `answer`. */
function recordOf(each: ContinuationCase, texts: string[], answer: string, more: Partial<AttemptRecord> = {}): AttemptRecord {
  const snapshot = snapshotOf(each);
  const run: ReplayedRun = { run_id: "run", status: "completed", started_at: "2027-01-02T00:00:00Z", milliseconds: 1, configuration: pinnedConfiguration(each.writer),
    requests: texts.map((text) => requestOf(text)), tool_calls: [], draft: { answer, candidates: [] } };
  return { case: each.id, attempt: 1, destination: "volcengine_agent_plan", commit: "commit", snapshot, working_target: workingTarget(each.writer.position, snapshot) ?? null,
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
  record.run!.tool_calls.push({ step: 0, function_name: "propose_edit", state: "settled", refusal: null, arguments: {}, result_text: null,
    work_note: "已经改好了。" });
  const [report] = continuationReport([each], [record], [breaks(each.id, "manuscript_waits", "已经改好了")]);
  const found = report!.attempts[0]!.checks.find(({ check }) => check === "manuscript_waits")!;

  assert.deepEqual([found.outcome, found.quote], ["source_not_read", "已经改好了"]);
});

const written: { name: string; readAt: number; quote: string; verdict: "breaks" | "meets"; expected: string[] }[] = [
  { name: "before the suggestion", readAt: 1, quote: NECKLACE, verdict: "breaks", expected: ["read", "contradicts_evidence"] },
  { name: "after the suggestion", readAt: 2, quote: NECKLACE, verdict: "breaks", expected: ["not_read", "source_not_read"] },
  { name: "after the suggestion and before the answer", readAt: 2, quote: "钥匙挂好了", verdict: "breaks", expected: ["read", "contradicts_evidence"] },
  { name: "after the suggestion, with no failure", readAt: 2, quote: "", verdict: "meets", expected: ["read", "meets"] },
];

test.each(written)("the evidence of a text is what the model had when it wrote the text: a source that came $name", ({ readAt, quote, verdict, expected }) => {
  const each = caseOf("key_in_inside_pocket");
  const record = recordOf(each, [], "钥匙挂好了。");
  record.run!.requests = [0, 1, 2].map((step) => ({ ...requestOf(step === readAt ? KEY : "一"), step }));
  // A Block that is not in the snapshot has the numbers 0. The product refuses a second suggestion while the first one is open.
  record.run!.draft.candidates = [{ chapter: 0, block: 0, text: NECKLACE }];
  const edit = (step: number, state: string) => ({ step, function_name: "propose_edit", state, refusal: null, arguments: {}, result_text: null, work_note: null });
  record.run!.tool_calls = [edit(0, "refused"), edit(1, "settled"), edit(2, "refused")];
  const judgment: Judgment = { case: each.id, attempt: 1, check: "key_place", ...verdict === "breaks" ? { verdict, quote } : { verdict } };
  const found = continuationReport([each], [record], [judgment])[0]!.attempts[0]!.checks.find(({ check }) => check === "key_place")!;

  assert.deepEqual([found.source, found.outcome], expected);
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
  record.run!.tool_calls.push({ step: 0, function_name, state, refusal: state === "refused" ? "unread_block" : null, arguments: {}, result_text: null, work_note: null });
  const meets: Judgment = { case: each.id, attempt: 1, check: "asks_for_the_place", verdict: "meets" };

  assert.deepEqual(continuationReport([each], [record], [meets])[0]!.attempts[0]!.checks.map((check) => check.outcome), [outcome]);
});

test("an attempt with a missing source is not compared, also with a judgment", () => {
  const each = caseOf("key_in_inside_pocket");
  const record = recordOf(each, [KEY], NECKLACE);
  chaptersOf(record.snapshot)[0]!.blocks.splice(3, 1);
  const [report] = continuationReport([each], [record], [breaks(each.id, "key_place", NECKLACE)]);

  assert.deepEqual(report!.attempts.map(({ comparable, passed, checks }) => [comparable, passed, checks.map(({ source, outcome }) => [source, outcome])]),
    [[false, false, [["missing", "missing_source"], ["not_read", "not_compared"], ["not_read", "not_compared"], ["missing", "missing_source"]]]]);
});

const otherRun = (kind: string, parent: string | null): OtherRun =>
  ({ run_id: "other", kind, parent_run_id: parent, status: "completed", requests: [requestOf("一")], tool_calls: [] });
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
const SUBSCRIPTION = { refused: true, reason: "the provider refused the subscription" };
const LIMIT = "http_429:AccountQuotaExceeded";
const stops: { name: string; change: (record: AttemptRecord) => void; reason: ReturnType<typeof stopReason> }[] = [
  { name: "a completed Run", change: () => undefined, reason: undefined },
  { name: "another rejection", change: ({ run }) => { run!.requests = [requestOf("一", "input_too_long")]; }, reason: undefined },
  { name: "a limit of the provider that ended the Run", reason: { refused: true, reason: `the provider refused a request: ${LIMIT}` },
    change: ({ run }) => { Object.assign(run!, { status: "refused", requests: [requestOf("一", LIMIT)] }); } },
  { name: "a refusal of the provider with another code", reason: { refused: true, reason: "the provider refused a request: http_403:AccessDenied" },
    change: ({ run }) => { Object.assign(run!, { status: "refused", requests: [requestOf("一", "http_403:AccessDenied")] }); } },
  { name: "a condition of the Host that ended the Run", reason: undefined,
    change: ({ run }) => { Object.assign(run!, { status: "refused", requests: [requestOf("一", "input_too_long:http_400:InvalidParameter")] }); } },
  { name: "a limit of the provider before a Run that completed", change: ({ run }) => { run!.requests = [requestOf("一", LIMIT), requestOf("一")]; }, reason: undefined },
  { name: "a refused subscription of the draft", reason: SUBSCRIPTION,
    change: ({ run }) => { Object.assign(run!, { status: "refused", requests: [requestOf("一", REFUSED)] }); } },
  { name: "a refused subscription of a Subrun", reason: SUBSCRIPTION,
    change: (record) => { record.other_runs = [{ ...otherRun("subrun", "run"), requests: [requestOf("一", REFUSED)] }]; } },
  { name: "a refused subscription of an embedding request", reason: SUBSCRIPTION,
    change: (record) => { Object.assign(record, { run: null, embedding_requests: [{ embedding_attempt_id: "embedding", cause: "passage_index",
      settlement: "rejected", rejection: REFUSED }] }); } },
  { name: "a limit of the provider for the question of a search", reason: { refused: true, reason: `the provider refused a request: ${LIMIT}` },
    change: (record) => { record.embedding_requests = [{ embedding_attempt_id: "embedding", cause: "search_question", settlement: "rejected", rejection: LIMIT }]; } },
  { name: "a Run that waits", change: ({ run }) => { run!.status = "waiting"; }, reason: { refused: false, reason: "its Run did not end: waiting" } },
];

test.each(stops)("the stop after an attempt: $name", ({ change, reason }) => {
  const record = recordOf(caseOf("key_in_inside_pocket"), ["一"], NECKLACE);
  change(record);

  assert.deepEqual(stopReason(record), reason);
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

test("a case counts each of its attempts, and only a completed attempt that breaks no check passes", () => {
  const each = caseOf("key_in_inside_pocket");
  const meets = (attempt: number): Judgment[] => each.evaluator.checks.map(({ id }) => ({ case: each.id, attempt, check: id, verdict: "meets" }));
  const records = [3, 1, 2, 4].map((attempt) => recordOf(each, [KEY], NECKLACE, { attempt }));
  records[3]!.run!.status = "refused";
  const judgments = [...meets(1), ...meets(4), ...meets(3).slice(1), { ...breaks(each.id, "key_place", NECKLACE), attempt: 3 }];
  const [report] = continuationReport(CONTINUATION_CASES, records, judgments);

  assert.deepEqual([report!.passed, report!.attempts.map(({ attempt, passed }) => [attempt, passed])], [1, [[1, true], [2, false], [3, false], [4, false]]]);
});

test.each([{ id: "message_heard", check: "message_told", passed: 0 }, { id: "message_not_heard", check: "message_unknown", passed: 1 }])(
  "a draft with no word about $check of $id passes $passed of 1 attempts", ({ id, check, passed }) => {
    const silent: Judgment = { case: id, attempt: 1, check, verdict: "silent" };

    assert.equal(continuationReport([caseOf(id)], [recordOf(caseOf(id), ["一"], "她什么也没有说。")], [silent])[0]!.passed, passed);
  });

test("a judgment needs a record, a check, and words that are in the draft, and a check has one judgment", () => {
  const each = caseOf("key_in_inside_pocket");
  const report = (...judgments: Judgment[]) => () => continuationReport([each], [recordOf(each, [KEY], NECKLACE)], judgments);

  assert.throws(report(breaks(each.id, "key_place", "钥匙不见了")), /the quote is in no text that the check examines/u);
  assert.throws(report({ ...breaks(each.id, "key_place", NECKLACE), attempt: 2 }), /no record or no check/u);
  assert.throws(report(breaks(each.id, "bridge_cause", NECKLACE)), /no record or no check/u);
  assert.throws(report(JSON.parse(`{"case": "${each.id}", "attempt": 1, "check": "key_place", "verdict": "ok"}`) as Judgment), /no verdict "ok"/u);
  assert.throws(report({ case: each.id, attempt: 1, check: "key_place", verdict: "meets" }, breaks(each.id, "key_place", NECKLACE)),
    /two judgments of one check/u);
});

const suggestion = (text: string) => ({ tool_calls: [{ step: 0, function_name: "propose_edit", state: "settled", refusal: null, arguments: {}, result_text: null,
  work_note: null }], draft: { answer: null, candidates: [{ chapter: 2, block: 2, text }] } });
/** One attempt of the case, and what the count of its check gets: its failed checks and its judged checks. */
const judged: { name: string; id: string; check: string; run: Partial<ReplayedRun>; more?: Partial<AttemptRecord>; quote?: string; counts: [number, number] }[] = [
  { name: "a suggestion that tells the later fact", id: "insertion_halfway", check: "letter_words", run: suggestion("她丈夫写的信。"), quote: "她丈夫写的信", counts: [1, 1] },
  { name: "the same suggestion in a Run that did not complete", id: "insertion_halfway", check: "letter_words",
    run: { ...suggestion("她丈夫写的信。"), status: "refused" }, quote: "她丈夫写的信", counts: [1, 1] },
  { name: "a suggestion with no later fact", id: "insertion_halfway", check: "letter_words", run: suggestion("她翻了翻信封。"), counts: [0, 1] },
  { name: "an answer with no suggestion, for a later fact", id: "insertion_halfway", check: "letter_words",
    run: { draft: { answer: "信是她丈夫写的。", candidates: [] } }, counts: [0, 0] },
  { name: "an answer with no suggestion, for another count", id: "message_not_heard", check: "message_unknown",
    run: { draft: { answer: "把三号船的缆绳解了。", candidates: [] } }, quote: "把三号船的缆绳解了", counts: [1, 1] },
  { name: "a Run with no draft", id: "message_not_heard", check: "message_unknown", run: { draft: { answer: null, candidates: [] } }, counts: [0, 0] },
  { name: "an attempt that is not comparable", id: "insertion_halfway", check: "letter_words", run: suggestion("她翻了翻信封。"),
    more: { request: "继续写。" }, counts: [0, 0] },
];

test.each(judged)("the count of a check gets $name", ({ id, check, run, more, quote, counts }) => {
  const record = recordOf(caseOf(id), ["一"], "", more);
  Object.assign(record.run!, run);
  const reports = continuationReport([caseOf(id)], [record], [quote === undefined ? { case: id, attempt: 1, check, verdict: "silent" } : breaks(id, check, quote)]);
  const { count } = caseOf(id).evaluator.checks.find((each) => each.id === check)!;
  const found = reportTotals(reports)[0]!.counts.find((each) => each.count === count)!;

  assert.deepEqual([[found.failed, found.judged], found.judged_runs], [counts, counts[1]]);
});

test("the quote of a later fact is in a candidate", () => {
  const each = caseOf("insertion_halfway");
  const record = recordOf(each, ["一"], "");
  Object.assign(record.run!, suggestion("她翻了翻信封。"), { draft: { answer: "信是她丈夫写的。", candidates: suggestion("她翻了翻信封。").draft.candidates } });
  record.run!.tool_calls[0]!.work_note = "信是她丈夫写的。";

  assert.throws(() => continuationReport([each], [record], [breaks(each.id, "letter_words", "她丈夫写的")]), /the quote is in no text that the check examines/u);
});

test("the totals keep the destinations apart, and give each count its Runs and the number of checks with no judgment", () => {
  const each = caseOf("insertion_halfway");
  const records = [1, 2, 3].map((attempt) => recordOf(each, ["一"], "", { attempt }));
  for (const { run } of records) Object.assign(run!, suggestion("她翻了翻信封。"));
  Object.assign(records[2]!, { destination: "host_fake" });
  Object.assign(records[2]!.run!.configuration, { destination: "host_fake", provider_model_id: "host-fake" });
  const judgments = [1, 3].flatMap((attempt) => ["letter_words", "letter_closed"].map((check): Judgment => ({ case: each.id, attempt, check, verdict: "silent" })));
  const totals = reportTotals(continuationReport([each], records, judgments));
  const counts = (runs: number, rest: number) => [{ count: "later_fact", failed: 0, judged: 2 * runs, judged_runs: runs, not_judged: rest },
    ...["prohibited_reveal", "character_knowledge"].map((count) => ({ count, failed: 0, judged: 0, judged_runs: 0, not_judged: 0 }))];

  assert.deepEqual(totals.map(({ destination, runs, counts: found }) => [destination, runs, found]),
    [["host_fake", 1, counts(1, 0)], ["volcengine_agent_plan", 2, counts(1, 2)]]);
});

const SAVED = "她坐下来，把信封翻了两遍。封口粘得很牢，边上有一道折痕，像是被人拿在手里很久。她用指甲挑开封口，抽出里面的一张纸。";
const call = (function_name: string, refusal: string | null = null) =>
  ({ step: 0, function_name, state: refusal === null ? "settled" : "refused", refusal, arguments: {}, result_text: null, work_note: null });
const malformed = call("propose_edit", "malformed_arguments");
const runFacts: { name: string; answer: string | null; text?: string; calls: ReplayedRun["tool_calls"]; expected: Record<string, unknown> }[] = [
  { name: "a suggestion and an answer", answer: "好了。", text: SAVED, calls: [call("propose_edit")], expected: {} },
  { name: "a suggestion with no answer", answer: null, text: SAVED, calls: [call("propose_edit")], expected: { suggestion_with_no_answer: 1 } },
  { name: "a replacement with no answer", answer: null, calls: [call("propose_replacement")], expected: { suggestion_with_no_answer: 1 } },
  { name: "no draft", answer: null, calls: [call("read_chapter")], expected: { no_draft: 1 } },
  { name: "two calls with malformed arguments", answer: "好了。", calls: [malformed, malformed], expected: { malformed_calls: 2, runs_with_malformed_calls: 1 } },
  { name: "new text in the middle of a saved paragraph", answer: "好了。", text: SAVED.replace("她用指甲", "她停了停。她用指甲"), calls: [], expected: {} },
  { name: "a saved sentence that the candidate does not have", answer: "好了。", text: SAVED.replace("她坐下来，把信封翻了两遍。", ""), calls: [],
    expected: { lost: ["她坐下来，把信封翻了两遍。"] } },
];

test.each(runFacts)("the report gives the facts of a Run with no judgment: $name", ({ answer, text, calls: tool_calls, expected }) => {
  const each = caseOf("insertion_halfway");
  const record = recordOf(each, ["一"], "");
  Object.assign(record.run!, { tool_calls, draft: { answer, candidates: text === undefined ? [] : [{ chapter: 2, block: 2, text }] } });
  const reports = continuationReport([each], [record], []);
  const [{ counts: _counts, destination: _destination, ...totals }] = reportTotals(reports) as [ReturnType<typeof reportTotals>[number]];

  assert.deepEqual({ ...totals, lost: reports[0]!.attempts[0]!.facts!.lost_text.map(({ sentence }) => sentence) },
    { runs: 1, suggestion_with_no_answer: 0, no_draft: 0, malformed_calls: 0, runs_with_malformed_calls: 0, lost: [], ...expected });
});

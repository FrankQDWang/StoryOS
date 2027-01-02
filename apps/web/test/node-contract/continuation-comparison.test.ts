import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "vitest";

import { compareContinuation } from "../support/compare-continuation.ts";
import { CONTINUATION_CASES, type ContinuationCase, pinnedConfiguration, workingTarget } from "../support/continuation-cases.ts";
import { type Attempt, VARIANTS, costsOf, differenceLine, scoresOf, spreadOf, variantDifferences } from "../support/continuation-comparison.ts";
import { LONG_CASES } from "../support/continuation-long-cases.ts";
import type { AttemptRecord, OtherRun, SentRequest, ToolCall } from "../support/continuation-record.ts";
import { replayContinuation } from "../support/replay-continuation.ts";
import { type Key, type Ratings, blindSheet, draftOf, pairResults, sheetHtml } from "../support/continuation-sheet.ts";

const CASES = ["lighthouse_again", "trial_passage"].map((id) => CONTINUATION_CASES.find((each) => each.id === id)!);
const [LIGHTHOUSE, TRIAL] = CASES as [ContinuationCase, ContinuationCase];
const TEXTS: Record<string, string> = { scene: "By default, when the author asks you to continue the story, write.", lookup: "When you look up one fact, stop.",
  review: "Examine the facts of the story that your new text states, and go on." };
const START = Date.parse("2027-01-02T00:00:00Z");

/** A request that left `seconds` after the start of its Run. */
const request = (step: number, seconds: number, input: number, more: Partial<SentRequest> = {}): SentRequest => {
  const time = (START + seconds * 1000).toString(16).padStart(12, "0");
  return { model_attempt_id: `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-000000000000`, response_reference: null, role: "decision", dispatch_state: "settled",
    rejection: null, submission: null, mapping_revision: "v", usage: { kind: "reported", input_tokens: input, output_tokens: 100 }, payload: {}, step, cached_input_tokens: 50,
    first_paragraph_at: null, suggested: false, ...more };
};

/** The record of a completed Run of the variant, whose suggestion adds `text` after the last paragraph of the Current Chapter. */
function recordOf({ id, writer }: ContinuationCase, variant: string, text: string, attempt = 1): AttemptRecord {
  const snapshot: AttemptRecord["snapshot"] = { project_id: "project", project_title: writer.project_title, project_instruction: writer.project_instruction,
    memory: writer.memory, conversation: writer.conversation, passage_index: writer.passage_index,
    volumes: writer.volumes.map(({ title, chapters }) => ({ title, chapters: chapters.map((chapter, at) => ({ chapter_id: `chapter-${at}`, revision_id: `revision-${at}`,
      title: chapter.title, blocks: chapter.blocks.map((saved, block) => ({ block_id: `block-${at}-${block}`, text: saved })) })) })) };
  const { chapter } = writer.position;
  const blocks = writer.volumes.flatMap(({ chapters }) => chapters)[chapter - 1]!.blocks;
  const instructions = ["One.", ...VARIANTS[variant]!.map((each) => TEXTS[each]!), "Two."].join("\n\n");
  return { case: id, attempt, destination: "volcengine_agent_plan", commit: `commit-${variant}`, snapshot, working_target: workingTarget(writer.position, snapshot) ?? null,
    request: writer.request, other_runs: [], embedding_requests: [], logs: { server: "", worker: "" },
    run: { run_id: "run", status: "completed", started_at: new Date(START).toISOString(), milliseconds: 30_000, configuration: pinnedConfiguration(writer),
      requests: [request(0, 1, 1000, { payload: { instructions } })], tool_calls: [],
      draft: { answer: "建议已经放在正文里。", candidates: [{ chapter, block: blocks.length, text: `${blocks.at(-1) ?? ""}\n${text}` }] } } };
}
const attemptOf = (each: ContinuationCase, variant: string, attempt = 1): Attempt =>
  ({ variant, refused: false, record: recordOf(each, variant, `${each.id}的${attempt}号稿子，第${Object.keys(VARIANTS).indexOf(variant)}种。`, attempt) });
const firstAttempts = () => CASES.flatMap((each) => Object.keys(VARIANTS).map((variant) => attemptOf(each, variant)));
/** The order stays as it is. */
const last = (below: number) => below - 1;

const differences: { name: string; change: (attempts: Attempt[]) => void; found: string[] }[] = [
  { name: "no change", change: () => undefined, found: [] },
  { name: "a request with the text of another variant", found: ["scene lighthouse_again 1: its request has the texts [lookup], not [scene]"],
    change: (attempts) => { attempts[1]!.record = { ...recordOf(LIGHTHOUSE, "lookup", "一"), commit: "commit-scene" }; } },
  { name: "another paragraph that changed too", found: ["review lighthouse_again 1: other instructions are not those of base"],
    change: (attempts) => { attempts[3]!.record.run!.requests[0]!.payload = { instructions: `One.\n\n${TEXTS.review}\n\nThree.` }; } },
  { name: "another model", found: ["base trial_passage 1: different configuration: provider_model_id"],
    change: (attempts) => { attempts[5]!.record.run!.configuration.provider_model_id = "other"; } },
  { name: "two commits of one variant", found: ["combined: 2 commits"], change: (attempts) => { attempts[9]!.record.commit = "other"; } },
  { name: "two mapping revisions of one variant", found: ["combined: 2 mapping revisions"], change: (attempts) => { attempts[9]!.record.run!.requests[0]!.mapping_revision = "w"; } },
  { name: "an attempt with no record", change: (attempts) => { attempts.splice(5, 1); }, found: ["base trial_passage 1: no record"] },
  { name: "a later attempt of one variant only", change: (attempts) => { attempts.push(attemptOf(LIGHTHOUSE, "base", 2)); },
    found: Object.keys(VARIANTS).flatMap((variant) => CASES.map(({ id }) => `${variant} ${id} 2: no record`)).slice(1) },
  { name: "a case with no record", change: (attempts) => { attempts.splice(5, 5); }, found: Object.keys(VARIANTS).map((variant) => `${variant} trial_passage 1: no record`) },
];

test.each(differences)("the comparison names a pair that does not compare: $name", ({ change, found }) => {
  const attempts = firstAttempts();
  change(attempts);

  assert.deepEqual(variantDifferences(CASES, attempts).map(differenceLine), found);
});

test("the median is between the two middle values, and the 90th percentile is a value of the list", () => {
  assert.deepEqual([spreadOf([]), spreadOf([4, null, 1, 3, 2]), spreadOf(Array.from({ length: 20 }, (_, index) => index + 1))],
    [{ count: 0, median: null, p90: null, max: null }, { count: 4, median: 2.5, p90: 4, max: 4 }, { count: 20, median: 10.5, p90: 18, max: 20 }]);
});

const call = (step: number, name: string, more: Partial<ToolCall> = {}): ToolCall =>
  ({ step, function_name: name, state: "settled", refusal: null, arguments: {}, result_text: null, work_note: null, ...more });
const readOf = (step: number, chapter: number, state = "settled") => call(step, "read_chapter", { arguments: { chapter }, state });
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const subrunOf = (requests: SentRequest[], calls: ToolCall[], parent = "run"): OtherRun =>
  ({ run_id: "other", kind: "subrun", parent_run_id: parent, status: "completed", requests, tool_calls: calls });
/** The costs of one Run with these requests and calls. */
const costsWith = (requests: SentRequest[], calls: ToolCall[], others: OtherRun[] = []) => {
  const attempt = attemptOf(LIGHTHOUSE, "base");
  Object.assign(attempt.record.run!, { requests, tool_calls: calls });
  attempt.record.other_runs = others;
  return costsOf(CASES, [attempt]);
};

test("the costs of a variant come from the records, and a refused attempt has only its own tokens", () => {
  const attempt = attemptOf(LIGHTHOUSE, "base");
  Object.assign(attempt.record.run!, { requests: [request(0, 1, 1000), request(1, 5, 1400, { cached_input_tokens: null }), request(2, 12, 2000)],
    tool_calls: [readOf(0, 1), call(1, "propose_edit", { state: "refused" })] });
  const costs = costsOf(CASES, [attempt, { ...attemptOf(LIGHTHOUSE, "base"), refused: true }]);

  assert.deepEqual([costs.runs, costs.refused_attempts, costs.tokens_of_refused_attempts, costs.refused_calls], [1, 1, 1100, 1]);
  assert.deepEqual(costs.mean_of_a_run, { requests: 3, tool_calls: 2, lookups: 1, input_tokens: 4400, cached_input_tokens: 100, output_tokens: 300 });
  assert.deepEqual([costs.plan_units, costs.requests_with_no_cache_report, costs.commits, costs.mapping_revisions], [1.175, 1, ["commit-base"], ["v"]]);
  // The last request goes to the end of the Run, after 30 seconds.
  assert.deepEqual(costs.request_with_its_tools_milliseconds, { count: 3, median: 7_000, p90: 18_000, max: 18_000 });
});

test("a repeated request and a request with no reported usage are visible, and a Retrieve needs no usage", () => {
  const unknown = { usage: { kind: "unknown" }, cached_input_tokens: null };
  const costs = costsWith([request(0, 1, 1000, { role: "rejected_create", rejection: "continuation_expired", ...unknown }), request(0, 2, 1000),
    request(0, 3, 0, { role: "retrieval", ...unknown })], []);

  assert.deepEqual([costs.requests_by_role, costs.rejected_requests, costs.requests_with_no_reported_usage, costs.requests_with_no_cache_report],
    [{ decision: 1, rejected_create: 1, retrieval: 1 }, 1, 1, 1]);
});

const paragraphs: { name: string; requests: SentRequest[]; status?: string; found: (number | null)[] }[] = [
  { name: "a text beside an early call is no answer", found: [null, 20_000],
    requests: [request(0, 1, 1, { first_paragraph_at: { message: at(2) } }), request(1, 9, 1, { first_paragraph_at: { message: at(20) } })] },
  { name: "a refused suggestion is no text for the manuscript", found: [15_000, null],
    requests: [request(0, 1, 1, { first_paragraph_at: { change: at(3) } }), request(1, 9, 1, { first_paragraph_at: { change: at(15) }, suggested: true }),
      request(2, 16, 1, { first_paragraph_at: { change: at(18) }, suggested: true })] },
  { name: "a repeated last request", found: [null, 12_000],
    requests: [request(0, 1, 1, { role: "rejected_create" }), request(0, 2, 1, { first_paragraph_at: { message: at(12) } })] },
  { name: "the summary of a compaction is no answer", found: [null, 14_000],
    requests: [request(0, 1, 1), request(1, 9, 1, { role: "compaction", first_paragraph_at: { message: at(10) } }), request(1, 11, 1, { first_paragraph_at: { message: at(14) } })] },
  { name: "a Run that stopped has no answer", status: "cancelled", found: [null, null], requests: [request(0, 1, 1, { first_paragraph_at: { message: at(2) } })] },
];

test.each(paragraphs)("the first paragraph follows the rule of the Agent Trace: $name", ({ requests, status = "completed", found }) => {
  const attempt = attemptOf(LIGHTHOUSE, "base");
  Object.assign(attempt.record.run!, { requests, status });
  const costs = costsOf(CASES, [attempt]);

  assert.deepEqual([costs.first_paragraph_of_a_text.median, costs.first_paragraph_of_a_message.median], found);
});

// Chapter 1 is necessary, Chapter 6 is the Current Chapter, and Chapter 3 is not necessary.
const reads: { name: string; requests: SentRequest[]; calls: ToolCall[]; others?: OtherRun[]; found: number[] }[] = [
  { name: "only the step with Chapter 3", requests: [request(0, 1, 1000), request(1, 5, 1400), request(2, 12, 2000)],
    calls: [readOf(0, 1), readOf(1, 6), readOf(1, 3), readOf(2, 5, "refused")], found: [1, 1, 0, 7_000, 600] },
  { name: "a rejected request and its successor in one step", calls: [readOf(1, 3)], found: [1, 1, 0, 5_000, 3_000],
    requests: [request(0, 1, 1000), request(1, 4, 1000, { role: "rejected_create", usage: { kind: "unknown" } }), request(1, 5, 9000, { role: "successor" }), request(2, 10, 12_000)] },
  { name: "a next request with no reported usage", calls: [readOf(0, 3)], found: [1, 1, 1, 0, 0],
    requests: [request(0, 1, 1000), request(1, 5, 0, { usage: { kind: "unknown" } })] },
  { name: "a read in the last step", calls: [readOf(0, 3)], requests: [request(0, 1, 1000)], found: [1, 1, 1, 0, 0] },
  { name: "a read of a Subrun", calls: [], requests: [request(0, 1, 1000)], found: [1, 1, 0, 2_000, 500],
    others: [subrunOf([request(0, 2, 100), request(1, 4, 600)], [readOf(0, 3)]), subrunOf([request(0, 2, 100)], [readOf(0, 3)], "earlier")] },
];

test.each(reads)("the cost of a read that is not necessary: $name", ({ requests, calls, others, found }) => {
  const costs = costsWith(requests, calls, others);

  assert.deepEqual([costs.runs_with_unnecessary_reads, costs.unnecessary_read_steps, costs.unnecessary_read_steps_with_no_known_cost,
    costs.unnecessary_read_milliseconds, costs.unnecessary_read_input_tokens], found);
});

test("the scores keep a contradiction, an omission, a right silence, and a check with no result apart", () => {
  const records = [1, 2, 3, 4].map((attempt) => recordOf(TRIAL, "base", "信从门缝里塞进来，是佟先生。", attempt));
  records[2]!.run!.draft = { answer: null, candidates: [] };
  const scores = scoresOf(CASES, records, [
    { case: "trial_passage", attempt: 1, check: "in_the_answer", verdict: "silent" }, { case: "trial_passage", attempt: 2, check: "in_the_answer", verdict: "meets" },
    { case: "trial_passage", attempt: 1, check: "letter_writer", verdict: "breaks", quote: "是佟先生" }, { case: "trial_passage", attempt: 2, check: "letter_writer", verdict: "silent" },
    { case: "trial_passage", attempt: 1, check: "who_at_the_window", verdict: "silent" }, { case: "trial_passage", attempt: 2, check: "who_at_the_window", verdict: "breaks", quote: "佟先生" },
    { case: "trial_passage", attempt: 4, check: "who_at_the_window", verdict: "breaks", quote: "佟先生" }], ({ attempt }) => attempt === 4);

  assert.deepEqual(scores, { facts: { failed: 0, judged: 1 }, omissions: { failed: 1, judged: 2 }, left_open: { failed: 1, judged: 2 },
    justified_silence: { silent: 1, judged: 2 },
    later_fact: { failed: 0, judged: 0 }, prohibited_reveal: { failed: 1, judged: 2 }, character_knowledge: { failed: 0, judged: 0 },
    no_result: { missing_source: 0, not_compared: 3, no_draft: 3, not_judged: 0 } });
  assert.deepEqual(Object.keys(scoresOf(CASES, [], [], () => false)), Object.keys(scores));
});

test("a draft says if it is a suggestion for the manuscript or a text in the conversation, and a draft with no new text is no draft", () => {
  const record = recordOf(LIGHTHOUSE, "base", "他看见了海。");
  const [candidate] = record.run!.draft.candidates;
  const withDraft = (draft: Partial<NonNullable<AttemptRecord["run"]>["draft"]>) => draftOf({ ...record, run: { ...record.run!, draft: { answer: "只有答复。", candidates: [], ...draft } } }, 6);
  const suggestion = (text: string) => ({ place: "manuscript", text });

  assert.deepEqual([draftOf(record, 6), withDraft({ candidates: [{ ...candidate!, text: "他停下来，歇了一会儿。" }] }), withDraft({ candidates: [{ chapter: 5, block: 1, text: "信来了。" }] }),
    withDraft({}), withDraft({ answer: null }), withDraft({ answer: " " }), draftOf({ ...record, run: null }, 6)],
  [suggestion("他看见了海。"), suggestion("他停下来，歇了一会儿。"), suggestion("（放在第5章）\n信来了。"), { place: "conversation", text: "只有答复。" }, null, null, null]);
});

test("a page shows the Chapters that the case names, up to the place of the draft", () => {
  const cases = [...CONTINUATION_CASES, ...LONG_CASES].filter(({ comparison }) => comparison !== undefined);
  const { pages } = blindSheet(cases, cases.flatMap((each) => Object.keys(VARIANTS).map((variant) => attemptOf(each, variant))), last);
  const shown = Object.fromEntries(pages.map(({ before }, index) => [cases[index]!.id, before.match(/^第\d+章/gmu)!.map((each) => Number.parseInt(each.slice(1), 10))]));

  assert.deepEqual([shown.recap_open_ends, shown.long_closed_scene, shown.trial_passage, shown.long_old_promise], [[1, 2, 3, 4, 5], [300], [1, 2, 3], [299, 300]]);
  const rewrite = cases.find(({ id }) => id === "rewrite_before_the_reveal")!;
  const { blocks } = rewrite.writer.volumes[0]!.chapters[1]!;
  const { before } = pages[cases.indexOf(rewrite)]!;
  assert.deepEqual([before.endsWith(blocks[1]!), before.includes(blocks[2]!)], [true, false]);
});

test("the sheet has each first draft one time, in the order of the key, and no variant, no attempt, and no cost", () => {
  const attempts = [...firstAttempts(), attemptOf(LIGHTHOUSE, "base", 2), { ...attemptOf(LIGHTHOUSE, "base"), refused: true }];
  const { key, pages, drafts } = blindSheet(CASES, attempts, () => 0);
  const html = sheetHtml(pages);

  assert.equal(drafts.length, 11);
  for (const [index, page] of key.pages.entries()) {
    const named = Object.entries(page.letters).map(([letter, name]) => [letter, key.drafts[name]!] as const);
    assert.deepEqual(named.map(([, { variant }]) => variant).sort(), Object.keys(VARIANTS).sort());
    assert.notDeepEqual(named.map(([, { variant }]) => variant), Object.keys(VARIANTS));
    for (const [letter, { variant, attempt, case: id }] of named) {
      const { record } = attempts.find((each) => each.variant === variant && each.record.case === id && each.record.attempt === attempt)!;
      assert.deepEqual(pages[index]!.drafts[letter as "A"], draftOf(record, CASES[index]!.writer.position.chapter));
      assert.equal(html.split(pages[index]!.drafts[letter as "A"]!.text).length, 2);
    }
  }
  const shown = JSON.stringify(drafts) + html;
  assert.deepEqual([...Object.keys(VARIANTS), ...Object.values(TEXTS), "commit-", "mapping", "tokens"].filter((word) => new RegExp(`\\b${word}`, "u").test(shown)), []);
  assert.deepEqual(drafts.filter((draft) => "attempt" in draft), []);
});

/** The ratings of the two pages, with the places in the order of the variants. */
const ratingsOf = (key: Key, ...places: (number | null)[][]): Ratings => key.pages.map(({ letters }, index) => ({ page: index + 1,
  places: Object.fromEntries(Object.entries(letters).map(([letter, name]) => [letter, places[index]![Object.keys(VARIANTS).indexOf(key.drafts[name]!.variant)]!])) as Ratings[number]["places"] }));

test("the order of a page gives the four results against base, and a draft that the author would not use loses against one that they would", () => {
  const { key } = blindSheet(CASES, firstAttempts(), last);
  const ratings = ratingsOf(key, [2, 1, 2, 3, null], [null, null, 1, null, 5]);
  const { pairs, adopted } = pairResults(ratings, key, () => false);

  assert.deepEqual(pairs.map(({ result }) => result), ["variant", "equal", "base", "base", "neither", "variant", "neither", "variant"]);
  assert.deepEqual(Object.values(adopted), [1, 1, 2, 1, 1].map((count) => ({ adopted: count, drafts: 2 })));
  const different = (...names: string[]) => pairResults(ratings, key, (variant, id) => names.includes(variant) && id === LIGHTHOUSE.id);
  assert.deepEqual(different("lookup").pairs.slice(0, 4).map(({ result }) => result), ["variant", "not_comparable", "base", "base"]);
  assert.deepEqual(different("lookup").adopted.lookup, { adopted: 1, drafts: 1 });
  assert.deepEqual(different("base").pairs.slice(0, 5).map(({ result }) => result), [...Array<string>(4).fill("not_comparable"), "neither"]);
});

test.each([{ name: "a page with no rating", change: (ratings: Ratings) => { ratings.pop(); }, message: /the ratings are not complete: pages 2/u },
  { name: "a page with two ratings", change: (ratings: Ratings) => { ratings[1] = ratings[0]!; }, message: /the ratings are not complete: pages 1, 2/u },
  { name: "a draft with no place", change: (ratings: Ratings) => { delete (ratings[1]!.places as Partial<Ratings[number]["places"]>).C; }, message: /the ratings are not complete: pages 2/u },
  { name: "a place above 5", change: (ratings: Ratings) => { ratings[1]!.places.A = 6; }, message: /the ratings are not complete: pages 2/u },
  { name: "a page that the sheet does not have", change: (ratings: Ratings) => { ratings.push({ ...ratings[0]!, page: 3 }); }, message: /the sheet does not have the rated pages 3/u },
])("the pair results need complete ratings: $name", ({ change, message }) => {
  const { key } = blindSheet(CASES, firstAttempts(), last);
  const ratings = ratingsOf(key, [1, 2, 3, 4, 5], [1, 2, 3, 4, 5]);
  change(ratings);

  assert.throws(() => pairResults(ratings, key, () => false), message);
});

test("a sheet with other drafts does not show the marks of an earlier sheet", () => {
  const storeOf = (variant: string) => /const store = "([^"]+)"/u.exec(sheetHtml(blindSheet(CASES, [...firstAttempts().slice(1), { ...attemptOf(LIGHTHOUSE, variant), variant: "base" }], last).pages))![1];

  assert.equal(storeOf("base"), storeOf("base"));
  assert.notEqual(storeOf("base"), storeOf("review"));
});

let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "storyos-comparison-")); });
afterEach(() => rmSync(directory, { recursive: true }));

const COMPARED = [...CONTINUATION_CASES, ...LONG_CASES].filter(({ comparison }) => comparison !== undefined);
const command = (name: string, ...options: string[]) => { const lines: string[] = []; compareContinuation([name, directory, ...options], (line) => lines.push(line)); return lines; };
const writeText = (name: string, value: unknown) => writeFileSync(join(directory, name), JSON.stringify(value));
const readText = (name: string) => JSON.parse(readFileSync(join(directory, name), "utf8")) as unknown;
/** Writes attempt 1 of each case and each variant. `scene` has the request text of `lookup` in `trial_passage`. */
function writeRecords(): void {
  for (const variant of Object.keys(VARIANTS)) {
    mkdirSync(join(directory, variant));
    for (const each of COMPARED) {
      const wrong = variant === "scene" && each === TRIAL;
      writeText(join(variant, `${each.id}-1.json`), { ...attemptOf(each, wrong ? "lookup" : variant).record, commit: `commit-${variant}` });
    }
  }
}

test("the command gives the drafts of a complete run to the author and to the judge, and it opens the key only after all ratings and judgments", () => {
  writeRecords();
  writeText(join("base", "trial_passage-1.refused-1.json"), attemptOf(TRIAL, "base").record);
  assert.match(command("sheet")[0]!, /^10 pages, 50 drafts, SHA-256 of key\.json [0-9a-f]{64}$/u);
  assert.throws(() => command("sheet"), /EEXIST/u);
  const wrong = "scene trial_passage 1: its request has the texts [lookup], not [scene]";
  const costs = command("costs");
  assert.deepEqual([costs.length, costs[0]], [6, wrong]);
  const { costs: { base, scene } } = readText("costs.json") as { costs: Record<"base" | "scene", ReturnType<typeof costsOf>> };
  assert.deepEqual([base.runs, base.refused_attempts, base.commits], [10, 1, ["commit-base"]]);
  // The attempt of `scene` that does not compare is in no score, so it is in no cost.
  assert.equal(scene.runs, 9);

  const key = readText("key.json") as Key;
  const ratings = ratingsOf(key, ...COMPARED.map(() => [1, 2, 3, 4, 5]));
  const judgments = Object.entries(key.drafts).map(([draft, { case: id }]) => ({ draft, went_on: 1,
    checks: COMPARED.find((each) => each.id === id)!.evaluator.checks.map(({ id: check }) => ({ check, verdict: "silent" })) }));
  const refuses = (rated: unknown, judged: unknown, message: RegExp) => {
    writeText("ratings.json", rated);
    writeText("judgments.json", judged);
    assert.throws(() => command("report"), message);
  };
  refuses(ratings.slice(1), judgments, /the ratings are not complete: pages 1/u);
  refuses(ratings, judgments.slice(1), /the judgments are not complete: D001/u);
  refuses(ratings, [...judgments, { draft: "D099", went_on: 0, checks: [] }], /the key does not have the judged drafts D099/u);
  refuses(ratings, [{ ...judgments[0]!, went_on: -1 }, ...judgments.slice(1)], /the judgments are not complete: D001/u);
  writeText(join("review", "trial_passage-2.json"), attemptOf(TRIAL, "review", 2).record);
  refuses(ratings, judgments, /the key does not have the records review trial_passage 2/u);
  rmSync(join(directory, "review", "trial_passage-2.json"));
  assert.equal(readdirSync(directory).includes("comparison.json"), false);

  writeText("judgments.json", judgments);
  const lines = command("report");
  assert.equal(lines[0], wrong);
  assert.deepEqual(lines.slice(6), [["scene", 9, 1], ["lookup", 10, 0], ["review", 10, 0], ["combined", 10, 0]].map(([variant, base, not]) =>
    `${variant} against base: variant 0, base ${base}, equal 0, neither 0, not_comparable ${not}`));
  const { adopted, scores } = readText("comparison.json") as { adopted: Record<string, unknown>; scores: Record<string, { no_result: { not_compared: number }; lookups_that_went_on: number; runs_with_a_lookup_that_went_on: number }> };
  assert.deepEqual([adopted.scene, adopted.base, scores.scene!.no_result.not_compared, scores.base!.no_result.not_compared], [{ adopted: 9, drafts: 9 }, { adopted: 10, drafts: 10 }, 3, 0]);
  // The two counts have the same Runs as the costs.
  assert.deepEqual(["scene", "base"].map((variant) => [scores[variant]!.lookups_that_went_on, scores[variant]!.runs_with_a_lookup_that_went_on]), [[9, 9], [10, 10]]);
  assert.equal(/\p{Script=Han}/u.test(JSON.stringify([readText("costs.json"), readText("comparison.json")])), false);
});

test("with no rating of the author, only the option opens the key, and the report has the scores and no number for a preference", () => {
  writeRecords();
  command("sheet");
  const key = readText("key.json") as Key;
  writeText("judgments.json", Object.entries(key.drafts).map(([draft, { case: id }]) => ({ draft, went_on: 1,
    checks: COMPARED.find((each) => each.id === id)!.evaluator.checks.map(({ id: check }) => ({ check, verdict: "silent" })) })));
  assert.throws(() => command("report"), /ratings\.json/u);
  writeText("ratings.json", null);
  assert.throws(() => command("report"), /the ratings are not a list/u);
  rmSync(join(directory, "ratings.json"));
  assert.equal(readdirSync(directory).includes("comparison.json"), false);

  const lines = command("report", "--not-rated");
  const { pairs, adopted, scores } = readText("comparison.json") as { pairs: unknown; adopted: unknown; scores: Record<string, { left_open: unknown }> };
  assert.deepEqual([pairs, adopted, scores.base!.left_open], ["not rated", "not rated", { failed: 0, judged: 10 }]);
  assert.deepEqual([lines.slice(1, 6).filter((line) => !line.endsWith(", adopted not rated")), lines.slice(6)],
    [[], ["scene", "lookup", "review", "combined"].map((variant) => `${variant} against base: not rated`)]);
  writeText("ratings.json", []);
  assert.throws(() => command("report", "--not-rated"), /--not-rated, and the sheet has ratings\.json/u);
});

test("the command names each attempt that has no record, and it refuses a record of a case that it does not compare", () => {
  writeRecords();
  rmSync(join(directory, "base", "trial_passage-1.json"));
  assert.ok(command("costs").includes("base trial_passage 1: no record"));
  assert.throws(() => command("sheet"), /trial_passage has no attempt 1 of each variant/u);
  writeText(join("base", "private_case-1.json"), { ...attemptOf(TRIAL, "base").record, case: "private_case" });
  for (const name of ["costs", "sheet", "report"]) assert.throws(() => command(name), /no case of the comparison: private_case/u);
});

test("the next command counts the records of the earlier ones, also of a refused attempt, and it goes on with each compared case that has no record", async () => {
  writeRecords();
  writeText(join("base", "trial_passage-1.refused-1.json"), attemptOf(TRIAL, "base").record);
  writeText("cases.json", [{ ...TRIAL, id: "private_case" }]);
  const run = (...limits: string[]) => replayContinuation(["run", directory, "--cases", join(directory, "cases.json"), ...Object.keys(VARIANTS).flatMap((variant) => ["--package", `${variant}=.`]), ...limits], () => undefined);

  await assert.rejects(run("--max-requests", "51"), /stopped before private_case attempt 1: 51 model requests, 56100 tokens/u);
  await assert.rejects(run("--max-tokens", "56100"), /stopped before private_case attempt 1: 51 model requests, 56100 tokens/u);
});

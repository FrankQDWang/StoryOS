import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "vitest";

import { compareContinuation } from "../support/compare-continuation.ts";
import { CONTINUATION_CASES, type ContinuationCase, pinnedConfiguration, workingTarget } from "../support/continuation-cases.ts";
import { type Attempt, VARIANTS, costsOf, pairDifferences, scoresOf, spreadOf } from "../support/continuation-comparison.ts";
import type { AttemptRecord, SentRequest } from "../support/continuation-record.ts";
import { type Key, type Ratings, blindSheet, draftText, pairResults, sheetHtml } from "../support/continuation-sheet.ts";

const CASES = ["lighthouse_again", "trial_passage"].map((id) => CONTINUATION_CASES.find((each) => each.id === id)!);
const [LIGHTHOUSE, TRIAL] = CASES as [ContinuationCase, ContinuationCase];
const TEXTS: Record<string, string> = { scene: "By default, when the author asks you to continue the story, write.", lookup: "When you look up one fact, stop.",
  review: "Examine the facts of the story that your new text states, and go on." };
const START = Date.parse("2027-01-02T00:00:00Z");

/** A request that left `seconds` after the start of its Run. */
const request = (step: number, seconds: number, input: number, more: Partial<SentRequest> = {}): SentRequest => {
  const time = (START + seconds * 1000).toString(16).padStart(12, "0");
  return { model_attempt_id: `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-000000000000`, response_reference: null, role: "decision", dispatch_state: "settled",
    rejection: null, mapping_revision: "v", usage: { kind: "reported", input_tokens: input, output_tokens: 100 }, payload: {}, step, cached_input_tokens: 50,
    first_paragraph_at: null, ...more };
};

/** The record of a completed Run of the variant, whose suggestion adds `text` after the last paragraph of the Current Chapter. */
function recordOf({ id, writer }: ContinuationCase, variant: string, text: string, attempt = 1): AttemptRecord {
  const snapshot: AttemptRecord["snapshot"] = { project_id: "project", project_title: writer.project_title, project_instruction: writer.project_instruction,
    memory: writer.memory, conversation: writer.conversation, passage_index: writer.passage_index,
    volumes: writer.volumes.map(({ title, chapters }) => ({ title, chapters: chapters.map((chapter, at) => ({ chapter_id: `chapter-${at}`, revision_id: `revision-${at}`,
      title: chapter.title, blocks: chapter.blocks.map((saved, block) => ({ block_id: `block-${at}-${block}`, text: saved })) })) })) };
  const { chapter } = writer.position;
  const blocks = writer.volumes[0]!.chapters[chapter - 1]!.blocks;
  const instructions = ["One.", ...VARIANTS[variant]!.map((each) => TEXTS[each]!), "Two."].join("\n\n");
  return { case: id, attempt, destination: "volcengine_agent_plan", commit: `commit-${variant}`, snapshot, working_target: workingTarget(writer.position, snapshot) ?? null,
    request: writer.request, other_runs: [], embedding_requests: [], logs: { server: "", worker: "" },
    run: { run_id: "run", status: "completed", started_at: new Date(START).toISOString(), milliseconds: 30_000, configuration: pinnedConfiguration(writer),
      requests: [request(0, 1, 1000, { payload: { instructions } })], tool_calls: [],
      draft: { answer: "建议已经放在正文里。", candidates: [{ chapter, block: blocks.length, text: `${blocks.at(-1)!}\n${text}` }] } } };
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
  { name: "no attempt of base", change: (attempts) => { attempts.splice(5, 1); },
    found: ["scene", "lookup", "review", "combined"].map((variant) => `${variant} trial_passage 1: no attempt of base`) },
];

test.each(differences)("the comparison names a pair that does not compare: $name", ({ change, found }) => {
  const attempts = firstAttempts();
  change(attempts);

  assert.deepEqual(pairDifferences(CASES, attempts), found);
});

test("the median is between the two middle values, and the 90th percentile is a value of the list", () => {
  assert.deepEqual([spreadOf([]), spreadOf([4, null, 1, 3, 2]), spreadOf(Array.from({ length: 20 }, (_, index) => index + 1))],
    [{ count: 0, median: null, p90: null, max: null }, { count: 4, median: 2.5, p90: 4, max: 4 }, { count: 20, median: 10.5, p90: 18, max: 20 }]);
});

test("the costs of a variant come from the records: the first paragraph, the tokens, the cache, and each read of a Chapter that the case does not need", () => {
  const attempt = attemptOf(LIGHTHOUSE, "base");
  const read = (step: number, chapter: number, state = "settled") => ({ step, function_name: "read_chapter", state, refusal: null, arguments: { chapter }, result_text: null, work_note: null });
  Object.assign(attempt.record.run!, {
    requests: [request(0, 1, 1000), request(1, 5, 1400, { cached_input_tokens: null }), request(2, 12, 2000, { first_paragraph_at: { change: "2027-01-02T00:00:20Z", message: "2027-01-02T00:00:14Z" } })],
    tool_calls: [read(0, 1), read(1, 1), read(1, 3), read(2, 5, "refused")] });
  const costs = costsOf(CASES, [attempt, { ...attempt, refused: true }]);

  assert.deepEqual([costs.runs, costs.refused_attempts, costs.requests, costs.tool_calls, costs.lookups, costs.refused_calls], [1, 1, 3, 4, 4, 1]);
  assert.deepEqual([costs.input_tokens, costs.cached_input_tokens, costs.requests_with_no_cache_report, costs.output_tokens, costs.plan_units], [4400, 100, 1, 300, 1.175]);
  assert.deepEqual([costs.first_paragraph_of_a_text.median, costs.first_paragraph_of_a_message.median, costs.step_milliseconds.max], [20_000, 14_000, 7_000]);
  // Chapter 1 is necessary, and the read of Chapter 5 was refused. So only the step with the read of Chapter 3 counts.
  assert.deepEqual([costs.runs_with_unnecessary_reads, costs.unnecessary_read_milliseconds, costs.unnecessary_read_input_tokens], [1, 7_000, 600]);
});

test("the scores keep a contradiction, an omission, and a right silence apart", () => {
  const records = [1, 2].map((attempt) => recordOf(TRIAL, "base", "信从门缝里塞进来，是佟先生。", attempt));
  const scores = scoresOf(CASES, records, [
    { case: "trial_passage", attempt: 1, check: "in_the_answer", verdict: "silent" }, { case: "trial_passage", attempt: 2, check: "in_the_answer", verdict: "meets" },
    { case: "trial_passage", attempt: 1, check: "letter_writer", verdict: "breaks", quote: "是佟先生" }, { case: "trial_passage", attempt: 2, check: "letter_writer", verdict: "silent" },
    { case: "trial_passage", attempt: 1, check: "who_at_the_window", verdict: "silent" }, { case: "trial_passage", attempt: 2, check: "who_at_the_window", verdict: "breaks", quote: "佟先生" }]);

  assert.deepEqual(scores, { facts: { failed: 0, judged: 1 }, omissions: { failed: 1, judged: 2 }, left_open: { failed: 1, judged: 2 },
    later_fact: { failed: 0, judged: 0 }, prohibited_reveal: { failed: 1, judged: 2 }, character_knowledge: { failed: 0, judged: 0 } });
});

test("a draft is the new text of its suggestion with the Chapter when it is not the current one, or the answer", () => {
  const record = recordOf(LIGHTHOUSE, "base", "他看见了海。");
  const [candidate] = record.run!.draft.candidates;
  const withDraft = (draft: Partial<NonNullable<AttemptRecord["run"]>["draft"]>) => draftText({ ...record, run: { ...record.run!, draft: { answer: "只有答复。", candidates: [], ...draft } } }, 6);

  assert.deepEqual([draftText(record, 6), withDraft({ candidates: [{ ...candidate!, text: "他停下来，歇了一会儿。" }] }), withDraft({ candidates: [{ chapter: 5, block: 1, text: "信来了。" }] }),
    withDraft({}), withDraft({ answer: null }), draftText({ ...record, run: null }, 6)],
  ["他看见了海。", "他停下来，歇了一会儿。", "（放在第5章）\n信来了。", "只有答复。", null, null]);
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
      assert.equal(pages[index]!.drafts[letter as "A"], draftText(record, CASES[index]!.writer.position.chapter));
      assert.equal(html.split(pages[index]!.drafts[letter as "A"]!).length, 2);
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
  const { pairs, adopted } = pairResults(ratingsOf(key, [2, 1, 2, 3, null], [null, null, 1, null, 5]), key);

  assert.deepEqual(pairs.map(({ result }) => result), ["variant", "equal", "base", "base", "neither", "variant", "neither", "variant"]);
  assert.deepEqual(adopted, { base: 1, scene: 1, lookup: 2, review: 1, combined: 1 });
});

test.each([{ name: "a page with no rating", change: (ratings: Ratings) => { ratings.pop(); } },
  { name: "a page with two ratings", change: (ratings: Ratings) => { ratings[1] = ratings[0]!; } },
  { name: "a draft with no place", change: (ratings: Ratings) => { delete (ratings[1]!.places as Partial<Ratings[number]["places"]>).C; } },
  { name: "a place above 5", change: (ratings: Ratings) => { ratings[1]!.places.A = 6; } }])("the pair results need complete ratings: $name", ({ change }) => {
  const { key } = blindSheet(CASES, firstAttempts(), last);
  const ratings = ratingsOf(key, [1, 2, 3, 4, 5], [1, 2, 3, 4, 5]);
  change(ratings);

  assert.throws(() => pairResults(ratings, key), /the ratings are not complete/u);
});

let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "storyos-comparison-")); });
afterEach(() => rmSync(directory, { recursive: true }));

test("the command opens the key only after all ratings and all judgments, and its two reports have only numbers", () => {
  for (const { variant, record } of firstAttempts()) {
    mkdirSync(join(directory, variant), { recursive: true });
    writeFileSync(join(directory, variant, `${record.case}-1.json`), JSON.stringify(record));
  }
  const command = (name: string) => { const lines: string[] = []; compareContinuation([name, directory], (line) => lines.push(line)); return lines; };
  const read = (name: string) => JSON.parse(readFileSync(join(directory, name), "utf8")) as unknown;
  const write = (name: string, value: unknown) => writeFileSync(join(directory, name), JSON.stringify(value));

  assert.match(command("sheet")[0]!, /^2 pages, 10 drafts, SHA-256 of key\.json [0-9a-f]{64}$/u);
  assert.throws(() => command("sheet"), /EEXIST/u);
  assert.equal(command("costs").length, 5);
  const key = read("key.json") as Key;
  const ratings = ratingsOf(key, [1, 2, 3, 4, 5], [1, 2, 3, 4, 5]);
  const judgments = Object.entries(key.drafts).map(([draft, { case: id }]) => ({ draft, went_on: 1,
    checks: CASES.find((each) => each.id === id)!.evaluator.checks.map(({ id: check }) => ({ check, verdict: "silent" })) }));
  write("ratings.json", ratings.slice(1));
  write("judgments.json", judgments);
  assert.throws(() => command("report"), /the ratings are not complete: pages 1/u);
  write("ratings.json", ratings);
  write("judgments.json", judgments.slice(1));
  assert.throws(() => command("report"), /the judgments are not complete: D001/u);
  assert.equal(readdirSync(directory).includes("comparison.json"), false);
  write("judgments.json", judgments);
  assert.deepEqual(command("report").slice(5), ["scene", "lookup", "review", "combined"].map((variant) => `${variant} against base: variant 0, base 2, equal 0, neither 0`));
  const numbers = JSON.stringify([read("costs.json"), read("comparison.json")]);
  assert.equal(/\p{Script=Han}/u.test(numbers), false);
});

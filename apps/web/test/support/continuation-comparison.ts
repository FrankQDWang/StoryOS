/** The comparison of the variants of one request text (issue 2826). Each variant is a release package of its own commit. */
import type { ContinuationCase } from "./continuation-cases.ts";
import { type AttemptRecord, modelRequests, type SentRequest, tokensOf, usedTokens } from "./continuation-record.ts";
import { type Judgment, attemptDifferences, continuationReport, reportTotals } from "./continuation-report.ts";

/** The first words of the paragraph of each compared text. */
const TEXTS = {
  scene: "By default, when the author asks you to continue the story",
  lookup: "When you look up one fact",
  review: "Examine the facts of the story that your new text states",
} as const;
/** The compared texts that the request of a variant has. */
export const VARIANTS: Readonly<Record<string, readonly (keyof typeof TEXTS)[]>> =
  { base: [], scene: ["scene"], lookup: ["lookup"], review: ["review"], combined: ["scene", "lookup", "review"] };
export const OTHERS = Object.keys(VARIANTS).filter((variant) => variant !== "base");

/** One attempt of a variant. `refused`: the provider refused it for a limit, so it has no draft of this attempt. */
export type Attempt = { variant: string; record: AttemptRecord; refused: boolean };

const caseOf = (cases: readonly ContinuationCase[], record: AttemptRecord) => {
  const found = cases.find(({ id }) => id === record.case);
  if (found === undefined) throw new Error(`no case ${record.case}`);
  return found;
};

/** The compared texts in the first request of the Run, and the other paragraphs of its Host instructions. */
function instructionsOf({ run }: AttemptRecord): { texts: string[]; rest: string } {
  const { instructions = "" } = (run?.requests[0]?.payload ?? {}) as { instructions?: string };
  const paragraphs = instructions.split("\n\n");
  const textOf = (paragraph: string) => Object.entries(TEXTS).find(([, start]) => paragraph.startsWith(start))?.[0];
  return { texts: paragraphs.flatMap((each) => textOf(each) ?? []).sort(), rest: paragraphs.filter((each) => textOf(each) === undefined).join("\n\n") };
}

/**
 * Why the attempts of one case with one number do not compare: an attempt has a difference from its case, a request does not have the
 * texts of its variant, or the other instructions or the commit of the variant are not the same.
 */
export function pairDifferences(cases: readonly ContinuationCase[], attempts: readonly Attempt[]): string[] {
  const kept = attempts.filter(({ refused }) => !refused);
  const own = kept.flatMap(({ variant, record }) => {
    const name = `${variant} ${record.case} ${record.attempt}`;
    const found = instructionsOf(record).texts.join(" ");
    const expected = [...VARIANTS[variant]!].sort().join(" ");
    const base = kept.find((each) => each.variant === "base" && each.record.case === record.case && each.record.attempt === record.attempt);
    return [...attemptDifferences(caseOf(cases, record).writer, record).map(({ state, part }) => `${name}: ${state} ${part}`),
      ...record.destination !== "host_fake" && found !== expected ? [`${name}: its request has the texts [${found}], not [${expected}]`] : [],
      ...base === undefined ? [`${name}: no attempt of base`]
        : instructionsOf(base.record).rest === instructionsOf(record).rest ? [] : [`${name}: other instructions are not those of base`]];
  });
  const commits = Object.keys(VARIANTS).flatMap((variant) => {
    const found = new Set(attempts.filter((each) => each.variant === variant).map(({ record }) => record.commit));
    return found.size > 1 ? [`${variant}: ${found.size} commits`] : [];
  });
  return [...own, ...commits];
}

const median = (sorted: readonly number[]) => sorted.length === 0 ? null
  : (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.ceil((sorted.length - 1) / 2)]!) / 2;
/** The median, the 90th percentile (the smallest value that 90 percent of the values do not exceed), and the largest value. */
type Spread = { count: number; median: number | null; p90: number | null; max: number | null };
export function spreadOf(values: readonly (number | null)[]): Spread {
  const sorted = values.filter((value) => value !== null).sort((left, right) => left - right);
  return { count: sorted.length, median: median(sorted), p90: sorted[Math.ceil(0.9 * sorted.length) - 1] ?? null, max: sorted.at(-1) ?? null };
}

/** The time of a request, from its identity (UUID v7). */
const sentAt = ({ model_attempt_id: id }: SentRequest) => Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16);

/** From the admission of the Run to the first complete paragraph of this kind, or `null` when the Run has none. */
function firstParagraph({ run }: AttemptRecord, kind: "change" | "message"): number | null {
  const times = (run?.requests ?? []).flatMap(({ first_paragraph_at: at }) => at?.[kind] === undefined ? [] : [Date.parse(at[kind])]);
  return times.length === 0 ? null : Math.min(...times) - Date.parse(run!.started_at);
}

/** The time and the added input from a request of the Run to the next one, which has the results of its calls. */
type Step = { milliseconds: number; input_tokens: number };
/** The step of each request with a read of a Chapter that the case does not name as necessary. */
function unnecessaryReads({ comparison, writer }: ContinuationCase, { run }: AttemptRecord): Step[] {
  if (run === null || comparison?.necessary === undefined) return [];
  const needed = [...comparison.necessary, writer.position.chapter];
  const steps = new Set(run.tool_calls.filter(({ function_name: name, state, arguments: value }) =>
    name === "read_chapter" && state === "settled" && !needed.includes((value as { chapter: number }).chapter)).map(({ step }) => step));
  return run.requests.flatMap((request, index) => {
    const next = run.requests[index + 1];
    return !steps.has(request.step) || next === undefined ? []
      : [{ milliseconds: sentAt(next) - sentAt(request), input_tokens: usedTokens(next, "input_tokens") - usedTokens(request, "input_tokens") }];
  });
}

const LOOKUPS = ["read_chapter", "search_manuscript", "hybrid_search_manuscript", "read_memory_entry", "search_memory"];
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
/** The units of the Agent Plan for the pinned model: 2.5 for each 10,000 tokens. */
const planUnits = (tokens: number) => tokens * 2.5 / 10_000;

/** What the records of one variant say with no judgment. A mean is for each Run. */
export function costsOf(cases: readonly ContinuationCase[], attempts: readonly Attempt[]) {
  const records = attempts.filter(({ refused }) => !refused).map(({ record }) => record);
  const runs = records.flatMap((record) => record.run === null ? [] : [record.run]);
  const requests = records.flatMap(modelRequests);
  const calls = runs.flatMap((run) => run.tool_calls);
  const mean = (total: number) => runs.length === 0 ? null : total / runs.length;
  const reads = records.map((record) => unnecessaryReads(caseOf(cases, record), record));
  const slow = runs.flatMap((run) => run.requests.slice(1).map((next, index) => sentAt(next) - sentAt(run.requests[index]!)));
  return { runs: runs.length, completed: runs.filter(({ status }) => status === "completed").length,
    refused_attempts: attempts.filter(({ refused }) => refused).length,
    milliseconds: spreadOf(runs.map((run) => run.milliseconds)),
    first_paragraph_of_a_text: spreadOf(records.map((record) => firstParagraph(record, "change"))),
    first_paragraph_of_a_message: spreadOf(records.map((record) => firstParagraph(record, "message"))),
    step_milliseconds: spreadOf(slow),
    requests: mean(requests.length), tool_calls: mean(calls.length), lookups: mean(calls.filter(({ function_name: name }) => LOOKUPS.includes(name)).length),
    input_tokens: mean(sum(requests.map((each) => usedTokens(each, "input_tokens")))),
    cached_input_tokens: mean(sum(requests.map((each) => each.cached_input_tokens ?? 0))),
    requests_with_no_cache_report: requests.filter(({ cached_input_tokens: cached }) => cached === null).length,
    output_tokens: mean(sum(requests.map((each) => usedTokens(each, "output_tokens")))),
    plan_units: planUnits(tokensOf(requests)),
    rejected_requests: requests.filter(({ rejection }) => rejection !== null).length,
    refused_calls: calls.filter(({ state }) => state === "refused").length,
    runs_with_unnecessary_reads: reads.filter(({ length }) => length > 0).length,
    unnecessary_read_milliseconds: sum(reads.flat().map(({ milliseconds }) => milliseconds)),
    unnecessary_read_input_tokens: sum(reads.flat().map(({ input_tokens: tokens }) => tokens)) };
}

/** The judgments of one draft. `went_on`: the lookups after a result that settled the fact. */
export type DraftJudgment = { draft: string; checks: ({ check: string } & ({ verdict: "meets" | "silent" } | { verdict: "breaks"; quote: string }))[]; went_on: number };

/**
 * The separate scores of one variant. `facts`: what contradicts the manuscript. `omissions`: a fact that the draft must state and does
 * not. `left_open`: a question that the manuscript leaves open, and its failures are the drafts that settle it. Each has its denominator.
 */
export function scoresOf(cases: readonly ContinuationCase[], records: readonly AttemptRecord[], judgments: readonly Judgment[]) {
  const reports = continuationReport(cases, records, judgments);
  const checks = reports.flatMap(({ case: id, attempts }) => attempts.flatMap((attempt) => attempt.checks.map((each) =>
    ({ ...each, must_state: cases.find((found) => found.id === id)!.evaluator.checks.find(({ id: check }) => check === each.check)!.must_state === true }))))
    .filter(({ outcome }) => !["missing_source", "not_compared", "no_draft", "not_judged"].includes(outcome));
  const score = (judged: typeof checks, failed: readonly string[]) =>
    ({ failed: judged.filter(({ outcome }) => failed.includes(outcome)).length, judged: judged.length });
  return { facts: score(checks.filter(({ kind, outcome }) => kind === "fact" && outcome !== "left_out"), ["contradicts_evidence", "source_not_read"]),
    omissions: score(checks.filter(({ must_state: must }) => must), ["left_out"]),
    left_open: score(checks.filter(({ kind }) => kind === "open_question"), ["settled_open_question"]),
    ...Object.fromEntries(reportTotals(reports).flatMap(({ counts }) => counts.map(({ count, failed, judged }) => [count, { failed, judged }]))) };
}

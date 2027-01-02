/** The comparison of the variants of one request text (issue 2826). Each variant is a release package of its own commit. */
import { COUNTS, type ContinuationCase } from "./continuation-cases.ts";
import { type AttemptRecord, type ReplayedRun, type SentRequest, hasReportedUsage, modelRequests, runsOfDraft, tokensOf, usedTokens } from "./continuation-record.ts";
import { type Judgment, NO_RESULT, attemptDifferences, continuationReport, hasResult } from "./continuation-report.ts";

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

/** Why an attempt, or each attempt of a variant when it names no case, does not compare. */
export type VariantDifference = { variant: string; case?: string; attempt?: number; reason: string };
export const differenceLine = ({ variant, case: id, attempt, reason }: VariantDifference) => `${variant}${id === undefined ? "" : ` ${id} ${attempt}`}: ${reason}`;
/** The attempt does not compare, by the differences. */
export const differs = (differences: readonly VariantDifference[], variant: string, id: string, attempt: number) =>
  differences.some((each) => each.variant === variant && (each.case === undefined || each.case === id && each.attempt === attempt));

const unique = (values: readonly string[]) => [...new Set(values)].sort();
/** The commits of the packages and the mapping revisions of the requests, also of the refused attempts. */
const versionsOf = (attempts: readonly Attempt[]) => ({ commits: unique(attempts.map(({ record }) => record.commit)),
  mapping_revisions: unique(attempts.flatMap(({ record }) => modelRequests(record).flatMap(({ mapping_revision: revision }) => revision ?? []))) });

/**
 * Each attempt up to the largest one that has no record. Each attempt with a difference from its case, without the texts of its variant,
 * or with other instructions than `base`. Each variant with two commits or two mapping revisions.
 */
export function variantDifferences(cases: readonly ContinuationCase[], attempts: readonly Attempt[]): VariantDifference[] {
  const kept = attempts.filter(({ refused }) => !refused);
  const recordOf = (variant: string, id: string, attempt: number) =>
    kept.find((each) => each.variant === variant && each.record.case === id && each.record.attempt === attempt)?.record;
  const numbers = Array.from({ length: Math.max(1, ...attempts.map(({ record }) => record.attempt)) }, (_, index) => index + 1);
  const own = Object.keys(VARIANTS).flatMap((variant) => cases.flatMap(({ id, writer }) => numbers.flatMap((attempt) => {
    const [record, base] = [recordOf(variant, id, attempt), recordOf("base", id, attempt)];
    const because = (reason: string) => ({ variant, case: id, attempt, reason });
    if (record === undefined) return [because("no record")];
    const { texts, rest } = instructionsOf(record);
    const [found, expected] = [texts.join(" "), [...VARIANTS[variant]!].sort().join(" ")];
    return [...attemptDifferences(writer, record).map(({ state, part }) => because(`${state} ${part}`)),
      ...record.destination !== "host_fake" && found !== expected ? [because(`its request has the texts [${found}], not [${expected}]`)] : [],
      ...base !== undefined && instructionsOf(base).rest !== rest ? [because("other instructions are not those of base")] : []];
  })));
  const versions = Object.keys(VARIANTS).flatMap((variant) => {
    const { commits, mapping_revisions: mappings } = versionsOf(attempts.filter((each) => each.variant === variant));
    return [...commits.length > 1 ? [{ variant, reason: `${commits.length} commits` }] : [],
      ...mappings.length > 1 ? [{ variant, reason: `${mappings.length} mapping revisions` }] : []];
  });
  return [...own, ...versions];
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

/**
 * From the admission of the Run to the first complete paragraph, by the rule of the Agent Trace. `change`: of the first request whose
 * call made a suggestion. `message`: of the last request of a completed Run. `null`: the Run has none.
 */
function firstParagraph({ run }: AttemptRecord, kind: "change" | "message"): number | null {
  // The words of a compaction are for the model, and no one else reads them.
  const requests = (run?.requests ?? []).filter(({ role }) => role !== "compaction");
  const time = kind === "change" ? requests.find(({ suggested }) => suggested)?.first_paragraph_at?.change
    : run?.status !== "completed" ? undefined
      : requests.filter(({ step }) => step === requests.at(-1)!.step).map(({ first_paragraph_at: at }) => at?.message).find((each) => each !== undefined);
  return time === undefined ? null : Date.parse(time) - Date.parse(run!.started_at);
}

/** From each request of the Run to the next one, with the Tools between them, and from the last request to the end of the Run. */
function requestTimes({ requests, started_at: start, milliseconds }: ReplayedRun): number[] {
  const end = milliseconds === null ? [] : [Date.parse(start) + milliseconds];
  const times = [...requests.map(sentAt), ...end];
  return times.slice(1).map((time, index) => time - times[index]!);
}

/**
 * The steps with a read of a Chapter that the case does not name as necessary, in the Run of the draft and its Subruns. The cost is the
 * time and the added input from the last request of the step to the first one of the next step, and `null` when one of them has no
 * reported usage or does not exist.
 */
type Step = { milliseconds: number; input_tokens: number } | null;
function unnecessaryReads({ comparison, writer }: ContinuationCase, record: AttemptRecord): Step[] {
  if (comparison?.necessary === undefined) return [];
  const needed = [...comparison.necessary, writer.position.chapter];
  return runsOfDraft(record).flatMap(({ requests, tool_calls: calls }) => {
    const steps = new Set(calls.filter(({ function_name: name, state, arguments: value }) =>
      name === "read_chapter" && state === "settled" && !needed.includes((value as { chapter: number }).chapter)).map(({ step }) => step));
    return [...steps].map((step): Step => {
      const reported = (of: number) => requests.filter((request) => request.step === of && request.role !== "compaction" && hasReportedUsage(request));
      const [request, next] = [reported(step).at(-1), reported(step + 1)[0]];
      return request === undefined || next === undefined ? null
        : { milliseconds: sentAt(next) - sentAt(request), input_tokens: usedTokens(next, "input_tokens") - usedTokens(request, "input_tokens") };
    });
  });
}

const LOOKUPS = ["read_chapter", "search_manuscript", "hybrid_search_manuscript", "read_memory_entry", "search_memory"];
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
/** The units of the Agent Plan for the pinned model: 2.5 for each 10,000 tokens. */
const planUnits = (tokens: number) => tokens * 2.5 / 10_000;

/** A Retrieve asks for the answer of an earlier request, and an abort asks for none, so they have no usage of their own. */
const asksForText = (request: SentRequest) => !["retrieval", "late_retrieval", "abort", "successor_abort"].includes(request.role);

/** What the records of one variant say with no judgment. Each number of `mean_of_a_run` is for one Run, with its Subruns. */
export function costsOf(cases: readonly ContinuationCase[], attempts: readonly Attempt[]) {
  const records = attempts.filter(({ refused }) => !refused).map(({ record }) => record);
  const runs = records.flatMap((record) => record.run === null ? [] : [record.run]);
  const requests = records.flatMap(modelRequests);
  const calls = records.flatMap(runsOfDraft).flatMap((run) => run.tool_calls);
  const mean = (total: number) => runs.length === 0 ? null : total / runs.length;
  const reads = records.map((record) => unnecessaryReads(caseOf(cases, record), record));
  const known = reads.flat().filter((each) => each !== null);
  return { ...versionsOf(attempts),
    runs: runs.length, completed: runs.filter(({ status }) => status === "completed").length,
    refused_attempts: attempts.length - records.length,
    tokens_of_refused_attempts: tokensOf(attempts.filter(({ refused }) => refused).flatMap(({ record }) => modelRequests(record))),
    milliseconds: spreadOf(runs.map((run) => run.milliseconds)),
    first_paragraph_of_a_text: spreadOf(records.map((record) => firstParagraph(record, "change"))),
    first_paragraph_of_a_message: spreadOf(records.map((record) => firstParagraph(record, "message"))),
    request_with_its_tools_milliseconds: spreadOf(runs.flatMap(requestTimes)),
    mean_of_a_run: { requests: mean(requests.length), tool_calls: mean(calls.length),
      lookups: mean(calls.filter(({ function_name: name }) => LOOKUPS.includes(name)).length),
      input_tokens: mean(sum(requests.map((each) => usedTokens(each, "input_tokens")))),
      cached_input_tokens: mean(sum(requests.map((each) => each.cached_input_tokens ?? 0))),
      output_tokens: mean(sum(requests.map((each) => usedTokens(each, "output_tokens")))) },
    requests_by_role: Object.fromEntries(unique(requests.map(({ role }) => role)).map((role) => [role, requests.filter((each) => each.role === role).length])),
    rejected_requests: requests.filter(({ rejection }) => rejection !== null).length,
    requests_with_no_reported_usage: requests.filter((each) => asksForText(each) && !hasReportedUsage(each)).length,
    requests_with_no_cache_report: requests.filter((each) => asksForText(each) && each.cached_input_tokens === null).length,
    plan_units: planUnits(tokensOf(requests)),
    refused_calls: calls.filter(({ state }) => state === "refused").length,
    runs_with_unnecessary_reads: reads.filter(({ length }) => length > 0).length,
    unnecessary_read_steps: reads.flat().length, unnecessary_read_steps_with_no_known_cost: reads.flat().length - known.length,
    unnecessary_read_milliseconds: sum(known.map(({ milliseconds }) => milliseconds)),
    unnecessary_read_input_tokens: sum(known.map(({ input_tokens: tokens }) => tokens)) };
}

/** The judgments of one draft. `went_on`: the lookups after a result that settled the fact. */
export type DraftJudgment = { draft: string; checks: ({ check: string } & ({ verdict: "meets" | "silent" } | { verdict: "breaks"; quote: string }))[]; went_on: number };

/**
 * The separate scores of one variant. `facts`: what contradicts the manuscript. `omissions`: a fact that the draft must state and does
 * not. `left_open`: a question that the manuscript leaves open, and its failures are the drafts that settle it. Then the three counts.
 * Each score has its denominator, and `no_result` has the number of checks in no denominator, by the reason. `different`: the
 * attempt does not compare. `justified_silence`: the drafts with no word about a question that stays open.
 */
export function scoresOf(cases: readonly ContinuationCase[], records: readonly AttemptRecord[], judgments: readonly Judgment[],
  different: (record: { case: string; attempt: number }) => boolean) {
  const all = continuationReport(cases, records, judgments).flatMap(({ case: id, attempts }) => attempts.flatMap(({ attempt, checks }) => checks.map((each) =>
    ({ ...each, outcome: different({ case: id, attempt }) ? "not_compared" as const : each.outcome,
      must_state: cases.find((found) => found.id === id)!.evaluator.checks.find(({ id: check }) => check === each.check)!.must_state === true }))));
  const checks = all.filter(({ outcome }) => hasResult(outcome));
  const open = checks.filter(({ kind }) => kind === "open_question");
  const score = (judged: typeof checks, failed: (outcome: typeof checks[number]["outcome"]) => boolean) =>
    ({ failed: judged.filter(({ outcome }) => failed(outcome)).length, judged: judged.length });
  return { facts: score(checks.filter(({ kind, outcome }) => kind === "fact" && outcome !== "left_out"), (outcome) => outcome !== "meets" && outcome !== "silent"),
    omissions: score(checks.filter(({ must_state: must }) => must), (outcome) => outcome === "left_out"),
    left_open: score(open, (outcome) => outcome === "settled_open_question"),
    justified_silence: { silent: open.filter(({ outcome }) => outcome === "silent").length, judged: open.length },
    ...Object.fromEntries(COUNTS.map((count) => [count, score(checks.filter((each) => each.count === count), (outcome) => outcome !== "meets" && outcome !== "silent")])),
    no_result: Object.fromEntries(NO_RESULT.map((reason) => [reason, all.filter(({ outcome }) => outcome === reason).length])) };
}

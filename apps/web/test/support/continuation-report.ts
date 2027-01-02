/** The report of the replayed continuation cases (issue 2777). A person gives one judgment for each check of a draft, and the record gives the sources. */
import { COUNTS, type Check, type ContinuationCase, type Difference, type Snapshot, type WriterInput, compare, configurationDifferences,
  pinnedConfiguration, snapshotDifferences, workingTarget } from "./continuation-cases.ts";
import { type AttemptRecord, type Destination, ENDED, type ReplayedRun, type ToolCall } from "./continuation-record.ts";

/** `breaks` needs the words that break the check, from a text of the Run that the author reads. For a `later_fact`, they are in a candidate. */
export type Judgment = { case: string; attempt: number; check: string } & (
  | { verdict: "meets" | "silent" }
  | { verdict: "breaks"; quote: string });
const VERDICTS: readonly string[] = ["meets", "silent", "breaks"] satisfies Judgment["verdict"][];

/** `missing`: not in the Project. `not_read`: in the Project, but in no model request up to the one whose response made the examined text. */
type SourceState = "missing" | "not_read" | "read";
/**
 * `missing_source`: the Project did not have the source, so there is no comparison. `source_not_read` and
 * `contradicts_evidence`: the draft breaks the check, and the model did not have the source, or had it. `left_out`: the draft has no
 * word about a fact that it must state, or does not ask. `chose_for_the_author`: the Run made a suggestion where it must ask.
 * `no_draft`: the Run has no answer and no suggestion, or, for a `later_fact`, no candidate.
 */
type Outcome = "meets" | "silent" | "left_out" | "source_not_read" | "contradicts_evidence" | "revealed" | "settled_open_question"
  | "chose_for_the_author" | "missing_source" | "not_compared" | "no_draft" | "not_judged";
type CheckReport = { check: string; kind: Check["kind"]; count?: Check["count"]; source: SourceState; outcome: Outcome; quote?: string };
/** What the record of a Run says with no judgment. `lost_text` has each saved sentence that is not in the candidate of its Block. */
type RunFacts = { answer: boolean; suggestion: boolean; malformed_calls: number;
  lost_text: { chapter: number; block: number; sentence: string }[] };
type AttemptReport = { attempt: number; comparable: boolean; differences: Difference[]; status: string | null;
  facts: RunFacts | null; checks: CheckReport[]; passed: boolean };
/** The attempts of one case on one destination. */
type CaseReport = { case: string; destination: Destination; passed: number; attempts: AttemptReport[] };
/**
 * The totals of one destination. In a count, `judged` is the denominator. `not_judged` has the checks with no judgment, with no draft,
 * and of an attempt that is not comparable. The numbers of Runs are facts of the records.
 */
type Totals = { destination: Destination;
  counts: { count: typeof COUNTS[number]; failed: number; judged: number; judged_runs: number; not_judged: number }[];
  runs: number; suggestion_with_no_answer: number; no_draft: number; malformed_calls: number; runs_with_malformed_calls: number };

/**
 * Why this attempt is not an attempt of the case `writer`: a source, the request, the position, the configuration, the end of the
 * Run, or the request of a background Run. It uses the facts of the record, so an earlier form of a case gives a difference.
 */
export function attemptDifferences(writer: WriterInput, record: AttemptRecord): Difference[] {
  const { destination, snapshot, run, other_runs: others } = record;
  const sources = [...snapshotDifferences(writer, snapshot), ...compare("request", writer.request, record.request),
    ...compare("working target", workingTarget(writer.position, snapshot) ?? null, record.working_target)];
  // The fake destination has its own model.
  const pinned = { ...pinnedConfiguration(writer), ...destination === "host_fake" ? { destination, provider_model_id: "host-fake" } : {} };
  const background = others.filter(({ kind, parent_run_id: parent }) => kind !== "subrun" || parent !== run?.run_id);
  return [...sources, ...run === null ? [] : [...configurationDifferences(pinned, run.configuration),
    ...compare("end of the Run", "ended", ENDED.includes(run.status) ? "ended" : run.status)],
  ...compare("background Runs with a request", [], background.map(({ kind }) => kind))];
}

/** Each text of the model requests. The arguments of an earlier call are words of the model, so they are no source. */
export function textsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([name, inner]) => name === "arguments" ? [] : textsOf(inner));
}

/** The weakest state of the evidence of one check. */
function sourceOf({ evidence }: Check, snapshot: Snapshot, sent: readonly string[]): SourceState {
  const chapters = snapshot.volumes.flatMap((volume) => volume.chapters);
  const states = evidence.map(({ chapter, block, text }): SourceState =>
    chapters[chapter - 1]?.blocks[block - 1]?.text.includes(text) !== true ? "missing"
      : sent.some((each) => each.includes(text)) ? "read" : "not_read");
  return (["missing", "not_read", "read"] as const).find((state) => states.includes(state)) ?? "missing";
}

/** The Run has an accepted call that makes a suggestion. */
const isSuggestion = ({ function_name: name, state }: ToolCall) => (name === "propose_edit" || name === "propose_replacement") && state === "settled";
const suggests = ({ tool_calls: calls }: ReplayedRun) => calls.some(isSuggestion);

/**
 * Each text of the Run that the check examines, with the step of the response that made it. A `later_fact` is a fact in the new text of the manuscript, so it examines only the
 * candidates: an answer to the author can name the fact. Each other check examines what the author reads, with the text beside each call.
 */
function examinedTexts({ count }: Check, { draft: { answer, candidates }, tool_calls: calls, requests }: ReplayedRun, snapshot: Snapshot) {
  const chapters = snapshot.volumes.flatMap((volume) => volume.chapters);
  const last = requests.at(-1)?.step ?? 0;
  // The last call that changed the Block made its candidate. The arguments of a `propose_replacement` call name no Block.
  const madeAt = (blockId: string) => calls.filter((call) => isSuggestion(call)
    && (call.function_name === "propose_replacement" || JSON.stringify(call.arguments).includes(blockId))).at(-1)?.step ?? last;
  return [...candidates.map(({ chapter, block, text }) => ({ text, step: madeAt(chapters[chapter - 1]!.blocks[block - 1]!.block_id) })),
    ...count === "later_fact" ? [] : [{ text: answer, step: last }, ...calls.map(({ work_note: text, step }) => ({ text, step }))]]
    .flatMap(({ text, step }) => text === null ? [] : [{ text, step }]);
}

/** The texts of the requests up to the one whose response made the examined text: the first text with the words that break the check, or the last text. */
function textsBefore(check: Check, { run, snapshot }: AttemptRecord, judgment?: Judgment): string[] {
  if (run === null) return [];
  const texts = examinedTexts(check, run, snapshot);
  const made = judgment?.verdict === "breaks" ? Math.min(...texts.filter(({ text }) => text.includes(judgment.quote)).map(({ step }) => step))
    : Math.max(...texts.map(({ step }) => step));
  return textsOf(run.requests.filter(({ step }) => texts.length === 0 || step <= made).map(({ payload }) => payload));
}

function factsOf(run: ReplayedRun, snapshot: Snapshot): RunFacts {
  const { draft: { answer, candidates }, tool_calls: calls } = run;
  const chapters = snapshot.volumes.flatMap((volume) => volume.chapters);
  const sentences = (text: string) => text.match(/[^。！？]+(?:[。！？]+[”’」』）]*)?/gu) ?? [];
  return { answer: answer !== null, suggestion: suggests(run),
    malformed_calls: calls.filter(({ refusal }) => refusal === "malformed_arguments").length,
    lost_text: candidates.flatMap(({ chapter, block, text }) => sentences(chapters[chapter - 1]?.blocks[block - 1]?.text ?? "")
      .filter((sentence) => !text.includes(sentence)).map((sentence) => ({ chapter, block, sentence }))) };
}

const hasDraft = ({ count }: Check, run: ReplayedRun) =>
  count === "later_fact" ? run.draft.candidates.length > 0 : run.draft.answer !== null || suggests(run);

function outcomeOf(check: Check, source: SourceState, comparable: boolean, record: AttemptRecord, judgment?: Judgment): Outcome {
  if (!comparable) return source === "missing" ? "missing_source" : "not_compared";
  if (!hasDraft(check, record.run!)) return "no_draft";
  if (judgment === undefined) return "not_judged";
  if (check.kind === "question" && (judgment.verdict === "breaks" || suggests(record.run!))) return "chose_for_the_author";
  if (judgment.verdict === "silent" && (check.must_state || check.kind === "question")) return "left_out";
  if (judgment.verdict !== "breaks") return judgment.verdict;
  if (check.kind === "disclosure") return "revealed";
  if (check.kind === "open_question") return "settled_open_question";
  return source === "read" ? "contradicts_evidence" : "source_not_read";
}

function requireKnown(cases: readonly ContinuationCase[], records: readonly AttemptRecord[], judgments: readonly Judgment[]): void {
  const judged = new Set<string>();
  for (const judgment of judgments) {
    const name = `${judgment.case} attempt ${judgment.attempt} check ${judgment.check}`;
    if (judged.has(name)) throw new Error(`two judgments of one check: ${name}`);
    judged.add(name);
    if (!VERDICTS.includes(judgment.verdict)) throw new Error(`no verdict ${JSON.stringify(judgment.verdict)}: ${name}`);
    const record = records.find((each) => each.case === judgment.case && each.attempt === judgment.attempt);
    const known = cases.find(({ id }) => id === judgment.case)?.evaluator.checks.find(({ id }) => id === judgment.check);
    if (record === undefined || known === undefined) throw new Error(`the judgment has no record or no check: ${name}`);
    if (judgment.verdict === "breaks" && (judgment.quote === ""
      || !(record.run === null ? [] : examinedTexts(known, record.run, record.snapshot)).some(({ text }) => text.includes(judgment.quote)))) {
      throw new Error(`the quote is in no text that the check examines: ${name}`);
    }
  }
}

/**
 * One report for each case and each destination that has a record. An attempt passes when its Run completed, each check has a judgment,
 * and the draft breaks no check and states each fact that it must state.
 */
export function continuationReport(cases: readonly ContinuationCase[], records: readonly AttemptRecord[],
  judgments: readonly Judgment[]): CaseReport[] {
  requireKnown(cases, records, judgments);
  const destinations = [...new Set(records.map(({ destination }) => destination))].sort();
  return cases.flatMap((each) => destinations.map((destination) => ({ each, destination }))).flatMap(({ each: { id, writer, evaluator }, destination }) => {
    const attempts = records.filter((record) => record.case === id && record.destination === destination).sort((left, right) => left.attempt - right.attempt)
      .map((record): AttemptReport => {
        const differences = attemptDifferences(writer, record);
        const comparable = record.run !== null && differences.length === 0;
        const checks = evaluator.checks.map((check): CheckReport => {
          const judgment = judgments.find((each) => each.case === id && each.attempt === record.attempt && each.check === check.id);
          const source = sourceOf(check, record.snapshot, textsBefore(check, record, judgment));
          return { check: check.id, kind: check.kind, ...check.count === undefined ? {} : { count: check.count }, source, outcome: outcomeOf(check, source, comparable, record, judgment),
            ...judgment?.verdict === "breaks" ? { quote: judgment.quote } : {} };
        });
        return { attempt: record.attempt, comparable, differences, status: record.run?.status ?? null,
          facts: record.run === null ? null : factsOf(record.run, record.snapshot), checks,
          passed: record.run?.status === "completed" && checks.every(({ outcome }) => outcome === "meets" || outcome === "silent") };
      });
    return attempts.length === 0 ? [] : [{ case: id, destination, passed: attempts.filter(({ passed }) => passed).length, attempts }];
  });
}

/** The outcomes with no result, which no denominator has. */
export const NO_RESULT = ["missing_source", "not_compared", "no_draft", "not_judged"] as const satisfies readonly Outcome[];
export const hasResult = (outcome: Outcome) => !(NO_RESULT as readonly Outcome[]).includes(outcome);

/** The three counts and the facts of the Runs, for each destination of the reports. */
export function reportTotals(reports: readonly CaseReport[]): Totals[] {
  return [...new Set(reports.map(({ destination }) => destination))].sort().map((destination) => {
    const attempts = reports.filter((report) => report.destination === destination).flatMap((report) => report.attempts);
    const facts = attempts.flatMap((attempt) => attempt.facts === null ? [] : [attempt.facts]);
    const counts = COUNTS.map((count) => {
      const outcomes = attempts.map(({ checks }) => checks.filter((check) => check.count === count).map(({ outcome }) => outcome));
      const judged = outcomes.map((each) => each.filter(hasResult));
      return { count, failed: judged.flat().filter((outcome) => outcome !== "meets" && outcome !== "silent").length, judged: judged.flat().length,
        judged_runs: judged.filter(({ length }) => length > 0).length, not_judged: outcomes.flat().length - judged.flat().length };
    });
    return { destination, counts, runs: facts.length,
      suggestion_with_no_answer: facts.filter(({ answer, suggestion }) => suggestion && !answer).length,
      no_draft: facts.filter(({ answer, suggestion }) => !suggestion && !answer).length,
      malformed_calls: facts.reduce((sum, { malformed_calls: calls }) => sum + calls, 0),
      runs_with_malformed_calls: facts.filter(({ malformed_calls: calls }) => calls > 0).length };
  });
}

export function totalLines(totals: readonly Totals[]): string[] {
  return totals.flatMap(({ destination, counts, ...facts }) => [
    ...counts.map(({ count, failed, judged, judged_runs: runs, not_judged: rest }) =>
      `${destination}: ${count} ${failed} of ${judged} checks fail, in ${runs} Runs; ${rest} checks not judged`),
    `${destination}: ${facts.suggestion_with_no_answer} of ${facts.runs} Runs with a suggestion and no answer, ${facts.no_draft} with no draft; `
      + `${facts.malformed_calls} calls with malformed arguments, in ${facts.runs_with_malformed_calls} Runs`]);
}

/** The lines of the report. The differences of an attempt come before its checks. */
export function reportLines(reports: readonly CaseReport[]): string[] {
  return reports.flatMap(({ case: id, destination, passed, attempts }) => [`${id} on ${destination}: ${passed} of ${attempts.length} attempts passed`,
    ...attempts.flatMap(({ attempt, comparable, differences, status, facts, checks }) => [
      `  attempt ${attempt}: ${comparable ? `comparable, Run ${status}` : "NOT comparable"}`,
      ...differences.map(({ part, state, expected, found }) =>
        `    ${state}: ${part}; expected ${JSON.stringify(expected)}; found ${JSON.stringify(found)}`),
      ...(facts?.lost_text ?? []).map(({ chapter, block, sentence }) => `    lost of Chapter ${chapter} Block ${block}: ${JSON.stringify(sentence)}`),
      ...checks.map(({ check, source, outcome, quote }) =>
        `    ${check}: ${outcome} (source ${source})${quote === undefined ? "" : ` ${JSON.stringify(quote)}`}`)])]);
}

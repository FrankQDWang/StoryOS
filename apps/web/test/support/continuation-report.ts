/** The report of the replayed continuation cases (issue 2777). A person gives one judgment for each check of a draft, and the record gives the sources. */
import { type Check, type ContinuationCase, type Difference, type Snapshot, type WriterInput, compare, configurationDifferences,
  pinnedConfiguration, snapshotDifferences, workingTarget } from "./continuation-cases.ts";
import { type AttemptRecord, type Destination, ENDED, type ReplayedRun } from "./continuation-record.ts";

/** `breaks` needs the words that break the check, from a text of the Run that the author reads. */
export type Judgment = { case: string; attempt: number; check: string } & (
  | { verdict: "meets" | "silent" }
  | { verdict: "breaks"; quote: string });
const VERDICTS: readonly string[] = ["meets", "silent", "breaks"] satisfies Judgment["verdict"][];

/** `missing`: not in the Project. `not_read`: in the Project, but in no model request of the Run. */
export type SourceState = "missing" | "not_read" | "read";
/**
 * `missing_source`: the Project did not have the source, so there is no comparison. `source_not_read` and
 * `contradicts_evidence`: the draft breaks the check, and the model did not have the source, or had it. `left_out`: the draft has no
 * word about a fact that it must state, or does not ask. `chose_for_the_author`: the Run made a suggestion where it must ask.
 */
export type Outcome = "meets" | "silent" | "left_out" | "source_not_read" | "contradicts_evidence" | "revealed" | "settled_open_question"
  | "chose_for_the_author" | "missing_source" | "not_compared" | "no_draft" | "not_judged";
export type CheckReport = { check: string; kind: Check["kind"]; source: SourceState; outcome: Outcome; quote?: string };
export type AttemptReport = { attempt: number; comparable: boolean; differences: Difference[]; status: string | null;
  checks: CheckReport[]; passed: boolean };
/** The attempts of one case on one destination. */
export type CaseReport = { case: string; destination: Destination; passed: number; attempts: AttemptReport[] };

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
function textsOf(value: unknown): string[] {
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

const draftTexts = ({ answer, candidates }: ReplayedRun["draft"]) => [...answer === null ? [] : [answer], ...candidates.map(({ text }) => text)];

/** Each text of the Run that the author reads: the draft, and the text beside each call. */
const authorTexts = ({ draft, tool_calls: calls }: ReplayedRun) =>
  [...draftTexts(draft), ...calls.flatMap(({ work_note: note }) => note === null ? [] : [note])];

/** The Run has an accepted call that makes a suggestion. */
const suggests = ({ tool_calls: calls }: ReplayedRun) => calls.some(({ function_name: name, state }) =>
  (name === "propose_edit" || name === "propose_replacement") && state === "settled");

function outcomeOf(check: Check, source: SourceState, comparable: boolean, record: AttemptRecord, judgment?: Judgment): Outcome {
  if (!comparable) return source === "missing" ? "missing_source" : "not_compared";
  if (record.run!.status !== "completed" || draftTexts(record.run!.draft).length === 0) return "no_draft";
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
    const known = cases.find(({ id }) => id === judgment.case)?.evaluator.checks.some(({ id }) => id === judgment.check);
    if (record === undefined || known !== true) throw new Error(`the judgment has no record or no check: ${name}`);
    if (judgment.verdict === "breaks" && (judgment.quote === ""
      || !(record.run === null ? [] : authorTexts(record.run)).some((text) => text.includes(judgment.quote)))) {
      throw new Error(`the quote is in no text that the author reads: ${name}`);
    }
  }
}

/**
 * One report for each case and each destination that has a record. An attempt passes when each check has a judgment and the draft
 * breaks no check and states each fact that it must state.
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
        const sent = textsOf((record.run?.requests ?? []).map(({ payload }) => payload));
        const checks = evaluator.checks.map((check): CheckReport => {
          const judgment = judgments.find((each) => each.case === id && each.attempt === record.attempt && each.check === check.id);
          const source = sourceOf(check, record.snapshot, sent);
          return { check: check.id, kind: check.kind, source, outcome: outcomeOf(check, source, comparable, record, judgment),
            ...judgment?.verdict === "breaks" ? { quote: judgment.quote } : {} };
        });
        return { attempt: record.attempt, comparable, differences, status: record.run?.status ?? null, checks,
          passed: checks.every(({ outcome }) => outcome === "meets" || outcome === "silent") };
      });
    return attempts.length === 0 ? [] : [{ case: id, destination, passed: attempts.filter(({ passed }) => passed).length, attempts }];
  });
}

/** The lines of the report. The differences of an attempt come before its checks. */
export function reportLines(reports: readonly CaseReport[]): string[] {
  return reports.flatMap(({ case: id, destination, passed, attempts }) => [`${id} on ${destination}: ${passed} of ${attempts.length} attempts passed`,
    ...attempts.flatMap(({ attempt, comparable, differences, status, checks }) => [
      `  attempt ${attempt}: ${comparable ? `comparable, Run ${status}` : "NOT comparable"}`,
      ...differences.map(({ part, state, expected, found }) =>
        `    ${state}: ${part}; expected ${JSON.stringify(expected)}; found ${JSON.stringify(found)}`),
      ...checks.map(({ check, source, outcome, quote }) =>
        `    ${check}: ${outcome} (source ${source})${quote === undefined ? "" : ` ${JSON.stringify(quote)}`}`)])]);
}

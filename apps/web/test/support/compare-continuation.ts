/**
 * Compares the variants of a replay (issue 2826). DIRECTORY has one directory for each variant, from `replay-continuation.ts run` with
 * `--package`.
 *
 *   node apps/web/test/support/compare-continuation.ts costs DIRECTORY [--cases FILE]
 *   node apps/web/test/support/compare-continuation.ts sheet DIRECTORY [--cases FILE]
 *   node apps/web/test/support/compare-continuation.ts report DIRECTORY [--cases FILE] [--not-rated]
 *
 * Each command takes each case with a `comparison`, and it refuses a record of another case.
 * `costs` writes `costs.json` from the records alone. An attempt with a draft that does not compare is in no cost and in no score. The
 * time of a request has the time of its Tools. `sheet` writes `sheet.html` for the author, `drafts.json` for the judge of the checks, and
 * `key.json`, and it replaces none of them. Use it one time, when each attempt has its record. `report` opens the key, and it refuses to
 * do so before `ratings.json` of the author and `judgments.json` of the judge are complete. Use `--not-rated` when the author does not
 * rate the sheet: `report` then needs no `ratings.json`, and it gives "not rated" and no number for the pairs and the adoption. It writes
 * `comparison.json`. `costs.json` and `comparison.json` have no text of a manuscript or a draft. They name each attempt that has no
 * record or does not compare.
 */
import { createHash, randomInt } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { ContinuationCase } from "./continuation-cases.ts";
import { type Attempt, type DraftJudgment, OTHERS, VARIANTS, costsOf, differenceLine, differs, scoresOf, variantDifferences } from "./continuation-comparison.ts";
import { type Key, type Ratings, blindSheet, pairResults, sheetHtml } from "./continuation-sheet.ts";
import { availableCases, readJson, recordsOf, refusedRecordsOf, writeJson } from "./replay-continuation.ts";

const attemptsOf = (directory: string): Attempt[] => Object.keys(VARIANTS).filter((variant) => existsSync(join(directory, variant))).flatMap((variant) => {
  const own = join(directory, variant);
  return [...recordsOf(own).map((record) => ({ variant, record, refused: false })), ...refusedRecordsOf(own).map((record) => ({ variant, record, refused: true }))];
});

/** The value of each result that needs the ratings of the author, when the author does not rate. */
const NOT_RATED = "not rated";

/** The key has each record, and each draft has one judgment of each check and the count of the lookups that went on. */
function requireJudgments(judgments: readonly DraftJudgment[], key: Key, cases: readonly ContinuationCase[], attempts: readonly Attempt[]): void {
  const inKey = ({ variant, record }: Attempt) => Object.values(key.drafts).some((draft) =>
    draft.variant === variant && draft.case === record.case && draft.attempt === record.attempt);
  const added = attempts.filter((attempt) => !attempt.refused && !inKey(attempt)).map(({ variant, record }) => `${variant} ${record.case} ${record.attempt}`);
  if (added.length > 0) throw new Error(`the key does not have the records ${added.join(", ")}`);
  const unknown = judgments.filter(({ draft }) => key.drafts[draft] === undefined).map(({ draft }) => draft);
  if (unknown.length > 0) throw new Error(`the key does not have the judged drafts ${unknown.join(", ")}`);
  const open = Object.entries(key.drafts).filter(([name, { case: id }]) => {
    const found = judgments.filter(({ draft }) => draft === name);
    const checks = cases.find((each) => each.id === id)!.evaluator.checks.map((check) => check.id).sort();
    return found.length !== 1 || !(Number.isInteger(found[0]!.went_on) && found[0]!.went_on >= 0) || found[0]!.checks.map(({ check }) => check).sort().join() !== checks.join();
  });
  if (open.length > 0) throw new Error(`the judgments are not complete: ${open.map(([name]) => name).join(", ")}`);
}

export function compareContinuation(args: string[], note: (line: string) => void): void {
  const { positionals: [command, directory], values } = parseArgs({ args, allowPositionals: true, options: { cases: { type: "string" }, "not-rated": { type: "boolean" } } });
  if (directory === undefined) throw new Error("the head of compare-continuation.ts gives the use of this command");
  const file = (name: string) => join(directory, name);
  const attempts = attemptsOf(directory);
  const cases = availableCases(values.cases).filter(({ comparison }) => comparison !== undefined);
  const unknown = [...new Set(attempts.map(({ record }) => record.case))].filter((id) => !cases.some((each) => each.id === id));
  if (unknown.length > 0) throw new Error(`no case of the comparison: ${unknown.join(", ")}`);
  const differences = variantDifferences(cases, attempts);

  if (command === "costs") {
    const costs = Object.fromEntries(Object.keys(VARIANTS).map((variant) => [variant, attempts.filter((each) => each.variant === variant
      && (each.refused || !differs(differences, variant, each.record.case, each.record.attempt)))] as const)
      .filter(([, own]) => own.length > 0).map(([variant, own]) => [variant, costsOf(cases, own)]));
    writeJson(file("costs.json"), { differences, costs }, "w");
    for (const line of [...differences.map(differenceLine), ...Object.entries(costs).map(([variant, found]) => `${variant}: ${JSON.stringify(found)}`)]) note(line);
  } else if (command === "sheet") {
    const { key, pages, drafts } = blindSheet(cases, attempts, (below) => randomInt(below));
    writeJson(file("key.json"), key, "wx");
    writeJson(file("drafts.json"), drafts, "wx");
    writeFileSync(file("sheet.html"), sheetHtml(pages), { flag: "wx" });
    note(`${pages.length} pages, ${drafts.length} drafts, SHA-256 of key.json ${createHash("sha256").update(readFileSync(file("key.json"))).digest("hex")}`);
  } else if (command === "report") {
    if (values["not-rated"] === true && existsSync(file("ratings.json"))) throw new Error("--not-rated, and the sheet has ratings.json");
    const ratings = values["not-rated"] === true ? undefined : readJson(file("ratings.json")) as Ratings;
    if (ratings !== undefined && !Array.isArray(ratings)) throw new Error("the ratings are not a list");
    const [judgments, key] = [readJson(file("judgments.json")) as DraftJudgment[], readJson(file("key.json")) as Key];
    const rated = ratings === undefined ? null : pairResults(ratings, key, (variant, id) => differs(differences, variant, id, 1));
    requireJudgments(judgments, key, cases, attempts);
    const variants = Object.keys(VARIANTS).map((variant) => {
      const excluded = ({ case: id, attempt }: { case: string; attempt: number }) => differs(differences, variant, id, attempt);
      const own = judgments.filter(({ draft }) => key.drafts[draft]!.variant === variant);
      const compared = own.filter(({ draft }) => !excluded(key.drafts[draft]!));
      const checks = own.flatMap(({ draft, checks: found }) => found.map((each) => ({ ...each, case: key.drafts[draft]!.case, attempt: key.drafts[draft]!.attempt })));
      const records = attempts.filter((each) => each.variant === variant && !each.refused).map(({ record }) => record);
      return [variant, { ...scoresOf(cases, records, checks, excluded),
        lookups_that_went_on: compared.reduce((total, { went_on: count }) => total + count, 0),
        runs_with_a_lookup_that_went_on: compared.filter(({ went_on: count }) => count > 0).length }] as const;
    });
    writeJson(file("comparison.json"), { differences, scores: Object.fromEntries(variants), pairs: rated?.pairs ?? NOT_RATED, adopted: rated?.adopted ?? NOT_RATED }, "w");
    for (const line of differences.map(differenceLine)) note(line);
    const adoption = (variant: string) => rated === null ? NOT_RATED : `${rated.adopted[variant]!.adopted} of ${rated.adopted[variant]!.drafts}`;
    for (const [variant, scores] of variants) note(`${variant}: ${JSON.stringify(scores)}, adopted ${adoption(variant)}`);
    for (const variant of OTHERS) {
      const own = rated?.pairs.filter((pair) => pair.variant === variant);
      note(`${variant} against base: ${own === undefined ? NOT_RATED
        : ["variant", "base", "equal", "neither", "not_comparable"].map((result) => `${result} ${own.filter((pair) => pair.result === result).length}`).join(", ")}`);
    }
  } else throw new Error("the head of compare-continuation.ts gives the use of this command");
}

if (import.meta.main) compareContinuation(process.argv.slice(2), console.log);

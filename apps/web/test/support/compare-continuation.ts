/**
 * Compares the variants of a replay (issue 2826). DIRECTORY has one directory for each variant, from `replay-continuation.ts run` with
 * `--package`.
 *
 *   node apps/web/test/support/compare-continuation.ts costs DIRECTORY [--cases FILE]
 *   node apps/web/test/support/compare-continuation.ts sheet DIRECTORY [--cases FILE]
 *   node apps/web/test/support/compare-continuation.ts report DIRECTORY [--cases FILE]
 *
 * `costs` writes `costs.json` from the records alone. `sheet` writes `sheet.html` for the author, `drafts.json` for the judge of the
 * checks, and `key.json`, and it replaces none of them. `report` opens the key, and it refuses to do so before `ratings.json` of the
 * author and `judgments.json` of the judge are complete. It writes `comparison.json`. `costs.json` and `comparison.json` have only
 * numbers and the names of the cases.
 */
import { createHash, randomInt } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { ContinuationCase } from "./continuation-cases.ts";
import { type Attempt, type DraftJudgment, VARIANTS, costsOf, pairDifferences, scoresOf } from "./continuation-comparison.ts";
import type { AttemptRecord } from "./continuation-record.ts";
import { type Key, type Ratings, blindSheet, pairResults, requireRatings, sheetHtml } from "./continuation-sheet.ts";
import { availableCases, readJson, recordsOf, writeJson } from "./replay-continuation.ts";

const attemptsOf = (directory: string): Attempt[] => Object.keys(VARIANTS).filter((variant) => existsSync(join(directory, variant))).flatMap((variant) => {
  const own = join(directory, variant);
  const refused = readdirSync(own).filter((name) => name.includes(".refused-")).map((name) => readJson(join(own, name)) as AttemptRecord);
  return [...recordsOf(own).map((record) => ({ variant, record, refused: false })), ...refused.map((record) => ({ variant, record, refused: true }))];
});

/** Each draft needs one judgment of each check, and the count of the lookups that went on. */
function requireJudgments(judgments: readonly DraftJudgment[], key: Key, cases: readonly ContinuationCase[]): void {
  const open = Object.entries(key.drafts).filter(([name, { case: id }]) => {
    const found = judgments.filter(({ draft }) => draft === name);
    const checks = cases.find((each) => each.id === id)!.evaluator.checks.map((check) => check.id).sort();
    return found.length !== 1 || !Number.isInteger(found[0]!.went_on) || found[0]!.checks.map(({ check }) => check).sort().join() !== checks.join();
  });
  if (open.length > 0) throw new Error(`the judgments are not complete: ${open.map(([name]) => name).join(", ")}`);
}

export function compareContinuation(args: string[], note: (line: string) => void, added: readonly ContinuationCase[] = []): void {
  const { positionals: [command, directory], values } = parseArgs({ args, allowPositionals: true, options: { cases: { type: "string" } } });
  if (directory === undefined) throw new Error("the head of compare-continuation.ts gives the use of this command");
  const file = (name: string) => join(directory, name);
  const attempts = attemptsOf(directory);
  const cases = [...added, ...availableCases(values.cases)].filter(({ id, comparison }) =>
    comparison !== undefined && attempts.some(({ record }) => record.case === id));

  if (command === "costs") {
    const differences = pairDifferences(cases, attempts);
    const costs = Object.fromEntries(Object.keys(VARIANTS).map((variant) => [variant, attempts.filter((each) => each.variant === variant)] as const)
      .filter(([, own]) => own.length > 0).map(([variant, own]) => [variant, costsOf(cases, own)]));
    writeJson(file("costs.json"), { differences, costs }, "w");
    for (const line of [...differences, ...Object.entries(costs).map(([variant, found]) => `${variant}: ${JSON.stringify(found)}`)]) note(line);
  } else if (command === "sheet") {
    const { key, pages, drafts } = blindSheet(cases, attempts, (below) => randomInt(below));
    writeJson(file("key.json"), key, "wx");
    writeJson(file("drafts.json"), drafts, "wx");
    writeFileSync(file("sheet.html"), sheetHtml(pages), { flag: "wx" });
    note(`${pages.length} pages, ${drafts.length} drafts, SHA-256 of key.json ${createHash("sha256").update(readFileSync(file("key.json"))).digest("hex")}`);
  } else if (command === "report") {
    const [ratings, judgments, key] = [readJson(file("ratings.json")) as Ratings, readJson(file("judgments.json")) as DraftJudgment[], readJson(file("key.json")) as Key];
    requireRatings(ratings, key);
    requireJudgments(judgments, key, cases);
    const variants = Object.keys(VARIANTS).map((variant) => {
      const own = judgments.filter(({ draft }) => key.drafts[draft]!.variant === variant);
      const checks = own.flatMap(({ draft, checks: found }) => found.map((each) => ({ ...each, case: key.drafts[draft]!.case, attempt: key.drafts[draft]!.attempt })));
      const records = attempts.filter((each) => each.variant === variant && !each.refused).map(({ record }) => record);
      return [variant, { ...scoresOf(cases, records, checks), lookups_that_went_on: own.reduce((total, { went_on: count }) => total + count, 0),
        runs_with_a_lookup_that_went_on: own.filter(({ went_on: count }) => count > 0).length }] as const;
    });
    const { pairs, adopted } = pairResults(ratings, key);
    writeJson(file("comparison.json"), { scores: Object.fromEntries(variants), pairs, adopted }, "w");
    for (const [variant, scores] of variants) note(`${variant}: ${JSON.stringify(scores)}, adopted ${adopted[variant]} of ${key.pages.length}`);
    for (const variant of Object.keys(VARIANTS).slice(1)) {
      const own = pairs.filter((pair) => pair.variant === variant);
      note(`${variant} against base: ${["variant", "base", "equal", "neither"].map((result) => `${result} ${own.filter((pair) => pair.result === result).length}`).join(", ")}`);
    }
  } else throw new Error("the head of compare-continuation.ts gives the use of this command");
}

if (import.meta.main) compareContinuation(process.argv.slice(2), console.log);

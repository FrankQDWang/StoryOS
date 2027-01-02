/**
 * Replays the continuation cases and reports them (issue 2777). It needs the release package.
 *
 *   scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run DIRECTORY [CASE ...] \
 *     [--attempts 3] [--package NAME=PATH ...] [--cases FILE] \
 *     [--destination volcengine_agent_plan --max-requests COUNT] [--max-tokens COUNT]
 *   node apps/web/test/support/replay-continuation.ts report DIRECTORY [--cases FILE]
 *
 * `run` gives each case `--attempts` attempts in all. It writes one file for each attempt and replaces none, and it makes only the
 * attempts that have no file. So the same command goes on after a stop. Use a directory with one command at a time.
 * `--package` names a release package of another commit. Each one has its directory `DIRECTORY/NAME`. One attempt of one case on each
 * package is a set. Its order of the packages turns from set to set. Without case names, the command then takes each case of the
 * comparison.
 * `--cases` adds the cases of a JSON file that is not in the repository.
 * The default destination is the fake model. For the real route, read "Live model requests" in docs/agents/delivery.md first. No set
 * starts when the records under DIRECTORY, also those of earlier commands, have `--max-requests` model requests or `--max-tokens` input
 * and output tokens, so one set can go above it. An unknown usage counts as 0 tokens.
 * The command stops after a Run that did not end, and after a refusal of the provider. The record of a refused attempt has `refused` in
 * its name, and the attempt has no file, so the next command makes it again.
 * `report` reads the attempts and `judgments.json` of the directory, which a person writes: a list of
 * `{"case", "attempt", "check", "verdict": "meets" | "silent" | "breaks", "quote"}`. It writes `report.json`.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { CONTINUATION_CASES, type ContinuationCase } from "./continuation-cases.ts";
import { LONG_CASES } from "./continuation-long-cases.ts";
import { type AttemptRecord, modelRequests, stopReason, tokensOf } from "./continuation-record.ts";
import { ReplayServers, replayAttempt } from "./continuation-replay.ts";
import { type Judgment, continuationReport, reportLines, reportTotals, totalLines } from "./continuation-report.ts";

export const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as unknown;
export const writeJson = (path: string, value: unknown, flag: "w" | "wx") => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag });
const isRefused = (name: string) => /\.refused-\d+\.json$/u.test(name);
const isRecord = (name: string) => /-\d+\.json$/u.test(name) && !isRefused(name);
const read = (directory: string, names: readonly string[]) => names.map((name) => readJson(join(directory, name)) as AttemptRecord);
/** The attempts of the directory, and the attempts that the provider refused for a limit. */
export const recordsOf = (directory: string) => read(directory, readdirSync(directory).filter(isRecord));
export const refusedRecordsOf = (directory: string) => read(directory, readdirSync(directory).filter(isRefused));
/** The cases of the repository, and those of the file. */
export const availableCases = (file?: string): ContinuationCase[] =>
  [...CONTINUATION_CASES, ...LONG_CASES, ...file === undefined ? [] : readJson(file) as ContinuationCase[]];

/** A count of the command line, or `undefined`. */
function countOf(name: string, value: string | undefined): number | undefined {
  const count = value === undefined ? undefined : Number(value);
  if (count !== undefined && !(Number.isInteger(count) && count > 0)) throw new Error(`--${name} needs a positive integer`);
  return count;
}

function report(directory: string, cases: readonly ContinuationCase[], note: (line: string) => void): void {
  const judged = join(directory, "judgments.json");
  const reports = continuationReport(cases, recordsOf(directory), existsSync(judged) ? readJson(judged) as Judgment[] : []);
  const totals = reportTotals(reports);
  writeJson(join(directory, "report.json"), { cases: reports, totals }, "w");
  for (const line of [...reportLines(reports), ...totalLines(totals)]) note(line);
}

/** Runs the command with these arguments, and gives the lines of its progress to `note`. */
export async function replayContinuation(args: string[], note: (line: string) => void, added: readonly ContinuationCase[] = []): Promise<void> {
  const { positionals: [command, directory, ...named], values } = parseArgs({ args, allowPositionals: true, options: {
    attempts: { type: "string", default: "1" }, package: { type: "string", multiple: true }, cases: { type: "string" },
    destination: { type: "string", default: "host_fake" }, "max-requests": { type: "string" }, "max-tokens": { type: "string" } } });
  const { destination } = values;
  const available = [...added, ...availableCases(values.cases)];
  const unknown = named.filter((id) => !available.some((each) => each.id === id));
  if (directory === undefined || command !== "run" && command !== "report" || unknown.length > 0
    || destination !== "host_fake" && destination !== "volcengine_agent_plan") {
    throw new Error(`the head of replay-continuation.ts gives the use of this command${unknown.length > 0 ? `; no case ${unknown.join(", ")}` : ""}`);
  }
  if (command === "report") return report(directory, available, note);

  const attempts = countOf("attempts", values.attempts)!;
  const [requestLimit, tokenLimit] = [countOf("max-requests", values["max-requests"]), countOf("max-tokens", values["max-tokens"])];
  if (destination !== "host_fake" && requestLimit === undefined) throw new Error("the real route needs --max-requests");
  const all = values.package !== undefined ? available.filter(({ comparison }) => comparison !== undefined)
    : added.length > 0 ? added : CONTINUATION_CASES;
  const cases = named.length === 0 ? all : available.filter(({ id }) => named.includes(id));
  const packages = (values.package ?? []).map((each) => {
    const [, name, path] = /^([a-z]+)=(.+)$/u.exec(each) ?? [];
    if (name === undefined || path === undefined) throw new Error(`--package needs NAME=PATH, not ${each}`);
    return { name: `${name} `, target: join(directory, name), servers: new ReplayServers(resolve(path)) };
  });
  const targets = packages.length > 0 ? packages : [{ name: "", target: directory, servers: new ReplayServers() }];
  for (const { target } of targets) mkdirSync(target, { recursive: true });

  const sets = Array.from({ length: attempts }, (_, index) => cases.map((each) => ({ ...each, attempt: index + 1 }))).flat();
  let [sent, tokens] = [0, 0];
  for (const name of (readdirSync(directory, { recursive: true }) as string[]).filter((each) => isRecord(each) || isRefused(each))) {
    const requests = modelRequests(readJson(join(directory, name)) as AttemptRecord);
    [sent, tokens] = [sent + requests.length, tokens + tokensOf(requests)];
  }
  try {
    for (const [index, { id, writer, attempt }] of sets.entries()) {
      const turned = targets.map((_, place) => targets[(index + place) % targets.length]!);
      const open = turned.filter(({ target }) => !existsSync(join(target, `${id}-${attempt}.json`)));
      if (open.length === 0) continue;
      if (sent >= (requestLimit ?? Infinity) || tokens >= (tokenLimit ?? Infinity)) {
        throw new Error(`stopped before ${id} attempt ${attempt}: ${sent} model requests, ${tokens} tokens`);
      }
      for (const { name, target, servers } of open) {
        const record = await replayAttempt(servers, id, writer, attempt, destination);
        const stop = stopReason(record);
        const refusals = readdirSync(target).filter((file) => file.startsWith(`${id}-${attempt}.refused-`)).length;
        writeJson(join(target, `${id}-${attempt}${stop?.refused === true ? `.refused-${refusals + 1}` : ""}.json`), record, "wx");
        const requests = modelRequests(record);
        sent += requests.length;
        tokens += tokensOf(requests);
        note(`${name}${id} on ${destination} attempt ${attempt}: ${record.run?.status ?? "no request"}, ${requests.length} requests, ${sent} in all, ${tokens} tokens in all`);
        if (stop !== undefined) throw new Error(`stopped after ${name}${id}: ${stop.reason}`);
      }
    }
  } finally {
    for (const { servers } of targets) await servers.stop();
  }
  for (const { name, target } of targets) report(target, available, (line) => note(`${name}${line}`));
}

if (import.meta.main) await replayContinuation(process.argv.slice(2), console.log);

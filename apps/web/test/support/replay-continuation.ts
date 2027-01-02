/**
 * Replays the continuation cases and reports them (issue 2777). It needs the release package.
 *
 *   scripts/dev-postgres.sh with node apps/web/test/support/replay-continuation.ts run DIRECTORY [CASE ...] \
 *     [--attempts 3] [--destination volcengine_agent_plan --max-requests COUNT]
 *   node apps/web/test/support/replay-continuation.ts report DIRECTORY
 *
 * `run` writes one file for each attempt and replaces none, so each attempt stays on record. The default destination is the
 * fake model. For the real route, read "Live model requests" in docs/agents/delivery.md first. No attempt starts at or above
 * `--max-requests` model requests, after the provider refused the subscription, or after a Run that did not end. One attempt
 * can go above the count. Use a directory with one command at a time.
 * `report` reads the attempts and `judgments.json` of the directory, which a person writes: a list of
 * `{"case", "attempt", "check", "verdict": "meets" | "silent" | "breaks", "quote"}`. It writes `report.json`.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { CONTINUATION_CASES, type ContinuationCase } from "./continuation-cases.ts";
import { type AttemptRecord, modelRequests, stopReason } from "./continuation-record.ts";
import { ReplayServers, replayAttempt } from "./continuation-replay.ts";
import { type Judgment, continuationReport, reportLines, reportTotals, totalLines } from "./continuation-report.ts";

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as unknown;
const writeJson = (path: string, value: unknown, flag: "w" | "wx") => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag });
const recordsOf = (directory: string) => readdirSync(directory).filter((name) => /-\d+\.json$/u.test(name))
  .map((name) => readJson(join(directory, name)) as AttemptRecord);

/** Runs the command with these arguments on `servers`, which the caller stops, and gives the lines of its progress to `note`. */
export async function replayContinuation(args: string[], note: (line: string) => void, servers: ReplayServers,
  available: readonly ContinuationCase[] = CONTINUATION_CASES): Promise<void> {
  const { positionals: [command, directory, ...named], values } = parseArgs({ args, allowPositionals: true, options: {
    attempts: { type: "string", default: "1" }, destination: { type: "string", default: "host_fake" }, "max-requests": { type: "string" } } });
  const { destination } = values;
  const unknown = named.filter((id) => !available.some((each) => each.id === id));
  if (directory === undefined || command !== "run" && command !== "report" || unknown.length > 0
    || destination !== "host_fake" && destination !== "volcengine_agent_plan") {
    throw new Error(`the head of replay-continuation.ts gives the use of this command${unknown.length > 0 ? `; no case ${unknown.join(", ")}` : ""}`);
  }
  if (command === "run") {
    const limit = values["max-requests"] === undefined ? undefined : Number(values["max-requests"]);
    if (destination !== "host_fake" && !(Number.isInteger(limit) && limit! > 0)) throw new Error("the real route needs --max-requests");
    const attempts = Number(values.attempts);
    if (!(Number.isInteger(attempts) && attempts > 0)) throw new Error("--attempts needs a positive integer");
    const cases = available.filter(({ id }) => named.length === 0 || named.includes(id));
    mkdirSync(directory, { recursive: true });
    let sent = 0;
    for (const { id, writer } of Array.from({ length: attempts }, () => cases).flat()) {
      if (limit !== undefined && sent >= limit) throw new Error(`stopped before ${id}: ${sent} model requests`);
      const attempt = Math.max(0, ...recordsOf(directory).filter((record) => record.case === id).map((record) => record.attempt)) + 1;
      const record = await replayAttempt(servers, id, writer, attempt, destination);
      writeJson(join(directory, `${id}-${attempt}.json`), record, "wx");
      const requests = modelRequests(record).length;
      sent += requests;
      note(`${id} on ${destination} attempt ${attempt}: ${record.run?.status ?? "no request"}, ${requests} requests, ${sent} in all`);
      const reason = stopReason(record);
      if (reason !== undefined) throw new Error(`stopped after ${id}: ${reason}`);
    }
  }
  const judged = join(directory, "judgments.json");
  const report = continuationReport(available, recordsOf(directory), existsSync(judged) ? readJson(judged) as Judgment[] : []);
  const totals = reportTotals(available, report);
  writeJson(join(directory, "report.json"), { cases: report, totals }, "w");
  for (const line of [...reportLines(report), ...totalLines(totals)]) note(line);
}

if (import.meta.main) {
  const servers = new ReplayServers();
  await replayContinuation(process.argv.slice(2), console.log, servers).finally(() => servers.stop());
}

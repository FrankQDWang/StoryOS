// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/diagnostic-canary-command-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

import { assertNoCanary, canary, closedSpans, diagnosticLines } from "../support/diagnostic-canary.ts";
import { admitRun, attempt, drainLeftoverWork, id, inspectRun, prepare, waitFor } from "../support/http-harness.ts";
import { requireStoryOSProtocolError, sessionFetch } from "../support/node-integration.ts";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

interface Summary {
  kind: "diagnostic_summary";
  retained_bytes: number;
  retained_records: number;
  pressure: boolean;
  totals: { dropped?: number; failures?: number; recoveries?: number; records?: number };
  buckets: unknown[];
}

function profile(mode: "server" | "once", bytes: number, ageMs: number) {
  const child = spawn("python3", ["scripts/diagnostic-profile.py", mode, "--max-bytes", String(bytes),
    "--max-age-ms", String(ageMs)], { cwd: root });
  const closed = once(child, "close");
  const output = createInterface({ input: child.stderr })[Symbol.asyncIterator]();
  async function report(command?: "records" | "summary") {
    if (command) child.stdin.write(command + "\n");
    let records = "";
    for (;;) {
      const line = await output.next();
      assert.ok(!line.done, "the profile ended before the summary");
      const summary = JSON.parse(line.value) as Summary;
      if (summary.kind === "diagnostic_summary") return { records, summary };
      records += line.value + "\n";
    }
  }
  return { child, closed, report };
}

test("a full diagnostic window sheds successes before failures and expires without changing Run access", async () => {
  await drainLeftoverWork();
  const bytes = 4096;
  const server = profile("server", bytes, 2000);
  try {
    const line = await createInterface({ input: server.child.stdout })[Symbol.asyncIterator]().next();
    assert.ok(!line.done && line.value.startsWith("STORYOS_SERVER_URL="));
    const baseUrl = line.value.split("=")[1]!;
    const secret = canary("author");
    const prepared = await prepare(baseUrl, id("ca9101"), secret, "ca91a");
    const created = await admitRun(baseUrl, prepared, id("ca9102"), "SCRIPT:retrieve-complete");
    const runId = created.effect.run_id;
    const worker = profile("once", 8192, 60000);
    const result = await worker.report();
    assert.equal((await worker.closed)[0], 0);
    assert.equal(result.summary.totals.dropped ?? 0, 0);
    const read = () => inspectRun(baseUrl, prepared, runId);
    const completed = await read();
    const attemptId = attempt(completed).model_attempt_id;
    const dispatches = closedSpans(diagnosticLines(result.records), "dispatch");
    assert.ok(dispatches.some((entry) => entry.span?.model_attempt_id === attemptId));
    const denied = () => assert.rejects(inspectRun(baseUrl, {
      ...prepared, fetchImpl: sessionFetch(baseUrl),
    }, runId), (error) => requireStoryOSProtocolError(error).status === 401);
    await denied();
    for (let index = 0; index < 12; index += 1) await read();
    const full = await server.report("records");
    assertNoCanary(full.records + result.records, [secret, "SCRIPT:retrieve-complete", "fc_finish"]);
    assert.equal(full.summary.retained_bytes, Buffer.byteLength(full.records));
    assert.ok(full.summary.retained_bytes <= bytes);
    assert.ok((full.summary.totals.dropped ?? 0) > 0);
    assert.equal(full.summary.pressure, true);
    assert.ok((full.summary.totals.failures ?? 0) > 0);
    assert.ok(closedSpans(diagnosticLines(full.records), "request_span").some((row) => row.span?.status === 401));
    const quiet = await waitFor(() => server.report("summary"), ({ summary }) => summary.retained_records === 0 && !summary.pressure);
    assert.equal(quiet.summary.retained_bytes, 0);
    assert.equal(quiet.summary.pressure, false);
    assert.ok((quiet.summary.totals.recoveries ?? 0) > 0);
    assert.equal(attempt(await read()).model_attempt_id, attemptId);
    await denied();
  } finally {
    server.child.stdin.end();
    await server.closed;
  }
});

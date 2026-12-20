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
  sampled_at_unix_ms: number;
  totals: { dropped?: number; dropped_routine?: number; failures?: number; records?: number };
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
  async function url() {
    const line = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next();
    assert.ok(!line.done && line.value.startsWith("STORYOS_SERVER_URL="));
    return line.value.split("=")[1]!;
  }
  return { child, closed, report, url };
}

test("a full diagnostic window sheds successes before failures and expires without changing Run access", async () => {
  await drainLeftoverWork();
  const bytes = 4096;
  const server = profile("server", bytes, 60000);
  try {
    const baseUrl = await server.url();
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
    const denied = (url: string) => assert.rejects(inspectRun(url, {
      ...prepared, fetchImpl: sessionFetch(url),
    }, runId), (error) => requireStoryOSProtocolError(error).status === 401);
    await denied(baseUrl);
    const before = await waitFor(() => server.report("summary"), ({ summary }) => (summary.totals.failures ?? 0) > 0);
    for (let index = 0; index < 12; index += 1) {
      const list = await prepared.fetchImpl(`${baseUrl}/api/v1/projects`);
      assert.equal(list.status, 200);
      await list.arrayBuffer();
    }
    await read();
    const target = (before.summary.totals.records ?? 0) + 13;
    const full = await waitFor(() => server.report("records"), ({ summary }) => (summary.totals.records ?? 0) >= target);
    assertNoCanary(full.records + result.records, [secret, "SCRIPT:retrieve-complete", "fc_finish"]);
    assert.equal(full.summary.retained_bytes, Buffer.byteLength(full.records));
    assert.ok(full.summary.retained_bytes <= bytes);
    assert.ok((full.summary.totals.dropped_routine ?? 0) > (before.summary.totals.dropped_routine ?? 0));
    assert.equal(full.summary.pressure, true);
    assert.ok((full.summary.totals.failures ?? 0) > 0);
    const requests = closedSpans(diagnosticLines(full.records), "request_span");
    assert.ok(requests.some((row) => row.span?.status === 401));
    assert.equal(requests.at(-1)?.span?.status, 200);
    assert.equal(requests.at(-1)?.span?.run_id, runId);

    // Measure expiry without pressure. Both processes use the same disposable database.
    const short = profile("server", 65536, 1000);
    try {
      const url = await short.url();
      const access = { ...prepared, fetchImpl: sessionFetch(url, "session-a") };
      assert.equal(attempt(await inspectRun(url, access, runId)).model_attempt_id, attemptId);
      await denied(url);
      const first = await waitFor(() => short.report("summary"), ({ summary }) => (summary.totals.failures ?? 0) > 0);
      assert.ok(first.summary.retained_records > 0);
      assert.equal(first.summary.totals.dropped ?? 0, 0);
      const quiet = await waitFor(() => short.report("summary"), ({ summary }) => summary.retained_records === 0);
      assert.equal(quiet.summary.retained_bytes, 0);
      assert.equal(quiet.summary.pressure, false);
      assert.ok(quiet.summary.sampled_at_unix_ms > first.summary.sampled_at_unix_ms);
      assert.equal(attempt(await inspectRun(url, access, runId)).model_attempt_id, attemptId);
      await denied(url);
    } finally {
      short.child.stdin.end();
      await short.closed;
    }
  } finally {
    server.child.stdin.end();
    await server.closed;
  }
});

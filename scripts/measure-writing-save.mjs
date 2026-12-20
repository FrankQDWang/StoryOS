// Optional intervals around an observed save. Keep only counts and elapsed times.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

export async function observeSaves(page, server, traffic) {
  const watch = spawn("docker", ["exec", "-i", process.env.STORYOS_TEST_POSTGRES_CONTAINER,
    "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres"]);
  const lines = createInterface({ input: watch.stdout });
  const now = () => Math.round(performance.now());
  let start, log, initial, record, polling = false;
  const sample = () => {
    if (polling) return;
    polling = true;
    watch.stdin.write(`SELECT count(*), count(*) FILTER (WHERE state = 'active'),
      count(*) FILTER (WHERE wait_event_type = 'Lock'), count(*) FILTER (WHERE wait_event = 'ClientWrite')
      FROM pg_stat_activity WHERE datname = current_database() AND usename = 'storyos_runtime';\n`);
  };
  lines.on("line", (line) => {
    polling = false;
    if (!record) return;
    const [connections, active, locks, writing] = line.split("|").map(Number);
    record.samples++;
    for (const [key, value] of Object.entries({ connections, active, locks, writing })) {
      record[key] = Math.max(value, record[key]);
    }
  });
  const first = once(lines, "line", { signal: AbortSignal.timeout(10000) });
  sample();
  await first;
  const timer = setInterval(sample, 30);
  const calls = new Map();
  page.on("request", (request) => {
    if (!record || !/\/(anti-forgery-challenges|manuscript\/author-edits)$/.test(request.url())) return;
    const entry = { request: now() - start };
    calls.set(request, entry);
    record.http.push(entry);
  });
  page.on("response", (response) => {
    const entry = calls.get(response.request());
    if (entry) Object.assign(entry, { response: now() - start, status: response.status() });
  });
  page.on("requestfinished", (request) => {
    const entry = calls.get(request);
    if (entry) entry.finished = now() - start;
  });
  return {
    begin(at) {
      start = at;
      log = server.stderr().length;
      initial = { ...traffic };
      record = { http: [], serverMs: [], samples: 0, connections: 0, active: 0, locks: 0, writing: 0 };
    },
    end() {
      const result = record;
      record = undefined;
      calls.clear();
      result.toDatabase = traffic.toDatabase - initial.toDatabase;
      result.fromDatabase = traffic.fromDatabase - initial.fromDatabase;
      for (const line of server.stderr().slice(log).trim().split("\n")) {
        if (!line.startsWith("{") || !line.endsWith("}")) continue;
        const { fields, span } = JSON.parse(line);
        if (fields?.message === "close" && /\/(anti-forgery-challenges|manuscript\/author-edits)$/.test(span?.route)) {
          result.serverMs.push(Math.round(span.elapsed_us / 1000));
        }
      }
      return result;
    },
    close() {
      clearInterval(timer);
      watch.stdin.end();
    },
  };
}

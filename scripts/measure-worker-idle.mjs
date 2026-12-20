// Count PostgreSQL frontend messages for the packaged Worker on an empty disposable database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { queryStoryOSPostgres as sql } from "../apps/web/test/support/node-integration.ts";

const { source_commit, source_tree } = JSON.parse(readFileSync("target/release-package/web/manifest.json"));
assert.match(process.env.STORYOS_TEST_POSTGRES_CONTAINER, /^storyos-check-[a-f0-9]+-\d+$/);
const database = new URL(process.env.STORYOS_TEST_DATABASE_URL);
assert.equal(database.hostname, "127.0.0.1");
const empty = () => ({ queryOrExecute: 0, queryOrSync: 0, toDatabase: 0, fromDatabase: 0 });
let counts = empty(), first, last;
function observed() {
  last = performance.now();
  first ??= last;
}
const proxy = createServer((client) => {
  const backend = connect(Number(database.port), database.hostname);
  const close = () => { backend.destroy(); client.destroy(); };
  client.on("error", close).on("close", close);
  backend.on("error", close).on("close", close);
  let pending = Buffer.alloc(0), startup = true;
  client.on("data", (chunk) => {
    observed();
    counts.toDatabase += chunk.length;
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 5) {
      const offset = startup ? 0 : 1;
      const length = offset + pending.readUInt32BE(offset);
      if (pending.length < length) return;
      if (startup) startup = pending.readUInt32BE(4) === 80877103;
      else {
        const tag = String.fromCharCode(pending[0]);
        if (tag === "Q" || tag === "E") ++counts.queryOrExecute;
        if (tag === "Q" || tag === "S") ++counts.queryOrSync;
      }
      pending = pending.subarray(length);
    }
  }).pipe(backend);
  backend.on("data", (chunk) => { observed(); counts.fromDatabase += chunk.length; }).pipe(client);
});
proxy.listen(0, "127.0.0.1");
await once(proxy, "listening");
const url = new URL(database);
url.port = proxy.address().port;
const worker = spawn("target/release-package/storyos-worker", [], { stdio: "ignore", env: {
  STORYOS_DATABASE_URL: url.href, STORYOS_MODEL_DESTINATION: "host_fake",
} });
async function quiet() {
  const start = performance.now();
  while (!counts.queryOrExecute || performance.now() - last < 150) {
    assert.ok(performance.now() - start < 5000, "No idle turn.");
    await wait(10);
  }
}
try {
  await quiet();
  const times = [];
  for (let i = 0; i < 8; ++i) {
    counts = empty();
    first = undefined;
    await sql("SELECT pg_notify('storyos_work', '')");
    await quiet();
    if (i > 0) times.push({ ...counts, ms: Math.round((last - first) * 100) / 100 });
  }
  console.log(JSON.stringify({ source_commit, source_tree, times }));
} finally {
  if (worker.kill()) await once(worker, "exit");
  proxy.close();
}

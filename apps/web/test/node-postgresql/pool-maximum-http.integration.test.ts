// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/open-block-proposal-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { AddressInfo, Socket } from "node:net";
import { afterAll, test } from "vitest";

import { getProposal } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { queryStoryOSPostgres as queryPostgres, stopStoryOSServer } from "../support/node-integration.ts";
import type { StoryOSServer } from "../support/node-integration.ts";
import { admitProse, drainLeftoverWork, id, prepare, startServer, waitFor } from "../support/http-harness.ts";

// Each connection of this Server has this name, so that a count has no session of another process.
const applicationName = `storyos-pool-maximum-${randomBytes(4).toString("hex")}`;
const runtimeUrl = process.env.STORYOS_TEST_DATABASE_URL;
assert.ok(runtimeUrl, "run through scripts/verify-project-scope.sh");
const database = new URL(runtimeUrl);

// A TCP proxy between the Server and PostgreSQL keeps the open connections at each accept, also a connection that
// opens and closes between two reads of pg_stat_activity. A connection that sends LISTEN is a listener connection.
const accepted: Array<{ listens: boolean }> = [];
const open = new Set<number>();
const openAtEachAccept: number[][] = [];
const proxy = createServer((client: Socket) => {
  const connection = { listens: false };
  const index = accepted.push(connection) - 1;
  open.add(index);
  openAtEachAccept.push([...open]);
  const server = connect(Number(database.port || "5432"), database.hostname);
  const close = () => {
    open.delete(index);
    client.destroy();
    server.destroy();
  };
  for (const socket of [client, server]) {
    socket.on("close", close);
    socket.on("error", close);
  }
  // The end of the chunk before stays, so a LISTEN in two chunks is found too.
  let before = "";
  client.on("data", (bytes: Buffer) => {
    const text = before + bytes.toString("latin1");
    if (text.includes("LISTEN")) connection.listens = true;
    before = text.slice(-5);
  });
  client.pipe(server);
  server.pipe(client);
});

/** The most connections of the pool that were open at one time from the accept `from`: listener connections not. */
function mostPooledOpen(from: number): number {
  return Math.max(...openAtEachAccept.slice(from).map((each) => each.filter((index) => accepted[index]?.listens !== true).length));
}

/** Starts a psql session outside the Server that holds `LOCK TABLE storyos.proposals` until its input ends. */
async function lockProposals() {
  const lock = spawn("docker", ["exec", "-i", process.env.STORYOS_TEST_POSTGRES_CONTAINER ?? "storyos-dev-postgres",
    "psql", "-X", "-qAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], { stdio: ["pipe", "pipe", "pipe"] });
  const exited = once(lock, "exit");
  const release = async () => {
    lock.stdin.end("COMMIT;\n");
    await Promise.race([exited, sleep(10_000)]);
    if (lock.exitCode === null) {
      lock.kill();
      await exited;
    }
  };
  const locked = new Promise<void>((resolve, reject) => {
    let output = "";
    lock.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("locked")) resolve();
    });
    lock.on("exit", (code) => reject(new Error(`psql ended with ${code} before the lock`)));
    lock.on("error", reject);
  });
  // An end of psql after the lock, or after the time limit, is not an error.
  locked.catch(() => undefined);
  // The lock timeout ends a LOCK that waits, so psql in the container ends also when the test stops it.
  lock.stdin.write("SET lock_timeout = '10s'; BEGIN; LOCK TABLE storyos.proposals IN ACCESS EXCLUSIVE MODE; SELECT 'locked';\n");
  try {
    await Promise.race([locked, sleep(10_000).then(() => Promise.reject(new Error("no lock in 10 seconds")))]);
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}
let started: StoryOSServer | undefined;
afterAll(async () => {
  if (started !== undefined) await stopStoryOSServer(started.server);
  proxy.close();
});

/** The sessions of this Server that wait on a lock, read from pg_locks. */
function waitingSessions(): Promise<string> {
  return queryPostgres(`SELECT count(DISTINCT lock.pid) FROM pg_locks AS lock
    JOIN pg_stat_activity AS activity ON activity.pid = lock.pid
    WHERE NOT lock.granted AND activity.application_name = '${applicationName}';`);
}

test("ADR 0114: a Server with a pool of 2 answers 12 reads of one Proposal at the same time with 200", async () => {
  await drainLeftoverWork();
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const proxyUrl = new URL(runtimeUrl);
  proxyUrl.hostname = "127.0.0.1";
  proxyUrl.port = String((proxy.address() as AddressInfo).port);
  proxyUrl.searchParams.set("application_name", applicationName);
  started = await startServer({ databaseUrl: proxyUrl.href, extraEnv: { STORYOS_DATABASE_MAX_CONNECTIONS: "2" } });
  const { baseUrl } = started;
  const prepared = await prepare(baseUrl, id("9d11"), "Pool Maximum Novel", "9d");
  const queried = await admitProse(baseUrl, prepared.fetchImpl, prepared.projectId, prepared.chapterId, id("9d21"));
  assert.equal(queried.decision.kind, "prose_change");
  if (queried.decision.kind !== "prose_change") throw new Error("expected prose");
  assert.equal(queried.decision.opened_proposal.kind, "present");
  if (queried.decision.opened_proposal.kind !== "present") throw new Error("expected an opened Proposal");
  const proposalId = queried.decision.opened_proposal.proposal_id;
  const statuses: number[] = [];
  const counted: typeof fetch = async (input, init) => {
    const response = await prepared.fetchImpl(input, init);
    statuses.push(response.status);
    return response;
  };

  // A session outside the Server locks the Proposal table, so each read that has a connection waits on the lock while
  // the other reads come.
  const release = await lockProposals();
  openAtEachAccept.push([...open]);
  const from = openAtEachAccept.length - 1;
  const reads = Promise.allSettled(Array.from({ length: 12 }, () =>
    getProposal({ baseUrl, projectId: prepared.projectId, proposalId, fetchImpl: counted })));
  let waiting: string;
  try {
    waiting = await waitFor(waitingSessions, (count) => count === "2", { attempts: 100, intervalMs: 50 });
  } finally {
    await release();
  }
  const settled = await reads;

  assert.equal(waiting, "2");
  assert.deepEqual(settled.map((read) => read.status), Array(12).fill("fulfilled"));
  assert.deepEqual(statuses, Array(12).fill(200));
  const pooled = mostPooledOpen(from);
  assert.ok(accepted.some((connection) => connection.listens), "the proxy saw no listener connection");
  assert.ok(pooled <= 2, `the pool of the Server had ${pooled} connections open at one time`);
});

// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/open-block-proposal-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connect, createServer } from "node:net";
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

// A TCP proxy between the Server and PostgreSQL counts the most connections that were open at one time, also a
// connection that opens and closes between two reads of pg_stat_activity.
const connections = { open: 0, mostOpen: 0 };
const proxy = createServer((client: Socket) => {
  connections.open += 1;
  connections.mostOpen = Math.max(connections.mostOpen, connections.open);
  const server = connect(Number(database.port || "5432"), database.hostname);
  let closed = false;
  const close = () => {
    if (!closed) connections.open -= 1;
    closed = true;
    client.destroy();
    server.destroy();
  };
  for (const socket of [client, server]) {
    socket.on("close", close);
    socket.on("error", close);
  }
  client.pipe(server);
  server.pipe(client);
});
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
  const lock = spawn("docker", ["exec", "-i", process.env.STORYOS_TEST_POSTGRES_CONTAINER ?? "storyos-dev-postgres",
    "psql", "-X", "-qAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], { stdio: ["pipe", "pipe", "pipe"] });
  lock.stdin.write("BEGIN; LOCK TABLE storyos.proposals IN ACCESS EXCLUSIVE MODE; SELECT 'locked';\n");
  let output = "";
  while (!output.includes("locked")) output += (await once(lock.stdout, "data"))[0].toString();
  connections.mostOpen = connections.open;
  const reads = Promise.allSettled(Array.from({ length: 12 }, () =>
    getProposal({ baseUrl, projectId: prepared.projectId, proposalId, fetchImpl: counted })));
  let waiting: string;
  try {
    waiting = await waitFor(waitingSessions, (count) => count === "2", { attempts: 100, intervalMs: 50 });
  } finally {
    lock.stdin.end("COMMIT;\n");
    await once(lock, "exit");
  }
  const settled = await reads;

  assert.equal(waiting, "2");
  assert.deepEqual(settled.map((read) => read.status), Array(12).fill("fulfilled"));
  assert.deepEqual(statuses, Array(12).fill(200));
  // The listener connection and the 2 connections of the pool.
  assert.ok(connections.mostOpen <= 3, `the Server had ${connections.mostOpen} connections open at one time`);
});

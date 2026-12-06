// Verification: {"phase":"http-main","after":["apps/web/test/node-postgresql/open-block-proposal-http.integration.test.ts"]}
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterAll, test } from "vitest";

import { getProposal } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { queryStoryOSPostgres as queryPostgres, stopStoryOSServer } from "../support/node-integration.ts";
import type { StoryOSServer } from "../support/node-integration.ts";
import { admitProse, drainLeftoverWork, id, prepare, startServer } from "../support/http-harness.ts";

// Each connection of this Server has this name, so that the count has no session of another process.
const applicationName = `storyos-pool-maximum-${randomBytes(4).toString("hex")}`;
const runtimeUrl = process.env.STORYOS_TEST_DATABASE_URL;
assert.ok(runtimeUrl, "run through scripts/verify-project-scope.sh");
const databaseUrl = `${runtimeUrl}${runtimeUrl.includes("?") ? "&" : "?"}application_name=${applicationName}`;
let started: StoryOSServer | undefined;
afterAll(async () => {
  if (started !== undefined) await stopStoryOSServer(started.server);
});

/** The sessions of this Server: its pooled connections, and its listener connection of ADR 0112. */
async function sessions(): Promise<{ pooled: number; listener: number }> {
  const listens = "(query LIKE 'LISTEN %' OR query LIKE '%pg_notification_queue_usage%')";
  const counted = await queryPostgres(`
    SELECT count(*) FILTER (WHERE NOT ${listens}) || ' ' || count(*) FILTER (WHERE ${listens})
      FROM pg_stat_activity WHERE application_name = '${applicationName}';`);
  const [pooled = Number.NaN, listener = Number.NaN] = counted.trim().split(" ").map(Number);
  return { pooled, listener };
}

test("ADR 0114: a Server with a pool of 2 answers 12 reads of one Proposal at the same time with 200", async () => {
  await drainLeftoverWork();
  started = await startServer({ databaseUrl, extraEnv: { STORYOS_DATABASE_MAX_CONNECTIONS: "2" } });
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

  const reads = await Promise.allSettled(Array.from({ length: 12 }, () =>
    getProposal({ baseUrl, projectId: prepared.projectId, proposalId, fetchImpl: counted })));

  assert.deepEqual(reads.map((read) => read.status), Array(12).fill("fulfilled"));
  assert.deepEqual(statuses, Array(12).fill(200));
  // The pool keeps each connection that it opened, so the count after the reads is the most at one time.
  const after = await sessions();
  assert.equal(after.listener, 1);
  assert.ok(after.pooled >= 1 && after.pooled <= 2, `the Server has ${after.pooled} pooled connections`);
});

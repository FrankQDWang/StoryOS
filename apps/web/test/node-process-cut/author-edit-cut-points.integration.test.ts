// Verification: {"phase":"author-edit-process-cut","after":[]}
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "vitest";

import { applyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { TestServer, startServer, waitFor } from "../support/http-harness.ts";
import { queryStoryOSPostgres, stopStoryOSServer } from "../support/node-integration.ts";
import { NOTHING_STORED, storedCommand, writer } from "../support/stored-command.ts";

const LOCK = 2667;
/** The sessions that wait for the lock of the cut, or that hold it. */
const lockCount = (granted: boolean) => queryStoryOSPostgres(`SELECT count(*) FROM pg_locks
  WHERE locktype = 'advisory' AND objid = ${LOCK} AND ${granted ? "" : "NOT "}granted`);

/** The sessions that wait for the session that the cut stops. */
const waitCount = () => queryStoryOSPostgres(`SELECT count(DISTINCT waits.pid) FROM pg_locks AS waits
  JOIN pg_locks AS stopped ON stopped.locktype = 'advisory' AND stopped.objid = ${LOCK} AND NOT stopped.granted
  WHERE NOT waits.granted AND stopped.pid = ANY(pg_blocking_pids(waits.pid))`);

/** Stops the save of the Project in the trigger `when` until the returned function runs. A later call of it does nothing. */
async function hold(projectId: string, when: string): Promise<() => Promise<void>> {
  const holder = spawn("docker", ["exec", "-i", process.env.STORYOS_TEST_POSTGRES_CONTAINER!, "psql", "-XAt", "-U", "postgres"],
    { stdio: ["pipe", "ignore", "inherit"] });
  const release = async () => {
    const closed = once(holder, "close");
    holder.stdin.end();
    await closed;
    // The database ends the transaction of the stopped Server.
    await waitFor(async () => await lockCount(false) + await lockCount(true), (counts) => counts === "00");
    await queryStoryOSPostgres("DROP FUNCTION IF EXISTS storyos.test_cut() CASCADE");
  };
  let released: Promise<void> | undefined;
  const releaseOnce = () => released ??= release();
  try {
    holder.stdin.write(`SELECT pg_advisory_lock(${LOCK});\n`);
    await waitFor(() => lockCount(true), (count) => count === "1");
    await queryStoryOSPostgres(`CREATE FUNCTION storyos.test_cut() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.project_id = '${projectId}'::uuid THEN PERFORM pg_advisory_xact_lock(${LOCK}); END IF; RETURN NEW; END $$;
      CREATE ${when} FOR EACH ROW EXECUTE FUNCTION storyos.test_cut();`);
  } catch (error) {
    await releaseOnce();
    throw error;
  }
  return releaseOnce;
}

/** The Receipt ids of the saves of the Project. */
const receipts = (projectId: string) => queryStoryOSPostgres(`SELECT string_agg(receipt_id::text, ',') FROM storyos.domain_receipts
  WHERE project_id = '${projectId}'::uuid AND command_kind = 'applyAuthorEdit'`);

/** The place of the cut, and whether the database has the effect of the save after it. */
const CUTS: readonly [string, string | undefined, boolean][] = [
  ["in the reads", "TRIGGER test_cut BEFORE INSERT ON storyos.command_idempotency", false],
  ["in the writes", "TRIGGER test_cut BEFORE INSERT ON storyos.project_snapshots", false],
  ["in the COMMIT", "CONSTRAINT TRIGGER test_cut AFTER INSERT ON storyos.domain_receipts DEFERRABLE INITIALLY DEFERRED", true],
  ["after the COMMIT", undefined, true],
];

test.each(CUTS)("a Server that stops %s of a save leaves one effect after the same request again", async (_name, when, applied) => {
  let started = await startServer();
  let release: (() => Promise<void>) | undefined;
  try {
    const { story, save } = await writer(TestServer.at(started.baseUrl), "Cut Save Novel");
    const request = save("雨落。");
    const idempotencyKey = story.key();
    const { baseUrl, projectId, fetchImpl } = story;
    const send = () => applyAuthorEdit({ baseUrl, projectId, fetchImpl, idempotencyKey, request });

    if (when !== undefined) release = await hold(projectId, when);
    const lost = send().then(() => "answered", () => "lost");
    if (release === undefined) assert.equal(await lost, "answered");
    else await waitFor(() => lockCount(false), (count) => count === "1");
    const stopped = once(started.server, "exit");
    started.server.kill("SIGKILL");
    await stopped;
    if (release !== undefined) assert.equal(await lost, "lost");
    await release?.();

    started = await startServer({ bind: new URL(baseUrl).host });
    const stored = await storedCommand(story, idempotencyKey);
    const receipt = await receipts(projectId);
    if (applied) assert.equal((stored.key as { outcome_kind: string }[])[0]!.outcome_kind, "settled");
    else assert.deepEqual([stored, receipt], [NOTHING_STORED, ""]);
    const { editor_session_state: _state, ...again } = await send();
    assert.equal(again.effect.kind, "authoritative_applied");
    if (applied) assert.equal(again.receipt.receipt_id, receipt);
    assert.deepEqual(await send(), again);
    assert.equal(await receipts(projectId), again.receipt.receipt_id);
  } finally {
    if (started.server.signalCode === null) await stopStoryOSServer(started.server);
    await release?.();
  }
});

test("a save that the page stops while the database does not go on has one effect after the same request again", async () => {
  const started = await startServer();
  let release: (() => Promise<void>) | undefined;
  try {
    const { story, save } = await writer(TestServer.at(started.baseUrl), "Paused Save Novel");
    const { baseUrl, projectId, fetchImpl } = story;
    const command = { baseUrl, projectId, fetchImpl, idempotencyKey: story.key(), request: save("雨落。") };
    release = await hold(projectId, "TRIGGER test_cut BEFORE INSERT ON storyos.project_snapshots");
    const page = new AbortController();
    const lost = applyAuthorEdit({ ...command, signal: page.signal }).then(() => "answered", () => "lost");
    await waitFor(() => lockCount(false), (count) => count === "1");
    page.abort();
    assert.equal(await lost, "lost");
    // The same request waits in the database for the first one, and then the database goes on.
    const again = applyAuthorEdit(command);
    await waitFor(waitCount, (count) => count === "1");
    await release();
    const { editor_session_state: _state, ...applied } = await again;
    assert.equal(applied.effect.kind, "authoritative_applied");
    assert.deepEqual(await applyAuthorEdit(command), applied);
    assert.equal(await receipts(projectId), applied.receipt.receipt_id);
  } finally {
    await stopStoryOSServer(started.server);
    await release?.();
  }
});

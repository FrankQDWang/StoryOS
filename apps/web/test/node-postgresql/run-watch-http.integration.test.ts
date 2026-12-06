// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "vitest";

import * as client from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { TestServer, createStory, drainLeftoverWork, postRun, runRequest, runWorker, settleOnce, settleRun, startServer,
} from "../support/http-harness.ts";
import type { TestStory } from "../support/http-harness.ts";
import { queryStoryOSPostgres, stopStoryOSServer } from "../support/node-integration.ts";
import type { StoryOSServer } from "../support/node-integration.ts";

// ADR 0112 section 5: the Run Watch route with the real Server.
const SEND_TIME = /^: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;

async function startRun(story: TestStory, text: string): Promise<string> {
  const created = await postRun(story.baseUrl, story.fetchImpl, story.projectId, story.key(),
    runRequest(story.chapterIds[0] ?? "", story.key(), text));
  assert.equal(created.effect.kind, "admitted");
  return created.effect.kind === "admitted" ? created.effect.run_id : "";
}

/** The events of an open watch response, read as the Server sends them. */
function eventReader(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const events: { sentAt: string; answer: GetAgentRunResponse }[] = [];
  const take = (): boolean => {
    const end = text.indexOf("\n\n");
    if (end === -1) return false;
    const [comment, data, ...rest] = text.slice(0, end).split("\n");
    assert.deepEqual(rest, []);
    const sentAt = SEND_TIME.exec(comment ?? "")?.[1];
    assert.ok(sentAt !== undefined, `a comment line with the send time comes before the event: ${comment}`);
    assert.ok(data !== undefined && data.startsWith("data: "), `one data line: ${data}`);
    events.push({ sentAt, answer: JSON.parse(data.slice("data: ".length)) as GetAgentRunResponse });
    text = text.slice(end + 2);
    return true;
  };
  return {
    events,
    /** Reads until the response has `count` events, or to its end, where it gives the bytes after the last event. */
    async read(count = Infinity): Promise<string | undefined> {
      for (;;) {
        while (events.length < count && take());
        if (events.length >= count) return undefined;
        const { value, done } = await reader.read();
        if (done) return text;
        text += decoder.decode(value, { stream: true });
      }
    },
  };
}

/** The fields of each complete diagnostic line in the Server stderr. */
function diagnostics(started: StoryOSServer): Record<string, unknown>[] {
  const text = started.stderr();
  return text.slice(0, text.lastIndexOf("\n") + 1).split("\n").filter((line) => line.startsWith("{"))
    .map((line) => (JSON.parse(line) as { fields: Record<string, unknown> }).fields);
}

/** The fields of each diagnostic line of the end of a watch of `runId`. */
function watchEnds(started: StoryOSServer, runId: string): Record<string, unknown>[] {
  return diagnostics(started).filter((fields) => fields.message === "run watch ended" && fields.run_id === runId);
}

/** The first value of `found` that is not `undefined`, when the Server writes the line that gives it in 10 seconds. */
function written<T>(started: StoryOSServer, found: () => T | undefined): Promise<T> {
  return new Promise((resolve, reject) => {
    const limit = setTimeout(() => {
      started.server.stderr?.off("data", check);
      reject(new Error(`the Server did not write the line in 10 seconds: ${started.stderr()}`));
    }, 10_000);
    const check = () => {
      const value = found();
      if (value === undefined) return;
      clearTimeout(limit);
      started.server.stderr?.off("data", check);
      resolve(value);
    };
    started.server.stderr?.on("data", check);
    check();
  });
}

/** The one diagnostic line of the end of the watch of `runId`, when the Server writes it. */
function watchEnd(started: StoryOSServer, runId: string): Promise<Record<string, unknown>> {
  return written(started, () => watchEnds(started, runId)[0]);
}

const withoutCorrelation = ({ correlation_id: _, ...answer }: GetAgentRunResponse) => answer;

function watchUrl(story: TestStory, runId: string): string {
  return `${story.baseUrl}/api/v1/projects/${story.projectId}/agent-runs/${runId}/watch`;
}

/** Runs `check` with a real Server and a new Run. Then the Server must have written one end line for the watch. */
async function withRunWatch(title: string, check: (started: StoryOSServer, story: TestStory, runId: string) =>
  Promise<void>): Promise<void> {
  await drainLeftoverWork();
  const started = await startServer();
  let runId = "";
  try {
    const story = await createStory(TestServer.at(started.baseUrl), { title, assistance: true });
    runId = await startRun(story, "Help with this passage.");
    await check(started, story, runId);
  } finally {
    await stopStoryOSServer(started.server);
  }
  // After the close of its stderr, the count has each line of the Server.
  if (started.server.stderr?.closed === false) await once(started.server.stderr, "close");
  assert.equal(watchEnds(started, runId).length, 1);
  await drainLeftoverWork();
}

// The Wake Notifications of the Worker on `storyos_run` make the Server send each change at once (ADR 0112 section
// 5), so the client gets the second event while the Worker works, before the quiet read 15 seconds after the first.
test("the Run Watch of a real Run gives the Run read, and after the settlement its last event and the end", () =>
  withRunWatch("Run Watch Novel", async (started, story, runId) => {
    const response = await story.fetchImpl(watchUrl(story, runId), { headers: { accept: "text/event-stream" } });
    assert.deepEqual([response.status, response.headers.get("content-type"), response.headers.get("cache-control")],
      [200, "text/event-stream", "no-store"]);
    assert.ok(response.body !== null);
    const watch = eventReader(response.body);
    assert.equal(await watch.read(1), undefined, "the response ended before the event");
    const firstAt = performance.now();
    const read = await client.getAgentRun({ baseUrl: story.baseUrl, projectId: story.projectId, runId,
      fetchImpl: story.fetchImpl });
    assert.deepEqual(withoutCorrelation(watch.events[0]?.answer ?? read), withoutCorrelation(read));
    assert.equal(read.status, "queued");

    // Each Worker pass of the settlement has 100 seconds. Only the second event has the 15-second limit. The test
    // waits for the settlement before each check, so that no Worker pass continues after the stop of the Server.
    const [second, settling] = await Promise.allSettled([
      watch.read(2).then((ended) => ({ ended, after: performance.now() - firstAt })),
      settleRun(story.baseUrl, story, runId, undefined, () => runWorker(["--once"], { timeoutMs: 100_000 })),
    ]);
    if (second.status === "rejected") throw second.reason;
    if (settling.status === "rejected") throw settling.reason;
    assert.equal(second.value.ended, undefined, "the response ended before the second event");
    assert.ok(second.value.after < 15_000, `the client got the second event ${second.value.after} ms after the first`);
    const settled = settling.value;
    assert.equal(settled.status, "completed");
    assert.equal(await watch.read(), "");
    const last = watch.events.at(-1);
    assert.deepEqual(withoutCorrelation(last?.answer ?? read), withoutCorrelation(settled));

    // ADR 0113 section 1: only the read of one Model Attempt has the evidence, as the Run recorded it.
    if (settled.model_attempt.kind !== "present") throw new Error("expected the Model Attempt of the Run");
    const attemptId = settled.model_attempt.model_attempt_id;
    const attempt = await client.getAgentRun({ baseUrl: story.baseUrl, projectId: story.projectId, runId,
      modelAttemptId: attemptId, fetchImpl: story.fetchImpl });
    const recorded: unknown = JSON.parse(await queryStoryOSPostgres(`SELECT payload->'evidence'
      FROM storyos.model_attempts WHERE model_attempt_id = '${attemptId}'::uuid`));
    const answers = [read, settled, ...watch.events.map(({ answer }) => answer), attempt];
    assert.deepEqual(answers.map((answer) => [answer.schema_id, "evidence" in answer]), [
      ...answers.slice(0, -1).map(() => ["storyos.query.agent-run.response.v3", false]),
      ["storyos.query.agent-run.response.v3", true]]);
    assert.ok(Array.isArray(recorded) && recorded.length > 0, "the Model Attempt recorded its evidence");
    assert.deepEqual(attempt.evidence, recorded);

    assert.deepEqual(await watchEnd(started, runId), { message: "run watch ended", project_id: story.projectId,
      run_id: runId, events: watch.events.length, last_sent_at: last?.sentAt, outcome: "settled" });
  }));

test("a client close of a real Run Watch ends the watch with one diagnostic line", () =>
  withRunWatch("Run Watch Close Novel", async (started, story, runId) => {
    const abort = new AbortController();
    const response = await story.fetchImpl(watchUrl(story, runId), { signal: abort.signal });
    assert.ok(response.body !== null);
    const watch = eventReader(response.body);
    assert.equal(await watch.read(1), undefined, "the response ended before the event");
    abort.abort();
    // The paused-time tests prove the count and the send time at a close.
    const { events: _, last_sent_at: __, ...end } = await watchEnd(started, runId);
    assert.deepEqual(end, { message: "run watch ended", project_id: story.projectId, run_id: runId,
      outcome: "client_closed" });
  }));

// ADR 0112 section 3: the Server keeps one listener connection. With its in-process Worker, that one database session
// listens on `storyos_run` for the Run Watches and on `storyos_work` for the Worker.
test("the Server with its in-process Worker listens on both channels in one database session", async () => {
  await drainLeftoverWork();
  const since = await queryStoryOSPostgres("SELECT clock_timestamp()");
  const started = await startServer({ extraEnv: { STORYOS_WORKER: "1" } });
  try {
    // The channels of the current connection: those after the last loss.
    const listens = () => {
      const lines = diagnostics(started);
      return lines.slice(lines.map((fields) => fields.message).lastIndexOf("listener connection lost") + 1)
        .filter((fields) => fields.message === "listener connection listens").map((fields) => fields.channel);
    };
    const channels = await written(started, () => {
      const listened = listens();
      return listened.includes("storyos_run") && listened.includes("storyos_work") ? listened : undefined;
    });
    const sessions = await queryStoryOSPostgres(`SELECT count(*) FROM pg_stat_activity
      WHERE backend_start > '${since}'::timestamptz
        AND query IN ('LISTEN storyos_run', 'LISTEN storyos_work', 'SELECT pg_notification_queue_usage()')`);
    assert.deepEqual([[...channels].sort(), sessions], [["storyos_run", "storyos_work"], "1"]);
  } finally {
    await stopStoryOSServer(started.server);
  }
  await drainLeftoverWork();
});

/** The status and the problem code of one GET with exactly these headers. */
function refusal(baseUrl: string, path: string, headers: Record<string, string>): Promise<[number, string]> {
  return new Promise((resolve, reject) => {
    const sent = httpRequest(new URL(path, baseUrl), { method: "GET", headers }, (answer) => {
      let body = "";
      answer.setEncoding("utf8");
      answer.on("data", (chunk: string) => { body += chunk; });
      answer.on("end", () => resolve([answer.statusCode ?? 0, (JSON.parse(body) as { code: string }).code]));
    });
    sent.on("error", reject);
    sent.end();
  });
}

test("each refusal of the Run read is the refusal of the open of the Run Watch", async () => {
  await drainLeftoverWork();
  const started = await startServer();
  try {
    const server = TestServer.at(started.baseUrl);
    const story = await createStory(server, { title: "Run Watch Refusal Novel", assistance: true });
    const parentId = await startRun(story, "SCRIPT:start_subrun");
    await settleOnce();
    await drainLeftoverWork();
    const subrunId = await queryStoryOSPostgres(`SELECT subrun_run_id::text FROM storyos.subrun_requests
      WHERE parent_run_id = '${parentId}'::uuid`);
    const host = new URL(started.baseUrl).host;
    const admitted = { host, origin: started.baseUrl, cookie: `storyos_session=${story.session}` };
    const cases: [string, string, Record<string, string>][] = [
      ["no session", parentId, { host, origin: started.baseUrl }],
      ["another Host", parentId, { ...admitted, host: "attacker.invalid" }],
      ["another Origin", parentId, { ...admitted, origin: "https://attacker.invalid" }],
      ["another Project Scope", parentId, { ...admitted, cookie: "storyos_session=session-b" }],
      ["a Run that the read does not give", randomUUID(), admitted],
      ["a Subrun ID", subrunId, admitted],
    ];
    const run = (runId: string) => `/api/v1/projects/${story.projectId}/agent-runs/${runId}`;
    const answers = await Promise.all(cases.map(async ([name, runId, headers]) =>
      [name, await refusal(started.baseUrl, `${run(runId)}/watch`, headers)] as const));
    const expected = await Promise.all(cases.map(async ([name, runId, headers]) =>
      [name, await refusal(started.baseUrl, run(runId), headers)] as const));
    assert.deepEqual(answers, expected);
    assert.ok(expected.every(([, [status]]) => status >= 400), JSON.stringify(expected));
    // A refusal of the router or of the path also has no-store. `%FF` is not UTF-8.
    const other = (method: string, runId: string) => story.fetchImpl(`${story.baseUrl}${run(runId)}/watch`, { method })
      .then((answer) => [method, runId, answer.status, answer.headers.get("cache-control"), answer.headers.get("allow")]);
    assert.deepEqual(await Promise.all([other("POST", parentId), other("HEAD", "%FF"), other("GET", "%FF")]),
      [["POST", parentId, 405, "no-store", "GET"], ["HEAD", "%FF", 405, "no-store", "GET"],
        ["GET", "%FF", 400, "no-store", null]]);
  } finally {
    await stopStoryOSServer(started.server);
  }
  await drainLeftoverWork();
});

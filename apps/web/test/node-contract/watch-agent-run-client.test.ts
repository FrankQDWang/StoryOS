import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

import { StoryOSProtocolError, watchAgentRun } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";

// ADR 0112 section 5: the generated client function of the Run Watch.
const BASE = "http://storyos.test";
const PROJECT = "018f0000-0000-7001-8000-000000000201";
const RUN = "018f0000-0000-7001-8000-000000000a34";
const WATCH_URL = `${BASE}/api/v1/projects/${PROJECT}/agent-runs/${RUN}/watch`;
const ANSWER = JSON.parse(readFileSync(new URL(
  "../../../../generated/golden-wire/storyos-public-release-1/watch-agent-run.json", import.meta.url), "utf8",
)) as GetAgentRunResponse;
const SETTLED: GetAgentRunResponse = { ...ANSWER, status: "completed" };
const event = (answer: GetAgentRunResponse) => `: 2026-12-04T10:00:00.000Z\ndata: ${JSON.stringify(answer)}\n\n`;

/** A fake Server that serves only the watch of the test, with a body that the test writes part by part. */
function fakeServer(response: (body: ReadableStream<Uint8Array>) => Response = (body) =>
  new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })) {
  const unexpected: string[] = [];
  const requests: RequestInit[] = [];
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (opened) => { controller = opened; } });
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url !== WATCH_URL || init?.method !== "GET") {
      unexpected.push(`${init?.method} ${url}`);
      throw new Error(`unexpected request ${url}`);
    }
    requests.push(init);
    const answer = response(body);
    init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
    return answer;
  };
  const encoder = new TextEncoder();
  return {
    fetchImpl, unexpected, requests,
    write: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
}

/** Starts a watch and gives each answer and the settlement of the returned promise. */
function watch(server: ReturnType<typeof fakeServer>, signal?: AbortSignal) {
  const answers: GetAgentRunResponse[] = [];
  const waiters: (() => void)[] = [];
  const done = watchAgentRun({ baseUrl: BASE, projectId: PROJECT, runId: RUN, fetchImpl: server.fetchImpl,
    ...(signal === undefined ? {} : { signal }), onAnswer: (answer) => { answers.push(answer); waiters.splice(0).forEach((wake) => wake()); } });
  const answered = (count: number) => answers.length >= count ? Promise.resolve()
    : new Promise<void>((resolve) => { waiters.push(() => { if (answers.length >= count) resolve(); }); });
  return { answers, done, answered };
}

test("an event that arrives in two parts is one answer, and the end of the response settles the watch", async () => {
  const server = fakeServer();
  const watching = watch(server);
  const text = event(ANSWER);
  server.write(text.slice(0, 40));
  server.write(text.slice(40));
  await watching.answered(1);
  server.end();
  await watching.done;
  assert.deepEqual(watching.answers, [ANSWER]);
  assert.deepEqual(server.requests.map((init) => [init.credentials, new Headers(init.headers).get("accept")]),
    [["same-origin", "text/event-stream"]]);
  assert.deepEqual(server.unexpected, []);
});

test("two events in one part are two answers, and a comment line alone gives no answer", async () => {
  const server = fakeServer();
  const watching = watch(server);
  server.write(event(ANSWER) + event(SETTLED) + ": 2026-12-04T10:00:15.000Z\n\n");
  server.end();
  await watching.done;
  assert.deepEqual(watching.answers, [ANSWER, SETTLED]);
  assert.deepEqual(server.unexpected, []);
});

test("a refused open gives its status and its response body", async () => {
  const problem = '{"schema_id":"storyos.problem.v1","code":"authentication_required","message":"Authentication is required."}';
  const server = fakeServer(() => new Response(problem, { status: 401, headers: { "content-type": "application/json" } }));
  const error = await watch(server).done.then(() => undefined, (failure: unknown) => failure);
  assert.ok(error instanceof StoryOSProtocolError);
  assert.deepEqual([error.status, error.responseBody], [401, problem]);
  assert.deepEqual(server.unexpected, []);
});

test("an abort stops the read of the response", async () => {
  const server = fakeServer();
  const abort = new AbortController();
  const watching = watch(server, abort.signal);
  server.write(event(ANSWER));
  await watching.answered(1);
  abort.abort();
  const error = await watching.done.then(() => undefined, (failure: unknown) => failure);
  assert.equal(error instanceof Error && error.name, "AbortError");
  assert.deepEqual(watching.answers, [ANSWER]);
  assert.deepEqual(server.unexpected, []);
});

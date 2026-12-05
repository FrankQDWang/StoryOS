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
function watch(server: ReturnType<typeof fakeServer>, signal?: AbortSignal,
  onEach: (answer: GetAgentRunResponse) => void = () => undefined) {
  const answers: GetAgentRunResponse[] = [];
  const waiters: (() => void)[] = [];
  const done = watchAgentRun({ baseUrl: BASE, projectId: PROJECT, runId: RUN, fetchImpl: server.fetchImpl,
    ...(signal === undefined ? {} : { signal }), onAnswer: (answer) => {
      answers.push(answer);
      onEach(answer);
      waiters.splice(0).forEach((wake) => wake());
    } });
  const answered = (count: number) => answers.length >= count ? Promise.resolve()
    : new Promise<void>((resolve) => { waiters.push(() => { if (answers.length >= count) resolve(); }); });
  return { answers, done, answered };
}

const failure = (done: Promise<void>) => done.then(() => undefined, (error: unknown) => error);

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
  // The watch row has no request header, so the client sends only the media of the response.
  assert.deepEqual(server.requests.map((init) => [init.credentials, Object.fromEntries(new Headers(init.headers))]),
    [["same-origin", { accept: "text/event-stream" }]]);
  assert.deepEqual(server.unexpected, []);
});

test("two events in one part are two answers, and a comment line alone gives no answer", async () => {
  const server = fakeServer();
  const watching = watch(server);
  server.write(event(ANSWER) + event(SETTLED) + ": 2026-12-04T10:00:15.000Z\n\n");
  server.end();
  await watching.done;
  assert.deepEqual([watching.answers, server.unexpected], [[ANSWER, SETTLED], []]);
});

test("a refused open gives its status and its response body", async () => {
  const problem = '{"schema_id":"storyos.problem.v1","code":"authentication_required","message":"Authentication is required."}';
  const server = fakeServer(() => new Response(problem, { status: 401, headers: { "content-type": "application/json" } }));
  const error = await failure(watch(server).done);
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
  const error = await failure(watching.done);
  assert.equal(error instanceof Error && error.name, "AbortError");
  assert.deepEqual([watching.answers, server.unexpected], [[ANSWER], []]);
});

test("an abort in the answer of the first of two events in one part stops before the second event", async () => {
  const server = fakeServer();
  const abort = new AbortController();
  const watching = watch(server, abort.signal, () => abort.abort());
  server.write(`${event(ANSWER)}data: {not json\n\n`);
  const error = await failure(watching.done);
  assert.equal(error instanceof Error && error.name, "AbortError");
  assert.deepEqual([watching.answers, server.unexpected], [[ANSWER], []]);
});

test("a watch with no answer function, no base URL, or no fetch is refused before a request", async () => {
  const server = fakeServer();
  const valid = { baseUrl: BASE, projectId: PROJECT, runId: RUN, fetchImpl: server.fetchImpl, onAnswer: () => undefined };
  const { onAnswer: _, ...noAnswer } = valid;
  const refusals = await Promise.all([
    // @ts-expect-error The type of the function also refuses a call with no answer function.
    failure(watchAgentRun(noAnswer)),
    failure(watchAgentRun({ ...valid, baseUrl: "" })),
    failure(watchAgentRun({ ...valid, projectId: "" })),
    failure(watchAgentRun({ ...valid, runId: "" })),
    // @ts-expect-error The type of the function also refuses a fetch that is not a function.
    failure(watchAgentRun({ ...valid, fetchImpl: "fetch" })),
  ]);
  assert.deepEqual(refusals.map((error) => error instanceof TypeError && error.message), [
    "watchAgentRun requires onAnswer", "StoryOS watch requires a non-empty baseUrl", "watchAgentRun requires projectId",
    "watchAgentRun requires runId",
    "StoryOS watch requires a fetch implementation"]);
  assert.deepEqual([server.requests, server.unexpected], [[], []]);
});

test("an event with invalid JSON is refused with its text", async () => {
  const server = fakeServer();
  const watching = watch(server);
  server.write("data: {not json\n\n");
  const error = await failure(watching.done);
  assert.ok(error instanceof StoryOSProtocolError);
  assert.deepEqual([error.code, error.status, error.responseBody, watching.answers, server.unexpected],
    ["query_invalid_json", 200, "{not json", [], []]);
});

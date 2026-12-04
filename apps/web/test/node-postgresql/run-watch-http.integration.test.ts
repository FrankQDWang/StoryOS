// Verification: {"phase":"http-main","after":[]}
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { randomUUID } from "node:crypto";
import { test } from "vitest";

import * as client from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { TestServer, createStory, drainLeftoverWork, postRun, runRequest, settleOnce, settleRun, startServer,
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
    /** Reads until the response has `count` events. */
    async until(count: number): Promise<void> {
      while (events.length < count) {
        if (take()) continue;
        const { value, done } = await reader.read();
        assert.equal(done, false, "the response ended before the event");
        text += decoder.decode(value, { stream: true });
      }
    },
    /** Reads to the end of the response and gives the bytes after the last event. */
    async end(): Promise<string> {
      for (;;) {
        while (take());
        const { value, done } = await reader.read();
        if (done) return text;
        text += decoder.decode(value, { stream: true });
      }
    },
  };
}

/** The first JSON line of the Server stderr that `matches`, when the Server writes it. */
function stderrLine(started: StoryOSServer, matches: (line: Record<string, unknown>) => boolean) {
  const find = () => started.stderr().split("\n").filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>).find(matches);
  return new Promise<Record<string, unknown>>((resolve) => {
    const check = () => {
      const line = find();
      if (line === undefined) return;
      started.server.stderr?.off("data", check);
      resolve(line);
    };
    started.server.stderr?.on("data", check);
    check();
  });
}

const withoutCorrelation = ({ correlation_id: _, ...answer }: GetAgentRunResponse) => answer;

// In this ticket the event after the settlement comes from the read of a quiet watch, approximately 15 seconds
// after the first event. EW-03 makes it come at once with no change of this test.
test("the Run Watch of a real Run gives the Run read, and after the settlement its last event and the end", async () => {
  await drainLeftoverWork();
  const started = await startServer();
  try {
    const story = await createStory(TestServer.at(started.baseUrl), { title: "Run Watch Novel", assistance: true });
    const runId = await startRun(story, "Help with this passage.");
    const response = await story.fetchImpl(`${story.baseUrl}/api/v1/projects/${story.projectId}/agent-runs/${runId}/watch`,
      { headers: { accept: "text/event-stream" } });
    assert.deepEqual([response.status, response.headers.get("content-type"), response.headers.get("cache-control")],
      [200, "text/event-stream", "no-store"]);
    assert.ok(response.body !== null);
    const watch = eventReader(response.body);
    await watch.until(1);
    const read = await client.getAgentRun({ baseUrl: story.baseUrl, projectId: story.projectId, runId,
      fetchImpl: story.fetchImpl });
    assert.deepEqual(withoutCorrelation(watch.events[0]?.answer ?? read), withoutCorrelation(read));
    assert.equal(read.status, "queued");

    const settled = await settleRun(story.baseUrl, story, runId);
    assert.equal(settled.status, "completed");
    assert.equal(await watch.end(), "");
    const last = watch.events.at(-1);
    assert.deepEqual([watch.events.length, withoutCorrelation(last?.answer ?? read)], [2, withoutCorrelation(settled)]);

    const ended = await stderrLine(started, (line) => (line.fields as { message?: string }).message === "run watch ended");
    assert.deepEqual(ended.fields, { message: "run watch ended", project_id: story.projectId, run_id: runId, events: 2,
      last_sent_at: last?.sentAt, outcome: "settled" });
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
  } finally {
    await stopStoryOSServer(started.server);
  }
  await drainLeftoverWork();
});

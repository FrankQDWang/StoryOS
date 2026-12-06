import { act, createElement } from "react";
import { expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { NO_RESULT_SENTENCE } from "../../src/assistant-run-outcome.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

const RUN = "018f0000-0000-7001-8000-000000010901";
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const PREFIX = `/api/v1/projects/${PROJECT}`;
const RUN_READ = `GET ${PREFIX}/agent-runs/${RUN}`;
const WATCH = `${RUN_READ}/watch`;

/** The read of the Run with `status` and the fields of `fields`. */
function runRead(status: GetAgentRunResponse["status"], fields: Partial<GetAgentRunResponse> = {}) {
  return { ...agentRunFixture, project_scope: scope, run_id: RUN, status, decision: { kind: "absent" }, ...fields };
}

/** One request to the fake Server. It is answered when the panel read the whole response body. */
type Request = { request: string; held: boolean; answered: boolean };

/** Runs the next task. A message is a task also when a test fakes `setTimeout`. */
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(undefined);
});

/**
 * A fake Server that serves only the reads of the panel: the assistance, the Skills, the research sources, the Run
 * from `run`, and the Run Watch that `watch` holds open. It records each other request in `unexpected` and throws.
 */
function fakeServer(run: () => Promise<Response>) {
  const watch = runWatchFake();
  const routes: Record<string, (init: RequestInit | undefined) => Promise<Response>> = {
    [`GET ${PREFIX}/assistance`]: async () => jsonResponse({ ...assistanceFixture, project_scope: scope }),
    [`GET ${PREFIX}/skills`]: async () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }),
    [`${RUN_READ}/research-sources`]: async () => jsonResponse({ code: "not_found" }, 404),
    [RUN_READ]: run,
    [WATCH]: async (init) => watch.answer(init),
  };
  const unexpected: string[] = [];
  const requests: Request[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const route = routes[request];
    if (route === undefined) {
      unexpected.push(request);
      throw new Error(`Unexpected request ${request}`);
    }
    // The response of the Run Watch stays open.
    const entry: Request = { request, held: request === WATCH, answered: false };
    requests.push(entry);
    const response = await route(init);
    const text = response.text.bind(response);
    response.text = async () => {
      try {
        return await text();
      } finally {
        entry.answered = true;
      }
    };
    return response;
  };
  return {
    fetchImpl, unexpected, watch,
    /**
     * Waits until each request that is not held is answered, and the panel handled each answer: the work after an
     * answer runs in microtasks, and they all run before the next task.
     */
    settle: async () => {
      do {
        await act(async () => { await nextTask(); });
      } while (requests.some((entry) => !entry.held && !entry.answered));
    },
  };
}

function seedRun() {
  seedProseRequest({
    scope, message: "Revise this passage: keep the voice.", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000010902", idempotencyKey: "018f0000-0000-7001-8000-000000010903",
    snapshotId: "018f0000-0000-7001-8000-000000010904", runId: RUN, conversationId: agentRunFixture.conversation_id,
  });
}

const ADVISORY = { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000010905", selected: true,
  text: "Keep the second sentence.", continuation: { kind: "absent" } } as GetAgentRunResponse["decision"];
const SEARCH = { kind: "tool_request", decision_id: "018f0000-0000-7001-8000-000000010906",
  calls: [{ kind: "search", query: "tide tables", outcome: "settled" }] } as GetAgentRunResponse["decision"];

it.each([
  ["a completed Run", runRead("completed", { decision: ADVISORY }), ["Keep the second sentence."]],
  ["a Run that stopped with no result", runRead("waiting"), [NO_RESULT_SENTENCE]],
  ["a cancelled Run", runRead("cancelled"), []],
])("keeps the shown result and the preview text between requests, takes newer text, and removes the preview when %s "
  + "settles", async (_, settled, results) => {
  seedRun();
  const reads = [
    // A search step shows its line, and the next request of the Run writes text.
    runRead("claimed", { decision: SEARCH }),
    runRead("claimed", { run_preview: { answer_text: "I revise **the** passage", change_texts: ["Guard the narr"] } }),
    runRead("claimed"),
    runRead("claimed", { run_preview: { answer_text: "", change_texts: [""] } }),
    // A later `propose_edit` call revises the change (ADR 0109 section 2).
    runRead("claimed", { run_preview: { answer_text: "I revise the passage and keep the voice.",
      change_texts: ["Keep the quiet pace.", "Wi"] } }),
    settled,
  ];
  let served = 0;
  const server = fakeServer(async () => {
    if (served === 1) throw new Error("Unexpected Run read");
    return jsonResponse(reads[served++]);
  });
  const panel = openPanelHost();
  const { host, root } = panel;
  const panelState = () => ({
    status: host.querySelector("[data-assistant-run-status]")?.textContent ?? null,
    results: [...host.querySelectorAll("[data-assistant-result]")].map((line) => line.textContent),
    answer: host.querySelector(".assistant-run-preview-answer")?.textContent ?? null,
    bold: host.querySelector(".assistant-run-preview-answer strong")?.textContent ?? null,
    changes: [...host.querySelectorAll("[data-run-preview-change]")].map((line) => line.textContent),
  });
  try {
    await act(async () => {
      root.render(createElement(WritingAssistantPanel, {
        collapsed: false,
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl: server.fetchImpl,
          cryptoImpl: crypto },
      }));
    });
    await server.settle();
    const states = [panelState()];
    // The read at the mount gives the first answer, and each event of the Run Watch the next one.
    for (const event of reads.slice(1)) {
      await act(async () => { server.watch.last.send(event); });
      await server.settle();
      states.push(panelState());
    }

    const working = { status: "正在处理…", results: ["已联网搜索：tide tables"], answer: null, bold: null, changes: [] };
    const first = { ...working, answer: "I revise the passage", bold: "the", changes: ["Guard the narr"] };
    expect({ states, open: server.watch.open, unexpected: server.unexpected }).toEqual({
      states: [
        working,
        first,
        first,
        first,
        { ...first, answer: "I revise the passage and keep the voice.", bold: null,
          changes: ["Keep the quiet pace.", "Wi"] },
        { status: null, results, answer: null, bold: null, changes: [] },
      ],
      open: 0,
      unexpected: [],
    });
  } finally {
    await panel.close();
  }
});

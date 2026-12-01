import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { NO_RESULT_SENTENCE } from "../../src/assistant-run-outcome.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

const RUN = "018f0000-0000-7001-8000-000000010901";
const scope = { owner_user_id: OWNER, project_id: PROJECT };

/** The read of the Run with `status` and the fields of `fields`. */
function runRead(status: GetAgentRunResponse["status"], fields: Partial<GetAgentRunResponse> = {}) {
  return { ...agentRunFixture, project_scope: scope, run_id: RUN, status, decision: { kind: "absent" }, ...fields };
}

/** A fetch that serves the assistance read and the Run reads, and throws on each other request. */
function servedFetch(run: () => Promise<Response>): typeof fetch {
  return async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = input instanceof Request ? input.method : init?.method ?? "GET";
    if (method === "GET" && path.endsWith("/assistance")) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (method === "GET" && path.endsWith(`/agent-runs/${RUN}`)) return run();
    throw new Error(`Unexpected request ${method} ${path}`);
  };
}

function seedRun() {
  seedProseRequest({
    scope, message: "Revise this passage: keep the voice.", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000010902", idempotencyKey: "018f0000-0000-7001-8000-000000010903",
    snapshotId: "018f0000-0000-7001-8000-000000010904", runId: RUN, conversationId: agentRunFixture.conversation_id,
  });
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) await act(async () => { await Promise.resolve(); });
};

afterEach(() => { vi.useRealTimers(); });

const ADVISORY = { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000010905", selected: true,
  text: "Keep the second sentence.", continuation: { kind: "absent" } };

it.each([
  ["a completed Run", runRead("completed", { decision: ADVISORY as GetAgentRunResponse["decision"] }),
    "Keep the second sentence."],
  ["a Run that stopped with no result", runRead("waiting"), NO_RESULT_SENTENCE],
  ["a cancelled Run", runRead("cancelled"), null],
])("keeps the preview text between requests, takes newer text, and removes it when %s settles", async (_, settled,
  result) => {
  seedRun();
  const reads = [
    runRead("claimed", { run_preview: { answer_text: "I revise **the** passage", change_texts: ["Guard the narr"] } }),
    runRead("claimed"),
    runRead("claimed", { run_preview: { answer_text: "", change_texts: [""] } }),
    // A later `propose_edit` call revises the change (ADR 0109 section 2).
    runRead("claimed", { run_preview: { answer_text: "I revise the passage and keep the voice.",
      change_texts: ["Keep the quiet pace.", "Wi"] } }),
    settled,
  ];
  let served = 0;
  const fetchImpl = servedFetch(async () => {
    if (served === reads.length) throw new Error("Unexpected Run read");
    return jsonResponse(reads[served++]);
  });
  const scheduled: Array<() => void> = [];
  const panel = openPanelHost();
  const { host, root } = panel;
  const panelState = () => {
    const box = host.querySelector("[data-run-preview-changes]");
    return {
      status: host.querySelector("[data-assistant-run-status]")?.textContent ?? null,
      answer: host.querySelector(".assistant-run-preview-answer")?.textContent ?? null,
      bold: host.querySelector(".assistant-run-preview-answer strong")?.textContent ?? null,
      notice: box?.querySelector("[data-run-preview-notice]")?.textContent ?? null,
      changes: [...box?.querySelectorAll("[data-run-preview-change]") ?? []].map((line) => line.textContent),
      controls: box?.querySelectorAll("button, a").length ?? 0,
      result: host.querySelector("[data-assistant-result]")?.textContent ?? null,
    };
  };
  try {
    await act(async () => {
      root.render(createElement(WritingAssistantPanel, {
        collapsed: false,
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
        scheduleRefresh: (refresh) => {
          scheduled.push(refresh);
          return () => {
            const index = scheduled.indexOf(refresh);
            if (index >= 0) scheduled.splice(index, 1);
          };
        },
      }));
    });
    await settle();
    const states = [panelState()];
    while (served < reads.length) {
      const refresh = scheduled.shift();
      expect(refresh).toBeDefined();
      await act(async () => { refresh!(); });
      await settle();
      states.push(panelState());
    }

    const first = { status: "正在处理…", answer: "I revise the passage", bold: "the", notice: "正在写修改建议…",
      changes: ["Guard the narr"], controls: 0, result: null };
    expect({ states, pending: scheduled.length }).toEqual({
      states: [
        first,
        first,
        first,
        { ...first, answer: "I revise the passage and keep the voice.", bold: null,
          changes: ["Keep the quiet pace.", "Wi"] },
        { status: null, answer: null, bold: null, notice: null, changes: [], controls: 0, result },
      ],
      pending: 0,
    });
  } finally {
    await panel.close();
  }
});

it("reads a working Run 500 ms after the previous read answered, and starts no read while a read is open", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  seedRun();
  const answers: Array<(response: Response) => void> = [];
  const fetchImpl = servedFetch(() => new Promise((resolve) => { answers.push(resolve); }));
  const panel = openPanelHost();
  const { root } = panel;
  const advance = async (ms: number) => {
    await act(async () => { vi.advanceTimersByTime(ms); });
    await settle();
    return answers.length;
  };
  const answer = async (read: object) => {
    await act(async () => { answers.at(-1)!(jsonResponse(read)); });
    await settle();
  };
  try {
    await act(async () => {
      root.render(createElement(WritingAssistantPanel, {
        collapsed: false,
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
      }));
    });
    await settle();
    // The read of the stored request is open.
    const openFirst = await advance(5000);
    await answer(runRead("claimed"));
    const before = await advance(499);
    const at = await advance(1);
    const openSecond = await advance(5000);
    await answer(runRead("completed", { decision: ADVISORY as GetAgentRunResponse["decision"] }));
    const settled = await advance(5000);

    expect({ openFirst, before, at, openSecond, settled })
      .toEqual({ openFirst: 1, before: 1, at: 2, openSecond: 2, settled: 2 });
  } finally {
    await panel.close();
  }
});

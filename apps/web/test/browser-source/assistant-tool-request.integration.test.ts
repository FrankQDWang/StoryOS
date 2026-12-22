import { act, createElement } from "react";
import { expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

const RUN = "018f0000-0000-7001-8000-000000000c81";
const DECISION = "018f0000-0000-7001-8000-000000000c85";

it("shows one line for each research call of a function request, an earlier call that may have run, and no identifier", async () => {
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  seedProseRequest({
    scope, message: "Check the tide tables of 1890.", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000000c82", idempotencyKey: "018f0000-0000-7001-8000-000000000c83",
    snapshotId: "018f0000-0000-7001-8000-000000000c84", runId: RUN, conversationId: agentRunFixture.conversation_id,
  });
  const fetchImpl: typeof fetch = async (input) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/assistance")) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    const [earlier] = sourcesFixture.unknown_calls;
    const unknown = (tail: string, call: object) => ({ ...earlier!, decision_id: DECISION,
      tool_call_id: `018f0000-0000-7001-8000-000000000${tail}`, call });
    const unknown_calls = [earlier, unknown("c86", { kind: "search", query: "port records", outcome: "unknown" }),
      unknown("c87", { kind: "page_read", urls: ["https://e.org/log"], outcome: "unknown" })];
    if (path.endsWith(`/agent-runs/${RUN}`)) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, status: "completed",
        decision: { kind: "tool_request", decision_id: DECISION, calls: [
          { kind: "search", query: "tide tables of 1890", outcome: "settled" },
          { kind: "page_read", urls: ["https://e.org/tides", "https://e.org/port"], outcome: "settled" },
          { kind: "search", query: "harbour log", outcome: "failed" },
          { kind: "search", query: "port records", outcome: "unknown" },
          { kind: "page_read", urls: ["https://e.org/log"], outcome: "unknown" },
        ] }, unknown_calls });
    }
    if (path.endsWith(`/agent-runs/${RUN}/research-sources`)) {
      return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: RUN, snapshots: [], gaps: [],
        unknown_calls });
    }
    throw new Error(`Unexpected request ${path}`);
  };
  const panel = openPanelHost();
  const { host, root } = panel;
  try {
    await act(async () => {
      root.render(createElement(WritingAssistantPanel, {
        collapsed: false,
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
      }));
    });
    for (let turn = 0; turn < 8; turn += 1) await act(async () => { await Promise.resolve(); });

    expect({
      result: host.querySelector("[data-assistant-result]")?.textContent ?? null,
      sources: [...host.querySelectorAll("[data-assistant-research-sources] li")].map(item => item.textContent),
      showsIdentifier: [RUN, DECISION].some(id => host.textContent?.includes(id) ?? false),
    }).toEqual({
      // A settled call is a step of the Run Timeline, so it has no line here (issue 2524).
      result: "有一次联网检索没有完成。",
      // Each call with an unknown outcome is in the source list, also a call of the last request (issue 2539).
      sources: ["可能已联网搜索，但没有收到结果：harbour log of 1890", "可能已联网搜索，但没有收到结果：port records",
        "可能已阅读，但没有收到结果：https://e.org/log"],
      showsIdentifier: false,
    });
  } finally {
    await panel.close();
  }
});

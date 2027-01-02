import { act, createElement } from "react";
import { expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { MODEL_SETTINGS_CHANGED_SENTENCE, NO_CREDENTIAL_SENTENCE, STOP_SENTENCES } from "../../src/assistant-run-outcome.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse, noConversations } from "./scenario.ts";

const RUN = "018f0000-0000-7001-8000-000000000c61";
const ATTEMPT = "018f0000-0000-7001-8000-000000000c62";
const NO_RESULT = "没有收到这次的结果，正文没有改动。请重新发送。";

const retrieval = {
  kind: "present", reconciliation_id: "018f0000-0000-7001-8000-000000000c63", disposition: "kept_unknown",
  keep_reason: "unknown_result", original_model_attempt_id: ATTEMPT, repeats_original_create: false,
  resumes_stream: false, proves_create_idempotency: false, supplies_decision: false, supplies_tool_call: false,
  advances_continuation: false, reservation_released: false, usage_kind: "unknown",
};
const successor = (disposition: string) => ({
  kind: "present", recovery_id: "018f0000-0000-7001-8000-000000000c64", disposition,
  predecessor_model_attempt_id: ATTEMPT, model_invocation_id: "018f0000-0000-7001-8000-000000000c65",
  predecessor_fenced: true, allowance_consumed: true, predecessor_usage_kind: "unknown",
  predecessor_reservation_released: false, successor_settles_predecessor: false, supplies_tool_call: false,
  advances_predecessor_continuation: false, reuses_changed_context: false,
});

it.each([
  ["an unknown outcome that waits", { status: "waiting", stop_reason: "no_complete_answer", original_result_retrieval: retrieval },
    STOP_SENTENCES.no_complete_answer, true],
  ["a paused successor", { status: "paused", stop_reason: "no_complete_answer", original_result_retrieval: retrieval,
    unknown_create_successor: { ...successor("paused"), pause_reason: "budget_insufficient" } },
  STOP_SENTENCES.no_complete_answer, true],
  // A continuation whose ToolCall effect is unknown pauses before its fence (ADR 0088).
  ["a paused continuation successor", { status: "paused", stop_reason: "no_complete_answer", original_result_retrieval: retrieval,
    unknown_create_successor: { ...successor("paused"), pause_reason: "unresolved_effect",
      predecessor_fenced: false, allowance_consumed: false } }, STOP_SENTENCES.no_complete_answer, true],
  // No record proves the cause of a cut response below its output limit.
  ["a successor with no result", { status: "completed", original_result_retrieval: retrieval,
    unknown_create_successor: successor("dispatched") }, NO_RESULT, true],
  // A `finish` call with an empty answer gives the Run no result (ADR 0111).
  ["a completed Run with no result", { status: "completed", stop_reason: "no_text" }, STOP_SENTENCES.no_text, true],
  ["a request that did not leave StoryOS", { status: "completed", stop_reason: "not_sent" }, STOP_SENTENCES.not_sent, true],
  ["a successor that the model destination refused", { status: "completed", stop_reason: "destination_refused",
    original_result_retrieval: retrieval, unknown_create_successor: successor("dispatched") },
  STOP_SENTENCES.destination_refused, true],
  ["a response that used all its output tokens", { status: "completed", stop_reason: "output_limit" },
    STOP_SENTENCES.output_limit, true],
  ["a last step with no text", { status: "completed", stop_reason: "step_limit" }, STOP_SENTENCES.step_limit, true],
  ["a request with no model service key", { status: "refused",
    decision: { kind: "execution_refused", capability: "destination_credential_unavailable" } }, NO_CREDENTIAL_SENTENCE, true],
  ["a request that waited during a change of the model binding", { status: "refused",
    decision: { kind: "execution_refused", capability: "model_use_binding_stale" } }, MODEL_SETTINGS_CHANGED_SENTENCE, true],
  ["a request that waited during a change of the Model Registration", { status: "refused",
    decision: { kind: "execution_refused", capability: "model_registration_drift" } }, MODEL_SETTINGS_CHANGED_SENTENCE, true],
  // The Server gave this refusal before #2656. An old record keeps its sentence.
  ["a request after one with no result", { status: "refused",
    decision: { kind: "execution_refused", capability: "expiry_rebuild_unknown_create" } },
  "上一条请求还没有结果，请开始新对话。", true],
  ["a request that the model destination refused", { status: "refused",
    decision: { kind: "execution_refused", capability: "destination_refused" } },
  "模型服务拒绝了这次请求，正文没有改动。你可以重试，或继续手动写作。", true],
  ["an input above the model window", { status: "refused",
    decision: { kind: "execution_refused", capability: "conversation_too_long" } },
  "这段对话已经太长，请开始一个新对话。你可以继续手动写作。", false],
  ["a research request that no Tool can execute now", { status: "refused",
    decision: { kind: "execution_refused", capability: "research_tool_unavailable" } },
  "联网检索现在不可用，正文没有改动。你可以重试，或继续手动写作。", true],
])("shows %s as a stopped request with one sentence and a new conversation", async (_, run, sentence, again) => {
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  seedProseRequest({
    scope, message: "Help with this passage.", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000000c66", idempotencyKey: "018f0000-0000-7001-8000-000000000c67",
    runId: RUN, conversationId: agentRunFixture.conversation_id,
  });
  // The fake serves only these requests. It records each other request, for example a Run Watch, which a stopped
  // request does not open.
  const P = `/api/v1/projects/${PROJECT}`;
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (name === `GET ${P}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (name === `GET ${P}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (name === `GET ${P}/conversations`) return jsonResponse(noConversations(scope));
    if (name === `GET ${P}/agent-runs/${RUN}`) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN,
        decision: { kind: "absent" }, original_result_retrieval: { kind: "absent" },
        unknown_create_successor: { kind: "absent" }, ...run });
    }
    unexpected.push(name);
    throw new Error(`Unexpected request ${name}`);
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
    for (let turn = 0; turn < 5; turn += 1) await act(async () => { await Promise.resolve(); });
    const newConversation = host.querySelector<HTMLButtonElement>("[data-assistant-new-conversation]");

    const result = host.querySelector("[data-assistant-result]")?.textContent ?? null;

    expect({
      result,
      // The panel has no research control: research needs no switch (ADR 0090).
      researchControl: host.querySelector("[data-research-tool]") !== null,
      // No stopped request tells the author that research is not open (#1426).
      saysResearchNotOpen: result?.includes("没有开放") ?? null,
      runStatus: host.querySelector("[data-assistant-run-status]")?.textContent ?? null,
      newConversationEnabled: newConversation?.disabled === false,
      // The Run is settled, so the place of the send button has no stop square.
      stop: host.querySelector("[data-cancel-agent-run]") !== null,
      // A turn whose next version gets the same refusal has no 重新生成.
      again: host.querySelector("[data-regenerate-answer]") !== null,
      unexpected,
    }).toEqual({
      result: sentence,
      researchControl: false,
      saysResearchNotOpen: false,
      runStatus: null,
      newConversationEnabled: true,
      stop: false,
      again,
      unexpected: [],
    });
  } finally {
    await panel.close();
  }
});

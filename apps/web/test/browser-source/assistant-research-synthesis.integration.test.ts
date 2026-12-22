import { expect, it } from "vitest";
import type { SourceGapReason } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import { researchArtifactLines } from "../../src/assistant-run-outcome.ts";
import { seedProseRequest } from "./assistant-panel-harness.ts";
import { P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

const RUN = artifactFixture.artifact.lineage.run_id;
const ARTIFACT = artifactFixture.artifact.research_artifact_id;
const PREDECESSOR = "018f0000-0000-7001-8000-000000000e95";

// The getAgentRun facts of a continuation whose Retrieve answered 404 and whose one successor
// settled the synthesis (ADR 0088): the retrieval keeps the unknown outcome of the predecessor.
const recovered = {
  original_result_retrieval: { kind: "present", reconciliation_id: "018f0000-0000-7001-8000-000000000e96",
    disposition: "kept_unknown", keep_reason: "unknown_result", original_model_attempt_id: PREDECESSOR,
    repeats_original_create: false, resumes_stream: false, proves_create_idempotency: false,
    supplies_decision: false, supplies_tool_call: false, advances_continuation: false,
    reservation_released: false, usage_kind: "unknown" },
  unknown_create_successor: { kind: "present", recovery_id: "018f0000-0000-7001-8000-000000000e97",
    disposition: "dispatched", predecessor_model_attempt_id: PREDECESSOR,
    successor_model_attempt_id: artifactFixture.artifact.lineage.model_attempt_id,
    model_invocation_id: "018f0000-0000-7001-8000-000000000e98", predecessor_fenced: true,
    allowance_consumed: true, predecessor_usage_kind: "reported", predecessor_reservation_released: true,
    successor_settles_predecessor: false, supplies_tool_call: false,
    advances_predecessor_continuation: false, reuses_changed_context: false },
};

useArrivalWorkspace();

/**
 * Opens the workspace with a completed Run whose result is the research synthesis. `recovery` adds the getAgentRun
 * facts of a recovered synthesis.
 */
async function openSynthesis(recovery: object) {
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  const { decision_id } = artifactFixture.artifact.lineage;
  const { root } = await openWorkspace((server) => {
    server.assistance = true;
    server.run = { ...agentRunFixture, project_scope: scope, run_id: RUN, status: "completed",
      decision: { kind: "research_synthesis", decision_id, selected: true, research_artifact_id: ARTIFACT,
        continuation: { kind: "absent" } },
      results: [{ kind: "research_artifact", decision_id, research_artifact_id: ARTIFACT }], ...recovery };
    server.routes.set(`GET ${P}/research-artifacts/${ARTIFACT}`, () =>
      jsonResponse({ ...artifactFixture, project_scope: scope }));
    seedProseRequest({
      scope, message: "Check the tide tables of 1890.", chapterId: CHAPTER,
      correlationId: "018f0000-0000-7001-8000-000000000e92", idempotencyKey: "018f0000-0000-7001-8000-000000000e93",
      snapshotId: "018f0000-0000-7001-8000-000000000e94", runId: RUN, conversationId: agentRunFixture.conversation_id,
    });
  });
  const panel = root.querySelector<HTMLElement>("[data-writing-assistant]")!;
  await expect.poll(() => panel.querySelector("[data-assistant-research-artifact] li")).not.toBeNull();
  return panel;
}

it.each([
  ["a synthesis", {}],
  ["the synthesis of a continuation successor", recovered],
])("shows %s with numbered citations and a gap reason, and no identifier", async (_, recovery) => {
  const host = await openSynthesis(recovery);
  const time = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
  const shown = host.querySelector("[data-assistant-research-artifact]");
  const { citations } = artifactFixture.artifact;
  const identifiers = [RUN, ARTIFACT, artifactFixture.artifact.content_digest,
    citations[0]!.snapshot!.source_snapshot_id, citations[1]!.gap!.source_gap_id, citations[0]!.snapshot!.tool_call_id];

  expect({
    lines: [...shown?.querySelectorAll("p, li") ?? []].map(item => item.textContent),
    showsIdentifier: identifiers.some(id => host.textContent?.includes(id) ?? false),
  }).toEqual({
    lines: [
      "High water was at 10.42. The port log is not available.",
      "High water at Liverpool was at 10.42. [1]",
      "The port log could not be read. [2]",
      `[1] Liverpool tide table 1890（获取于 ${time.format(new Date("2026-11-11T03:00:00.000Z"))}）`,
      "[2] https://example.org/port：无法获取（读取失败）",
    ],
    showsIdentifier: false,
  });
});

it("shows the reason of each gap in the citation list", () => {
  const reasons: SourceGapReason[] = ["failed", "empty", "missing", "unattributed"];
  const { gap } = artifactFixture.artifact.citations[1]!;
  expect(researchArtifactLines({ ...artifactFixture.artifact, claims: [], citations: reasons.map((reason) =>
    ({ kind: "gap", gap: { ...gap!, locator: `https://example.org/${reason}`, reason } })) }).citations).toEqual([
    "[1] https://example.org/failed：无法获取（读取失败）",
    "[2] https://example.org/empty：无法获取（网页没有文字）",
    "[3] https://example.org/missing：无法获取（检索结果中没有这个网页）",
    "[4] https://example.org/unattributed：无法获取（无法确认内容来自这个网页）",
  ]);
});

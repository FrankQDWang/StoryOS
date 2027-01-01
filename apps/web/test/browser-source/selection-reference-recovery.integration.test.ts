import { act, createElement } from "react";
import { expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import { addDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse, noConversations } from "./scenario.ts";

const RUN = "018f0000-0000-7001-8000-000000000c71";
const CORRELATION = "018f0000-0000-7001-8000-000000000c72";

function reference(start: number, end: number): ChapterTextReference {
  return { kind: "chapter_text", chapter_id: CHAPTER, base_authoritative_revision_id: REVISION,
    coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    start: { manuscript_block_id: BLOCK, offset: start }, end: { manuscript_block_id: BLOCK, offset: end } };
}

it("removes the sent references when the answer comes after a reload", async () => {
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  const label = { chapter: "第 1 章 渡口", part: { kind: "paragraphs" as const, first: 1, last: 1 } };
  const [sent] = addDraftReferences(scope, [{ reference: reference(0, 2), label, moved: false }])!;
  // The author added this reference while the request waited for its acknowledgement.
  const [added] = addDraftReferences(scope, [{ reference: reference(3, 5), label, moved: false }])!;
  // The request went to the Server, and its answer did not come back, so the page sends it again.
  seedProseRequest({
    scope, message: "Help with this passage.", chapterId: CHAPTER, correlationId: CORRELATION,
    idempotencyKey: "018f0000-0000-7001-8000-000000000c73", conversationId: agentRunFixture.conversation_id,
    request: { command_schema: "storyos.command.create-agent-run.request.v2", create_agent_run_input: {
      conversation: { kind: "existing", conversation_id: agentRunFixture.conversation_id },
      author_message: { text: "Help with this passage." }, working_target: { kind: "selection_references",
        source_chapter_id: CHAPTER, references: [reference(0, 2)] }, instruction: { kind: "absent" },
      cause: { kind: "author_request" }, client_contract_revision: "web", security_policy_revision: "policy",
      correlation_id: CORRELATION } },
    references: [reference(0, 2)], referenceLabels: ["第 1 章 渡口（第 1 段）"], referenceKeys: [sent],
  });
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const project = `/api/v1/projects/${PROJECT}`;
    if (route === `GET ${project}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === `GET ${project}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (route === `GET ${project}/conversations`) return jsonResponse(noConversations(scope));
    if (route === `POST ${project}/agent-runs`) return jsonResponse({ ...createFixture, project_scope: scope,
      conversation_id: agentRunFixture.conversation_id, effect: { ...createFixture.effect, run_id: RUN,
        conversation_id: agentRunFixture.conversation_id } }, 202);
    if (route === `GET ${project}/agent-runs/${RUN}`) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, status: "completed",
        decision: { kind: "absent" }, original_result_retrieval: { kind: "absent" },
        unknown_create_successor: { kind: "absent" } });
    }
    unexpected.push(route);
    throw new Error(`Unexpected request ${route}`);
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
    await expect.poll(() => host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-dispatch"))
      .toBe("completed");

    expect({
      draft: draftEntries(scope).map((entry) => entry.key),
      composer: host.querySelectorAll("[data-selection-reference-label]").length,
      history: [...host.querySelectorAll("[data-sent-reference-label]")].map((item) => item.textContent),
      unexpected,
    }).toEqual({ draft: [added], composer: 1, history: ["第 1 章 渡口（第 1 段）"], unexpected: [] });
  } finally {
    await panel.close();
  }
});

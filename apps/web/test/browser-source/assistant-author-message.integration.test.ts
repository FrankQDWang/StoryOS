import { act, createElement } from "react";
import { beforeAll, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// The message of the author (docs/design/ui-standards.md, "Writing assistant"): a bubble at the right with the width
// of its text and at most 85% of the column, with its labels above it.

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

const scope = { owner_user_id: OWNER, project_id: PROJECT };
const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [EARLIER, CURRENT, STEERING] = [id("d71"), id("d72"), id("d73")];
const REFERENCE = "第 1 章 渡口（第 1–2 段）";
const GUIDANCE_REFERENCE = "第 1 章 渡口（第 3 段）";
const SKILL = "dialogue-style-guide";
const LINES = "第一行\n\n\n第四行";
const WORD = "a".repeat(200);
const runRead = (runId: string, steering: object[] = []) => ({ ...agentRunFixture, project_scope: scope, run_id: runId,
  status: "completed", steering_inputs: steering, results: [{ kind: "answer", decision_id: id("d74"), text: "好的。" }],
  decision: { kind: "advisory", decision_id: id("d74"), selected: true, text: "好的。", continuation: { kind: "absent" } } });
const STEERED = [{ steering_input_id: STEERING, input_position: "1", author_message: WORD, input_snapshot_id: null,
  model_attempt_id: null }];

it("shows the labels above each bubble at the right, keeps the line breaks, and keeps a long word in the bubble",
  async () => {
    seedProseRequest({ scope, message: "短", chapterId: CHAPTER, correlationId: id("d75"), idempotencyKey: id("d76"),
      snapshotId: id("d77"), runId: CURRENT, conversationId: agentRunFixture.conversation_id,
      history: [{ requestId: id("d78"), chapterId: CHAPTER, conversationId: agentRunFixture.conversation_id,
        runId: EARLIER, run: runRead(EARLIER, STEERED), message: LINES, status: "completed", result: "好的。",
        referenceLabels: [REFERENCE], skillNames: [SKILL],
        guidance: [{ steeringInputId: STEERING, labels: [GUIDANCE_REFERENCE], references: [] }] }] });
    const unexpected: string[] = [];
    const project = `/api/v1/projects/${PROJECT}`;
    const fetchImpl: typeof fetch = async (input, init) => {
      const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
      if (route === `GET ${project}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
      if (route === `GET ${project}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
      if (route === `GET ${project}/agent-runs/${CURRENT}`) return jsonResponse(runRead(CURRENT));
      if (route === `GET ${project}/agent-runs/${CURRENT}/research-sources`) return jsonResponse({ ...sourcesFixture,
        project_scope: scope, run_id: CURRENT, snapshots: [], gaps: [], unknown_calls: [] });
      unexpected.push(route);
      throw new TypeError(`unexpected request ${route}`);
    };
    const panel = openPanelHost();
    panel.host.style.cssText = "width: 390px; height: 700px;";
    try {
      await act(async () => {
        panel.root.render(createElement(WritingAssistantPanel, { collapsed: false, context: { scope, chapterId: CHAPTER,
          canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto } }));
      });
      await expect.poll(() => panel.host.querySelectorAll(".assistant-author-message").length).toBe(3);
      const messages = [...panel.host.querySelectorAll<HTMLElement>(".assistant-author")].map((author) => {
        const bubble = author.querySelector<HTMLElement>(".assistant-author-message")!;
        const labels = author.querySelector(".assistant-reference-labels");
        const column = author.closest(".assistant-exchange")!;
        const inner = column.getBoundingClientRect().right - parseFloat(getComputedStyle(column).paddingRight);
        const box = bubble.getBoundingClientRect();
        return {
          labels: labels === null ? null : [...labels.children].map((label) => ({ text: label.textContent,
            symbol: label.querySelector("svg path")?.getAttribute("d")?.startsWith("M3 4h10") ? "lines" : "spark" })),
          labelsFirst: labels === null || ((labels.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
            && labels.getBoundingClientRect().bottom <= box.top),
          atRight: Math.round(inner - box.right),
          widthOfColumn: Math.round(box.width / author.getBoundingClientRect().width * 100),
          lines: Math.round((box.height - 16) / 22),
          inside: bubble.scrollWidth <= bubble.clientWidth,
          text: bubble.textContent,
        };
      });
      const look = getComputedStyle(panel.host.querySelector(".assistant-author-message")!);

      expect({ messages, look: { radius: look.borderTopLeftRadius, fill: look.backgroundColor,
        padding: look.padding }, unexpected }).toEqual({
        messages: [
          { labels: [{ text: REFERENCE, symbol: "lines" }, { text: SKILL, symbol: "spark" }], labelsFirst: true,
            atRight: 0, widthOfColumn: expect.toSatisfy((width: number) => width < 85), lines: 4, inside: true,
            text: LINES },
          { labels: [{ text: GUIDANCE_REFERENCE, symbol: "lines" }], labelsFirst: true, atRight: 0, widthOfColumn: 85,
            lines: expect.toSatisfy((lines: number) => lines > 1), inside: true, text: WORD },
          { labels: null, labelsFirst: true, atRight: 0, widthOfColumn: expect.toSatisfy((width: number) => width < 20),
            lines: 1, inside: true, text: "短" },
        ],
        look: { radius: "12px", fill: "rgb(240, 238, 234)", padding: "8px 14px" },
        unexpected: [],
      });
    } finally {
      await panel.close();
    }
  });

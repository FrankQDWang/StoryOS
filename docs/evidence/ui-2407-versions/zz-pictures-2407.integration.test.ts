import { expect, it } from "vitest";
import { page } from "vitest/browser";

import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import { P, RUN, RUN_START, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// Temporary: the pictures of #2407 at 1440 x 860 and 1000 px. It is not a part of the pull request.
useArrivalWorkspace();
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const CONVERSATION = agentRunFixture.conversation_id;
const [EARLIER, OTHER] = ["018f0000-0000-7001-8000-0000000c2401", "018f0000-0000-7001-8000-0000000c2402"];
const advisory = (text: string) => ({ kind: "advisory", decision_id: "018f0000-0000-7001-8000-0000000c2410",
  selected: true, text, continuation: { kind: "absent" } });
const ANSWER = "可以。把第二段的开头改成“潮水退到第三级石阶时”，让读者先看见水位，再听见铃声。这样节奏慢一点，也和前一章的结尾接得上。";
const OTHER_ANSWER = "换一个角度：先写铃声，再写水位。铃声从雾里传来，人物抬头，才看见潮水已经退到第三级石阶。";

async function open(width: number, { versions, runId = RUN, run }: { versions?: string[]; runId?: string;
  run: object }, prepare: (server: Parameters<Parameters<typeof openWorkspace>[0]>[0]) => void = () => {}) {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  await page.viewport(width, 860);
  await openWorkspace((server) => {
    sessionStorage.setItem(`prose_request:${OWNER}:${PROJECT}`, JSON.stringify({ scope, message: "第二段的节奏能再慢一点吗？",
      chapterId: CHAPTER, correlationId: "018f0000-0000-7001-8000-0000000c2420",
      idempotencyKey: "018f0000-0000-7001-8000-0000000c2421", snapshotId: "018f0000-0000-7001-8000-0000000c2422",
      runId, conversationId: CONVERSATION, sentAt: new Date(Date.now() - 120_000).toISOString(),
      ...(versions === undefined ? {} : { versions }),
      history: [{ requestId: "018f0000-0000-7001-8000-0000000c2423", chapterId: CHAPTER, conversationId: CONVERSATION,
        runId: EARLIER, message: "这一章的开头够不够抓人？", status: "completed",
        sentAt: new Date(Date.now() - 600_000).toISOString(),
        run: { ...agentRunFixture, project_scope: scope, run_id: EARLIER, status: "completed", results: [],
          decision: advisory("开头的雾写得很好，但第一句太长。可以把“他站在渡口”单独成句。") },
        result: "开头的雾写得很好，但第一句太长。可以把“他站在渡口”单独成句。" }] }));
    server.assistance = true;
    server.run = { ...agentRunFixture, project_scope: scope, run_id: runId, conversation_id: CONVERSATION, results: [],
      ...run };
    prepare(server);
  });
  await expect.poll(() => document.querySelector("[data-assistant-current-run] [data-answer-actions]")).not.toBeNull();
  // The hover name of a control and the fade of a row end.
  await new Promise((resolve) => setTimeout(resolve, 300));
}
const shot = (name: string, width: number) => page.screenshot({ path: `__pictures__/${name}-${width}.png` });
const settled = (text: string) => ({ status: "completed", decision: advisory(text) });

for (const width of [1440, 1000]) {
  it(`pictures ${width} one version`, async () => {
    await open(width, { run: settled(ANSWER) });
    await shot("01-one-version", width);
  });
  it(`pictures ${width} two versions at 2/2`, async () => {
    await open(width, { versions: [OTHER, RUN], run: settled(ANSWER) });
    await shot("02-two-versions-2-of-2", width);
  });
  it(`pictures ${width} two versions at 1/2`, async () => {
    await open(width, { versions: [RUN, OTHER], run: settled(OTHER_ANSWER) });
    await shot("03-two-versions-1-of-2", width);
  });
  it(`pictures ${width} a 重新生成 that works`, async () => {
    await open(width, { run: settled(ANSWER) }, (server) => { server.acceptRuns = true; });
    document.querySelector<HTMLElement>("[data-regenerate-answer]")!.click();
    await expect.poll(() => document.querySelector("[data-answer-versions]")?.getAttribute("data-answer-versions"))
      .toBe("2/2");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await shot("04-regenerate-works", width);
  });
  it(`pictures ${width} a refused 重新生成`, async () => {
    await open(width, { run: settled(ANSWER) }, (server) => {
      server.routes.set(RUN_START, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "conversation_busy",
        message: "No." }, 422));
      server.routes.set(`GET ${P}/assistance`, () => jsonResponse({ schema_id: "storyos.problem.v1",
        code: "resource_unavailable", message: "No." }, 404));
    });
    document.querySelector<HTMLElement>("[data-regenerate-answer]")!.click();
    await expect.poll(() => document.querySelector("[role=status]")?.textContent).toBe("没能重新生成，请稍后再试。");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await shot("05-regenerate-refused", width);
  });
  it(`pictures ${width} a failed answer with the control`, async () => {
    await open(width, { run: { status: "refused", decision: { kind: "execution_refused",
      capability: "destination_refused" } } });
    await shot("06-failed-answer", width);
  });
}

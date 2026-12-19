import { expect, it } from "vitest";
import { page } from "vitest/browser";

import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import { P, RUN, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// Temporary: the pictures of #2408 at 1440 x 860 and 1000 px. It is not a part of the pull request.
useArrivalWorkspace();
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const CONVERSATION = agentRunFixture.conversation_id;
const BRANCH = "018f0000-0000-7001-8000-0000000c2431";
const EARLIER = "018f0000-0000-7001-8000-0000000c2401";
const advisory = (text: string) => ({ kind: "advisory", decision_id: "018f0000-0000-7001-8000-0000000c2410",
  selected: true, text, continuation: { kind: "absent" } });
const EARLIER_ANSWER = "开头的雾写得很好，但第一句太长。可以把“他站在渡口”单独成句。";
const ANSWER = "可以。把第二段的开头改成“潮水退到第三级石阶时”，让读者先看见水位，再听见铃声。";
const BRANCH_ANSWER = "换一个角度：先写铃声，再写水位。铃声从雾里传来，人物抬头，才看见潮水已经退到第三级石阶。";

async function open(width: number, branch: boolean) {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  await page.viewport(width, 860);
  const conversationId = branch ? BRANCH : CONVERSATION;
  await openWorkspace((server) => {
    sessionStorage.setItem(`prose_request:${OWNER}:${PROJECT}`, JSON.stringify({ scope,
      message: branch ? "换一种写法呢？" : "第二段的节奏能再慢一点吗？",
      chapterId: CHAPTER, correlationId: "018f0000-0000-7001-8000-0000000c2420",
      idempotencyKey: "018f0000-0000-7001-8000-0000000c2421", snapshotId: "018f0000-0000-7001-8000-0000000c2422",
      runId: RUN, conversationId, sentAt: new Date(Date.now() - 120_000).toISOString(),
      ...(branch ? { branchedFrom: { conversationId: CONVERSATION, runId: EARLIER } } : {}),
      history: [{ requestId: "018f0000-0000-7001-8000-0000000c2423", chapterId: CHAPTER, conversationId: CONVERSATION,
        runId: EARLIER, message: "这一章的开头够不够抓人？", status: "completed",
        sentAt: new Date(Date.now() - 600_000).toISOString(),
        run: { ...agentRunFixture, project_scope: scope, run_id: EARLIER, status: "completed", results: [],
          decision: advisory(EARLIER_ANSWER) }, result: EARLIER_ANSWER }] }));
    server.assistance = true;
    server.run = { ...agentRunFixture, project_scope: scope, run_id: RUN, conversation_id: conversationId, results: [],
      status: "completed", decision: advisory(branch ? BRANCH_ANSWER : ANSWER) };
    // The branch view at the earlier turn reads its Run.
    server.routes.set(`GET ${P}/agent-runs/${EARLIER}`, () => jsonResponse({ ...agentRunFixture, project_scope: scope,
      run_id: EARLIER, conversation_id: CONVERSATION, status: "completed", decision: advisory(EARLIER_ANSWER),
      results: [{ kind: "answer", decision_id: "018f0000-0000-7001-8000-0000000c2410", text: EARLIER_ANSWER }] }));
    server.routes.set(`GET ${P}/agent-runs/${EARLIER}/research-sources`, () => jsonResponse({ ...sourcesFixture,
      project_scope: scope, run_id: EARLIER, snapshots: [], gaps: [], unknown_calls: [] }));
    const entry = listFixture.conversations[0]!;
    server.routes.set(`GET ${P}/conversations`, () => jsonResponse({ ...listFixture, project_scope: scope,
      conversations: [
        { ...entry, conversation_id: BRANCH, label: "换一种写法呢？", branched_from: { conversation_id: CONVERSATION,
          run_id: EARLIER }, newest_run_created_at: new Date(Date.now() - 120_000).toISOString() },
        { ...entry, conversation_id: CONVERSATION, label: "这一章的开头够不够抓人？",
          newest_run_created_at: new Date(Date.now() - 3_600_000).toISOString() }] }));
  });
  await expect.poll(() => document.querySelector("[data-assistant-current-run] [data-answer-actions]")).not.toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 300));
}
const shot = (name: string, width: number) => page.screenshot({ path: `__pictures__/${name}-${width}.png` });

for (const width of [1440, 1000]) {
  it(`pictures ${width} the branch view before the first message`, async () => {
    await open(width, false);
    document.querySelector<HTMLElement>(`[data-assistant-history-run="${EARLIER}"] [data-branch-answer]`)!.click();
    await expect.poll(() => document.querySelector("[data-assistant-current-run] .assistant-result")?.textContent)
      .toBe(EARLIER_ANSWER);
    await expect.poll(() => document.querySelector("[data-assistant-branch-line]")).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await shot("01-branch-view", width);
  });
  it(`pictures ${width} a stored branch with its own turn`, async () => {
    await open(width, true);
    await shot("02-stored-branch", width);
  });
  it(`pictures ${width} the history with a branch`, async () => {
    await open(width, true);
    document.querySelector<HTMLElement>("[data-assistant-conversation-history]")!.click();
    await expect.poll(() => document.querySelectorAll("[data-assistant-conversation-entry]").length).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await shot("03-history-with-branch", width);
  });
}

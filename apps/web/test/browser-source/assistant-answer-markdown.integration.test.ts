import { Editor } from "@tiptap/core";
import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import type { AgentRunResultInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { projectBlockProposals } from "../../src/block-proposal-decoration.ts";
import { manuscriptJson } from "../../src/manuscript-doc.ts";
import { storyosEditorProps, storyosManuscriptExtensions } from "../../src/manuscript-tiptap-adapter.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// ADR 0108 section 1: the panel shows the answer of the assistant with a small set of Markdown, as React elements
// only. Each other text of the panel and the candidate text of a suggestion stay text.
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const CONVERSATION = agentRunFixture.conversation_id;
const RUN = "018f0000-0000-7001-8000-000000000f61";
const EARLIER_RUN = "018f0000-0000-7001-8000-000000000f62";
const DECISION = "018f0000-0000-7001-8000-000000000f63";

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup) await step();
  cleanup = [];
});

/** A settled Run with an Advisory `text`, and with `results` when the Run has a result list. */
const advisoryRun = (runId: string, text: string, results: AgentRunResultInspect[] = []) => ({
  ...agentRunFixture, project_scope: scope, run_id: runId, status: "completed",
  decision: { kind: "advisory", decision_id: DECISION, selected: true, text, continuation: { kind: "absent" } },
  results,
});

/** A reference of the panel for `run`, with one earlier turn for `earlier`. */
function seed(run: ReturnType<typeof advisoryRun>, earlier?: ReturnType<typeof advisoryRun>) {
  seedProseRequest({
    scope, message: "Help.", chapterId: CHAPTER, correlationId: "018f0000-0000-7001-8000-000000000f64",
    idempotencyKey: "018f0000-0000-7001-8000-000000000f65", snapshotId: "018f0000-0000-7001-8000-000000000f66",
    runId: run.run_id, conversationId: CONVERSATION,
    ...(earlier === undefined ? {} : { history: [{ requestId: "018f0000-0000-7001-8000-000000000f67",
      chapterId: CHAPTER, conversationId: CONVERSATION, runId: earlier.run_id, run: earlier, message: "Earlier.",
      status: earlier.status, result: earlier.decision.text }] }),
  });
}

/**
 * Opens the panel on a fake Server that serves only the reads of the panel for `runs`, and waits until each
 * Run of the panel shows its first result.
 */
async function openPanel(runs: Array<ReturnType<typeof advisoryRun>>) {
  const unexpected: string[] = [];
  const project = `/api/v1/projects/${PROJECT}`;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const route = `${init?.method ?? "GET"} ${path}`;
    if (route === `GET ${project}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === `GET ${project}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    for (const run of runs) {
      if (route === `GET ${project}/agent-runs/${run.run_id}`) return jsonResponse(run);
      if (route === `GET ${project}/agent-runs/${run.run_id}/research-sources`) {
        return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: run.run_id, snapshots: [], gaps: [],
          unknown_calls: [] });
      }
    }
    unexpected.push(route);
    throw new TypeError(`unexpected request ${route}`);
  };
  const panelHost = openPanelHost();
  cleanup.push(() => panelHost.close());
  cleanup.push(async () => { expect(unexpected).toEqual([]); });
  await act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, {
      collapsed: false, scheduleRefresh: () => () => {},
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
    }));
  });
  const host = panelHost.host;
  const turns = () => [...host.querySelectorAll("[data-assistant-history-run], [data-assistant-current-run]")];
  await expect.poll(() => turns().length === runs.length
    && turns().every((turn) => turn.querySelector(".assistant-result") !== null)).toBe(true);
  return { host, turns };
}

/**
 * The elements of `node` as nested arrays: the tag name (with the `start` of a list), then each child. Adjacent text
 * goes into one string.
 */
function shape(node: Element): unknown[] {
  const children: unknown[] = [];
  for (const child of node.childNodes) {
    if (child instanceof Element) children.push(shape(child));
    else if (typeof children.at(-1) === "string") children[children.length - 1] += child.textContent ?? "";
    else children.push(child.textContent ?? "");
  }
  const start = node.getAttribute("start");
  return [node.tagName.toLowerCase() + (start === null ? "" : ` start=${start}`), ...children];
}

const answer = (turn: Element) => turn.querySelector(".assistant-result")!;

it("shows bold, italic, a heading as a bold line, paragraphs, line breaks, a block quote, and lists", async () => {
  const text = ["# 标题", "", "第一段有**粗体**、__粗体二__、*斜体*和_斜体二_。", "第二行。", "",
    "> 引用一行", "> 引用二行", "", "- 甲", "* 乙", "+ 丙", "", "3. 丁", "4) 戊"].join("\n");
  seed(advisoryRun(RUN, text));
  const panel = await openPanel([advisoryRun(RUN, text)]);

  expect(shape(answer(panel.turns()[0]!)).slice(1)).toEqual([
    ["p", ["strong", "标题"]],
    ["p", "第一段有", ["strong", "粗体"], "、", ["strong", "粗体二"], "、", ["em", "斜体"], "和", ["em", "斜体二"],
      "。\n第二行。"],
    ["blockquote", ["p", "引用一行\n引用二行"]],
    ["ul", ["li", "甲"], ["li", "乙"], ["li", "丙"]],
    ["ol start=3", ["li", "丁"], ["li", "戊"]],
  ]);
});

it.each([
  ["HTML", "<b>粗</b><script>alert(1)</script><img src=x onerror=alert(1)>"],
  ["a link and an image", "见 [指南](https://example.org/guide) 和 ![图](https://example.org/a.png)。"],
  ["code", "用 `**不是粗体**` 写。"],
  ["a table", "| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |"],
  ["a code fence", "```\n- 不是列表\n**不是粗体**\n```"],
  ["characters with no pair or an escape", "2 * 3 = 6，a * b* 与 *c *，snake_case_ 与 block_id_x 与 _init_x，\\*不是斜体\\*，**没有结尾"],
])("shows %s as its text", async (_, text) => {
  seed(advisoryRun(RUN, text));
  const panel = await openPanel([advisoryRun(RUN, text)]);
  const shown = answer(panel.turns()[0]!);
  // An escape shows the character after the backslash.
  const expected = text.replaceAll("\\*", "*");

  expect({ shape: shape(shown).slice(1), elements: shown.querySelectorAll("p *").length })
    .toEqual({ shape: [["p", expected]], elements: 0 });
});

it.each([
  ["the result of an Advisory decision", (text: string) => [advisoryRun(RUN, text)]],
  ["an answer result of a result list",
    (text: string) => [advisoryRun(RUN, "未用。", [{ kind: "answer", decision_id: DECISION, text }])]],
  ["the result of a history turn", (text: string) => [advisoryRun(EARLIER_RUN, text), advisoryRun(RUN, "当前。")]],
])("shows the Markdown of %s", async (_, runs) => {
  const shown = runs("**粗**");
  seed(shown.at(-1)!, shown.length > 1 ? shown[0] : undefined);
  const panel = await openPanel(shown);

  expect(shape(answer(panel.turns()[0]!)).slice(1)).toEqual([["p", ["strong", "粗"]]]);
});

it.each([
  ["a Memory write result", advisoryRun(RUN, "未用。", [{ kind: "memory_write", decision_id: DECISION,
    action: "create", title: "**铜铃**" }]), "已记住：**铜铃**"],
  ["a tool request decision", { ...advisoryRun(RUN, "未用。"), decision: { kind: "tool_request", decision_id: DECISION,
    calls: [{ kind: "search", query: "**雨**", outcome: "settled" }] } }, "已联网搜索：**雨**"],
])("shows the sentence of %s, which is not an answer, as its text", async (_, run, sentence) => {
  seed(run as ReturnType<typeof advisoryRun>);
  const panel = await openPanel([run as ReturnType<typeof advisoryRun>]);

  expect(shape(answer(panel.turns()[0]!))).toEqual(["p", sentence]);
});

it("shows the candidate text of a suggestion with its Markdown characters as they are", () => {
  const text = "**粗体**、*斜体*、# 不是标题、<b>标签</b>";
  const host = document.createElement("div");
  document.body.append(host);
  const editor = new Editor({ element: host, extensions: storyosManuscriptExtensions(BLOCK, undefined, () => true),
    content: manuscriptJson(BLOCK, "原文。"), injectCSS: false, editorProps: storyosEditorProps(BLOCK) });
  const id = "018f0000-0000-7001-8000-000000000f68";
  try {
    projectBlockProposals(editor, [{ proposalId: id, operationId: id, revisionId: id, blockId: BLOCK, sourceRunId: id,
      sourceDecisionId: id, text, eligible: true, expectedHeads: [id] }]);
    const candidate = editor.view.dom.querySelector(".block-proposal .block-proposal-text")!;

    expect({ text: candidate.textContent, elements: candidate.querySelectorAll("strong, em, b, h1").length })
      .toEqual({ text, elements: 0 });
  } finally {
    editor.destroy();
    host.remove();
  }
});

import { Editor } from "@tiptap/core";
import { act, createElement } from "react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import subrunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-subrun.json";
import type { AgentRunResultInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { AnswerText } from "../../src/answer-text.tsx";
import { projectBlockProposals } from "../../src/block-proposal-decoration.ts";
import { manuscriptJson } from "../../src/manuscript-doc.ts";
import { storyosEditorProps, storyosManuscriptExtensions } from "../../src/manuscript-tiptap-adapter.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// The panel shows the answer of the model with a small set of Markdown, as React elements only.
// Each other text of the panel and the candidate text of a Proposal stay text.
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const CONVERSATION = agentRunFixture.conversation_id;
const RUN = "018f0000-0000-7001-8000-000000000f61";
const EARLIER_RUN = "018f0000-0000-7001-8000-000000000f62";
const DECISION = "018f0000-0000-7001-8000-000000000f63";
const SUBRUN = "018f0000-0000-7001-8000-000000000f69";

// The style file of the page, which also gives the base values of the answer rules.
const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
beforeAll(async () => {
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});
afterAll(() => { styles.remove(); });

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup) await step();
  cleanup = [];
});

/** One Run read of the fake Server. */
type Run = Omit<typeof agentRunFixture, "decision" | "results"> & { decision: object; results: AgentRunResultInspect[];
  timeline?: object[]; unknown_calls?: object[] };

/** A settled Run with an Advisory `text`, and with `results` when the Run has a result list. */
function advisoryRun(runId: string, text: string, results: AgentRunResultInspect[] = []): Run {
  return { ...agentRunFixture, project_scope: scope, run_id: runId, status: "completed",
    decision: { kind: "advisory", decision_id: DECISION, selected: true, text, continuation: { kind: "absent" } },
    results };
}

/** A reference of the panel for `run`, with one earlier turn for `earlier` and its result `result`. */
function seed(run: Run, earlier?: { run: Run; result: string }) {
  seedProseRequest({
    scope, message: "Help.", chapterId: CHAPTER, correlationId: "018f0000-0000-7001-8000-000000000f64",
    idempotencyKey: "018f0000-0000-7001-8000-000000000f65", snapshotId: "018f0000-0000-7001-8000-000000000f66",
    runId: run.run_id, conversationId: CONVERSATION,
    ...(earlier === undefined ? {} : { history: [{ requestId: "018f0000-0000-7001-8000-000000000f67",
      chapterId: CHAPTER, conversationId: CONVERSATION, runId: earlier.run.run_id, run: earlier.run,
      message: "Earlier.", status: earlier.run.status, result: earlier.result }] }),
  });
}

/**
 * Opens the panel on a fake Server that serves only the reads of the panel for `runs` and the record `subrun`, and
 * waits until each Run of the panel shows its first result.
 */
async function openPanel(runs: Run[], subrun?: object) {
  const unexpected: string[] = [];
  const project = `/api/v1/projects/${PROJECT}`;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const route = `${init?.method ?? "GET"} ${path}`;
    if (route === `GET ${project}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === `GET ${project}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (subrun !== undefined && route === `GET ${project}/subruns/${SUBRUN}`) return jsonResponse(subrun);
    for (const run of runs) {
      if (route === `GET ${project}/agent-runs/${run.run_id}`) return jsonResponse(run);
      if (route === `GET ${project}/agent-runs/${run.run_id}/research-sources`) {
        // The two reads give the same unknown calls (`stored_calls` of `agent_run_tool_uses.rs`).
        return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: run.run_id, snapshots: [], gaps: [],
          unknown_calls: run.unknown_calls ?? [] });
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
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
    }));
  });
  const host = panelHost.host;
  const turns = () => [...host.querySelectorAll("[data-assistant-history-run], [data-assistant-current-run]")];
  await expect.poll(() => turns().length === runs.length
    && turns().every((turn) => turn.querySelector(".assistant-result") !== null)).toBe(true);
  return { host, answer: () => turns()[0]!.querySelector(".assistant-result")! };
}

/** Opens the panel with one current Run with the Advisory `text`, and gives the shown answer. */
async function shownAnswer(text: string): Promise<Element> {
  seed(advisoryRun(RUN, text));
  return (await openPanel([advisoryRun(RUN, text)])).answer();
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

const blocksOf = async (text: string) => shape(await shownAnswer(text)).slice(1);

it("shows bold, italic, a heading as a bold line, paragraphs, line breaks, a block quote, and lists", async () => {
  const text = ["# 标题", "", "第一段有**粗体**、__粗体二__、*斜体*、_斜体二_。", "第二行。", "",
    "> 引用一行", "> 引用二行", "", "- 甲", "- 乙", "", "3. 丁", "4. 戊"].join("\n");

  expect(await blocksOf(text)).toEqual([
    ["p", ["strong", "标题"]],
    ["p", "第一段有", ["strong", "粗体"], "、", ["strong", "粗体二"], "、", ["em", "斜体"], "、", ["em", "斜体二"],
      "。\n第二行。"],
    ["blockquote", ["p", "引用一行\n引用二行"]],
    ["ul", ["li", "甲"], ["li", "乙"]],
    ["ol start=3", ["li", "丁"], ["li", "戊"]],
  ]);
});

it.each([
  ["both at three delimiters", "***两者***、___两者二___",
    [["p", ["em", ["strong", "两者"]], "、", ["em", ["strong", "两者二"]]]]],
  ["bold and italic that end together", "**粗与*斜***", [["p", ["strong", "粗与", ["em", "斜"]]]]],
  ["bold that ends at Chinese punctuation", "**注意：**内容，**粗体，**后", [["p", ["strong", "注意："], "内容，",
    ["strong", "粗体，"], "后"]]],
  ["emphasis over a line feed", "**第一行\n第二行**", [["p", ["strong", "第一行\n第二行"]]]],
  ["a hard line break", "甲\\\n乙  \n丙", [["p", "甲\n乙\n丙"]]],
  ["an escape in bold", "**甲\\*乙**", [["p", ["strong", "甲*乙"]]]],
  ["a code span in bold", "**用 `a**b` 写**", [["p", ["strong", "用 ", ["code", "a**b"], " 写"]]]],
  ["code with no back quotes", "用 `**不是粗体**` 和 ``_不是_斜体`` 写。",
    [["p", "用 ", ["code", "**不是粗体**"], " 和 ", ["code", "_不是_斜体"], " 写。"]]],
  ["code that closes only at a run of the same length", "a``b```c ` **粗** ``后```",
    [["p", "a", ["code", "b```c ` **粗** "], "后```"]]],
  ["the lines of a text with CRLF and CR", "甲\r\n乙\r丙\r\n\r\n> 引用\r\n- 项",
    [["p", "甲\n乙\n丙"], ["blockquote", ["p", "引用"]], ["ul", ["li", "项"]]]],
  ["a closing sequence of a heading, and a # in the heading text", "## C# 的用法 ##\n# 标签#",
    [["p", ["strong", "C# 的用法"]], ["p", ["strong", "标签#"]]]],
  ["a list that ends at a heading, a quote, and an item of another kind",
    "- 甲\n# 标题\n- 乙\n> 引用\n1. 丙\n2) 丁\n* 戊\n续行",
    [["ul", ["li", "甲"]], ["p", ["strong", "标题"]], ["ul", ["li", "乙"]], ["blockquote", ["p", "引用"]],
      ["ol start=1", ["li", "丙"]], ["ol start=2", ["li", "丁"]], ["ul", ["li", "戊\n续行"]]]],
  ["an item in an item", "- 父\n  - 子\n- 下一项", [["ul", ["li", "父", ["ul", ["li", "子"]]], ["li", "下一项"]]]],
  ["a loose list", "- 甲\n\n- 乙", [["ul", ["li", ["p", "甲"]], ["li", ["p", "乙"]]]]],
  ["a list with a blank line in an item", "- 甲\n\n  乙\n- 丙", [["ul", ["li", ["p", "甲"], ["p", "乙"]], ["li", ["p", "丙"]]]]],
  ["a table before a heading with a pipe", "| 甲 |\n| --- |\n# 标题 | 乙",
    [["div", ["table", ["thead", ["tr", ["th", "甲"]]]]], ["p", ["strong", "标题 | 乙"]]]],
  ["a table with Markdown and a pipe in its cells", "| **甲** | _乙_ |\n| --- | :-: |\n| `a\\|b` | [丙](https://example.org/) |\n| 丁 |",
    [["div", ["table", ["thead", ["tr", ["th", ["strong", "甲"]], ["th", ["em", "乙"]]]],
      ["tbody", ["tr", ["td", ["code", "a|b"]], ["td", ["a", "丙"]]], ["tr", ["td", "丁"], ["td"]]]]]]],
  ["a code fence in a quote, with no quote marks in it", "> ```\n> **代码**\n> ```",
    [["blockquote", ["p", "```\n**代码**\n```"]]]],
  ["a code fence in a quote, with a greater-than sign of the code", "> ```\n>> 乙\n> ```",
    [["blockquote", ["p", "```\n> 乙\n```"]]]],
  ["a code fence in a list item, with no indent of the item in it", "1.  甲\n    ```\n    > 乙\n    ```",
    [["ol start=1", ["li", "甲", ["p", "```\n> 乙\n```"]]]]],
  ["a code fence that starts an item on the line after the marker", "-\n  ```\n  > 乙\n  ```",
    [["ul", ["li", ["p", "```\n> 乙\n```"]]]]],
  ["a link with bold in its label, and an image", "见 [**指南**](https://example.org/*a*) 和 ![_图_](https://example.org/_b_.png)。",
    [["p", "见 ", ["a", ["strong", "指南"]], " 和 ![_图_](https://example.org/_b_.png)。"]]],
  ["a link with brackets and code in its label", "见 [甲 [乙] `丙`](https://example.org/)。",
    [["p", "见 ", ["a", "甲 [乙] ", ["code", "丙"]], "。"]]],
  ["a link with a label of two lines", "见 [甲\n  **乙**](https://example.org/)。",
    [["p", "见 ", ["a", "甲\n", ["strong", "乙"]], "。"]]],
  ["an address with emphasis marks in it, and ASCII punctuation at its end",
    "见 https://example.org/a/_b_/c 和 https://docs.python.org/3/x.html#object.__init__().",
    [["p", "见 ", ["a", "https://example.org/a/_b_/c"], " 和 ", ["a", "https://docs.python.org/3/x.html#object.__init__()"],
      "."]]],
  ["an address that ends before Chinese punctuation, with Markdown after it",
    "详见（https://zh.wikipedia.org/wiki/渡口）中的**渡口**条目，用`青枫渡`。",
    [["p", "详见（", ["a", "https://zh.wikipedia.org/wiki/渡口"], "）中的", ["strong", "渡口"], "条目，用", ["code", "青枫渡"],
      "。"]]],
  ["bold around an address, and an address in brackets", "**见 https://a.example/x**，或 (https://b.example/y_(z))。",
    [["p", ["strong", "见 ", ["a", "https://a.example/x"]], "，或 (", ["a", "https://b.example/y_(z)"], ")。"]]],
  ["an address in ASCII brackets and in bold, with Chinese text directly after it",
    "官网(https://example.com/a)了解更多，**https://a.example/x**后面的文字",
    [["p", "官网(", ["a", "https://example.com/a"], ")了解更多，", ["strong", ["a", "https://a.example/x"]], "后面的文字"]]],
  ["two addresses with a Chinese comma between them", "https://a.example/甲、https://b.example/乙",
    [["p", ["a", "https://a.example/甲"], "、", ["a", "https://b.example/乙"]]]],
  ["an address with a middle dot and an address with a dash",
    "见 https://zh.wikipedia.org/wiki/列夫·托尔斯泰 和 https://en.wikipedia.org/wiki/Mexican–American_War。",
    [["p", "见 ", ["a", "https://zh.wikipedia.org/wiki/列夫·托尔斯泰"], " 和 ",
      ["a", "https://en.wikipedia.org/wiki/Mexican–American_War"], "。"]]],
  ["an address in the label of a link as the text of the label", "见 [来源 https://a.example/x](https://b.example/)。",
    [["p", "见 ", ["a", "来源 https://a.example/x"], "。"]]],
  ["an email address with a character reference, and an address with an escape",
    "写信到 author&#64;example.org，见 www\\.example.com 。", [["p", "写信到 author@example.org，见 www.example.com 。"]]],
])("shows %s", async (_, text, blocks) => {
  expect(await blocksOf(text)).toEqual(blocks);
});

it("opens each link to an http or https address in a new browser tab with no access to the opener", async () => {
  const shown = await shownAnswer("见 [甲](https://example.org/a?b=1)、<http://example.org/c> 和 https://example.org/d。");
  const links = [...shown.querySelectorAll("a")].map((link) => ({ text: link.textContent, href: link.getAttribute("href"),
    target: link.target, rel: link.rel }));
  const tab = { target: "_blank", rel: "noopener noreferrer" };

  expect(links).toEqual([
    { text: "甲", href: "https://example.org/a?b=1", ...tab },
    { text: "http://example.org/c", href: "http://example.org/c", ...tab },
    { text: "https://example.org/d", href: "https://example.org/d", ...tab },
  ]);
});

it.each([
  ["HTML", "<b>粗</b><script>alert(1)</script><span title=\"*甲*\">乙</span><!-- **注释** -->"],
  ["HTML with a greater-than sign in an attribute", "<span title=\"a>b **甲**\">乙</span>"],
  ["an HTML comment with a blank line", "<!-- 甲\n\n**乙** -->"],
  ["an image", "见 ![_图_](https://example.org/_b_.png)。"],
  ["an address that starts with www. after a space, after a Chinese colon, and in brackets",
    "见 www.example.com/a，或：www.example.org（www.example.net）"],
  ["an address in the text that is not http or https", "见 ftp://example.org/a 和 x@example.org。"],
  ["a link to an address that is not http or https", "见 [**甲**](javascript:alert(1))、[乙](/a)、[丙](mailto:x@example.org)。"],
  ["indented code", "    **不是粗体**"],
  ["a thematic break", "- - -"],
  ["a code fence with a shorter fence in it", "````\n```\n- 不是列表\n**不是粗体**\n````"],
  ["a code fence with text after a fence in it", "```\n``` 甲\n**不是粗体**\n```"],
  ["a code fence with a fence of another character in it", "```\n~~~\n**不是粗体**\n```"],
  ["characters with no pair, a backslash, and an escape",
    "2 * 3 = 6，a * b* 与 *c *，snake_case_ 与 block_id_x 与 _init_x，C:\\用户，\\*不是斜体\\*，**没有结尾"],
])("shows %s as its text", async (_, text) => {
  const shown = await shownAnswer(text);
  // An escape shows the character after the backslash. Another backslash shows as it is.
  const expected = text.replaceAll("\\*", "*");

  expect({ shape: shape(shown).slice(1), elements: shown.querySelectorAll("p *").length })
    .toEqual({ shape: [["p", expected]], elements: 0 });
});

it.each<[string, (text: string) => { runs: Run[]; result?: string }]>([
  ["the result of an Advisory decision", (text: string) => ({ runs: [advisoryRun(RUN, text)] })],
  ["an answer result of a result list",
    (text: string) => ({ runs: [advisoryRun(RUN, "未用。", [{ kind: "answer", decision_id: DECISION, text }])] })],
  ["the result of a history turn",
    (text: string) => ({ runs: [advisoryRun(EARLIER_RUN, text), advisoryRun(RUN, "当前。")], result: text })],
])("shows the Markdown of %s", async (_, shown) => {
  const { runs, result } = shown("**粗**");
  seed(runs.at(-1)!, result === undefined ? undefined : { run: runs[0]!, result });
  const panel = await openPanel(runs);

  expect(shape(panel.answer()).slice(1)).toEqual([["p", ["strong", "粗"]]]);
});

it("shows the Markdown of the conclusion of a Subrun in its drawer", async () => {
  const run = { ...advisoryRun(RUN, "当前。"),
    timeline: [{ kind: "subrun", subrun: { subrun_id: SUBRUN, title: "通读前文", state: "completed" } }] };
  seed(run);
  const panel = await openPanel([run], { ...subrunFixture, project_scope: scope, subrun_id: SUBRUN,
    answer: "灯在**渡口**。" });
  await act(async () => { panel.host.querySelector<HTMLElement>("[data-assistant-subrun]")!.click(); });
  const conclusion = () => [...document.querySelectorAll("[data-subrun-drawer] section")]
    .find((section) => section.querySelector("h3")?.textContent === "结论");
  await expect.poll(() => conclusion() !== undefined).toBe(true);

  expect(shape(conclusion()!.querySelector(".subrun-drawer-text")!).slice(1))
    .toEqual([["p", "灯在", ["strong", "渡口"], "。"]]);
});

it("gives the blocks a gap, the lists an indent, and the block quote a line, and keeps line breaks", async () => {
  const shown = await shownAnswer("甲\n乙\n\n- 丙\n\n> 丁");
  const [paragraph, list, quote] = [...shown.children].map((block) => getComputedStyle(block));

  expect({ breaks: getComputedStyle(shown).whiteSpace, first: paragraph!.marginTop, gap: parseFloat(list!.marginTop) > 0,
    indent: parseFloat(list!.paddingLeft) > 0, line: quote!.borderLeftWidth }).toEqual({
    breaks: "pre-wrap", first: "0px", gap: true, indent: true, line: "3px" });
});

it("moves a table that is wider than the panel inside its own box, and keeps the answer in the panel", async () => {
  const head = Array.from({ length: 8 }, (_, at) => `第 ${at + 1} 列的一个长表头`);
  const shown = await shownAnswer([`| ${head.join(" | ")} |`, `|${" --- |".repeat(8)}`, `|${" 甲 |".repeat(8)}`].join("\n"));
  const box = shown.querySelector("table")!.parentElement!;
  const wider = (element: Element) => element.scrollWidth > element.clientWidth;

  expect({ box: wider(box), moves: getComputedStyle(box).overflowX, answer: wider(shown) })
    .toEqual({ box: true, moves: "auto", answer: false });
});

it("splits the source of an answer with several list items into lines one time", async () => {
  const source = "- 甲\n- 乙\n  - 丙\n\n1. 丁\n2. 戊";
  const split = vi.spyOn(String.prototype, "split");
  const panelHost = openPanelHost();
  try {
    await act(async () => { panelHost.root.render(createElement(AnswerText, { text: source, className: "answer" })); });
    // Each call of `split` on the whole source.
    const whole = split.mock.contexts.filter((value) => String(value) === source).length;

    expect({ whole, items: panelHost.host.querySelectorAll("li").length }).toEqual({ whole: 1, items: 5 });
  } finally {
    split.mockRestore();
    await panelHost.close();
  }
});

it("shows the title of a Memory write in the memory line with its Markdown characters as they are", async () => {
  const run = advisoryRun(RUN, "未用。", [{ kind: "memory_write", decision_id: DECISION, action: "create",
    memory_entry_id: "018f0000-0000-7001-8000-000000000f69", entry_type: "other", title: "**铜铃**", current: true },
  { kind: "answer", decision_id: DECISION, text: "未用。" }]);
  seed(run);
  const panel = await openPanel([run]);
  await expect.poll(() => panel.host.querySelector(".memory-line-sum")).not.toBeNull();
  const line = panel.host.querySelector(".memory-line-sum")!;

  expect([line.textContent, line.querySelectorAll("strong, em").length]).toEqual(["已记住：其他 · **铜铃**", 0]);
});

it("shows the query of a search with an unknown outcome with its Markdown characters as they are", async () => {
  const run = { ...advisoryRun(RUN, "未用。"), unknown_calls: [{ tool_call_id: "018f0000-0000-7001-8000-000000000f6a",
    decision_id: DECISION, late_result: false, call: { kind: "search", query: "**雨**", outcome: "unknown" } }] };
  seed(run);
  const panel = await openPanel([run]);
  await expect.poll(() => panel.host.querySelector("[data-assistant-research-sources] li")).not.toBeNull();
  const line = panel.host.querySelector("[data-assistant-research-sources] li")!;

  expect([line.textContent, line.querySelectorAll("strong, em").length])
    .toEqual(["可能已联网搜索，但没有收到结果：**雨**", 0]);
});

it("shows the candidate text of a Proposal with its Markdown characters as they are", () => {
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

import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { NO_RESULT_SENTENCE } from "../../src/assistant-run-outcome.ts";
import { pacedTextMoves } from "../../src/paced-text.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest, toolUseTimeline } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse, noConversations } from "./scenario.ts";

const RUN = "018f0000-0000-7001-8000-000000010901";
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const PREFIX = `/api/v1/projects/${PROJECT}`;
const RUN_READ = `GET ${PREFIX}/agent-runs/${RUN}`;
const WATCH = `${RUN_READ}/watch`;

/** The read of the Run with `status` and the fields of `fields`. */
function runRead(status: GetAgentRunResponse["status"], fields: Partial<GetAgentRunResponse> = {}) {
  return { ...agentRunFixture, project_scope: scope, run_id: RUN, status, decision: { kind: "absent" }, ...fields };
}

/** One request to the fake Server. It is answered when the panel read the whole response body. */
type Request = { request: string; held: boolean; answered: boolean };

/** Runs the next task. A message is a task also when a test fakes `setTimeout`. */
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(undefined);
});

/**
 * A fake Server that serves only the reads of the panel: the assistance, the Skills, the Run from `run`,
 * and the Run Watch that `watch` holds open. It records each other request in `unexpected` and throws.
 */
function fakeServer(run: () => Promise<Response>) {
  const watch = runWatchFake();
  const routes: Record<string, (init: RequestInit | undefined) => Promise<Response>> = {
    [`GET ${PREFIX}/assistance`]: async () => jsonResponse({ ...assistanceFixture, project_scope: scope }),
    [`GET ${PREFIX}/conversations`]: async () => jsonResponse(noConversations(scope)),
    [`GET ${PREFIX}/skills`]: async () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }),
    [RUN_READ]: run,
    [WATCH]: async (init) => watch.answer(init),
  };
  const unexpected: string[] = [];
  const requests: Request[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const route = routes[request];
    if (route === undefined) {
      unexpected.push(request);
      throw new Error(`Unexpected request ${request}`);
    }
    // The response of the Run Watch stays open.
    const entry: Request = { request, held: request === WATCH, answered: false };
    requests.push(entry);
    const response = await route(init);
    const text = response.text.bind(response);
    response.text = async () => {
      try {
        return await text();
      } finally {
        entry.answered = true;
      }
    };
    return response;
  };
  return {
    fetchImpl, unexpected, watch,
    /**
     * Waits until each request that is not held is answered, and the panel handled each answer: the work after an
     * answer runs in microtasks, and they all run before the next task.
     */
    settle: async () => {
      do {
        await act(async () => { await nextTask(); });
      } while (requests.some((entry) => !entry.held && !entry.answered));
    },
  };
}

/** Waits until each text that grows shows whole: the page paces it. */
async function textShown() {
  await act(async () => { await vi.waitUntil(() => !pacedTextMoves(), { timeout: 5_000, interval: 16 }); });
}

function seedRun() {
  seedProseRequest({
    scope, message: "Revise this passage: keep the voice.", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000010902", idempotencyKey: "018f0000-0000-7001-8000-000000010903",
    snapshotId: "018f0000-0000-7001-8000-000000010904", runId: RUN, conversationId: agentRunFixture.conversation_id,
  });
}

const ADVISORY = { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000010905", selected: true,
  text: "Keep the second sentence.", continuation: { kind: "absent" } } as GetAgentRunResponse["decision"];
const SEARCH = { kind: "tool_request", decision_id: "018f0000-0000-7001-8000-000000010906",
  calls: [{ kind: "search", query: "tide tables", outcome: "failed" }] } as GetAgentRunResponse["decision"];

it.each([
  ["a completed Run", runRead("completed", { decision: ADVISORY }), ["Keep the second sentence."]],
  ["a Run that stopped with no result", runRead("waiting"), [NO_RESULT_SENTENCE]],
  ["a cancelled Run", runRead("cancelled"), []],
])("keeps the shown result between requests, shows only the texts of each read, and removes the preview when %s "
  + "settles", async (_, settled, results) => {
  seedRun();
  const reads = [
    // A failed search shows its line of `decision.calls`, and the next request of the Run writes text.
    runRead("claimed", { decision: SEARCH }),
    runRead("claimed", { run_preview: { answer_text: "I revise **the** passage", change_texts: ["Guard the narr"] } }),
    runRead("claimed"),
    runRead("claimed", { run_preview: { answer_text: "", change_texts: [""] } }),
    // A later `propose_edit` call revises the change (ADR 0109).
    runRead("claimed", { run_preview: { answer_text: "I revise the passage and keep the voice.",
      change_texts: ["Keep the quiet pace.", "Wi"] } }),
    settled,
  ];
  let served = 0;
  const server = fakeServer(async () => {
    if (served === 1) throw new Error("Unexpected Run read");
    return jsonResponse(reads[served++]);
  });
  const panel = openPanelHost();
  const { host, root } = panel;
  const panelState = () => ({
    status: host.querySelector("[data-assistant-run-status] .work-text")?.textContent ?? null,
    results: [...host.querySelectorAll("[data-assistant-result]")].map((line) => line.textContent),
    answer: host.querySelector(".assistant-run-preview-answer")?.textContent ?? null,
    bold: host.querySelector(".assistant-run-preview-answer strong")?.textContent ?? null,
    changes: [...host.querySelectorAll("[data-run-preview-change]")].map((line) => line.textContent),
  });
  try {
    await act(async () => {
      root.render(createElement(WritingAssistantPanel, {
        collapsed: false,
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl: server.fetchImpl,
          cryptoImpl: crypto },
      }));
    });
    await server.settle();
    const states = [panelState()];
    // The read at the mount gives the first answer, and each event of the Run Watch the next one.
    for (const event of reads.slice(1)) {
      await act(async () => { server.watch.last.send(event); });
      await server.settle();
      await textShown();
      states.push(panelState());
    }

    // A failed call has no Tool Use, so its line of `decision.calls` is the shown result.
    const working = { status: "正在处理…", results: ["有一次联网检索没有完成。"], answer: null, bold: null,
      changes: [] };
    // The live line of the change shows while the read has a change text (ADR 0109), and `正在处理…` does not. A read with
    // no text, or with empty text, keeps the shown result and no text of the earlier request, and the line `正在处理…`
    // shows. The texts are only those of the read (ADR 0109).
    const first = { ...working, status: "正在写修改建议…", answer: "I revise the passage", bold: "the", changes: ["Guard the narr"] };
    const kept = { ...first, status: "正在处理…", answer: null, bold: null, changes: [] };
    expect({ states, open: server.watch.open, unexpected: server.unexpected }).toEqual({
      states: [
        working,
        first,
        kept,
        kept,
        { ...first, answer: "I revise the passage and keep the voice.", bold: null,
          changes: ["Keep the quiet pace.", "Wi"] },
        { status: null, results, answer: null, bold: null, changes: [] },
      ],
      open: 0,
      unexpected: [],
    });
  } finally {
    await panel.close();
  }
});

it("shows inline code, a link, and a table in the answer text of the Run Preview", async () => {
  seedRun();
  const server = fakeServer(async () => jsonResponse(runRead("claimed", { run_preview: { answer_text:
    "渡口叫 `青枫渡`，见[来源](https://example.org/a)。\n\n| 位置 | 建议 |\n| --- | --- |\n| 第 3 章 | 改成三文 |" } })));
  const panel = openPanelHost();
  try {
    await act(async () => {
      panel.root.render(createElement(WritingAssistantPanel, {
        collapsed: false,
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl: server.fetchImpl,
          cryptoImpl: crypto },
      }));
    });
    await server.settle();
    const answer = panel.host.querySelector(".assistant-run-preview-answer")!;
    const link = answer.querySelector("a");

    expect({
      code: answer.querySelector("code")?.textContent,
      link: link === null ? null : [link.textContent, link.getAttribute("href"), link.target, link.rel],
      table: [...answer.querySelectorAll("tr")].map((row) => [...row.children].map((cell) =>
        `${cell.tagName.toLowerCase()} ${cell.textContent}`)),
      unexpected: server.unexpected,
    }).toEqual({
      code: "青枫渡",
      link: ["来源", "https://example.org/a", "_blank", "noopener noreferrer"],
      table: [["th 位置", "th 建议"], ["td 第 3 章", "td 改成三文"]],
      unexpected: [],
    });
  } finally {
    await panel.close();
  }
});

it("shows the step that works as the live line, `正在处理…` when no step works, and the done calls in a closed fold "
  + "above the result after the Run settles",
  async () => {
    seedRun();
    const read = (state: "working" | "done") => state === "working"
      ? { kind: "chapter_read", state, number: 1 }
      : { kind: "chapter_read", state, number: 1, chapter_id: CHAPTER, title: "渡口" };
    const memory = (state: "working" | "done") => state === "working"
      ? { kind: "memory_search", state, query: "铜铃" } : { kind: "memory_search", state, query: "铜铃", entries: 2 };
    // A done web search with a search result: its line is one line of the list, with no chip text.
    const web = (state: "working" | "done") => ({ kind: "web_search", state, query: "明代渡船",
      ...(state === "done" ? { sources: [{ url: "https://example.org/boat", title: "渡船" }] } : {}) });
    const fetching = { kind: "web_fetch", state: "working", urls: ["https://example.org/a"] };
    const uses = (tool_uses: object[]) => ({ timeline: toolUseTimeline(tool_uses) } as Partial<GetAgentRunResponse>);
    // One working call of each Tool.
    const working = [read("working"), { kind: "keyword_search", state: "working", query: "Lin" },
      { kind: "hybrid_search", state: "working", question: "谁在等船？" }, { kind: "memory_read", state: "working" },
      memory("working"), { kind: "skill_load", state: "working", skill: "noir-voice" }, web("working"), fetching];
    const reads = [
      runRead("claimed", uses(working)),
      runRead("claimed", uses([read("done"), memory("working"), web("working")])),
      runRead("claimed", uses([read("done"), memory("done"), web("done")])),
      // A call that still works when the Run settles shows no line.
      runRead("completed", { decision: ADVISORY, ...uses([read("done"), memory("done"), web("done"), fetching]) }),
    ];
    let served = 0;
    const server = fakeServer(async () => {
      if (served === 1) throw new Error("Unexpected Run read");
      return jsonResponse(reads[served++]);
    });
    const panel = openPanelHost();
    const { host, root } = panel;
    const turn = () => host.querySelector("[data-assistant-current-run]");
    // The live line, the lines of the list, the line of the fold, and the shown parts of the turn in their order.
    const panelState = () => ({
      live: turn()?.querySelector("[data-assistant-run-status] .work-text")?.textContent ?? null,
      fold: turn()?.querySelector("[data-assistant-steps]")?.textContent ?? "",
      hidden: turn()?.querySelector<HTMLElement>("[data-assistant-tool-uses]")?.hidden,
      lines: [...turn()?.querySelectorAll("[data-assistant-tool-uses] > li") ?? []]
        .map((line) => line.querySelector(".work-text")?.textContent),
      order: [...turn()?.querySelectorAll("[data-assistant-tool-uses], [data-assistant-run-status], "
        + "[data-assistant-result]") ?? []].map((part) => part.hasAttribute("data-assistant-tool-uses") ? "list"
        : part.hasAttribute("data-assistant-run-status") ? "status" : "result"),
    });
    try {
      await act(async () => {
        root.render(createElement(WritingAssistantPanel, {
          collapsed: false,
          context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl: server.fetchImpl,
            cryptoImpl: crypto },
        }));
      });
      await server.settle();
      const states = [panelState()];
      for (const event of reads.slice(1)) {
        await act(async () => { server.watch.last.send(event); });
        await server.settle();
        states.push(panelState());
      }

      const done = ["读了「渡口」", "检索了记忆「铜铃」（2 条）", "网上搜索了「明代渡船」"];
      // The live line is the newest step that works, and it opens the list of its group.
      expect({ states, unexpected: server.unexpected }).toEqual({
        states: [
          { live: "正在打开网页「example.org」…", lines: ["正在读第 1 章", "正在全书搜索「Lin」", "正在按意思搜索「谁在等船？」",
            "正在查看记忆", "正在检索记忆「铜铃」", "正在使用技能「noir-voice」", "正在网上搜索「明代渡船」",
            "正在打开网页「example.org」"], order: ["status", "list"], fold: "", hidden: true },
          { live: "正在网上搜索「明代渡船」…", lines: ["读了「渡口」", "正在检索记忆「铜铃」", "正在网上搜索「明代渡船」"],
            order: ["status", "list"], fold: "", hidden: true },
          { live: "正在处理…", lines: done, order: ["list", "status"], fold: "读了 1 章 · 搜索了 2 次", hidden: true },
          { live: null, lines: done, order: ["list", "result"], fold: "读了 1 章 · 搜索了 2 次", hidden: true },
        ],
        unexpected: [],
      });
    } finally {
      await panel.close();
    }
  });

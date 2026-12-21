import { act, createElement } from "react";
import { afterEach, beforeAll, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { updateReducedMotion } from "../support/browser-command-client.ts";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// ADR 0143: the panel shows the work of a Run as the groups of its Run Timeline, with the live line of the step that
// works, and after the end the time of the work on the last folded line.
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const PREFIX = `/api/v1/projects/${PROJECT}`;
const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const RUN = id(0x10a01);
const EARLIER = id(0x10a02);
const ANSWER = "第三章第一段已改好。";
const answer = { kind: "answer", decision_id: id(0x10a03), text: ANSWER };
const settled = { kind: "advisory", decision_id: answer.decision_id, selected: true, text: ANSWER,
  continuation: { kind: "absent" } };
const STARTED = "2026-11-10T03:00:00.000Z";

const use = (key: number, toolUse: object) => ({ kind: "tool_use", tool_call_id: id(key), tool_use: toolUse });
const steering = (key: number) => ({ kind: "steering_input", steering_input: { steering_input_id: id(key),
  input_position: "1", author_message: "短一点。", input_snapshot_id: null, model_attempt_id: null } });
const chapter = (key: number, state = "done") => use(key, state === "done"
  ? { kind: "chapter_read", state, number: 1, chapter_id: CHAPTER, title: "渡口" }
  : { kind: "chapter_read", state, number: 1 });
const keyword = (key: number) => use(key, { kind: "keyword_search", state: "done", query: "林舟", matches: 3 });
const web = (key: number, state: "working" | "done") => use(key, { kind: "web_search", state, query: "明代渡船" });

/** One read of the Run `run` with `status` and the fields of `fields`. A completed read has the answer. */
function read(status: "claimed" | "completed", fields: object = {}, run = RUN) {
  return { ...agentRunFixture, project_scope: scope, run_id: run, status, started_at: STARTED,
    ...(status === "completed" ? { decision: settled, results: [answer] } : { decision: { kind: "absent" } }),
    ...fields };
}

/** Runs the next task. */
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(undefined);
});

const opened: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const panel of opened.splice(0)) await panel.close();
});

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

/**
 * Renders the panel for the current Run with `earlier` as one history turn when it is given. The read of the Run gives
 * the first item of `reads`, and each `next` sends the next item as an event of the Run Watch.
 */
async function renderPanel(reads: readonly object[], earlier?: object) {
  seedProseRequest({ scope, message: "请改第三章第一段。", chapterId: CHAPTER, correlationId: id(0x10a04),
    idempotencyKey: id(0x10a05), snapshotId: id(0x10a06), runId: RUN, conversationId: agentRunFixture.conversation_id,
    ...(earlier === undefined ? {} : { history: [{ requestId: id(0x10a07), chapterId: CHAPTER,
      conversationId: agentRunFixture.conversation_id, runId: EARLIER, run: earlier, message: "先读前文。",
      status: "completed", result: ANSWER }] }) });
  const watch = runWatchFake();
  const unexpected: string[] = [];
  const pending = new Set<Promise<unknown>>();
  const routes: Record<string, (init: RequestInit | undefined) => Response | Promise<Response>> = {
    [`GET ${PREFIX}/assistance`]: () => jsonResponse({ ...assistanceFixture, project_scope: scope }),
    [`GET ${PREFIX}/skills`]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }),
    [`GET ${PREFIX}/agent-runs/${RUN}/research-sources`]: () => jsonResponse({ code: "not_found" }, 404),
    [`GET ${PREFIX}/agent-runs/${RUN}`]: () => jsonResponse(reads[0]),
    [`GET ${PREFIX}/agent-runs/${RUN}/watch`]: (init) => watch.answer(init),
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const route = routes[request];
    if (route === undefined) {
      unexpected.push(request);
      throw new Error(`Unexpected request ${request}`);
    }
    if (request.endsWith("/watch")) return route(init);
    const answered = Promise.resolve(route(init));
    pending.add(answered);
    void answered.finally(() => pending.delete(answered));
    return answered;
  };
  const panel = openPanelHost();
  opened.push(panel);
  const settle = async () => {
    do {
      await act(async () => { await nextTask(); });
    } while (pending.size > 0);
    await act(async () => { await nextTask(); });
  };
  const render = async () => {
    await act(async () => {
      panel.root.render(createElement(WritingAssistantPanel, { collapsed: false,
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl,
          cryptoImpl: crypto } }));
    });
    await settle();
  };
  await render();
  let sent = 0;
  const turn = (selector = "[data-assistant-current-run]") => panel.host.querySelector(selector);
  return {
    panel, unexpected, turn,
    /** The line of each group of `section`, its state, and the lines of its open list. */
    groups: (section: Element | null = turn()) => [...section?.querySelectorAll(".assistant-steps") ?? []].map((group) => {
      const line = group.querySelector(":scope > button")!;
      const list = group.querySelector<HTMLElement>("[data-assistant-tool-uses]")!;
      return { line: line.textContent, live: line.hasAttribute("data-assistant-run-status"),
        open: line.getAttribute("aria-expanded"), lines: list.hidden ? null
          : [...list.querySelectorAll("li")].map((item) => item.querySelector(".work-text")?.textContent) };
    }),
    async click(index: number, section: Element | null = turn()) {
      await act(async () => { section!.querySelectorAll<HTMLElement>(".assistant-steps > button")[index]!.click(); });
      await settle();
    },
    async next() {
      sent += 1;
      await act(async () => { watch.last.send({ ...reads[sent], run_id: RUN }); });
      await settle();
    },
    async reload() {
      await panel.reload();
      await render();
    },
  };
}

// The steps between two Steering Inputs are one group. A group with a step that works is the live line with the
// present words of the newest such step, and a complete group is one folded line with its counts. A click opens and
// closes a group during the work and after the end, and after the end the last folded line has the time of the work.
it("shows the groups of the Run Timeline with the live line, and the time of the work on the last line after the end",
  async () => {
    const working = [chapter(0x1), keyword(0x2), steering(0x3), chapter(0x4, "working"), web(0x5, "working")];
    const done = [chapter(0x1), keyword(0x2), steering(0x3), chapter(0x4), web(0x5, "done")];
    const shown = await renderPanel([read("claimed", { timeline: working }),
      read("completed", { timeline: done, ended_at: "2026-11-10T03:01:12.000Z" })]);
    const first = shown.groups();
    await shown.click(0);
    const opened = shown.groups();
    await shown.click(1);
    const live = shown.groups();
    const work = shown.turn()?.querySelector("[data-assistant-work]");
    // The live line is the line of the second group, at the end of the work.
    const order = [work?.nextElementSibling ?? null,
      shown.turn()?.querySelector("[data-assistant-run-status]")?.closest(".assistant-steps") === work?.children[1]];
    await shown.next();
    const ended = shown.groups();
    await shown.click(0);
    const closed = shown.groups();

    const before = ["读了「渡口」", "在全书中搜索了「林舟」（3 处）"];
    expect({ first, opened, live, order, ended, closed, after: work?.nextElementSibling?.textContent,
      unexpected: shown.unexpected }).toEqual({
      first: [{ line: "读了 1 章 · 搜索了 1 次", live: false, open: "false", lines: null },
        { line: "正在网上搜索「明代渡船」…", live: true, open: "false", lines: null }],
      opened: [{ line: "读了 1 章 · 搜索了 1 次", live: false, open: "true", lines: before },
        { line: "正在网上搜索「明代渡船」…", live: true, open: "false", lines: null }],
      live: [{ line: "读了 1 章 · 搜索了 1 次", live: false, open: "true", lines: before },
        { line: "正在网上搜索「明代渡船」…", live: true, open: "true", lines: ["正在读第 1 章", "正在网上搜索「明代渡船」"] }],
      order: [null, true],
      ended: [{ line: "读了 1 章 · 搜索了 1 次", live: false, open: "true", lines: before },
        { line: "用时 1 分 12 秒 · 读了 1 章 · 搜索了 1 次", live: false, open: "true",
          lines: ["读了「渡口」", "网上搜索了「明代渡船」"] }],
      closed: [{ line: "读了 1 章 · 搜索了 1 次", live: false, open: "false", lines: null },
        { line: "用时 1 分 12 秒 · 读了 1 章 · 搜索了 1 次", live: false, open: "true",
          lines: ["读了「渡口」", "网上搜索了「明代渡船」"] }],
      after: ANSWER, unexpected: [] });
  });

// Each line has the symbol of the kind of its step: one symbol for each kind, the same one for the three searches of
// the manuscript and of the Memory, and the live line has the symbol of its step. The words of the live line shimmer,
// and the shimmer stops with reduced motion.
it("gives each line the symbol of its kind, and the shimmer of the live line stops with reduced motion", async () => {
  const kinds = [chapter(0x11), keyword(0x12),
    use(0x13, { kind: "hybrid_search", state: "done", question: "谁在等船？", passages: 2 }),
    use(0x14, { kind: "memory_read", state: "done", title: "林舟" }),
    use(0x15, { kind: "memory_search", state: "done", query: "铜铃", entries: 2 }),
    use(0x16, { kind: "skill_load", state: "done", skill: "noir-voice" }), web(0x17, "done"),
    use(0x18, { kind: "web_fetch", state: "working", urls: ["https://example.org/a"] })];
  const shown = await renderPanel([read("claimed", { timeline: kinds })]);
  try {
    await shown.click(0);
    const symbols = [...shown.turn()!.querySelectorAll("[data-assistant-tool-uses] .work-symbol")]
      .map((symbol) => symbol.innerHTML);
    const liveSymbol = shown.turn()!.querySelector("[data-assistant-run-status] .work-symbol")!.innerHTML;
    const text = shown.turn()!.querySelector<HTMLElement>("[data-assistant-run-status] .work-text")!;
    const style = getComputedStyle(text);
    const moving = [style.animationName, style.animationDuration, style.animationIterationCount,
      style.getPropertyValue("background-clip")];
    await updateReducedMotion({ reducedMotion: "reduce" });
    const still = getComputedStyle(text).animationName;

    expect({ count: symbols.length, kinds: new Set(symbols).size, searches: new Set(symbols.slice(1, 3)).size,
      memorySearch: symbols[4] === symbols[1], live: liveSymbol === symbols[7], moving, still,
      unexpected: shown.unexpected }).toEqual({ count: 8, kinds: 6, searches: 1, memorySearch: true, live: true,
      moving: ["work-shimmer", "1.8s", "infinite", "text"], still: "none", unexpected: [] });
  } finally {
    await updateReducedMotion({ reducedMotion: "no-preference" });
  }
});

// A group with no Chapter read and no search shows the count of its steps. A Run with no stored end time shows no time,
// and a Run of under one minute shows only seconds.
it.each([
  ["no end time", undefined, "做了 2 步"],
  ["an end time 42 s after the start", "2026-11-10T03:00:42.000Z", "用时 42 秒 · 做了 2 步"],
])("shows the count of the steps of a group with no read and no search, and the time for a Run with %s",
  async (_, endedAt, line) => {
    const steps = [use(0x21, { kind: "skill_load", state: "done", skill: "noir-voice" }),
      use(0x22, { kind: "memory_read", state: "done", title: "林舟" })];
    const shown = await renderPanel([read("completed", { timeline: steps,
      ...(endedAt === undefined ? {} : { ended_at: endedAt }) })]);

    expect([shown.groups(), shown.unexpected]).toEqual([[{ line, live: false, open: "false", lines: null }], []]);
  });

// A Run from before the Run Timeline has no list: its Tool Uses, then its Subruns, are one folded group, and it has no
// time with no stored end time.
it("shows the steps of a Run from before the Run Timeline as a folded group", async () => {
  const old = read("completed", { tool_uses: [chapter(0x31).tool_use, keyword(0x32).tool_use],
    subruns: [{ subrun_id: id(0x33), title: "通读前五章", state: "completed" }] });
  const shown = await renderPanel([old]);
  const folded = shown.groups();
  await shown.click(0);

  expect([folded, shown.groups(), shown.unexpected]).toEqual([
    [{ line: "读了 1 章 · 搜索了 1 次", live: false, open: "false", lines: null }],
    [{ line: "读了 1 章 · 搜索了 1 次", live: false, open: "true",
      lines: ["读了「渡口」", "在全书中搜索了「林舟」（3 处）", "子任务：通读前五章"] }], []]);
});

// A turn has the same groups and the same time of the work as the current turn, as an earlier turn after the next turn
// started, and after a reload.
it("shows the same groups and time of a turn when it is current, when the next turn started, and after a reload",
  async () => {
    const fields = { timeline: [chapter(0x41), steering(0x42), web(0x43, "done")],
      ended_at: "2026-11-10T03:01:12.000Z" };
    const lines = (groups: { line: string | null }[]) => groups.map((group) => group.line);
    const current = await renderPanel([read("completed", fields)]);
    const asCurrent = lines(current.groups());
    await current.reload();
    const reloaded = lines(current.groups());
    await current.panel.close();
    opened.splice(0);
    const next = await renderPanel([read("claimed")], read("completed", fields, EARLIER));
    const asEarlier = lines(next.groups(next.turn(`[data-assistant-history-run="${EARLIER}"]`)));

    expect({ asCurrent, reloaded, asEarlier, unexpected: [...current.unexpected, ...next.unexpected] }).toEqual({
      asCurrent: ["读了 1 章", "用时 1 分 12 秒 · 搜索了 1 次"], reloaded: ["读了 1 章", "用时 1 分 12 秒 · 搜索了 1 次"],
      asEarlier: ["读了 1 章", "用时 1 分 12 秒 · 搜索了 1 次"], unexpected: [] });
  });

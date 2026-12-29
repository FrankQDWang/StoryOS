import { beforeEach, expect, it } from "vitest";
import { PIN_TOP } from "../../src/question-pin.tsx";
import { updateReducedMotion } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { CHAPTER } from "./scenario.ts";
import { P, RUN, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { send, sendMessage as sendFirst, view } from "./assistant-workspace.ts";

// The panel shows the work of a Run as the groups of its Run Timeline, with the live line of the step that
// works, and after the end the time of the work on the last folded line. Each test sends a message in the workspace,
// and the Run Watch of the fake Server gives each Run read.
useArrivalWorkspace();
// The workspace of the harness has no styles. The test of the shimmer needs the styles of the panel.
beforeEach(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
  return () => styles.remove();
});

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const NEXT_RUN = id(0x10a01);
const ANSWER = "第三章第一段已改好。";
const answer = { kind: "answer", decision_id: id(0x10a02), text: ANSWER };
const settled = { kind: "advisory", decision_id: answer.decision_id, selected: true, text: ANSWER,
  continuation: { kind: "absent" } };
// The start time of the last Run that the fake Server admitted.
let started = 0;
const endedAfter = (seconds: number) => new Date(started + seconds * 1000).toISOString();

const use = (key: number, toolUse: object) => ({ kind: "tool_use", tool_call_id: id(key), tool_use: toolUse });
const chapter = (key: number, state: "working" | "done" = "done") => use(key, state === "done"
  ? { kind: "chapter_read", state, number: 1, chapter_id: CHAPTER, title: "渡口" }
  : { kind: "chapter_read", state, number: 1 });
const keyword = (key: number) => use(key, { kind: "keyword_search", state: "done", query: "林舟", matches: 3 });
const web = (key: number, state: "working" | "done") => use(key, { kind: "web_search", state, query: "明代渡船" });
const subrun = (key: number, state: "working" | "completed") =>
  ({ kind: "subrun", subrun: { subrun_id: id(key), title: "通读前五章", state } });
/** A done web search with the search results `sources`, or with no `sources` (a read of an earlier Server). */
const searched = (key: number, sources?: readonly object[]) =>
  use(key, { kind: "web_search", state: "done", query: "宋代渡船", ...(sources === undefined ? {} : { sources }) });
// A Steering Input that the second RunStep read: the Run Timeline puts it before the calls of that RunStep.
const INPUT = { steering_input_id: id(0x10a03), input_position: "1", author_message: "短一点。",
  input_snapshot_id: id(0x10a04), model_attempt_id: id(0x10a05) };
const steering = { kind: "steering_input", steering_input: INPUT };
/** The Work Note `text` of the call `key` (ADR 0144). */
const note = (key: number, text: string) => ({ kind: "work_note", tool_call_id: id(key), text });

/** Opens the workspace, sends one message, and gives the workspace when the panel shows the admitted Run `RUN`. */
async function sendMessage(runIds: string[] = [], skills?: readonly object[]) {
  const sent = await sendFirst({ runIds, message: "请改第三章第一段。", ...skills === undefined ? {} : { skills } });
  await expect.poll(() => document.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-run-id"))
    .toBe(RUN);
  started = Date.parse(String(sent.workspace.server.run!.started_at));
  return sent;
}

const turn = (selector = "[data-assistant-current-run]") => document.querySelector(selector);
/** The line of each group of `section`, its state, and the lines of its open list. */
const groups = (section: Element | null = turn()) =>
  [...section?.querySelectorAll(".assistant-steps") ?? []].map((group) => {
    const line = group.querySelector(":scope > button")!;
    const list = group.querySelector<HTMLElement>("[data-assistant-tool-uses]")!;
    return { line: line.textContent, live: line.hasAttribute("data-assistant-run-status"),
      open: line.getAttribute("aria-expanded"), lines: list.hidden ? null
        : [...list.querySelectorAll(":scope > li")].map((item) => item.matches(".work-say")
          ? `说：${item.textContent}` : item.querySelector(".work-text")?.textContent) };
  });
const lines = (section: Element | null = turn()) => groups(section).map((group) => group.line);
/** The text of the line `正在处理…` at the end of the work, or `null`. */
const processing = () => turn()?.querySelector("p[data-assistant-run-status]")?.textContent ?? null;
const click = (index: number) => turn()!.querySelectorAll<HTMLElement>(".assistant-steps > button")[index]!.click();

// One turn through its events, a reload, and the next turn. The steps of two RunSteps with a Steering Input that the
// second one read are two groups. A group with a step that works is the live line, `正在处理…` shows when no step
// works, a click opens a group during the work, and after the end the last line has the time of the work. The turn
// has the same lines after a reload and as an earlier turn.
it("shows the groups of one turn through its events, after a reload, and after the next turn started", async () => {
  const { workspace, give } = await sendMessage([RUN, NEXT_RUN]);
  give({ timeline: [chapter(0x1, "working")] });
  await expect.poll(groups).toEqual([{ line: "正在读第 1 章…", live: true, open: "false", lines: null }]);
  const noStep = { live: [processing()] };
  give({ timeline: [chapter(0x1)] });
  await expect.poll(() => [lines(), processing()]).toEqual([["读了 1 章"], "正在处理…"]);
  click(0);
  give({ timeline: [chapter(0x1), steering, web(0x2, "working")] });
  await expect.poll(groups).toEqual([
    { line: "读了 1 章", live: false, open: "true", lines: ["读了「渡口」"] },
    { line: "正在网上搜索「明代渡船」…", live: true, open: "false", lines: null }]);
  const working = processing();
  give({ status: "completed", decision: settled, results: [answer], ended_at: endedAfter(72),
    timeline: [chapter(0x1), steering, web(0x2, "done")] });
  await expect.poll(groups).toEqual([
    { line: "读了 1 章", live: false, open: "true", lines: ["读了「渡口」"] },
    { line: "用时 1 分 12 秒 · 搜索了 1 次", live: false, open: "false", lines: null }]);
  const order = turn()?.querySelector("[data-assistant-work]")?.nextElementSibling?.textContent;
  await workspace.reload();
  await expect.poll(lines).toEqual(["读了 1 章", "用时 1 分 12 秒 · 搜索了 1 次"]);
  await send("再短一点。");
  await expect.poll(() => lines(turn(`[data-assistant-history-run="${RUN}"]`)))
    .toEqual(["读了 1 章", "用时 1 分 12 秒 · 搜索了 1 次"]);

  expect({ noStep, working, order, unexpected: workspace.server.unexpected })
    .toEqual({ noStep: { live: [null] }, working: null, order: ANSWER, unexpected: [] });
});

// `正在处理…` does not show above a text that grows. At the next request of the Run, the read has no text, so the texts of
// the earlier request go (ADR 0109), and with no step that works, `正在处理…` shows.
it("shows no `正在处理…` above a text that grows, and `正在处理…` when the next request has no text", async () => {
  const { give } = await sendMessage();
  give({ run_preview: { answer_text: "我先改第一句。", change_texts: ["雨停了。"] } });
  await expect.poll(() => turn()?.querySelector(".assistant-run-preview-answer")?.textContent).toBe("我先改第一句。");
  const growing = processing();
  // The next request of the Run has no text yet.
  give({ run_preview: undefined });
  await expect.poll(processing).toBe("正在处理…");

  expect([growing, turn()?.querySelector(".assistant-run-preview-answer")?.textContent ?? null,
    turn()?.querySelector("[data-run-preview-change]")?.textContent ?? null]).toEqual([null, null, null]);
});

// The key of a group comes from its first step before the filter of the end, so a group stays open when its first
// step, the read of an entry that the answer used, goes to the memory line.
it("keeps a group open at the end when its first step goes to the memory line", async () => {
  const entry = id(0x10a06);
  const { give } = await sendMessage();
  const steps = [use(0x11, { kind: "memory_read", state: "done", memory_entry_id: entry, title: "林舟" }), chapter(0x12)];
  give({ timeline: steps });
  await expect.poll(lines).toEqual(["读了 1 章"]);
  click(0);
  give({ status: "completed", decision: settled, timeline: steps, results: [answer, { kind: "memory_use",
    decision_id: answer.decision_id, memory_entry_id: entry, entry_type: "character", title: "林舟", current: true }] });

  await expect.poll(groups).toEqual([{ line: "读了 1 章", live: false, open: "true", lines: ["读了「渡口」"] }]);
});

// Each line has the symbol of the kind of its step: one symbol for each kind, the same one for the three searches of
// the manuscript and of the Memory, and the live line has the symbol of its step. The words of the live line shimmer,
// and the shimmer stops with reduced motion.
it("gives each line the symbol of its kind, and the shimmer of the live line stops with reduced motion", async () => {
  const { give } = await sendMessage();
  give({ timeline: [chapter(0x21), keyword(0x22),
    use(0x23, { kind: "hybrid_search", state: "done", question: "谁在等船？", passages: 2 }),
    use(0x24, { kind: "memory_read", state: "done", title: "林舟" }),
    use(0x25, { kind: "memory_search", state: "done", query: "铜铃", entries: 2 }),
    use(0x26, { kind: "skill_load", state: "done", skill: "noir-voice" }), web(0x27, "done"),
    use(0x28, { kind: "web_fetch", state: "working", urls: ["https://example.org/a"] })] });
  await expect.poll(() => groups()[0]?.line).toBe("正在打开网页「example.org」…");
  click(0);
  await expect.poll(() => groups()[0]?.open).toBe("true");
  try {
    const symbols = [...turn()!.querySelectorAll("[data-assistant-tool-uses] .work-symbol")]
      .map((symbol) => symbol.innerHTML);
    const live = turn()!.querySelector("[data-assistant-run-status] .work-symbol")!.innerHTML;
    const text = turn()!.querySelector<HTMLElement>("[data-assistant-run-status] .work-text")!;
    const style = getComputedStyle(text);
    const moving = [style.animationName, style.animationDuration, style.animationIterationCount,
      style.getPropertyValue("background-clip")];
    const sizes = [...turn()!.querySelectorAll("[data-assistant-tool-uses] .work-symbol svg")]
      .map((symbol) => symbol.getAttribute("width"));
    await updateReducedMotion({ reducedMotion: "reduce" });

    expect({ count: symbols.length, kinds: new Set(symbols).size, searches: new Set(symbols.slice(1, 3)).size,
      memorySearch: symbols[4] === symbols[1], live: live === symbols[7], sizes: [...new Set(sizes)], moving,
      still: getComputedStyle(text).animationName }).toEqual({ count: 8, kinds: 6, searches: 1, memorySearch: true,
      live: true, sizes: ["14"], moving: ["work-shimmer", "1.8s", "infinite", "text"], still: "none" });
  } finally {
    await updateReducedMotion({ reducedMotion: "no-preference" });
  }
});

// A group with no Chapter read and no search shows the count of its steps. A Run with no stored end time shows no time,
// and a Run of under one minute shows only seconds.
it.each([
  ["no end time", () => ({}), "做了 2 步"],
  ["an end time 42 s after the start", () => ({ ended_at: endedAfter(42) }), "用时 42 秒 · 做了 2 步"],
])("shows the count of the steps of a group with no read and no search, and the time for a Run with %s",
  async (_, end, line) => {
    const { give } = await sendMessage();
    give({ status: "completed", decision: settled, results: [answer], ...end(), timeline: [
      use(0x31, { kind: "skill_load", state: "done", skill: "noir-voice" }),
      use(0x32, { kind: "memory_read", state: "done", title: "林舟" })] });

    await expect.poll(groups).toEqual([{ line, live: false, open: "false", lines: null }]);
  });

/** The parts of the work in their order: the line of each group, `「<text>」` for a Steering Input, and the live line. */
const work = () => [...turn()?.querySelector("[data-assistant-work]")?.children ?? []].map((part) =>
  part.matches("[data-steering-input]") ? `「${part.textContent}」` : part.matches(".assistant-steps")
    ? part.querySelector(":scope > button")!.textContent : part.textContent);
/** Waits for the new Run Watch, because the page closes the earlier one after the answer to a Steering Input. */
const sendSteering = async ({ server }: Awaited<ReturnType<typeof sendMessage>>["workspace"], text: string) => {
  const steered = () => server.requests.filter((name) => name.endsWith("/steering-inputs")).length;
  const before = { steered: steered(), watches: server.watch.watches.length };
  await send(text);
  await expect.poll(() => [steered(), server.watch.watches.length, server.watch.open])
    .toEqual([before.steered + 1, before.watches + 1, 1]);
};
/** The Steering Input that the fake Server retained last, as a RunStep reads it. */
const readInput = (server: { run?: Record<string, unknown> | undefined }) => {
  const items = (server.run?.timeline ?? []) as { kind: string; steering_input?: object }[];
  const input = items.filter((item) => item.kind === "steering_input").at(-1)!.steering_input!;
  return { kind: "steering_input", steering_input: { ...input, input_snapshot_id: id(0x10a07),
    model_attempt_id: id(0x10a08) } };
};

// #2501: a Steering Input is an item of the work at the place of its send. The author sends it in the composer while a
// step works. Before a RunStep reads it, it is at the end of the work; after that, the steps of the RunStep that read it
// are after it. It keeps its place at a page load during the work and after the end, and the reply shows no sentence.
it("keeps a Steering Input at the place of its send, during the work, after the end, and at each page load",
  async () => {
    const { workspace, give } = await sendMessage();
    give({ timeline: [chapter(0x51)] });
    await expect.poll(work).toEqual(["读了 1 章", "正在处理…"]);
    await sendSteering(workspace, "短一点。");
    // The sentence of the control in progress goes after the Run read, and the reply gives no other sentence.
    await expect.poll(() => document.querySelector("[data-writing-assistant] [role=status]")?.textContent ?? null).toBeNull();
    // The next event gives the Run read with the retained input.
    give({});
    await expect.poll(work).toEqual(["读了 1 章", "「短一点。」", "正在处理…"]);
    await workspace.reload();
    await expect.poll(work).toEqual(["读了 1 章", "「短一点。」", "正在处理…"]);
    const input = readInput(workspace.server);
    give({ timeline: [chapter(0x51), input, web(0x52, "working")] });
    await expect.poll(work).toEqual(["读了 1 章", "「短一点。」", "正在网上搜索「明代渡船」…"]);
    give({ status: "completed", decision: settled, results: [answer], ended_at: endedAfter(72),
      timeline: [chapter(0x51), input, web(0x52, "done")] });
    const ended = ["读了 1 章", "「短一点。」", "用时 1 分 12 秒 · 搜索了 1 次"];
    await expect.poll(work).toEqual(ended);
    await workspace.reload();
    await expect.poll(work).toEqual(ended);

    expect(workspace.server.unexpected).toEqual([]);
  });

// A Run that the author stopped, or that the Server refused, before a RunStep read the input keeps the input at the end
// of the work, after the folded line with the time of the work. A completed Run reads each retained input first: the
// Server opens it again for the input (agent_run_dispatch.rs `advance_steering`).
it.each(["cancelled", "refused"])("keeps a Steering Input that no RunStep read at the end of the work of a %s Run",
  async (status) => {
  const { workspace, give } = await sendMessage();
  give({ timeline: [chapter(0x61)] });
  await expect.poll(work).toEqual(["读了 1 章", "正在处理…"]);
  await sendSteering(workspace, "短一点。");
  give({ status, ended_at: endedAfter(42) });
  await expect.poll(work).toEqual(["用时 42 秒 · 读了 1 章", "「短一点。」"]);
  await workspace.reload();

  await expect.poll(work).toEqual(["用时 42 秒 · 读了 1 章", "「短一点。」"]);
});

// The panel follows the end of a long text. The bubble of an input with a Selection Reference is in the work before
// the reply, so the reply moves the view to the bubble. The labels of the input come then, and the view stays.
it("keeps the view at a Steering Input with a label whose bubble showed before the reply", async () => {
  const { workspace, give } = await sendMessage();
  give({ timeline: [chapter(0x71)], run_preview: { answer_text: Array(60).fill("林舟在渡口等船。").join("\n\n") } });
  const atBottom = () => view().scrollHeight - view().scrollTop - view().clientHeight < 2;
  await expect.poll(() => atBottom() && view().scrollHeight > 2 * view().clientHeight).toBe(true);
  const text = workspace.editor().querySelector("p")!.firstChild!;
  focusManuscriptEnd(workspace.editor(), window);
  workspace.editor().dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
  getSelection()!.setBaseAndExtent(text, 0, text, 2);
  document.dispatchEvent(new Event("selectionchange"));
  await expect.poll(() => workspace.root.querySelector("[data-add-selection-reference]")?.tagName).toBe("BUTTON");
  workspace.root.querySelector<HTMLButtonElement>("[data-add-selection-reference]")!.click();
  await expect.poll(() => workspace.root.querySelectorAll("[data-selection-reference-label]").length).toBe(1);
  const steer = `POST ${P}/agent-runs/${RUN}/steering-inputs`;
  workspace.server.holdAnswer(steer);
  await send("短一点。");
  await expect.poll(() => workspace.server.isHeld(steer)).toBe(true);
  give({});
  await expect.poll(() => document.querySelector("[data-steering-input]") !== null).toBe(true);
  workspace.server.release(steer);
  await expect.poll(() => document.querySelector("[data-steering-input] [data-sent-reference-label]") !== null)
    .toBe(true);
  await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
  const place = document.querySelector("[data-steering-input]")!.getBoundingClientRect().top
    - view().getBoundingClientRect().top;

  expect({ place: Math.round(place), bottom: atBottom() }).toEqual({ place: PIN_TOP, bottom: false });
});

// #2502: a done web search step of an open group opens to one chip for each search result: the site (the host with no
// `www.`) and the title. A chip with an `http` or `https` address opens its page in a new browser tab with no access to
// this page. The address comes from a search result, so a chip of another address has no link.
const SOURCES = [
  { url: "https://zh.wikipedia.org/wiki/渡口", title: "渡口" },
  { url: "http://www.example.org/boat", title: "宋代渡船的船资" },
  { url: "https://example.com/" },
  { url: "javascript:alert(1)", title: "不安全" },
];
/** The line of the web search `index` of the turn that opens, and the chips of its search results while they show. */
const searchLine = (index = 0) =>
  turn()?.querySelectorAll<HTMLButtonElement>(".work-step-opens > button")[index] ?? null;
const chips = (index = 0) => [...searchLine(index)?.parentElement?.querySelectorAll<HTMLElement>(".work-source") ?? []]
  .filter((chip) => chip.checkVisibility())
  .map((chip) => ({ site: chip.querySelector("span")?.textContent,
    title: chip.querySelector("span + span")?.textContent ?? null,
    link: chip instanceof HTMLAnchorElement ? [chip.href, chip.target, chip.rel] : null }));

it("opens a done web search step to the chips of its search results, and closes it", async () => {
  const { give } = await sendMessage();
  give({ status: "completed", decision: settled, results: [answer], ended_at: endedAfter(42),
    timeline: [chapter(0x81), searched(0x82, SOURCES)] });
  await expect.poll(lines).toEqual(["用时 42 秒 · 读了 1 章 · 搜索了 1 次"]);
  click(0);
  await expect.poll(() => searchLine()?.textContent).toBe("网上搜索了「宋代渡船」");
  const closed = { open: searchLine()!.getAttribute("aria-expanded"), chips: chips() };
  searchLine()!.click();
  await expect.poll(chips).toEqual([
    { site: "zh.wikipedia.org", title: "渡口",
      link: ["https://zh.wikipedia.org/wiki/%E6%B8%A1%E5%8F%A3", "_blank", "noopener noreferrer"] },
    { site: "example.org", title: "宋代渡船的船资", link: ["http://www.example.org/boat", "_blank", "noopener noreferrer"] },
    { site: "example.com", title: null, link: ["https://example.com/", "_blank", "noopener noreferrer"] },
    { site: "javascript:alert(1)", title: "不安全", link: null },
  ]);
  const open = searchLine()!.getAttribute("aria-expanded");
  // A closed group hides the chips, and the step stays open in it.
  click(0);
  await expect.poll(() => [groups()[0]?.open, chips().length]).toEqual(["false", 0]);
  click(0);
  await expect.poll(() => chips().length).toBe(4);
  searchLine()!.click();

  await expect.poll(chips).toEqual([]);
  expect({ closed, open, controls: turn()!.querySelector(`#${CSS.escape(
    searchLine()!.getAttribute("aria-controls")!)}`)?.getAttribute("aria-label") })
    .toEqual({ closed: { open: "false", chips: [] }, open: "true", controls: "来源" });
});

// A web search with no result, of an earlier Server read with no list, or that works has no chips, and its line does
// not open. A failed search has no Tool Use (ADR 0119), so it has no line.
it("shows no chip row for a web search with no result or that works", async () => {
  const { give } = await sendMessage();
  give({ timeline: [searched(0x91, []), searched(0x92), web(0x93, "working")] });
  await expect.poll(() => groups().map((group) => group.line)).toEqual(["正在网上搜索「明代渡船」…"]);
  click(0);
  await expect.poll(() => groups()[0]?.lines)
    .toEqual(["网上搜索了「宋代渡船」", "网上搜索了「宋代渡船」", "正在网上搜索「明代渡船」"]);

  expect([searchLine(), turn()?.querySelector(".work-sources") ?? null]).toEqual([null, null]);
});

// Two done searches of one group each open to their own chips, and each line of the list is one step.
it("opens each done web search of one group to its own chips", async () => {
  const { give } = await sendMessage();
  const other = [{ url: "https://ctext.org/mengliang", title: "梦粱录" }];
  give({ status: "completed", decision: settled, results: [answer], ended_at: endedAfter(42),
    timeline: [searched(0xa1, SOURCES.slice(0, 1)), chapter(0xa2), searched(0xa3, other)] });
  await expect.poll(lines).toEqual(["用时 42 秒 · 读了 1 章 · 搜索了 2 次"]);
  click(0);
  await expect.poll(() => groups()[0]?.lines)
    .toEqual(["网上搜索了「宋代渡船」", "读了「渡口」", "网上搜索了「宋代渡船」"]);
  searchLine(1)!.click();
  await expect.poll(() => [chips(0), chips(1)]).toEqual([[],
    [{ site: "ctext.org", title: "梦粱录", link: ["https://ctext.org/mengliang", "_blank", "noopener noreferrer"] }]]);
  searchLine(0)!.click();

  await expect.poll(() => [chips(0).map((chip) => chip.site), chips(1).map((chip) => chip.site)])
    .toEqual([["zh.wikipedia.org"], ["ctext.org"]]);
});

// At the smallest width of the panel, a long host and a long address with no host end with an ellipsis in their chip,
// and the conversation does not scroll sideways.
it("keeps a chip of a long host and of a long address with no host in the panel at its smallest width", async () => {
  localStorage.setItem("column_widths", JSON.stringify({ assistant: 320 }));
  const { give } = await sendMessage();
  const long = "a".repeat(120);
  give({ status: "completed", decision: settled, results: [answer], ended_at: endedAfter(42), timeline: [
    searched(0xb1, [{ url: `https://${long}.example.org/page`, title: `${"标题".repeat(40)}` },
      { url: `urn:${long}${long}` }])] });
  await expect.poll(() => turn()?.querySelector(".assistant-steps > button") !== null).toBe(true);
  click(0);
  await expect.poll(() => searchLine() !== null).toBe(true);
  searchLine()!.click();
  await expect.poll(() => chips().length).toBe(2);
  const list = turn()!.querySelector(".work-sources")!.getBoundingClientRect();
  const shown = [...turn()!.querySelectorAll<HTMLElement>(".work-source")].map((chip) => ({
    inside: chip.getBoundingClientRect().right <= list.right,
    cut: [...chip.querySelectorAll("span")].map((part) => part.scrollWidth > part.clientWidth
      && getComputedStyle(part).textOverflow === "ellipsis"),
  }));

  expect({ panel: document.querySelector<HTMLElement>("[data-writing-assistant]")!.getBoundingClientRect().width,
    shown, sideways: view().scrollWidth > view().clientWidth })
    .toEqual({ panel: 320, shown: [{ inside: true, cut: [true, true] }, { inside: true, cut: [true] }],
      sideways: false });
});

// With reduced motion, the arrow of a web search line turns at once, as the arrow of a group.
it("turns the arrow of a web search line with no transition with reduced motion", async () => {
  const { give } = await sendMessage();
  give({ status: "completed", decision: settled, results: [answer], timeline: [searched(0xc1, SOURCES.slice(0, 1))] });
  await expect.poll(() => turn()?.querySelector(".assistant-steps > button") !== null).toBe(true);
  click(0);
  await expect.poll(() => searchLine() !== null).toBe(true);
  const arrow = () => getComputedStyle(searchLine()!.querySelector(":scope > svg")!);
  const moving = arrow().transitionDuration;
  try {
    await updateReducedMotion({ reducedMotion: "reduce" });
    const still = arrow().transitionDuration;
    searchLine()!.click();
    await expect.poll(() => searchLine()!.getAttribute("aria-expanded")).toBe("true");

    expect({ moving, still, turned: arrow().transform }).toEqual({ moving: "0.14s", still: "0s",
      turned: "matrix(0, 1, -1, 0, 0, 0)" });
  } finally {
    await updateReducedMotion({ reducedMotion: "no-preference" });
  }
});

// #2505: each place of a Work Note in a Run that works, then the groups after the end and after a reload.
it("shows each Work Note between the groups while the Run works, and in the list of its group after the end",
  async () => {
    const { workspace, give } = await sendMessage([RUN, NEXT_RUN]);
    const first = note(0x31, "我先读第 3 章，再核对渡口和船资两处设定。");
    const second = note(0x33, "设定里没有写渡口的名字，我上网查一下。");
    const failed = note(0x34, "再查一次记忆。");
    const last = note(0x35, "我把改法写进建议。");
    const said = (shown: { text: string }) => `说：${shown.text}`;
    give({ timeline: [first, chapter(0x31, "working")] });
    await expect.poll(work).toEqual([first.text, "正在读第 1 章…"]);
    give({ timeline: [first, chapter(0x31), keyword(0x32), second, web(0x33, "working")] });
    await expect.poll(work).toEqual([first.text, "读了 1 章 · 搜索了 1 次", second.text, "正在网上搜索「明代渡船」…"]);
    click(0);
    await expect.poll(() => groups()[0]?.lines).toEqual(["读了「渡口」", "在全书中搜索了「林舟」（3 处）"]);
    // The call of `failed` has no Tool Use, for example a call that failed.
    const before = [first, chapter(0x31), keyword(0x32), second, web(0x33, "done"), failed, steering];
    give({ timeline: before });
    await expect.poll(work).toEqual([first.text, "读了 1 章 · 搜索了 1 次", second.text, "搜索了 1 次", failed.text,
      "「短一点。」", "正在处理…"]);
    give({ timeline: [...before, last] });
    await expect.poll(work).toEqual([first.text, "读了 1 章 · 搜索了 1 次", second.text, "搜索了 1 次", failed.text,
      "「短一点。」", last.text, "正在处理…"]);
    give({ status: "completed", decision: settled, results: [answer], ended_at: endedAfter(72),
      timeline: [...before, last] });
    const listed = [said(first), "读了「渡口」", "在全书中搜索了「林舟」（3 处）", said(second), "网上搜索了「明代渡船」",
      said(failed)];
    // The group that was open keeps its key, and so it stays open.
    await expect.poll(work).toEqual(["用时 1 分 12 秒 · 读了 1 章 · 搜索了 2 次", "「短一点。」"]);
    const settledGroups = groups();
    await workspace.reload();
    await expect.poll(work).toEqual(["用时 1 分 12 秒 · 读了 1 章 · 搜索了 2 次", "「短一点。」"]);
    const reloaded = groups()[0]?.lines;
    click(0);

    await expect.poll(() => groups()[0]?.lines).toEqual(listed);
    expect({ settledGroups, reloaded, unexpected: workspace.server.unexpected }).toEqual({
      settledGroups: [{ line: "用时 1 分 12 秒 · 读了 1 章 · 搜索了 2 次", live: false, open: "true", lines: listed }],
      reloaded: null, unexpected: [] });
  });

// #2505: the Server gives the Work Note of the Run Preview only for a call that is not stored.
it("shows the Work Note of the Run Preview until its call arrives, also when the note is late or not there",
  async () => {
    const { workspace, give } = await sendMessage();
    const first = note(0x41, "我先读第 3 章。");
    // `正在处理…` does not show while a note grows.
    give({ run_preview: { work_notes: ["我先读"] } });
    await expect.poll(work).toEqual(["我先读"]);
    give({ run_preview: { work_notes: [first.text] } });
    await expect.poll(work).toEqual([first.text]);
    give({ run_preview: undefined, timeline: [first, chapter(0x41, "working")] });
    await expect.poll(work).toEqual([first.text, "正在读第 1 章…"]);
    // The model writes the same sentence for the next call.
    give({ run_preview: { work_notes: [first.text] }, timeline: [first, chapter(0x41)] });
    await expect.poll(work).toEqual([first.text, "读了 1 章", first.text]);
    // A read with no Run Preview, whose Run Timeline does not have the call yet, shows no note of an earlier read.
    give({ run_preview: undefined, timeline: [first, chapter(0x41)] });
    await expect.poll(work).toEqual([first.text, "读了 1 章", "正在处理…"]);
    // The next call has no note.
    give({ timeline: [first, chapter(0x41), keyword(0x42)] });
    await expect.poll(work).toEqual([first.text, "读了 1 章 · 搜索了 1 次", "正在处理…"]);
    // A late note comes only with its call.
    const late = note(0x43, "再上网查一下。");
    give({ timeline: [first, chapter(0x41), keyword(0x42), late, web(0x43, "working")] });

    await expect.poll(work).toEqual([first.text, "读了 1 章 · 搜索了 1 次", late.text, "正在网上搜索「明代渡船」…"]);
    expect(workspace.server.unexpected).toEqual([]);
  });

/**
 * Sends a message, and gives a working Run whose Work Notes make two groups: a Chapter read, and `step`. The author
 * opens the second group, whose folded line is `line`. Gives the end, and the giver of the Run reads.
 */
async function secondGroupOpen(step: { tool_call_id?: string; subrun?: { subrun_id: string } }, line: string) {
  const sent = await sendMessage();
  const first = note(0x51, "我先读第 3 章。");
  const second = note(0x52, "再看一处。");
  const timeline = [first, chapter(0x51), second, step];
  sent.give({ timeline });
  await expect.poll(work).toEqual([first.text, "读了 1 章", second.text, line, "正在处理…"]);
  click(1);
  await expect.poll(() => groups().map((group) => group.open)).toEqual(["false", "true"]);
  return { ...sent, first, second, end: () => sent.give({ status: "completed", decision: settled, results: [answer],
    ended_at: endedAfter(9), timeline }) };
}

// #2505: a group that the Work Notes split while the Run works is one group at the end. It is open when the author
// opened one of its parts.
it("keeps a group open at the end when the author opened its second part", async () => {
  const { first, second, end } = await secondGroupOpen(keyword(0x53), "搜索了 1 次");
  end();

  await expect.poll(groups).toEqual([{ line: "用时 9 秒 · 读了 1 章 · 搜索了 1 次", live: false, open: "true",
    lines: [`说：${first.text}`, "读了「渡口」", `说：${second.text}`, "在全书中搜索了「林舟」（3 处）"] }]);
});

it("keeps an open web search of the second part open at the end", async () => {
  const { end } = await secondGroupOpen(searched(0x53, SOURCES), "搜索了 1 次");
  const step = () => turn()!.querySelector<HTMLButtonElement>(".work-step-opens > button")!;
  step().click();
  await expect.poll(() => step().getAttribute("aria-expanded")).toBe("true");
  const before = step();
  end();
  await expect.poll(() => groups()[0]?.line).toBe("用时 9 秒 · 读了 1 章 · 搜索了 1 次");

  expect({ remounted: step() !== before, open: step().getAttribute("aria-expanded"),
    chips: turn()!.querySelector<HTMLElement>(".work-sources")!.hidden })
    .toEqual({ remounted: true, open: "true", chips: false });
});

it("keeps the focus on the line of the second group when the groups join at the end", async () => {
  const { end } = await secondGroupOpen(keyword(0x53), "搜索了 1 次");
  const line = (index: number) => turn()!.querySelectorAll<HTMLButtonElement>(".assistant-steps > button")[index]!;
  const before = line(1);
  before.focus();
  end();
  await expect.poll(() => groups()[0]?.line).toBe("用时 9 秒 · 读了 1 章 · 搜索了 1 次");

  expect({ removed: !before.isConnected, focus: document.activeElement === line(0) })
    .toEqual({ removed: true, focus: true });
});

it("keeps the focus on a step with sources of the second group when the groups join at the end", async () => {
  const { end } = await secondGroupOpen(searched(0x53, SOURCES), "搜索了 1 次");
  const step = () => turn()!.querySelector<HTMLButtonElement>(".work-step-opens > button")!;
  const before = step();
  before.focus();
  end();
  await expect.poll(() => groups()[0]?.line).toBe("用时 9 秒 · 读了 1 章 · 搜索了 1 次");

  expect({ removed: !before.isConnected, focus: document.activeElement === step() })
    .toEqual({ removed: true, focus: true });
});

it("keeps the focus on a link of a source of the second group when the groups join at the end", async () => {
  const { end } = await secondGroupOpen(searched(0x53, SOURCES), "搜索了 1 次");
  const step = () => turn()!.querySelector<HTMLButtonElement>(".work-step-opens > button")!;
  step().click();
  await expect.poll(() => step().getAttribute("aria-expanded")).toBe("true");
  const link = () => turn()!.querySelectorAll<HTMLAnchorElement>(".work-sources a")[1]!;
  const before = link();
  before.focus();
  end();
  await expect.poll(() => groups()[0]?.line).toBe("用时 9 秒 · 读了 1 章 · 搜索了 1 次");

  expect({ removed: !before.isConnected, focus: document.activeElement === link(), href: link().href })
    .toEqual({ removed: true, focus: true, href: before.href });
});

it("keeps the focus on the Subrun line of the second group when the groups join at the end", async () => {
  const { end } = await secondGroupOpen(subrun(0x53, "completed"), "做了 1 步");
  const line = () => turn()!.querySelector<HTMLButtonElement>("[data-assistant-subrun]")!;
  const before = line();
  before.focus();
  end();
  await expect.poll(() => groups()[0]?.line).toBe("用时 9 秒 · 读了 1 章");

  expect({ removed: !before.isConnected, focus: document.activeElement === line() })
    .toEqual({ removed: true, focus: true });
});

it("gives the focus to the Subrun line of the joined group when the drawer closes after the end", async () => {
  const { workspace, end } = await secondGroupOpen(subrun(0x53, "completed"), "做了 1 步");
  workspace.server.routes.set(`GET ${P}/subruns/${id(0x53)}`, () => new Response(JSON.stringify(
    { schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }), { status: 404 }));
  const line = () => turn()!.querySelector<HTMLButtonElement>("[data-assistant-subrun]")!;
  const before = line();
  before.click();
  const close = () => document.querySelector<HTMLButtonElement>(".subrun-drawer button")!;
  await expect.poll(() => document.activeElement === close()).toBe(true);
  end();
  await expect.poll(() => groups()[0]?.line).toBe("用时 9 秒 · 读了 1 章");
  close().click();

  await expect.poll(() => document.activeElement === line()).toBe(true);
  expect({ remounted: line() !== before, connected: before.isConnected }).toEqual({ remounted: true, connected: false });
});

// #2505: after the end a step that is not done is hidden (ADR 0131), and the Work Note before it stays in the list.
it("keeps the Work Note of a step that the end hides", async () => {
  const { give } = await sendMessage();
  const first = note(0x61, "我先读第 3 章。");
  const search = note(0x62, "再上网查一下。");
  const timeline = [first, chapter(0x61), search, web(0x62, "working")];
  give({ timeline });
  await expect.poll(work).toEqual([first.text, "读了 1 章", search.text, "正在网上搜索「明代渡船」…"]);
  give({ status: "completed", decision: settled, results: [answer], ended_at: endedAfter(9), timeline });
  await expect.poll(lines).toEqual(["用时 9 秒 · 读了 1 章"]);
  click(0);

  await expect.poll(() => groups()[0]?.lines).toEqual([`说：${first.text}`, "读了「渡口」", `说：${search.text}`]);
});

// A Server of a later release can give a kind of item, or of Tool Use, that this client does not know.
it("shows no line for a kind that the client does not know", async () => {
  const { give } = await sendMessage();
  give({ timeline: [{ kind: "later_kind", text: "x" }, chapter(0x71),
    use(0x72, { kind: "later_tool", state: "done" }), keyword(0x73)] });

  await expect.poll(work).toEqual(["读了 1 章 · 搜索了 1 次", "正在处理…"]);
  click(0);

  await expect.poll(() => groups()[0]?.lines).toEqual(["读了「渡口」", "在全书中搜索了「林舟」（3 处）"]);
});

// #2505 with the paced text: the Work Note of the Run Preview is the last part of the work, above the answer
// text of the same Run Preview, while that text grows.
it("shows the Work Note of the Run Preview above its paced answer text", async () => {
  const { give } = await sendMessage();
  const said = "我先读第 3 章。";
  const text = "林舟停在渡口，等船。";
  give({ run_preview: { answer_text: text, work_notes: [said] } });
  const shown = () => turn()!.querySelector<HTMLElement>(".assistant-run-preview-answer");
  await expect.poll(() => shown()?.textContent).toBe(text);
  const note = turn()!.querySelector("[data-assistant-work] > p.work-say")!;

  expect({ work: work(), above: Boolean(note.compareDocumentPosition(shown()!) & Node.DOCUMENT_POSITION_FOLLOWING) })
    .toEqual({ work: [said], above: true });
});

/** The result lines of the current turn: the lines of `decision.calls` while the Run works. */
const resultLines = () => [...turn()?.querySelectorAll("[data-assistant-result]") ?? []].map((line) => line.textContent);
const PAGE = "https://example.org/a";
const fetched = (key: number, state: "working" | "done") => use(key, { kind: "web_fetch", state, urls: [PAGE] });
const callOf = { search: { kind: "search", query: "明代渡船" }, page_read: { kind: "page_read", urls: [PAGE] } };
const request = (call: object, outcome: string) =>
  ({ kind: "tool_request", decision_id: id(0x10a06), calls: [{ ...call, outcome }] });

// Issue 2524, finding 2, with the decision of the review of pull request 2529 (row 3): a `pending` call has no Tool
// Use. From its store (rows W2 and P2) the Work Note and `正在处理…` show, from its dispatch (W3, P3) to its end (W4, P4)
// one line shows its progress, and `decision.calls` gives no line.
it.each([
  ["web search", web, callOf.search, "正在网上搜索「明代渡船」…", "搜索了 1 次"],
  ["page read", fetched, callOf.page_read, "正在打开网页「example.org」…", "做了 1 步"],
] as const)("shows one line of progress for a %s from its dispatch to its end", async (_, step, call, working, done) => {
  const { workspace, give } = await sendMessage();
  give({ decision: request(call, "pending"), timeline: [note(0x51, "先查一下。")] });
  await expect.poll(work).toEqual(["先查一下。", "正在处理…"]);
  const stored = resultLines();
  give({ decision: request(call, "pending"), timeline: [note(0x51, "先查一下。"), step(0x51, "working")] });
  await expect.poll(work).toEqual(["先查一下。", working]);
  const dispatched = resultLines();
  give({ decision: request(call, "settled"), timeline: [note(0x51, "先查一下。"), step(0x51, "done")] });
  await expect.poll(work).toEqual(["先查一下。", done, "正在处理…"]);
  const settledCall = resultLines();
  give({ status: "completed", decision: settled, results: [answer], ended_at: endedAfter(9),
    timeline: [note(0x51, "先查一下。"), step(0x51, "done")] });
  await expect.poll(work).toEqual([`用时 9 秒 · ${done}`]);

  expect({ stored, dispatched, settledCall, end: resultLines(), unexpected: workspace.server.unexpected })
    .toEqual({ stored: [], dispatched: [], settledCall: [], end: [ANSWER], unexpected: [] });
});

// Issue 2524, rows W5 and P5: the working line of a dispatched call goes when the call fails, and one line of
// `decision.calls` shows in its place.
it.each([
  ["search that fails", "failed", callOf.search, "正在网上搜索「明代渡船」…", "有一次联网检索没有完成。"],
  ["page read that fails", "failed", callOf.page_read, "正在打开网页「example.org」…", "有一次联网检索没有完成。"],
] as const)("replaces the working line of a %s with one line of decision.calls", async (_, outcome, call, working, line) => {
  const { give } = await sendMessage();
  const step = call.kind === "search" ? web(0x52, "working") : fetched(0x52, "working");
  give({ decision: request(call, "pending"), timeline: [step] });
  await expect.poll(work).toEqual([working]);
  const before = resultLines();
  give({ decision: request(call, outcome), timeline: [] });
  await expect.poll(resultLines).toEqual([line]);

  expect({ before, after: work() }).toEqual({ before: [], after: ["正在处理…"] });
});

// Issue 2524, rows W6 and P6, and issue 2539: the working line of a dispatched call goes when the call has no known
// result, and one line of the list of these calls shows in its place.
it.each([
  ["search", callOf.search, "正在网上搜索「明代渡船」…", "可能已联网搜索，但没有收到结果：明代渡船"],
  ["page read", callOf.page_read, "正在打开网页「example.org」…", `可能已阅读，但没有收到结果：${PAGE}`],
] as const)("replaces the working line of a %s with no known result with one line of its list",
  async (_, call, working, line) => {
    const { workspace, give } = await sendMessage();
    const unknownLines = () => [...turn()?.querySelectorAll("[data-assistant-unknown-calls] li") ?? []]
      .map((item) => item.textContent);
    const step = call.kind === "search" ? web(0x52, "working") : fetched(0x52, "working");
    give({ decision: request(call, "pending"), timeline: [step] });
    await expect.poll(work).toEqual([working]);
    expect(unknownLines()).toEqual([]);
    const decision = request(call, "unknown");
    give({ decision, timeline: [], unknown_calls: [{ tool_call_id: id(0x10a52), decision_id: decision.decision_id,
      call: decision.calls[0], late_result: false }] });

    await expect.poll(() => ({ work: work(), unknown: unknownLines(), results: resultLines() }))
      .toEqual({ work: ["正在处理…"], unknown: [line], results: [] });
    expect(workspace.server.unexpected).toEqual([]);
  });

// Issue 2524, review of pull request 2529, row 3 (row W7): one response has two web searches. While the first is
// dispatched and the second is `pending`, the live line names the first; then it names the second.
it("names the dispatched web search in the live line while the second search of the response waits", async () => {
  const { give } = await sendMessage();
  const second = (state: "working" | "done") => use(0x57, { kind: "web_search", state, query: "宋代渡船" });
  const calls = (first: string, last: string) => ({ kind: "tool_request", decision_id: id(0x10a06), calls: [
    { ...callOf.search, outcome: first }, { kind: "search", query: "宋代渡船", outcome: last }] });
  give({ decision: calls("pending", "pending"), timeline: [web(0x56, "working")] });
  await expect.poll(work).toEqual(["正在网上搜索「明代渡船」…"]);
  give({ decision: calls("settled", "pending"), timeline: [web(0x56, "done"), second("working")] });

  await expect.poll(work).toEqual(["正在网上搜索「宋代渡船」…"]);
  expect(resultLines()).toEqual([]);
});

// Issue 2524, finding 10 (rows N1 to N3): one response has two calls with a Work Note. The note of the first call stays
// when the second starts. When the two calls are stored, each note is an item of the Run Timeline in a new element, and
// it goes on from its place: the key of a note is its place among the notes of the Run. The animation frames wait
// during the store, so the pace does not move: each note has the same length before and after it.
it("keeps the first Work Note when the second call of the response starts, and starts no note again at the store",
  async () => {
    const { workspace, give } = await sendMessage();
    const first = "我先读第三章，看林舟在渡口等船的那一段写得怎么样。";
    const second = "再上网查一下明代的渡船是什么样子，船上能坐几个人。";
    const notes = () => [...turn()?.querySelectorAll<HTMLElement>("[data-assistant-work] > p.work-say") ?? []];
    const lengths = () => notes().map((item) => item.textContent!.length);
    give({ run_preview: { work_notes: [first] } });
    await expect.poll(() => notes()[0]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(3);
    const firstNote = notes()[0]!;
    give({ run_preview: { work_notes: [first, second] } });
    await expect.poll(() => notes()[1]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(3);
    const kept = notes()[0] === firstNote;
    const frames: FrameRequestCallback[] = [];
    const animate = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback) => frames.push(callback);
    try {
      // The frame that the pace asked before the hold comes first.
      await new Promise((resolve) => animate(resolve));
      const before = lengths();
      // The two calls are stored. The line of the Chapter read comes only from the Run Timeline.
      give({ run_preview: undefined, timeline: [note(0x53, first), chapter(0x53, "working"), note(0x54, second),
        web(0x54, "working")] });
      await expect.poll(() => turn()?.querySelector(".assistant-steps") !== null).toBe(true);
      const stored = notes();

      expect({ kept, before: before.map((length, at) => length < [first, second][at]!.length), after: lengths(),
        moved: stored.every((item, at) => item.textContent === [first, second][at]!.slice(0, before[at])),
        unexpected: workspace.server.unexpected })
        .toEqual({ kept: true, before: [true, true], after: before, moved: true, unexpected: [] });
    } finally {
      window.requestAnimationFrame = animate;
      for (const callback of frames) animate(callback);
    }
  });

// Issue 2524, review of pull request 2529, row 16: a read compares each note of the Run Preview with the note at its
// place among the notes of the Run. When the first call of a response is stored, the second note of the Run Preview
// has the same place as before, so it is not new text, and `正在处理…` shows when no step works.
it("shows 正在处理… when the first call of a response is stored and the second note did not change", async () => {
  const { workspace, give } = await sendMessage();
  const first = "我先读第三章。";
  const second = "再查一下渡船。";
  give({ run_preview: { work_notes: [first, second] } });
  await expect.poll(() => [...turn()?.querySelectorAll("[data-assistant-work] > p.work-say") ?? []]
    .map((item) => item.textContent)).toEqual([first, second]);
  give({ run_preview: { work_notes: [second] }, timeline: [note(0x58, first), chapter(0x58, "done")] });
  await expect.poll(() => turn()?.querySelector(".assistant-steps") !== null).toBe(true);

  await expect.poll(processing).toBe("正在处理…");
  expect({ work: work(), unexpected: workspace.server.unexpected })
    .toEqual({ work: [first, "读了 1 章", second, "正在处理…"], unexpected: [] });
});

// Issue 2524, finding 7: a Skill shows its name for the author (the description before `：`) in its step line, while it
// works and after the end, and in the list of the used Skills, and its package name shows in no place. A Skill of the
// catalog whose description has no `：` shows its package name.
it("shows the name of a Skill for the author in its step line and in the list of the used Skills", async () => {
  const noir = { reference: { name: "noir-voice", package_digest: `sha256:${"a".repeat(64)}` },
    description: "冷硬派旁白：用短句和冷的意象写旁白。" };
  const plain = { reference: { name: "plain-style", package_digest: `sha256:${"b".repeat(64)}` },
    description: "Plain sentences." };
  const { give } = await sendMessage([], [noir, plain]);
  const load = (state: "working" | "done") => use(0x55, { kind: "skill_load", state, skill: "noir-voice" });
  give({ timeline: [load("working")] });
  await expect.poll(work).toEqual(["正在使用技能「冷硬派旁白」…"]);
  give({ status: "completed", decision: settled, results: [answer], timeline: [load("done")],
    skill_uses: [{ name: "noir-voice", provenance: "author_selected" }, { name: "plain-style", provenance: "author_selected" }] });
  await expect.poll(() => groups()[0]?.line).toBe("做了 1 步");
  click(0);

  await expect.poll(() => groups()[0]?.lines).toEqual(["用了技能「冷硬派旁白」"]);
  expect([turn()?.querySelector("[data-assistant-skill-uses]")?.textContent, turn()?.textContent?.includes("noir-voice")])
    .toEqual(["用了技能：冷硬派旁白、plain-style", false]);
});

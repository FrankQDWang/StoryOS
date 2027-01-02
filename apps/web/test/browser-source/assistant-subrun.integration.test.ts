import { act, createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import subrunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-subrun.json";
import { RunTurn } from "../../src/run-turn.tsx";
import { runAnswers } from "../../src/subrun-drawer.tsx";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { frames } from "./frames.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse, noConversations } from "./scenario.ts";
import { pixelsOf } from "./screenshot-pixels.ts";

const scope = { owner_user_id: OWNER, project_id: PROJECT };
const project = `/api/v1/projects/${PROJECT}`;
const id = (suffix: number) => `018f0000-0000-7001-8000-0000000010${suffix.toString(16).padStart(2, "0")}`;
// Each render has its own Run.
const RUNS = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(index => id(index));
const EARLIER = id(0x10);
const ANSWER = "第三章第一段已改好。";
const answer = { kind: "answer", decision_id: id(0x11), text: ANSWER };
const settled = { kind: "advisory", decision_id: answer.decision_id, selected: true, text: ANSWER,
  continuation: { kind: "absent" } };
const PLAN = [{ text: "读第一章到第五章", status: "in_progress" }, { text: "改写第三章第一段", status: "pending" }];
const BRIEF = "读第一章到第五章，\n列出林舟的名字的每种写法。";
// The sentence of the panel for a result that it cannot read.
const UNREADABLE = "请求结果暂不可读取，请稍后检查。";
const LONG_TITLE = "通读第一章到第五章，列出林舟、沈月、顾川的每种名字写法，再找出每处时间不一致的段落";

type State = "working" | "completed" | "no_result" | "stopped";
const entry = (suffix: number, state: State, title = "通读前五章") => ({ subrun_id: id(suffix), title, state });
const FOUR = [entry(0x20, "working", LONG_TITLE), entry(0x21, "completed"), entry(0x22, "no_result", "查名字"),
  entry(0x23, "stopped", "查时间")];
const STATES = { working: "进行中", completed: "已完成", no_result: "没有结论", stopped: "已停止" };

/** One read of a Run with `status`, with the plan of `extra`, and its Subruns as items of the Run Timeline. */
function read(status: "claimed" | "completed", { subruns, ...extra }: { plan?: object[]; subruns?: object[] } = {}) {
  return { ...agentRunFixture, project_scope: scope, status,
    ...(status === "completed" ? { decision: settled, results: [answer] } : { decision: { kind: "absent" } }),
    ...extra, ...(subruns === undefined ? {} : { timeline: subruns.map((subrun) => ({ kind: "subrun", subrun })) }) };
}

/** One record of the Subrun `subrunId`, with an answer only when `answer` is given. */
function record(subrunId: string, state: State, stepCount: number, steps: object[], answer?: string) {
  const { answer: _, ...base } = subrunFixture;
  return { ...base, project_scope: scope, subrun_id: subrunId, title: "通读前五章", brief: BRIEF, state,
    step_count: stepCount, steps, ...(answer === undefined ? {} : { answer }) };
}

/** A failed Subrun read with the problem of the Server (`crates/storyos-server/src/subrun.rs`). */
type Failure = { status: 503 | 404 };
const UNAVAILABLE: Failure = { status: 503 };
const NOT_FOUND: Failure = { status: 404 };
/** A Subrun read whose answer, a record or a failure, waits until `release`. */
type Held = { held: object | Failure; released: boolean; release: () => void; answer: Promise<void> };
function held(body: object | Failure): Held {
  let release = () => {};
  const answer = new Promise<void>((resolve) => { release = resolve; });
  const item: Held = { held: body, released: false, release: () => {
    item.released = true;
    release();
  }, answer };
  return item;
}
/** The answer of one Subrun read: a record, a failure, or a held record. */
async function subrunAnswer(item: object | Failure | Held): Promise<Response> {
  if ("held" in item) {
    await item.answer;
    return subrunAnswer(item.held);
  }
  if ("status" in item && (item.status === 503 || item.status === 404)) {
    const code = item.status === 503 ? "project_store_unavailable" : "resource_unavailable";
    return jsonResponse({ schema_id: "storyos.problem.v1", code, message: "Not available." }, item.status);
  }
  return jsonResponse(item);
}

/** Runs the next task. A message is a task also when the test fakes `setTimeout`. */
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(undefined);
});
/** The answer of a Subrun read, or the failure of `fetch` when the page aborts the request before the answer. */
function abortable(signal: AbortSignal | null | undefined, answer: Promise<Response>) {
  return new Promise<Response>((resolve, reject) => {
    const abort = () => reject(new DOMException("The page aborted the request.", "AbortError"));
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort);
    answer.then(resolve, reject);
  });
}

/**
 * Runs the next task until `done` gives true. A state that does not come in 4 s of real time fails the test. `inAct` runs the tasks in the
 * act of the caller, so that React renders nothing until that act ends.
 */
async function until(done: () => boolean, { inAct = false }: { inAct?: boolean } = {}) {
  for (const end = performance.now() + 4_000; !done();) {
    if (performance.now() > end) throw new Error("The page did not come to the expected state");
    if (inAct) await nextTask();
    else await act(async () => { await nextTask(); });
  }
}

/**
 * The responses of a fake Server. `serve` gives the response of one request. The request is done when the page read
 * its text or the response failed. `quiet` is true when each request is done or held, and the page read each event of
 * each Run Watch.
 */
function responses(watch?: ReturnType<typeof runWatchFake>) {
  const served: { done: boolean; held: Held | undefined }[] = [];
  const quiet = () => served.every((each) => each.done || (each.held !== undefined && !each.held.released))
    && (watch?.watches ?? []).every((each) => each.read);
  return {
    quiet,
    /** Lets the page handle each answer until it is quiet. */
    settle: () => until(quiet),
    /** Moves the fake clock by `ms`, and lets the page handle each answer. */
    async advance(ms: number) {
      await act(async () => { vi.advanceTimersByTime(ms); });
      await until(quiet);
    },
    async serve(answer: () => Response | Promise<Response>, held?: Held): Promise<Response> {
      const entry = { done: false, held };
      served.push(entry);
      let response: Response;
      try {
        response = await answer();
      } catch (error) {
        entry.done = true;
        throw error;
      }
      const text = response.text.bind(response);
      return Object.assign(response, { text: async () => {
        try {
          return await text();
        } finally {
          entry.done = true;
        }
      } });
    },
  };
}
/** Runs `test` with a fake `setTimeout` and `clearTimeout`. */
async function withClock(test: () => Promise<void>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await test();
  } finally {
    vi.useRealTimers();
  }
}

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

/**
 * Renders the panel for the current Run `run` with `earlier` as one history turn when it is given. Each read of the
 * Run and each event of its Run Watch give the next item of `reads`, and each read of a Subrun gives the next item of
 * its list in `records`; the last item stays after that. `tick` sends the next event of the open Run Watch: one Run
 * answer.
 */
async function renderPanel(run: string, reads: readonly object[], { earlier, records = {} }: { earlier?: object;
  records?: Record<string, readonly (object | Failure | Held)[]> } = {}) {
  seedProseRequest({ scope, message: "请检查第一章到第五章。", chapterId: CHAPTER, correlationId: id(0x12),
    idempotencyKey: id(0x13), runId: run, conversationId: agentRunFixture.conversation_id,
    ...(earlier === undefined ? {} : { history: [{ requestId: id(0x15), chapterId: CHAPTER,
      conversationId: agentRunFixture.conversation_id, runId: EARLIER, run: earlier, message: "先通读前文。",
      status: "completed", result: ANSWER }] }) });
  const requests: string[] = [];
  const unexpected: string[] = [];
  const counts = new Map<string, number>();
  const next = <T,>(key: string, list: readonly T[]) => {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return list[Math.min(count, list.length) - 1];
  };
  const watch = runWatchFake();
  watches.push(watch);
  const served = responses(watch);
  // The abort signal of each Subrun read.
  const signals: (AbortSignal | null | undefined)[] = [];
  const routes = new Map<string, (init: RequestInit | undefined) => Response | Promise<Response>>([
    [`GET ${project}/assistance`, () => jsonResponse({ ...assistanceFixture, project_scope: scope })],
    [`GET ${project}/conversations`, () => jsonResponse(noConversations(scope))],
    [`GET ${project}/skills`, () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] })],
    [`GET ${project}/agent-runs/${run}`, () => jsonResponse({ ...next(run, reads), run_id: run })],
    [`GET ${project}/agent-runs/${run}/watch`, (init) => watch.answer(init)],
  ]);
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(request);
    const subrun = Object.keys(records).find((key) => request === `GET ${project}/subruns/${key}`);
    if (subrun !== undefined) {
      signals.push(init?.signal);
      const item = next(subrun, records[subrun]!)!;
      return served.serve(() => abortable(init?.signal, subrunAnswer(item)), "held" in item ? item : undefined);
    }
    const route = routes.get(request);
    if (route === undefined) {
      unexpected.push(request);
      return served.serve(() => { throw new Error(`unexpected request: ${request}`); });
    }
    if (request.endsWith("/watch")) return route(init);
    return served.serve(() => route(init));
  };
  const panel = openPanelHost();
  const { settle, advance } = served;
  await act(async () => {
    panel.root.render(createElement(WritingAssistantPanel, {
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
    }));
  });
  await settle();
  const current = () => panel.host.querySelector("[data-assistant-current-run]");
  /** The next `count` events of the Run Watch. */
  const events = (count: number) => Array.from({ length: count }, () => ({ ...next(run, reads), run_id: run }));
  return {
    panel, requests, unexpected, current, watch, settle, advance, signals, quiet: served.quiet,
    /** The number of the reads of `subrun`. */
    subrunReads: (subrun: string) => requests.filter((request) => request === `GET ${project}/subruns/${subrun}`).length,
    cards: (turn: Element | null = current()) => [...turn?.querySelectorAll("[data-assistant-subrun]") ?? []],
    drawer: () => document.querySelector("[data-subrun-drawer]"),
    async click(element: Element | undefined | null) {
      await act(async () => { (element as HTMLElement).click(); });
      await settle();
    },
    /** Opens the drawer of the first Subrun line of `turn`, after its group opens. */
    async openSubrun(turn: Element | null = current()) {
      const line = await openedLine(turn);
      await act(async () => { line!.click(); });
      await settle();
    },
    async key(key: string) {
      await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
      await settle();
    },
    events,
    /** Sends the next `count` events of the open Run Watch in one part of the response, after the Run Watch opened. */
    async tick(count = 1) {
      await until(() => watch.open > 0);
      await act(async () => { watch.last.send(...events(count)); });
      await settle();
    },
  };
}

// Each test closes each Run Watch that it opened.
const watches: ReturnType<typeof runWatchFake>[] = [];
afterEach(() => {
  const used = watches.splice(0);
  expect(used.map((watch) => watch.open)).toEqual(used.map(() => 0));
});

/**
 * Opens the group of the first Subrun line of `turn` when it is closed, as the author does, and gives the line. A line
 * of a closed group is hidden, and the author cannot click it.
 */
async function openedLine(turn: Element | null | undefined) {
  const line = turn?.querySelector<HTMLElement>("[data-assistant-subrun]");
  const group = line?.closest(".assistant-steps")?.querySelector<HTMLElement>(":scope > button");
  if (group?.getAttribute("aria-expanded") === "false") await act(async () => { group.click(); });
  return line;
}

/** The state words, the text, and the state attribute of each Subrun line. */
function shownCards(cards: Element[]) {
  return cards.map(card => [card.querySelector(".work-state")?.textContent,
    card.querySelector(".work-text")?.textContent, card.getAttribute("data-subrun-state")]);
}

/** The state words, the text, and the state of each Subrun line of `entries`. */
const lines = (entries: readonly { state: State; title: string }[]) =>
  entries.map(({ state, title }) => [STATES[state], `子任务：${title}`, state]);

/** The heading, the state text, and the text of each section of the drawer. */
function shownDrawer(drawer: Element | null) {
  return [drawer?.querySelector("h2")?.textContent, drawer?.querySelector("[data-subrun-drawer-state]")?.textContent,
    ...[...drawer?.querySelectorAll("section") ?? []].map(section =>
      [...section.children].map(child => child.textContent))];
}

// A Subrun entry is one line of its group, with its state. While the Run works, the live line names the
// Subrun that works, above the plan; after the end, the plan goes, and the folded line of the group is above the first
// result. The marks of the four states differ in shape, not in colour alone.
it("shows each Subrun as one line with its state in its group, above the plan while the Run works and above the answer after",
  async () => {
    const withPlan = await renderPanel(RUNS[0]!, [read("claimed", { plan: PLAN, subruns: FOUR }),
      read("completed", { plan: PLAN, subruns: FOUR })]);
    try {
      // The width of the assistant panel, so that the long title does not fit on one line.
      withPlan.panel.host.style.width = "360px";
      const work = () => withPlan.current()?.querySelector("[data-assistant-work]");
      const live = work()?.querySelector("[data-assistant-run-status]");
      await withPlan.click(live);
      const marks = withPlan.cards().map(card => {
        const style = getComputedStyle(card.querySelector(".assistant-subrun-mark")!);
        return [style.borderRadius, style.transform, style.borderStyle, style.backgroundColor !== "rgba(0, 0, 0, 0)"]
          .join(" ");
      });
      const title = withPlan.cards()[0]!.querySelector<HTMLElement>(".work-text")!;
      const during = [live?.querySelector(".work-text")?.textContent, live?.getAttribute("aria-expanded"), shownCards(withPlan.cards()),
        new Set(marks).size, work()?.nextElementSibling?.firstElementChild?.hasAttribute("data-assistant-plan"),
        title.scrollWidth > title.clientWidth, getComputedStyle(title).textOverflow];
      await withPlan.tick();
      const after = [work()?.querySelector("[data-assistant-steps]")?.textContent, shownCards(withPlan.cards()),
        withPlan.current()?.querySelectorAll("[data-assistant-plan]").length, work()?.lastElementChild?.textContent,
        withPlan.current()?.querySelector("[data-assistant-run-status]") ?? null];

      expect([during, after, withPlan.unexpected]).toEqual([
        [`正在做子任务「${LONG_TITLE}」…`, "true", lines(FOUR), 4, true, true, "ellipsis"],
        ["做了 4 步", lines(FOUR), 0, ANSWER, null], []]);
    } finally {
      await withPlan.panel.close();
    }
  });

// The lines keep the order of the read, and an earlier turn shows its folded line above its results.
it("shows two Subrun lines in the order of the read, and the folded line of an earlier turn above its results",
  async () => {
    const two = [entry(0x24, "completed", "查名字"), entry(0x25, "working", "查时间")];
    const earlier = { ...read("completed", { subruns: [entry(0x26, "completed", "通读前五章")] }), run_id: EARLIER };
    const shown = await renderPanel(RUNS[2]!, [read("claimed", { subruns: two })], { earlier });
    try {
      const turn = shown.panel.host.querySelector(`[data-assistant-history-run="${EARLIER}"]`);
      const work = turn?.querySelector("[data-assistant-work]");

      expect([shownCards(shown.cards()), shownCards(shown.cards(turn)), work?.firstElementChild?.textContent,
        work?.lastElementChild?.textContent, shown.unexpected]).toEqual([
        lines(two), lines([entry(0x26, "completed", "通读前五章")]), "做了 1 步子任务：通读前五章已完成", ANSWER, []]);
    } finally {
      await shown.panel.close();
    }
  });

// The drawer has the heading, the state text, the brief, one line for each entry form (two `chapter_read` entries that
// follow one another are one line), and the answer of a completed Subrun. It closes in three ways, and the focus goes
// into the drawer and back to the Subrun line.
it("opens the drawer with the record, and closes it with the button, the dim layer, and Escape", async () => {
  const subrun = id(0x27);
  const steps = [{ kind: "text", text: "先找名字。" },
    { kind: "chapter_read", chapter_id: id(0x30), title: "渡口" },
    { kind: "chapter_read", chapter_id: id(0x31), title: "夜航" },
    { kind: "keyword_search", query: "林舟", matches: 3 },
    { kind: "hybrid_search", question: "谁在等船？", passages: 2 },
    { kind: "chapter_read", chapter_id: id(0x32), title: "归途" },
    { kind: "memory_read", title: "林舟" },
    { kind: "memory_search", query: "渡口", entries: 4 }];
  const shown = await renderPanel(RUNS[3]!, [read("completed", { subruns: [entry(0x27, "completed")] })],
    { records: { [subrun]: [record(subrun, "completed", 7, steps, "林舟只有一种写法。")] } });
  try {
    // The Subrun line is in the folded group of the settled Run, so the author opens the group first.
    await shown.click(shown.current()?.querySelector("[data-assistant-steps]"));
    const card = shown.cards()[0]!;
    const closed: unknown[] = [];
    let opened: unknown[] = [];
    for (const close of [
      () => shown.click(shown.drawer()?.querySelector("button")),
      () => shown.click(document.querySelector("[data-subrun-drawer-layer]")),
      () => shown.key("Escape"),
    ]) {
      await shown.click(card);
      const drawer = shown.drawer();
      opened = [drawer?.getAttribute("role"), drawer?.getAttribute("aria-label"), shownDrawer(drawer),
        drawer?.contains(document.activeElement), drawer?.querySelectorAll("button, a, input, textarea").length,
        drawer?.querySelector("button")?.textContent];
      await close();
      closed.push([shown.drawer(), document.querySelector("[data-subrun-drawer-layer]"), document.activeElement === card]);
    }

    expect([opened, closed, shown.unexpected]).toEqual([
      ["dialog", "子任务记录", ["子任务记录", "已完成 · 7 步", ["指令", BRIEF],
        ["过程", "先找名字。", "读取 渡口、夜航", "检索 “林舟” — 3 处", "检索 “谁在等船？” — 2 处", "读取 归途",
          "查看记忆 林舟", "检索记忆 “渡口” — 4 条"], ["结论", "林舟只有一种写法。"]], true, 1, "关闭"],
      Array(3).fill([null, null, true]), []]);
  } finally {
    await shown.panel.close();
  }
});

it("shows the text of the drawer to the edge of the window, with nothing over it", async () => {
  const size = [innerWidth, innerHeight] as const;
  // A picture of a window of at most 1280 x 720 px has the size of the page.
  await page.viewport(1200, 700);
  const subrun = id(0x27);
  const steps = Array.from({ length: 60 }, () => ({ kind: "text", text: "先找名字。" }));
  const shown = await renderPanel(RUNS[3]!, [read("completed", { subruns: [entry(0x27, "completed")] })],
    { records: { [subrun]: [record(subrun, "completed", 7, steps, "林舟只有一种写法。")] } });
  try {
    await shown.openSubrun();
    const drawer = shown.drawer() as HTMLElement;
    const section = drawer.querySelectorAll<HTMLElement>("section")[1]!;
    section.style.background = "rgb(255, 0, 0)";
    drawer.scrollTop = 100;
    await frames(2);
    const pixel = await pixelsOf(drawer);
    // The right edge of the section has no text.
    const x = section.getBoundingClientRect().right - drawer.getBoundingClientRect().left - 2;
    const covered = Array.from({ length: 80 }, (_, at) => at + 1).filter((up) => pixel(x, drawer.clientHeight - up).join() !== "255,0,0");

    expect({ bottom: drawer.getBoundingClientRect().bottom, more: section.getBoundingClientRect().bottom > innerHeight, covered })
      .toEqual({ bottom: innerHeight, more: true, covered: [] });
  } finally {
    await shown.panel.close();
    await page.viewport(...size);
  }
});

// The state text of each state. A working Subrun names its RunStep in work, `step_count` + 1, at most 12. A Subrun
// that is not `completed` has no section `结论`. The line and the drawer of a Subrun with no conclusion have its cause.
it("gives the state text of each state, with the RunStep in work of a working Subrun", async () => {
  const cases = [["working", 0, "进行中 · 第 1 步"], ["working", 4, "进行中 · 第 5 步"], ["working", 12, "进行中 · 第 12 步"],
    ["no_result", 3, "没有结论"], ["no_result", 12, "没有结论：步数已用完", "step_limit"],
    ["no_result", 1, "没有结论：读的内容太多", "too_long"], ["no_result", 2, "没有结论：没有写出内容", "no_text"], ["stopped", 2, "已停止"]] as const;
  const shownStates: unknown[] = [];
  for (const [index, [state, stepCount, , reason]] of cases.entries()) {
    const subrun = id(0x40 + index);
    const shown = await renderPanel(id(0x50 + index),
      [read("claimed", { subruns: [{ subrun_id: subrun, title: "通读前五章", state, stop_reason: reason }] })],
      { records: { [subrun]: [{ ...record(subrun, state, stepCount, []), stop_reason: reason }] } });
    try {
      await shown.openSubrun();
      shownStates.push([shownCards(shown.cards())[0]?.[0], shownDrawer(shown.drawer())[1], shown.drawer()?.querySelectorAll("section").length]);
      expect(shown.unexpected).toEqual([]);
    } finally {
      await shown.click(shown.drawer()?.querySelector("button"));
      await shown.panel.close();
    }
  }

  expect(shownStates).toEqual(cases.map(([state, , text]) => [state === "working" ? "进行中" : text, text, 2]));
});

// ADR 0112: the open drawer of a working Subrun reads again at each Run answer and shows the new step while
// it stays open. A closed drawer reads nothing. A read that gives `completed` changes the open drawer, and the next Run
// answer reads no record.
it("reads the record again at each Run answer while the Subrun works, and stops after the end and after the close",
  async () => {
  const subrun = id(0x28);
  const run = RUNS[4]!;
  const first = [{ kind: "text", text: "先读第一章。" }];
  const second = [...first, { kind: "chapter_read", chapter_id: id(0x33), title: "渡口" }];
  const third = [...second, { kind: "memory_read", title: "林舟" }];
  const shown = await renderPanel(run, [read("claimed", { subruns: [entry(0x28, "working")] })],
    { records: { [subrun]: [record(subrun, "working", 0, first), record(subrun, "working", 1, second),
      record(subrun, "working", 2, third), record(subrun, "completed", 3, third, "灯在渡口。")] } });
  try {
    const shownRecord = () => shownDrawer(shown.drawer()).slice(1, 4);
    // The requests that `step` sends, in the order of their paths.
    const sent = async (step: () => Promise<void>) => {
      const before = shown.requests.length;
      await step();
      return shown.requests.slice(before).sort();
    };
    const closeDrawer = () => shown.click(shown.drawer()?.querySelector("button"));
    const perStep = [await sent(shown.tick), await sent(() => shown.openSubrun())];
    const records = [shownRecord()];
    perStep.push(await sent(shown.tick));
    records.push(shownRecord());
    perStep.push(await sent(closeDrawer), await sent(shown.tick), await sent(() => shown.openSubrun()));
    records.push(shownRecord());
    perStep.push(await sent(shown.tick));
    records.push(shownRecord());
    perStep.push(await sent(shown.tick));
    const readSubrun = `GET ${project}/subruns/${subrun}`;

    expect([perStep, records, shown.unexpected]).toEqual([
      [[], [readSubrun], [readSubrun], [], [], [readSubrun], [readSubrun], []],
      [["进行中 · 第 1 步", ["指令", BRIEF], ["过程", "先读第一章。"]],
        ["进行中 · 第 2 步", ["指令", BRIEF], ["过程", "先读第一章。", "读取 渡口"]],
        ["进行中 · 第 3 步", ["指令", BRIEF], ["过程", "先读第一章。", "读取 渡口", "查看记忆 林舟"]],
        ["已完成 · 3 步", ["指令", BRIEF], ["过程", "先读第一章。", "读取 渡口", "查看记忆 林舟"]]],
      []]);
  } finally {
    await shown.panel.close();
  }
});

// After a click on the text of the drawer, Tab and Shift+Tab go through each control of the drawer (the close button and
// a link of the conclusion) and keep the focus in it, so no card behind the dim layer gets the focus.
it("moves the focus through each control of the drawer and keeps it in the drawer", async () => {
  const subrun = id(0x2e);
  const shown = await renderPanel(RUNS[8]!, [read("completed", { subruns: [entry(0x2e, "completed"),
    entry(0x2f, "completed")] })],
  { records: { [subrun]: [record(subrun, "completed", 1, [], "灯在[渡口](https://example.org/a)。")] } });
  try {
    await shown.openSubrun();
    const drawer = shown.drawer()!;
    const name = () => document.activeElement === drawer ? "drawer"
      : drawer.contains(document.activeElement) ? document.activeElement!.textContent : "outside";
    const focused: unknown[] = [];
    await userEvent.click(drawer.querySelector("section p")!);
    focused.push(name());
    for (const shift of [false, false, false, true, true]) {
      await userEvent.tab({ shift });
      focused.push(name());
    }

    expect([focused, document.querySelectorAll("[data-subrun-drawer]").length, shown.unexpected])
      .toEqual([["drawer", "关闭", "渡口", "关闭", "渡口", "关闭"], 1, []]);
  } finally {
    await shown.panel.close();
  }
});

// A modal card above the drawer, as the settings card that a failed save opens again, has the keys: Tab moves in the
// card, and Esc does not close the drawer below it.
it("does nothing with a key while a modal card is open above the drawer", async () => {
  const subrun = id(0x2e);
  const shown = await renderPanel(RUNS[8]!, [read("completed", { subruns: [entry(0x2e, "completed")] })],
    { records: { [subrun]: [record(subrun, "completed", 1, [], "灯在渡口。")] } });
  const card = document.createElement("dialog");
  card.innerHTML = '<button type="button">离开</button><button type="button">留下</button>';
  try {
    await shown.openSubrun();
    document.body.append(card);
    card.showModal();
    const [leave, stay] = [...card.querySelectorAll("button")];
    leave!.focus();
    await userEvent.tab();
    const tabbed = document.activeElement === stay;
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => card.open).toBe(false);
    expect({ tabbed, drawer: shown.drawer() !== null, unexpected: shown.unexpected })
      .toEqual({ tabbed: true, drawer: true, unexpected: [] });
  } finally {
    card.remove();
    await shown.panel.close();
  }
});

// After a failed read, the last record stays, and the drawer reads again after 1 s. A Run answer during the wait starts
// no read: the read again takes it.
it("keeps the last record after a read that fails with the status 503, and reads again after 1 s after a Run answer",
  () => withClock(async () => {
    const working = id(0x29);
    const first = [{ kind: "text", text: "先读第一章。" }];
    const second = [...first, { kind: "chapter_read", chapter_id: id(0x34), title: "渡口" }];
    const shown = await renderPanel(RUNS[6]!, [read("claimed", { subruns: [entry(0x29, "working")] })],
      { records: { [working]: [record(working, "working", 0, first), UNAVAILABLE, record(working, "working", 1, second)] } });
    try {
      await shown.openSubrun();
      const states = [shownDrawer(shown.drawer()).slice(1)];
      await shown.tick();
      // The second read fails. The drawer has a record, so it keeps the state text and shows no sentence.
      states.push(shownDrawer(shown.drawer()).slice(1));
      await shown.advance(100);
      await shown.tick();
      await shown.advance(899);
      const early = shown.subrunReads(working);
      await shown.advance(1);
      states.push(shownDrawer(shown.drawer()).slice(1));

      expect([states, early, shown.subrunReads(working), shown.unexpected])
        .toEqual([[["进行中 · 第 1 步", ["指令", BRIEF], ["过程", "先读第一章。"]],
          ["进行中 · 第 1 步", ["指令", BRIEF], ["过程", "先读第一章。"]],
          ["进行中 · 第 2 步", ["指令", BRIEF], ["过程", "先读第一章。", "读取 渡口"]]], 2, 3, []]);
    } finally {
      await shown.panel.close();
    }
  }));

const FIRST = [{ kind: "text", text: "先读第一章。" }];
const SECOND = [...FIRST, { kind: "chapter_read", chapter_id: id(0x35), title: "渡口" }];
const THIRD = [...SECOND, { kind: "memory_read", title: "林舟" }];

it("sends no Subrun read while 30 seconds pass with no Run answer", () => withClock(async () => {
  const subrun = id(0x36);
  const shown = await renderPanel(id(0x60), [read("claimed", { subruns: [entry(0x36, "working")] })],
    { records: { [subrun]: [record(subrun, "working", 0, FIRST)] } });
  try {
    await shown.openSubrun();
    await shown.advance(30_000);

    expect([shown.subrunReads(subrun), shown.watch.open, shown.unexpected]).toEqual([1, 1, []]);
  } finally {
    await shown.panel.close();
  }
}));

it("starts exactly one Subrun read for one new Run answer, and shows its new steps", async () => {
  const subrun = id(0x37);
  const shown = await renderPanel(id(0x61), [read("claimed", { subruns: [entry(0x37, "working")] })],
    { records: { [subrun]: [record(subrun, "working", 0, FIRST), record(subrun, "working", 1, SECOND)] } });
  try {
    await shown.openSubrun();
    await shown.tick();

    expect([shown.subrunReads(subrun), shownDrawer(shown.drawer())[3], shown.unexpected])
      .toEqual([2, ["过程", "先读第一章。", "读取 渡口"], []]);
  } finally {
    await shown.panel.close();
  }
});

it("gives exactly one more Subrun read after a held read for three Run answers during it", async () => {
  const subrun = id(0x38);
  const second = held(record(subrun, "working", 1, SECOND));
  const shown = await renderPanel(id(0x62), [read("claimed", { subruns: [entry(0x38, "working")] })],
    { records: { [subrun]: [record(subrun, "working", 0, FIRST), second, record(subrun, "working", 2, THIRD)] } });
  try {
    await shown.openSubrun();
    await shown.tick();
    for (let answer = 0; answer < 3; answer += 1) await shown.tick();
    const during = shown.subrunReads(subrun);
    await act(async () => { second.release(); });
    await shown.settle();

    expect([during, shown.subrunReads(subrun), shownDrawer(shown.drawer())[3], shown.unexpected])
      .toEqual([2, 3, ["过程", "先读第一章。", "读取 渡口", "查看记忆 林舟"], []]);
  } finally {
    await shown.panel.close();
  }
});

// The panel gives each Run answer to the drawer when it applies it. So the Run answers that came before the end of a
// read ask for one more read, also when that read ends before React renders the Run answers. The third Run answer
// settles the Run, so the closed Run Watch shows that the panel applied each of the three before the read ends.
it("gives one more Subrun read for the Run answers before the end of a read that ends before the next render",
  async () => {
    const subrun = id(0x43);
    const second = held(record(subrun, "working", 1, SECOND));
    const working = read("claimed", { subruns: [entry(0x43, "working")] });
    const shown = await renderPanel(id(0x6c), [working, working, working, working,
      read("completed", { subruns: [entry(0x43, "completed")] })],
    { records: { [subrun]: [record(subrun, "working", 0, FIRST), second, record(subrun, "working", 2, THIRD)] } });
    try {
      await shown.openSubrun();
      await shown.tick();
      await act(async () => {
        shown.watch.last.send(...shown.events(3));
        await until(() => shown.watch.open === 0, { inAct: true });
        second.release();
        await until(shown.quiet, { inAct: true });
      });
      await shown.settle();

      expect([shown.subrunReads(subrun), shownDrawer(shown.drawer())[3], shown.unexpected])
        .toEqual([3, ["过程", "先读第一章。", "读取 渡口", "查看记忆 林舟"], []]);
    } finally {
      await shown.panel.close();
    }
  });

// The page applies the two events of one part of the Run Watch response in one render.
it("starts one Subrun read and one more read after it for two Run answers in one part of the response", async () => {
  const subrun = id(0x3e);
  const shown = await renderPanel(id(0x68), [read("claimed", { subruns: [entry(0x3e, "working")] })],
    { records: { [subrun]: [record(subrun, "working", 0, FIRST), record(subrun, "working", 1, SECOND),
      record(subrun, "working", 2, THIRD)] } });
  try {
    await shown.openSubrun();
    await shown.tick(2);

    expect([shown.subrunReads(subrun), shownDrawer(shown.drawer())[3], shown.unexpected])
      .toEqual([3, ["过程", "先读第一章。", "读取 渡口", "查看记忆 林舟"], []]);
  } finally {
    await shown.panel.close();
  }
});

// The aborted read fails as `fetch` fails after an abort. That failure starts no read again.
it("aborts the open Subrun read when the drawer closes, and its outcome changes nothing", () => withClock(async () => {
  const subrun = id(0x3f);
  const first = held(record(subrun, "working", 0, FIRST));
  const shown = await renderPanel(id(0x69), [read("claimed", { subruns: [entry(0x3f, "working")] })],
    { records: { [subrun]: [first, record(subrun, "working", 1, SECOND)] } });
  try {
    await shown.openSubrun();
    await shown.click(shown.drawer()?.querySelector("button"));
    const closed = shown.signals.map((signal) => signal?.aborted);
    await shown.openSubrun();
    await act(async () => { first.release(); });
    await shown.advance(30_000);

    expect([closed, shown.signals.map((signal) => signal?.aborted), shownDrawer(shown.drawer())[3], shown.unexpected])
      .toEqual([[true], [true, false], ["过程", "先读第一章。", "读取 渡口"], []]);
  } finally {
    await shown.panel.close();
  }
}));

it("removes the wait of the read again when the drawer closes, and no read starts later", () => withClock(async () => {
  const subrun = id(0x41);
  const shown = await renderPanel(id(0x6a), [read("claimed", { subruns: [entry(0x41, "working")] })],
    { records: { [subrun]: [record(subrun, "working", 0, FIRST), UNAVAILABLE, record(subrun, "working", 1, SECOND)] } });
  try {
    await shown.openSubrun();
    await shown.tick();
    const failed = shown.subrunReads(subrun);
    await shown.click(shown.drawer()?.querySelector("button"));
    await shown.advance(30_000);

    expect([failed, shown.subrunReads(subrun), shown.drawer(), shown.unexpected]).toEqual([2, 2, null, []]);
  } finally {
    await shown.panel.close();
  }
}));

// The read again after the failure gives the newest record, so the Run answer during the failed read asks for no read.
it("starts no read before the read again after a failed read that had a Run answer during it", () => withClock(
  async () => {
    const subrun = id(0x42);
    const failed = held(UNAVAILABLE);
    const shown = await renderPanel(id(0x6b), [read("claimed", { subruns: [entry(0x42, "working")] })],
      { records: { [subrun]: [record(subrun, "working", 0, FIRST), failed, record(subrun, "working", 1, SECOND)] } });
    try {
      await shown.openSubrun();
      await shown.tick();
      await shown.tick();
      await act(async () => { failed.release(); });
      await shown.settle();
      await shown.advance(999);
      const early = shown.subrunReads(subrun);
      await shown.advance(1);

      expect([early, shown.subrunReads(subrun), shownDrawer(shown.drawer())[3], shown.unexpected])
        .toEqual([2, 3, ["过程", "先读第一章。", "读取 渡口"], []]);
    } finally {
      await shown.panel.close();
    }
  }));

it.each([
  ["", [], 2],
  // The Run Watch ended at the event of the settled Run, so only the read again brings the answer.
  [", after a first try that fails with the status 503 and a read again after 1 s,", [UNAVAILABLE], 3],
] as const)("starts the last Subrun read at the Run answer that shows the Subrun ended%s and shows its answer",
  (_, failures, reads) => withClock(async () => {
    const subrun = id(0x39);
    const shown = await renderPanel(id(0x63), [read("claimed", { subruns: [entry(0x39, "working")] }),
      read("completed", { subruns: [entry(0x39, "completed")] })],
    { records: { [subrun]: [record(subrun, "working", 0, FIRST), ...failures,
      record(subrun, "completed", 1, FIRST, "灯在渡口。")] } });
    try {
      await shown.openSubrun();
      await shown.tick();
      const ended = { open: shown.watch.open, reads: shown.subrunReads(subrun) };
      await shown.advance(999);
      const early = shown.subrunReads(subrun);
      await shown.advance(1);
      const due = [shown.subrunReads(subrun), shownDrawer(shown.drawer()).slice(1)];
      await shown.advance(60_000);

      expect([ended, early, due, shown.subrunReads(subrun), shown.unexpected]).toEqual([{ open: 0, reads: 2 }, 2,
        [reads, ["已完成 · 1 步", ["指令", BRIEF], ["过程", "先读第一章。"], ["结论", "灯在渡口。"]]], reads, []]);
    } finally {
      await shown.panel.close();
    }
  }));

it("waits 1, 2, 4, 8, and 8 s before each read again, and an answer sets the wait back to 1 s", () => withClock(
  async () => {
    const subrun = id(0x3d);
    const shown = await renderPanel(id(0x67), [read("claimed", { subruns: [entry(0x3d, "working")] })],
      { records: { [subrun]: [record(subrun, "working", 0, FIRST), ...Array(5).fill(UNAVAILABLE),
        record(subrun, "working", 1, SECOND), UNAVAILABLE, record(subrun, "working", 2, THIRD)] } });
    /** For each wait: the new reads 1 ms before its end, and at its end. */
    const measure = async (waits: number[]) => {
      const steps = [];
      for (const ms of waits) {
        const before = shown.subrunReads(subrun);
        await shown.advance(ms - 1);
        const early = shown.subrunReads(subrun) - before;
        await shown.advance(1);
        steps.push([early, shown.subrunReads(subrun) - before]);
      }
      return steps;
    };
    try {
      await shown.openSubrun();
      await shown.tick();
      const waits = await measure([1_000, 2_000, 4_000, 8_000, 8_000]);
      await shown.tick();
      const reset = await measure([1_000]);

      expect([waits, reset, shownDrawer(shown.drawer())[3], shown.unexpected]).toEqual([Array(5).fill([0, 1]),
        [[0, 1]], ["过程", "先读第一章。", "读取 渡口", "查看记忆 林舟"], []]);
    } finally {
      await shown.panel.close();
    }
  }));

it("stops the reads of the drawer at the status 404 and keeps the last record", () => withClock(async () => {
  const subrun = id(0x3a);
  const shown = await renderPanel(id(0x64), [read("claimed", { subruns: [entry(0x3a, "working")] })],
    { records: { [subrun]: [record(subrun, "working", 0, FIRST), NOT_FOUND, record(subrun, "working", 1, SECOND)] } });
  try {
    await shown.openSubrun();
    await shown.tick();
    await shown.advance(60_000);
    await shown.tick();

    expect([shown.subrunReads(subrun), shownDrawer(shown.drawer())[1], shown.unexpected])
      .toEqual([2, "进行中 · 第 1 步", []]);
  } finally {
    await shown.panel.close();
  }
}));

it("starts one Subrun read for the Run answer of the recovery after the Run Watch ended", async () => {
  const subrun = id(0x3b);
  const run = id(0x65);
  const shown = await renderPanel(run, [read("claimed", { subruns: [entry(0x3b, "working")] })],
    { records: { [subrun]: [record(subrun, "working", 0, FIRST), record(subrun, "working", 1, SECOND)] } });
  try {
    // The Run Watch gave an event, so the recovery after its end starts at once.
    await shown.tick();
    await shown.openSubrun();
    const before = shown.requests.length;
    await act(async () => { shown.watch.last.end(); });
    await shown.settle();

    expect([shown.requests.slice(before).sort(), shownDrawer(shown.drawer())[3], shown.unexpected]).toEqual([
      [`GET ${project}/agent-runs/${run}`, `GET ${project}/agent-runs/${run}/watch`, `GET ${project}/subruns/${subrun}`],
      ["过程", "先读第一章。", "读取 渡口"], []]);
  } finally {
    await shown.panel.close();
  }
});

// A record that says `working`, or a read that fails with the status 503, so that only the rule of the history drawer
// stops a second read.
it.each([
  ["a record", "进行中 · 第 1 步"],
  ["a failure", UNREADABLE],
] as const)("sends one Subrun read for the drawer of an exchange of the history, which gets %s", (kind, line) =>
  withClock(async () => {
    const subrun = id(0x3c);
    const earlier = { ...read("completed", { subruns: [entry(0x3c, "completed")] }), run_id: EARLIER };
    const shown = await renderPanel(id(0x66), [read("claimed")], { earlier,
      records: { [subrun]: [kind === "a record" ? record(subrun, "working", 0, FIRST) : UNAVAILABLE] } });
    try {
      const turn = shown.panel.host.querySelector(`[data-assistant-history-run="${EARLIER}"]`);
      await shown.openSubrun(turn);
      await shown.tick();
      await shown.tick();
      await shown.advance(30_000);

      expect([shown.subrunReads(subrun), shownDrawer(shown.drawer())[1], shown.unexpected]).toEqual([1, line, []]);
    } finally {
      await shown.panel.close();
    }
  }));

// A failed read with no record shows the sentence of the panel in the place of the state text, and no section. The
// read again that gives a record removes the sentence.
it("shows the sentence for a failed read with no record until a read gives the record", () => withClock(async () => {
  const subrun = id(0x2e);
  const shown = await renderList(subrun, [UNAVAILABLE, record(subrun, "working", 0, [{ kind: "text", text: "先读第一章。" }])]);
  try {
    await shown.show([entry(0x2e, "working")]);
    await shown.open();
    const failed = [shownDrawer(shown.drawer()), shown.drawer()?.querySelectorAll("button").length];
    await shown.advance(999);
    failed.push(shown.requests.length);
    await shown.advance(1);

    expect([failed, shownDrawer(shown.drawer()), shown.requests, shown.unexpected]).toEqual([
      [["子任务记录", UNREADABLE], 1, 1],
      ["子任务记录", "进行中 · 第 1 步", ["指令", BRIEF], ["过程", "先读第一章。"]],
      Array(2).fill(`GET ${project}/subruns/${subrun}`), []]);
  } finally {
    await shown.panel.close();
  }
}));

/**
 * Renders the Subrun list of `run` by itself, as the list of the current exchange, so that a test changes the card
 * with `show`. Each read of the Subrun gives the next item of `records`.
 */
async function renderList(subrunId: string, records: readonly (object | Failure)[]) {
  const requests: string[] = [];
  const unexpected: string[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  let reads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(request);
    if (request !== `GET ${project}/subruns/${subrunId}`) {
      unexpected.push(request);
      return served.serve(() => { throw new Error(`unexpected request: ${request}`); });
    }
    reads += 1;
    signals.push(init?.signal);
    return served.serve(() => abortable(init?.signal, subrunAnswer(records[Math.min(reads, records.length) - 1]!)));
  };
  const served = responses();
  const { settle, advance } = served;
  const context = { scope, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto };
  const panel = openPanelHost();
  // Each `show` is one Run answer of the panel.
  const answers = runAnswers();
  const show = async (subruns: object[]) => {
    await act(async () => {
      panel.root.render(createElement(RunTurn, { run: read("claimed", { subruns }) as never, context, answers,
        catalog: undefined, input: () => null, sentence: undefined, tree: undefined, onNavigate: undefined }));
      answers.give();
    });
    await settle();
  };
  return {
    panel, requests, unexpected, show, advance, signals,
    drawer: () => document.querySelector("[data-subrun-drawer]"),
    async open() {
      const line = await openedLine(panel.host);
      await act(async () => { line!.click(); });
      await settle();
    },
  };
}

// A Run that no longer has the opened Subrun closes the drawer, and the closed drawer reads nothing. The drawer gets
// the Run answer before the render that closes it, so it starts one read, and the close aborts that read.
it("closes the drawer when the Run no longer has the opened Subrun", () => withClock(async () => {
  const subrun = id(0x2c);
  const shown = await renderList(subrun, [record(subrun, "working", 0, [])]);
  try {
    await shown.show([entry(0x2c, "working")]);
    await shown.open();
    await shown.show([entry(0x2d, "working")]);
    await shown.advance(30_000);
    await shown.show([entry(0x2d, "working")]);

    expect([shown.drawer(), document.querySelector("[data-subrun-drawer-layer]"), shown.requests,
      shown.signals[1]?.aborted, shown.unexpected]).toEqual([null, null, Array(2).fill(`GET ${project}/subruns/${subrun}`),
      true, []]);
  } finally {
    await shown.panel.close();
  }
}));

// A Run with no step shows no Subrun line and no group.
it("shows no Subrun line for a Run with no Subrun", async () => {
  const shown = await renderPanel(RUNS[5]!, [read("claimed", { plan: PLAN }), read("completed", { plan: PLAN })]);
  try {
    const working = [shown.cards().length, shown.current()?.querySelector("[data-assistant-steps]") ?? null];
    await shown.tick();

    expect([working, shown.cards().length, shown.current()?.querySelector("[data-assistant-steps]") ?? null,
      shown.unexpected]).toEqual([[0, null], 0, null, []]);
  } finally {
    await shown.panel.close();
  }
});

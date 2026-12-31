import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import statisticsFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-statistics.json";
import { showChapterCharacterCount } from "../../src/chapter-character-count.ts";
import { useCountAtStart } from "../../src/count-card.tsx";
import { ManuscriptStatisticsPanel } from "../../src/manuscript-statistics.tsx";
import { CHAPTER_B, P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { loadWorkspaceStyles } from "./manuscript-editor-harness.ts";
import { CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";

// The card of the count of the Chapter (docs/design/ui-standards.md, "Manuscript"): 全书 and 今天.
type Statistics = Partial<Record<keyof typeof statisticsFixture, unknown>>;
/** The answer for the stored text: a manuscript of `characters`, with 5 of them in the shown Chapter. */
const stored = (characters: number, more: Statistics = {}): Statistics =>
  ({ manuscript: { ...statisticsFixture.manuscript, character_count: String(characters) }, ...more });

const cleanups: (() => Promise<void>)[] = [];
beforeAll(loadWorkspaceStyles);
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); });
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  vi.useRealTimers();
  await userEvent.unhover(document.body);
});

/** The panel with the owner of the count at the start of the day, as the open Project has it. */
const OpenProject = (props: Omit<ComponentProps<typeof ManuscriptStatisticsPanel>, "countAtStart">) =>
  createElement(ManuscriptStatisticsPanel, { ...props, countAtStart: useCountAtStart(props) });

/**
 * The status line of a Project whose stored manuscript is `now`. `starts` has the answer of each read of a start of a day:
 * a count, a failure, or a function that waits. `days` has the instant of each of these reads.
 */
async function statusLine({ now = stored(100), starts, status = 200 }: {
  now?: Statistics; starts: (number | "fails" | Promise<number>)[]; status?: number }) {
  const days: string[] = [];
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
    const route = `${init?.method ?? "GET"} ${pathname}`;
    if (route !== `GET ${P}/manuscript/statistics`) {
      unexpected.push(route);
      throw new Error(`unexpected request: ${route}`);
    }
    const day = searchParams.get("start_of_day");
    if (day === null) return jsonResponse(status === 200 ? { ...statisticsFixture, ...now } : { code: "projection_not_ready" }, status);
    days.push(day);
    const start = await starts.shift();
    if (typeof start !== "number") return jsonResponse({ code: "internal" }, 500);
    return jsonResponse({ ...statisticsFixture, ...now, character_count_at_start_of_day: String(start) });
  };
  const host = document.createElement("div");
  host.innerHTML = '<textarea></textarea><div style="height: 200px"></div><div class="editor-status"></div>';
  document.body.append(host);
  const root = createRoot(host.querySelector(".editor-status")!);
  await act(async () => {
    root.render(createElement(OpenProject, { projectId: PROJECT, baseUrl: location.origin, fetchImpl, currentChapterId: CHAPTER,
      saveState: "saved", treeRevision: "3", openTree: true, open: PROJECT }));
  });
  cleanups.push(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    showChapterCharacterCount(undefined);
    expect(unexpected).toEqual([]);
  });
  const type = (count: number, chapterId = CHAPTER) => act(async () => { showChapterCharacterCount({ chapterId, count }); });
  await type(5);
  await expect.poll(() => host.querySelector("[data-statistics-outcome]")).not.toBeNull();
  const count = host.querySelector<HTMLButtonElement>("[data-chapter-count]")!;
  const cell = (name: string) => host.querySelector(`[data-count-card] [${name}]`)?.textContent;
  const enter = () => act(async () => { await userEvent.hover(count); });
  const leave = () => act(async () => { await userEvent.unhover(count); });
  return { count, days, type, enter, leave, host, text: host.querySelector("textarea")!,
    card: () => host.querySelector<HTMLElement>("[data-count-card]"),
    lines: () => host.querySelector("[data-count-card]") === null ? undefined : [cell("data-manuscript-count"), cell("data-count-of-today")] };
}
const midnight = () => String(new Date().setHours(0, 0, 0, 0));

it.each([
  { day: "with more text", now: 128_640, start: 126_325, lines: ["128,640 字", "+2,315 字"] },
  { day: "with less text", now: 128_640, start: 128_826, lines: ["128,640 字", "−186 字"] },
  { day: "with no change", now: 128_640, start: 128_640, lines: ["128,640 字", "0 字"] },
  { day: "of the first text of a new Project", now: 5, start: 0, lines: ["5 字", "+5 字"] },
])("shows 全书 and 今天 on a day $day", async ({ now, start, lines }) => {
  const line = await statusLine({ now: stored(now), starts: [start] });
  const before = line.days.length;
  await line.enter();
  await expect.poll(line.lines).toEqual(lines);
  expect({ before, days: line.days, count: line.count.textContent }).toEqual({ before: 0, days: [midnight()], count: "本章 5 字" });
});

it("follows the letters of the author with no save and no read, and has … in a card of the same size before the answer", async () => {
  let answer = (_count: number) => {};
  const line = await statusLine({ starts: [new Promise((resolve) => { answer = resolve; })] });
  await line.enter();
  const waits = { lines: line.lines(), width: line.card()!.offsetWidth, height: line.card()!.offsetHeight };
  await line.type(8);
  const typed = line.lines();
  await act(async () => { answer(90); });
  await expect.poll(line.lines).toEqual(["103 字", "+13 字"]);
  const answered = { width: line.card()!.offsetWidth, height: line.card()!.offsetHeight };
  await line.type(2);
  expect({ waits, typed, less: line.lines(), reads: line.days.length }).toEqual({ waits: { lines: ["100 字", "…"], ...answered },
    typed: ["103 字", "…"], less: ["97 字", "+7 字"], reads: 1 });
});

it("shows — after a failed read of the start, and only the next open reads it again", async () => {
  const line = await statusLine({ starts: ["fails", 90] });
  await line.enter();
  await expect.poll(line.lines).toEqual(["100 字", "—"]);
  await line.type(6);
  const during = line.days.length;
  await line.leave();
  await line.enter();
  await expect.poll(line.lines).toEqual(["101 字", "+11 字"]);
  await line.leave();
  await line.enter();
  expect({ during, lines: line.lines(), reads: line.days.length }).toEqual({ during: 1, lines: ["101 字", "+11 字"], reads: 2 });
});

it("reads the start of the new day at the next open after 0:00", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 1, 23, 59, 58) });
  const line = await statusLine({ starts: [90, 100] });
  await line.enter();
  await expect.poll(line.lines).toEqual(["100 字", "+10 字"]);
  vi.setSystemTime(new Date(2027, 0, 2, 0, 0, 1));
  await line.type(6);
  const open = line.lines();
  await line.leave();
  await line.enter();
  await expect.poll(line.lines).toEqual(["101 字", "+1 字"]);
  const day = (date: number) => String(new Date(2027, 0, date).getTime());
  expect({ open, days: line.days }).toEqual({ open: ["101 字", "+11 字"], days: [day(1), day(2)] });
});

it.each([
  { name: "no answer for the manuscript", status: 503, now: stored(100) },
  { name: "an answer that is not complete", status: 200, now: stored(100, { completeness: "truncated" }) },
])("shows — for the two counts with $name", async ({ status, now }) => {
  const line = await statusLine({ status, now, starts: [90] });
  await line.type(7);
  await line.enter();
  await expect.poll(() => line.days.length).toBe(1);
  expect({ lines: line.lines(), count: line.count.textContent }).toEqual({ lines: ["—", "—"], count: "本章 7 字" });
});

// A tab that does not edit shows a Chapter that is not the current one of the Server.
it.each([
  { name: "another Chapter", now: stored(100) },
  { name: "no Chapter", now: stored(100, { current_chapter: null }) },
])("shows the stored count of the manuscript when the answer has the count of $name", async ({ now }) => {
  const line = await statusLine({ now, starts: [90] });
  await line.type(7, "018f0000-0000-7001-8000-000000000a65");
  await line.enter();
  await expect.poll(line.lines).toEqual(["100 字", "+10 字"]);
  expect(line.count.textContent).toBe("本章 7 字");
});

it("opens at hover, at a press, and at keyboard focus, takes no focus, and closes at a leave, Esc, and a scroll that moves it", async () => {
  const line = await statusLine({ starts: [90] });
  const shown = () => line.card() !== null;
  const key = (name: string) => act(async () => { await userEvent.keyboard(name); });
  const states: Record<string, unknown> = {};
  line.text.focus();
  await line.enter();
  states.hover = [shown(), document.activeElement === line.text];
  await key("{Escape}");
  states.escape = shown();
  await act(async () => { await userEvent.click(line.count); });
  states.press = [shown(), document.activeElement === line.text];
  // An answer that grows scrolls its own part of the page.
  await act(async () => { line.text.dispatchEvent(new Event("scroll")); });
  states.scrollBeside = shown();
  await act(async () => { line.host.dispatchEvent(new Event("scroll")); });
  states.scroll = shown();
  await line.leave();
  await key("{Tab}");
  states.focus = [shown(), document.activeElement === line.count,
    line.count.getAttribute("aria-describedby") === line.card()?.id];
  await key("{Shift>}{Tab}{/Shift}");
  states.blur = shown();
  await line.enter();
  await line.leave();
  states.leave = shown();
  expect(states).toEqual({ hover: [true, true], escape: false, press: [true, true], scrollBeside: true, scroll: false,
    focus: [true, true, true], blur: false, leave: false });
});

describe("in the workspace", () => {
  useArrivalWorkspace();

  it("keeps the count of the start of the day at a Chapter switch, with no … and no second read", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    const read = `GET ${P}/manuscript/statistics`;
    const { button, opened, server } = await openWorkspace((prepared) => {
      prepared.sessionBases = true;
      // Each Chapter has 4 characters.
      prepared.routes.set(read, () => jsonResponse({ ...statisticsFixture, ...stored(100), character_count_at_start_of_day: "90",
        current_chapter: { ...statisticsFixture.current_chapter, chapter_id: prepared.currentChapter(), character_count: "4" } }));
    });
    const count = () => document.querySelector<HTMLElement>("[data-chapter-count]")!;
    const lines = () => [...document.querySelectorAll("[data-count-card] :is([data-manuscript-count], [data-count-of-today])")]
      .map((line) => line.textContent);
    const ready = () => document.querySelector('[data-statistics-outcome="ready"]') !== null;
    await expect.poll(ready).toBe(true);
    await userEvent.hover(count());
    await expect.poll(lines).toEqual(["100 字", "+10 字"]);
    await userEvent.click(button(CHAPTER_B));
    await opened("Chapter B");
    await expect.poll(ready).toBe(true);
    const reads = () => server.requests.filter((name) => name === read).length;
    const before = reads();
    server.hold(read);
    await userEvent.hover(count());
    await expect.poll(() => lines().length).toBe(2);
    expect({ lines: lines(), reads: reads() - before }).toEqual({ lines: ["100 字", "+10 字"], reads: 0 });
  });
});

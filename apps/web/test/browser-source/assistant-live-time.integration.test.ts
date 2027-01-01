import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import "../support/short-poll.ts";
import { CHAPTER } from "./scenario.ts";
import { RUN, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { send, sendMessage, view } from "./assistant-workspace.ts";
import { frames } from "./frames.ts";

// The time of the live line (docs/design/ui-standards.md, "Writing assistant", and issue 2645): from 15 s after the start
// of the Run, at the last live line, in the form of `用时 …`.
useArrivalWorkspace();
beforeEach(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
  return () => styles.remove();
});
afterEach(() => { vi.useRealTimers(); });

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const START = Date.parse("2026-12-29T03:00:00.000Z");
const after = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const chapter = (key: number, state: "working" | "done") => ({ kind: "tool_use", tool_call_id: id(key),
  tool_use: { kind: "chapter_read", state, number: 1, ...state === "done" ? { chapter_id: CHAPTER, title: "渡口" } : {} } });
const SUBRUN = { kind: "subrun", subrun: { subrun_id: id(0x21), title: "通读前五章", state: "working" } };
const INPUT = { kind: "steering_input", steering_input: { steering_input_id: id(0x22), input_position: "1",
  author_message: "短一点。", input_snapshot_id: id(0x23), model_attempt_id: id(0x24) } };
const answer = { kind: "answer", decision_id: id(0x25), text: "已改好。" };
const settled = { kind: "advisory", decision_id: answer.decision_id, selected: true, text: answer.text,
  continuation: { kind: "absent" } };

/** The text of each live line, with a space before its time. */
const live = () => [...document.querySelectorAll("[data-assistant-run-status]")].map((line) =>
  [line.querySelector(".work-text")!.textContent, line.querySelector("[data-work-time]")?.textContent ?? ""].join(" ").trim());
const time = () => document.querySelector<HTMLElement>("[data-work-time]")!;

/** Moves the clock, and waits for the draw. */
const passes = async (seconds: number) => {
  await vi.advanceTimersByTimeAsync(seconds * 1000);
  await frames(2);
};

/** The page has the time `seconds` after the start of the Run, and the test moves its clock. */
async function runs(seconds: number) {
  const sent = await sendMessage();
  await expect.poll(live).toEqual(["正在思考…"]);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: START + seconds * 1000 });
  sent.give({ started_at: after(0) });
  return sent;
}

it("shows the time from 15 s after the start, at each second and at each form of the live line, and none after the end",
  async () => {
    const { give } = await runs(13);
    const steps: string[][] = [];
    const step = async (seconds: number) => {
      await passes(seconds);
      steps.push(live());
    };
    await vi.waitFor(() => expect(document.querySelector("[data-work-time]")).not.toBeNull());
    await step(1);
    await step(1);
    await step(1);
    give({ timeline: [chapter(0x1, "working")] });
    await expect.poll(live).toEqual(["正在读第 1 章… 16 秒"]);
    await step(55);
    give({ timeline: [chapter(0x1, "done")], run_preview: { change_texts: ["雨停了。"] } });
    await expect.poll(live).toEqual(["正在写修改建议… 1 分 11 秒"]);
    await step(1);
    give({ status: "completed", decision: settled, results: [answer], run_preview: undefined, ended_at: after(72) });
    await expect.poll(live).toEqual([]);

    expect({ steps, line: document.querySelector("[data-assistant-steps]")?.textContent, times: document.querySelectorAll("[data-work-time]").length })
      .toEqual({ steps: [["正在思考…"], ["正在思考… 15 秒"], ["正在思考… 16 秒"], ["正在读第 1 章… 1 分 11 秒"],
        ["正在写修改建议… 1 分 12 秒"]], line: "用时 1 分 12 秒 · 读了 1 章", times: 0 });
  });

it("shows the time only at the last live line, and none while the answer text grows", async () => {
  const { give } = await runs(30);
  give({ timeline: [SUBRUN, INPUT, chapter(0x2, "working")] });
  await expect.poll(live).toEqual(["正在做子任务「通读前五章」…", "正在读第 1 章… 30 秒"]);
  give({ timeline: [SUBRUN, INPUT, chapter(0x2, "done")], run_preview: { change_texts: ["雨停了。"] } });
  await expect.poll(live).toEqual(["正在做子任务「通读前五章」…", "正在写修改建议… 30 秒"]);
  give({ timeline: [chapter(0x2, "done")], run_preview: { answer_text: "我先改第一句。" } });

  await expect.poll(live).toEqual([]);
  expect(document.querySelectorAll("[data-work-time]").length).toBe(0);
});

it("goes on with the time after a steering message and after a reload", async () => {
  const { workspace, give } = await sendMessage();
  await expect.poll(live).toEqual(["正在思考…"]);
  // A step names the read, and the time is of the real clock, because the send and the reload need real timers.
  give({ started_at: new Date(Date.now() - 600_000).toISOString() });
  await expect.poll(live).toEqual([expect.stringMatching(/^正在思考… 10 分 \d+ 秒$/)]);
  await send("短一点。");
  await expect.poll(() => workspace.server.requests.some((name) => name.endsWith(`${RUN}/steering-inputs`))).toBe(true);
  const steered = live();
  await workspace.reload();
  await expect.poll(live).toEqual([expect.stringMatching(/^正在思考… 10 分 \d+ 秒$/)]);

  expect(steered).toEqual([expect.stringMatching(/^正在思考… 10 分 \d+ 秒$/)]);
});

// The words and the lines keep their place, the view does not scroll, and a screen reader gets only the words.
it.each([["short", "通读前五章"], ["cut", "通读前五章，列出每个人物的每种名字写法，再找出每处时间不一致的段落，并说明原因"]])(
  "shows the time in grey with no shimmer, and moves nothing when it comes and changes after %s words", async (length, title) => {
  const { give } = await runs(13);
  give({ timeline: [{ ...SUBRUN, subrun: { ...SUBRUN.subrun, title } }] });
  const text = `正在做子任务「${title}」…`;
  await expect.poll(live).toEqual([text]);
  const words = document.querySelector<HTMLElement>("[data-assistant-run-status] .work-text")!;
  const line = words.parentElement!;
  const boxes = () => [words, line.closest(".assistant-work")!, document.querySelector("textarea")!].map((part) => {
    const { x, y, width, height } = part.getBoundingClientRect();
    return [x, y, width, height];
  });
  const before = boxes();
  const scrolls = vi.fn();
  view().addEventListener("scroll", scrolls);
  const at: unknown[] = [];
  for (const seconds of [1, 1, 44, 1, 3539]) {
    await passes(seconds);
    at.push([live(), boxes()]);
  }
  const style = getComputedStyle(time());
  const faint = document.body.appendChild(Object.assign(document.createElement("i"), { style: "color: var(--faint)" }));

  expect({ at, cut: words.scrollWidth > words.clientWidth, scrolls: scrolls.mock.calls.length,
    look: [style.color === getComputedStyle(faint).color, style.fontSize, style.fontVariantNumeric, style.animationName],
    named: page.getByRole("button", { name: text, exact: true }).elements().length }).toEqual({
    at: ["", " 15 秒", " 59 秒", " 1 分 0 秒", " 59 分 59 秒"].map((shown) => [[`${text}${shown}`], before]), cut: length === "cut", scrolls: 0,
    look: [true, "12px", "tabular-nums", "none"], named: 1 });
});

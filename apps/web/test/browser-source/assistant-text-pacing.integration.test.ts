import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { updateReducedMotion } from "../support/browser-command-client.ts";
import { RUN, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";

// ADR 0145: the text of a working Run shows at a constant rate, fades in, and the view follows it smoothly. Each test
// sends a message in the workspace, and the Run Watch of the fake Server gives each Run read.
useArrivalWorkspace();
// The panel has its width in a window of 1440 x 860, and a view of 300 px, so that the answer is higher than the view.
const { width, height } = { width: innerWidth, height: innerHeight };
beforeAll(async () => { await page.viewport(1440, 860); });
afterAll(async () => { await page.viewport(width, height); });
// The workspace of the harness has no styles. The follow needs the size and the free space of the panel.
beforeEach(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  const view = Object.assign(document.createElement("style"), { textContent: ".assistant-conversation { flex: none; height: 300px; }" });
  document.head.append(styles, view);
  await loaded;
  return () => {
    styles.remove();
    view.remove();
  };
});

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
// An answer with bold, emphasis, inline code, a list, and a link, longer than the panel.
const TEXT = [
  "这一章的节奏问题主要在**中段**：冲突来得太晚，读者在第三节之前没有理由担心林舟。",
  "我建议改三处：",
  "1. 把渡口的争执提前到第二节，让 `青枫渡` 第一次出现时就带着危险。",
  "2. 第四节的回忆可以*压缩到两句*，保留铜铃，删掉天气。",
  "3. 结尾不要解释，让船夫的沉默留给读者。",
  "这样改以后，中段的张力会更早到来，结尾也更干净。如果你想看例子，可以参考[这篇笔记](https://example.org/pace)。",
  "另外，第五节里林舟的独白有两处重复了“他不怕水”，可以只留第一处，第二处换成一个动作：他把铜铃攥紧。",
].join("\n\n");
const advisory = (text: string) => ({ kind: "advisory", decision_id: id(0x10b02), selected: true, text,
  continuation: { kind: "absent" } });

/** Opens the workspace and sends one message. Gives `give`, which sends the next Run read as an event. */
async function sendMessage() {
  const workspace = await openWorkspace((server) => {
    server.assistance = true;
    server.acceptEdits = true;
    server.sessionBases = true;
    server.acceptRuns = true;
    server.admitRuns = true;
    server.runIds = [RUN];
  });
  const message = document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, "这一章的节奏对吗？");
  message.dispatchEvent(new Event("input", { bubbles: true }));
  message.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => workspace.server.watch.open).toBe(1);
  return {
    workspace,
    give(fields: object) {
      const read = { ...workspace.server.run!, ...fields };
      workspace.server.run = read;
      workspace.server.watch.last.send(read);
    },
  };
}

/**
 * The reads of the stream prototype: the model writes 40 characters each second and nothing for 900 ms in the middle,
 * and the page reads the text each 500 ms, with a cut that moves by up to 15% of the interval.
 */
function arrivals(length: number) {
  let seed = 20261221;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rate = 40 / 1000;
  const stallAt = Math.floor(length / 2);
  const stallStart = stallAt / rate;
  const written = (ms: number) => ms <= stallStart ? ms * rate : ms <= stallStart + 900 ? stallAt
    : stallAt + (ms - stallStart - 900) * rate;
  const reads: Array<{ at: number; length: number }> = [];
  for (let tick = 500, sent = 0; sent < length; tick += 500) {
    const now = Math.min(length, Math.floor(written(tick + (random() - 0.5) * 0.3 * 500)));
    if (now > sent) reads.push({ at: tick, length: (sent = now) });
  }
  return reads;
}

const view = () => document.querySelector<HTMLElement>(".assistant-conversation")!;
const answer = () => document.querySelector("[data-assistant-current-run] .assistant-answer");
const until = (at: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, at - performance.now())));
const frameEnd = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** One sample in each animation frame: the length of the answer text, the place of the view, and its distance. */
function sampleFrames() {
  const frames: Array<{ at: number; length: number; top: number; lag: number; raw: boolean; settled: boolean }> = [];
  let sampling = true;
  const sample = (at: number) => {
    if (!sampling) return;
    const text = answer()?.textContent ?? "";
    const panel = view();
    frames.push({ at, length: text.length, top: panel.scrollTop, raw: /\*\*|`/.test(text),
      lag: panel.scrollHeight - panel.clientHeight - panel.scrollTop,
      settled: answer()?.hasAttribute("data-assistant-result") === true });
    if (sampling) requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  return { frames, stop: () => { sampling = false; } };
}

const quantile = (list: readonly number[], q: number) =>
  [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(q * list.length))] ?? 0;

it("releases the text at a constant rate, follows it smoothly, shows no source mark, and ends in 400 ms", async () => {
  const { workspace, give } = await sendMessage();
  const sampled = sampleFrames();
  const start = performance.now();
  for (const read of arrivals(TEXT.length)) {
    await until(start + read.at);
    give({ run_preview: { answer_text: TEXT.slice(0, read.length) } });
  }
  // The Run ends at its last text, as the Server ends it.
  give({ status: "completed", decision: advisory(TEXT), results: [{ kind: "answer", decision_id: id(0x10b02),
    text: TEXT }] });
  await expect.poll(() => answer()?.hasAttribute("data-assistant-result")).toBe(true);
  const final = answer()!.textContent!.length;
  await expect.poll(() => answer()!.querySelector(".answer-ink") === null && view().scrollTop >= view().scrollHeight
    - view().clientHeight - 1).toBe(true);
  for (let frame = 0; frame < 10; frame++) await frameEnd();
  sampled.stop();

  const { frames } = sampled;
  const first = frames.findIndex((frame) => frame.length > 0);
  const last = frames.findIndex((frame) => frame.length === final);
  const stream = frames.slice(first, last + 1);
  const changes = stream.filter((frame, at) => at > 0 && frame.length !== stream[at - 1]!.length).map((frame) => frame.at);
  const gaps = changes.slice(1).map((at, index) => at - changes[index]!);
  // A frame of a busy machine is longer and has more characters, so the limits are for frames of 25 ms or less.
  const normal = frames.slice(1).map((frame, at) => ({ frame, before: frames[at]! }))
    .filter(({ frame, before }) => frame.at - before.at <= 25);
  const steps = normal.map(({ frame, before }) => frame.length - before.length);
  const moves = normal.map(({ frame, before }) => Math.abs(frame.top - before.top));
  const working = frames.filter((frame) => !frame.settled);
  const measure = {
    framesWithNewTextPct: Math.round(100 * changes.length / stream.length),
    gapP90Ms: Math.round(quantile(gaps, 0.9)),
    gapMaxMs: Math.round(Math.max(...gaps)),
    maxCharsInOneFrame: Math.max(...steps),
    maxViewMovePx: Math.round(Math.max(...moves) * 10) / 10,
    viewMovesOver40Px: moves.filter((move) => move > 40).length,
    framesWithSourceMark: frames.filter((frame) => frame.raw).length,
    maxLagPx: Math.round(Math.max(...working.map((frame) => frame.lag))),
    // The time from the first frame with the settled answer to the frame with its whole text.
    endMs: Math.round(frames[last]!.at - frames.find((frame) => frame.settled)!.at),
    longFrames: frames.length - 1 - normal.length,
    frameMedianMs: Math.round(quantile(frames.slice(1).map((frame, at) => frame.at - frames[at]!.at), 0.5) * 10) / 10,
  };

  expect({ maxChars: measure.maxCharsInOneFrame <= 3, jumps: measure.viewMovesOver40Px, marks: measure.framesWithSourceMark,
    // The free space below the newest line is 56 px, so the newest line is not cut.
    cut: measure.maxLagPx <= 56, end: measure.endMs <= 400, unexpected: workspace.server.unexpected, measure })
    .toEqual({ maxChars: true, jumps: 0, marks: 0, cut: true, end: true, unexpected: [], measure });
});

it("stops the follow when the author moves the view up, and follows again at the end", async () => {
  const { give } = await sendMessage();
  const start = performance.now();
  const reads = arrivals(TEXT.length);
  const half = Math.floor(reads.length / 2);
  for (const read of reads.slice(0, half)) {
    await until(start + read.at);
    give({ run_preview: { answer_text: TEXT.slice(0, read.length) } });
  }
  await expect.poll(() => view().scrollTop).toBeGreaterThan(20);
  view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  view().scrollTop = 0;
  for (const read of reads.slice(half, half + 3)) {
    await until(start + read.at);
    give({ run_preview: { answer_text: TEXT.slice(0, read.length) } });
  }
  const stayed = view().scrollTop;
  view().scrollTop = view().scrollHeight;
  for (const read of reads.slice(half + 3)) {
    await until(start + read.at);
    give({ run_preview: { answer_text: TEXT.slice(0, read.length) } });
  }
  await expect.poll(() => answer()?.textContent?.endsWith("他把铜铃攥紧。")).toBe(true);
  await expect.poll(() => view().scrollHeight - view().clientHeight - view().scrollTop).toBeLessThan(1);

  expect(stayed).toBe(0);
});

it("shows each text at once and goes to the end at once with reduced motion", async () => {
  await updateReducedMotion({ reducedMotion: "reduce" });
  try {
    const { give } = await sendMessage();
    const shown: Array<{ grew: boolean; lag: number }> = [];
    for (const length of [60, 160, TEXT.length]) {
      const before = answer()?.textContent?.length ?? 0;
      give({ run_preview: { answer_text: TEXT.slice(0, length) } });
      await expect.poll(() => answer()?.textContent?.length ?? 0).toBeGreaterThan(before);
      const at = answer()!.textContent;
      for (let frame = 0; frame < 5; frame++) await frameEnd();
      shown.push({ grew: answer()!.textContent !== at, lag: Math.round(view().scrollHeight - view().clientHeight
        - view().scrollTop) });
    }

    // The text of each read shows whole in one change, and the view is at the end.
    expect(shown).toEqual(Array(3).fill({ grew: false, lag: 0 }));
  } finally {
    await updateReducedMotion({ reducedMotion: "no-preference" });
  }
});

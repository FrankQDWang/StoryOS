import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { updateReducedMotion } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import { P, RUN, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { sendMessage, view } from "./assistant-workspace.ts";
import { frameEnd, frames } from "./frames.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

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
const CALL = id(0x10b03);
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
// The blocks of TEXT as the author sees them, written by hand.
const BLOCKS = ["这一章的节奏问题主要在中段：冲突来得太晚，读者在第三节之前没有理由担心林舟。", "我建议改三处：",
  "把渡口的争执提前到第二节，让 青枫渡 第一次出现时就带着危险。", "第四节的回忆可以压缩到两句，保留铜铃，删掉天气。",
  "结尾不要解释，让船夫的沉默留给读者。", "这样改以后，中段的张力会更早到来，结尾也更干净。如果你想看例子，可以参考这篇笔记。",
  "另外，第五节里林舟的独白有两处重复了“他不怕水”，可以只留第一处，第二处换成一个动作：他把铜铃攥紧。"];
const VISIBLE = BLOCKS.join("");
const advisory = (text: string) => ({ kind: "advisory", decision_id: id(0x10b02), selected: true, text,
  continuation: { kind: "absent" } });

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

const answer = () => document.querySelector("[data-assistant-current-run] .assistant-answer");
const until = (at: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, at - performance.now())));

type Frame = { at: number; text: string; top: number; lag: number; busy: boolean; settled: boolean };

/**
 * One sample in each animation frame: the answer text, the place of the view, and its distance to the end. The main
 * thread is busy for 110 ms from the first sample for which `late` is true, so the next frame is late.
 */
function sampleFrames(late?: (frame: Frame) => boolean) {
  const frames: Frame[] = [];
  let lateFrom = -1;
  let sampling = true;
  const sample = (at: number) => {
    if (!sampling) return;
    const panel = view();
    frames.push({ at, text: answer()?.textContent ?? "", top: panel.scrollTop,
      lag: panel.scrollHeight - panel.clientHeight - panel.scrollTop, busy: answer()?.getAttribute("aria-busy") === "true",
      settled: answer()?.hasAttribute("data-assistant-result") === true });
    if (lateFrom < 0 && late?.(frames.at(-1)!) === true) {
      lateFrom = frames.length - 1;
      for (const end = performance.now() + 110; performance.now() < end;);
    }
    if (sampling) requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  return { frames, stop: () => { sampling = false; },
    /** The length of the late frame and the characters that it released, or 0 with no such frame. */
    late: () => {
      const [before, frame, after] = lateFrom < 0 ? [] : frames.slice(lateFrom);
      return before === undefined || frame === undefined ? { ms: 0, chars: 0 }
        : { ms: frame.at - before.at, chars: (after ?? frame).text.length - frame.text.length };
    } };
}

/**
 * The largest steps of the text and of the view for each 25 ms, and the frames around the largest step of the text. A
 * sample has the release of the frame before it, so the length of that frame divides it (issue 2549). The first pair has
 * no such frame, so its release counts as one of 25 ms.
 */
function releaseMeasure(frames: readonly Frame[]) {
  const pairs = frames.slice(1).map((frame, at) => ({ frame, before: frames[at]!,
    units: at === 0 ? 1 : Math.max(1, (frames[at]!.at - frames[at - 1]!.at) / 25) }));
  const steps = pairs.map(({ frame, before, units }) => (frame.text.length - before.text.length) / units);
  const moves = pairs.map(({ frame, before, units }) => Math.abs(frame.top - before.top) / units);
  const largest = steps.indexOf(Math.max(...steps)) + 1;
  return { maxCharsFor25Ms: Math.max(...steps), maxViewMoveFor25Ms: Math.max(...moves),
    // The time, the length of the text, and the place of the view.
    around: frames.slice(Math.max(0, largest - 5), largest + 4)
      .map((frame) => [frame.at - frames[0]!.at, frame.text.length, frame.top]) };
}

/** The numbers of `measure` for the log of a failure, with one decimal. */
const printed = (measure: object) =>
  JSON.stringify(measure, (_, value: unknown) => typeof value === "number" ? Math.round(value * 10) / 10 : value);

/** The Run read of a Run that ended with `text`. */
const settled = (text: string) => ({ status: "completed", decision: advisory(text), run_preview: undefined,
  results: [{ kind: "answer", decision_id: id(0x10b02), text }] });

/** The opacity of the character at `offset` of the answer text: 1 when no release that fades has it. */
function inkAt(offset: number): number {
  const walker = document.createTreeWalker(answer()!, NodeFilter.SHOW_TEXT);
  for (let at = 0, node = walker.nextNode(); node !== null; at += node.textContent!.length, node = walker.nextNode()) {
    if (offset >= at + node.textContent!.length) continue;
    const ink = node.parentElement?.closest(".answer-ink");
    return ink === null || ink === undefined ? 1 : Number(getComputedStyle(ink).opacity);
  }
  return 1;
}

const quantile = (list: readonly number[], q: number) =>
  [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(q * list.length))] ?? 0;

it("releases the text at a constant rate, follows it smoothly, shows no source mark, and ends in 400 ms", async () => {
  const { workspace, give } = await sendMessage();
  const sampled = sampleFrames();
  const start = performance.now();
  let endAt = 0;
  try {
    for (const read of arrivals(TEXT.length)) {
      await until(start + read.at);
      give({ run_preview: { answer_text: TEXT.slice(0, read.length) } });
    }
    // The Run ends at its last text, as the Server ends it: the settled Run has no preview.
    endAt = performance.now();
    give(settled(TEXT));
    await expect.poll(() => answer()?.hasAttribute("data-assistant-result") === true
      && answer()!.querySelector(".answer-ink") === null && view().scrollTop >= view().scrollHeight
      - view().clientHeight - 1, { timeout: 5000 }).toBe(true);
    for (let frame = 0; frame < 10; frame++) await frameEnd();
  } finally {
    sampled.stop();
  }

  const { frames } = sampled;
  const complete = frames.findIndex((frame) => frame.at >= endAt && frame.text === VISIBLE);
  expect(complete, `The text was never complete: ${printed(releaseMeasure(frames))}`).toBeGreaterThan(0);
  const first = frames.findIndex((frame) => frame.text.length > 0);
  const last = frames.findIndex((frame) => frame.text === VISIBLE);
  const stream = frames.slice(first, last + 1);
  const changes = stream.filter((frame, at) => at > 0 && frame.text !== stream[at - 1]!.text).map((frame) => frame.at);
  const gaps = changes.slice(1).map((at, index) => at - changes[index]!);
  const working = frames.filter((frame) => !frame.settled);
  const settledAt = frames[working.length]!.at;
  const measure = {
    framesWithNewTextPct: Math.round(100 * changes.length / stream.length),
    gapP90Ms: Math.round(quantile(gaps, 0.9)),
    gapMaxMs: Math.round(Math.max(...gaps)),
    ...releaseMeasure(frames),
    framesNotAStartOfTheText: frames.filter((frame) => !VISIBLE.startsWith(frame.text)).length,
    maxLagPx: Math.round(Math.max(...working.map((frame) => frame.lag))),
    endMs: Math.max(0, frames[complete - 1]!.at - endAt),
    // The page counts the 400 ms from its commit of the settled Run, and a late frame shows the rest late.
    framesWithARestAfter400Ms: frames.filter((frame, at) => at > 0 && frames[at - 1]!.at >= settledAt + 400
      && frame.text !== VISIBLE).length,
    busy: [working.every((frame) => frame.text === "" || frame.busy), frames.at(-1)!.busy],
    frameMedianMs: quantile(frames.slice(1).map((frame, at) => frame.at - frames[at]!.at), 0.5),
  };

  expect({ chars: measure.maxCharsFor25Ms <= 3, moves: measure.maxViewMoveFor25Ms <= 40,
    marks: measure.framesNotAStartOfTheText,
    // The free space below the newest line is 56 px, so the newest line is not cut.
    cut: measure.maxLagPx <= 56, rest: measure.framesWithARestAfter400Ms, busy: measure.busy,
    unexpected: workspace.server.unexpected }, printed(measure)).toEqual({ chars: true, moves: true, marks: 0, cut: true,
    rest: 0, busy: [true, false], unexpected: [] });
});

// The author sees no jump at a long frame. The text is long enough that a doubled release is over the limit (issue 2549).
it.each([
  ["while the text grows", (frame: Frame) => frame.text.length >= 10],
  ["just after the end of the Run", (frame: Frame) => frame.settled],
] as const)("releases no more than 3 characters for each 25 ms at a frame of 100 ms %s", async (place, late) => {
  const { workspace, give } = await sendMessage();
  const text = "这".repeat(50);
  const shown = () => answer()?.textContent?.length ?? 0;
  const sampled = sampleFrames(late);
  try {
    give({ run_preview: { answer_text: text } });
    if (place === "just after the end of the Run") {
      await expect.poll(shown, { interval: 1, timeout: 5000 }).toBeGreaterThanOrEqual(30);
      give(settled(text));
    }
    await expect.poll(shown, { timeout: 5000 }).toBe(50);
    // The sample of the last release is in the next frame.
    await frames(2);
  } finally {
    sampled.stop();
  }

  const measure = { late: sampled.late(), ...releaseMeasure(sampled.frames) };
  expect({ late: measure.late.ms >= 90, chars: measure.maxCharsFor25Ms <= 3, unexpected: workspace.server.unexpected },
    printed(measure)).toEqual({ late: true, chars: true, unexpected: [] });
});

it("continues the fade of the newest characters in the settled answer", async () => {
  const { give } = await sendMessage();
  const part = TEXT.split("\n\n").slice(0, 2).join("\n\n");
  give({ run_preview: { answer_text: part } });
  let newest = 0;
  let before = 1;
  await expect.poll(() => {
    newest = (answer()?.textContent?.length ?? 0) - 1;
    before = newest < 20 ? 1 : inkAt(newest);
    return before < 0.8;
  }, { interval: 1 }).toBe(true);
  give(settled(part));
  await expect.poll(() => answer()?.hasAttribute("data-assistant-result"), { interval: 1 }).toBe(true);

  expect(inkAt(newest)).toBeGreaterThanOrEqual(before);
});

/** The length of the first text of `read` that shows in a frame, after `start`, of a text of `length` characters. */
async function firstShown(read: () => string, start: () => Promise<unknown>, length = 60): Promise<number> {
  const lengths: number[] = [];
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    lengths.push(read().length);
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  await start();
  // With no end of the Run, the last characters show at the least rate.
  await expect.poll(read, { timeout: 5000 }).toHaveLength(length);
  sampling = false;
  return lengths.find((length) => length > 0)!;
}

it("copies the complete answer while its last characters still show", async () => {
  const { give } = await sendMessage();
  give({ run_preview: { answer_text: TEXT.slice(0, 40) } });
  await expect.poll(() => answer()?.textContent?.length ?? 0).toBeGreaterThan(5);
  const copies: string[] = [];
  const write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => { copies.push(text); });
  try {
    give(settled(TEXT));
    const copy = await vi.waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>("[data-copy-answer]");
      if (button === null) throw new Error("No copy button yet.");
      return button;
    }, { interval: 1 });
    const shown = answer()!.textContent!;
    copy.click();

    // The copy also has the marker of each item of the list.
    const blocks = BLOCKS.every((block) => copies[0]?.includes(block));
    expect({ shownAll: shown === VISIBLE, copies: copies.length, blocks }).toEqual({ shownAll: false, copies: 1, blocks: true });
  } finally {
    write.mockRestore();
  }
});

it("paces the text of the first Run read after a send", async () => {
  const first = await firstShown(() => answer()?.textContent ?? "", () => sendMessage({ firstText: "这".repeat(60) }));

  expect(first).toBeLessThanOrEqual(3);
});

it("paces the change texts of a Run as its answer text", async () => {
  const { give } = await sendMessage();
  const change = () => document.querySelector("[data-run-preview-change]")?.textContent ?? "";
  const first = await firstShown(change, async () => give({ run_preview: { change_texts: ["改".repeat(60)] } }));

  expect([first <= 3, document.querySelector("[data-run-preview-change]")!.getAttribute("aria-busy")])
    .toEqual([true, "true"]);
});

it("paces the Work Note of the Run Preview, and continues it when its call comes into the Run Timeline", async () => {
  const { give } = await sendMessage();
  const said = "我先读第 3 章，看林舟在渡口等船的那一段，再看船夫的话是不是太多了，然后决定从哪里开始改。";
  const note = () => document.querySelector<HTMLElement>("[data-work-note]");
  const first = await firstShown(() => note()?.textContent ?? "", async () => {
    give({ run_preview: { work_notes: [said] } });
    await expect.poll(() => (note()?.textContent?.length ?? 0) > 3, { interval: 1 }).toBe(true);
  }, said.length);
  const busy = note()!.getAttribute("aria-busy");
  give({ run_preview: { work_notes: [said.repeat(2)] } });
  await expect.poll(() => note()?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(said.length + 3);
  const preview = note()!;
  const before = preview.textContent!.length;
  // The call of the note comes: the note is now the first item of the Run Timeline, in a new element. Each frame
  // records the length of that element.
  const lengths: number[] = [];
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    if (note() !== preview) lengths.push(note()!.textContent!.length);
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  give({ run_preview: undefined, timeline: [{ kind: "work_note", tool_call_id: CALL, text: said.repeat(2) },
    { kind: "tool_use", tool_call_id: CALL, tool_use: { kind: "chapter_read", state: "working", number: 3 } }] });
  await expect.poll(() => note()?.getAttribute("aria-busy") ?? null).toBe(null);
  sampling = false;

  // The note continues from its place, and the rest shows in more than one frame, with no jump.
  expect({ first: first <= 3, busy, continued: Math.min(...lengths) >= before,
    paced: lengths.filter((length) => length < 2 * said.length).length > 2, end: note()!.textContent,
    live: document.querySelector("[data-assistant-run-status]")?.textContent })
    .toEqual({ first: true, busy: "true", continued: true, paced: true, end: said.repeat(2), live: "正在读第 3 章…" });
});

const processing = () => document.querySelector("[data-assistant-run-status]")?.textContent === "正在处理…";

it("shows no 正在处理… between two reads of a text that grows", async () => {
  const { give } = await sendMessage();
  let frames = 0;
  let seen = 0;
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    if ((answer()?.textContent ?? "") !== "") {
      frames++;
      if (processing()) seen++;
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  // A model that writes slowly: each read 1000 ms after the one before it has 12 new characters, which show whole before
  // the next read.
  const start = performance.now();
  for (let read = 1; read <= 3; read++) {
    await until(start + read * 1000);
    give({ run_preview: { answer_text: TEXT.slice(0, read * 12) } });
  }
  await until(start + 3 * 1000 + 900);
  sampling = false;

  // The frame count only proves that the sample ran: a host with load gives fewer frames.
  expect({ frames: frames > 20, seen, grew: (answer()?.textContent?.length ?? 0) > 24 })
    .toEqual({ frames: true, seen: 0, grew: true });
});

it("shows 正在处理… when a read brings no new text and the note shows whole", async () => {
  const { give } = await sendMessage();
  const said = "我先读第 3 章，看林舟在渡口等船的那一段，再看船夫的话是不是太多了，然后决定从哪里开始改。";
  const note = () => document.querySelector<HTMLElement>("[data-work-note]")?.textContent ?? "";
  give({ run_preview: { work_notes: [said] } });
  await expect.poll(() => note().length > 3, { interval: 1 }).toBe(true);
  // The model writes its call: the reads give the same note, which still releases.
  const shownWhile: boolean[] = [];
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    if (note().length < said.length) shownWhile.push(processing());
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  give({ run_preview: { work_notes: [said] } });
  await expect.poll(processing, { timeout: 5000 }).toBe(true);
  sampling = false;

  expect({ releases: shownWhile.length > 5, shownWhile: shownWhile.some(Boolean), note: note() })
    .toEqual({ releases: true, shownWhile: false, note: said });
});

it("shows a list item and a table row only when the shown text reached them", async () => {
  const { give } = await sendMessage();
  // The rows have short texts, so the table is less than the text that shows at once (`TEXT_PACING.catchUpChars`).
  const rows = Array.from({ length: 30 }, (_, at) => `| ${at + 1} | 等船 |`);
  const items = Array.from({ length: 10 }, (_, at) => `- 改 ${at + 1}`);
  const table = `要改的：\n\n${items.join("\n")}\n\n各章的节奏：\n\n| 章 | 内容 |\n| --- | --- |\n${rows.join("\n")}`;
  const sampled: Array<{ items: number; rows: number; empty: number; height: number }> = [];
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    const shown = [...answer()?.querySelectorAll("li, tbody tr") ?? []];
    sampled.push({ items: answer()?.querySelectorAll("li").length ?? 0,
      rows: answer()?.querySelectorAll("tbody tr").length ?? 0,
      empty: shown.filter((row) => row.textContent === "").length,
      height: answer()?.getBoundingClientRect().height ?? 0 });
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  give({ run_preview: { answer_text: table } });
  await expect.poll(() => answer()?.querySelector("tbody tr:last-child")?.textContent, { timeout: 15000 }).toBe("30等船");
  await frameEnd();
  sampling = false;
  const counts = (part: "items" | "rows") => new Set(sampled.map((frame) => frame[part])).size;
  const last = sampled.at(-1)!;
  const third = sampled.find((frame) => frame.rows === 10)!;
  const row = answer()!.querySelector("tbody tr")!.getBoundingClientRect().height;

  // The items and the rows come one by one, with no empty one. The height of the answer is that of its shown rows:
  // with 10 rows, it is lower than the complete answer by the height of 20 rows, and its height does not go down.
  expect({ items: counts("items") >= 10, rows: counts("rows") >= 25, empty: Math.max(...sampled.map((frame) => frame.empty)),
    lower: Math.round((last.height - third.height) / row),
    grows: sampled.every((frame, at) => at === 0 || frame.height >= sampled[at - 1]!.height),
    complete: [last.items, last.rows] })
    .toEqual({ items: true, rows: true, empty: 0, lower: 20, grows: true, complete: [10, 30] });
});

it("stops the follow when the author moves the view up, and follows again at the end", async () => {
  const { give } = await sendMessage();
  const start = performance.now();
  // The follow does not depend on the time between two reads, so the reads before and after the move of the view come
  // five times as fast. The three reads after the move have a real wait each, so many frames show new text during them.
  const reads = arrivals(TEXT.length).map(({ at, length }) => ({ at: at / 5, length }));
  const half = Math.floor(reads.length / 2);
  for (const read of reads.slice(0, half)) {
    await until(start + read.at);
    give({ run_preview: { answer_text: TEXT.slice(0, read.length) } });
  }
  await expect.poll(() => view().scrollTop, { timeout: 5000 }).toBeGreaterThan(20);
  view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  view().scrollTop = 0;
  const lengthAtMove = answer()!.textContent!.length;
  for (const read of reads.slice(half, half + 3)) {
    give({ run_preview: { answer_text: TEXT.slice(0, read.length) } });
    await until(performance.now() + 300);
  }
  const stayed = { top: view().scrollTop, grew: answer()!.textContent!.length > lengthAtMove + 10 };
  view().scrollTop = view().scrollHeight;
  const rest = reads.slice(half + 3);
  const restart = performance.now() - rest[0]!.at;
  for (const read of rest) {
    await until(restart + read.at);
    give({ run_preview: { answer_text: TEXT.slice(0, read.length) } });
  }
  await expect.poll(() => answer()?.textContent?.endsWith("他把铜铃攥紧。"), { timeout: 5000 }).toBe(true);
  await expect.poll(() => view().scrollHeight - view().clientHeight - view().scrollTop, { timeout: 5000 }).toBeLessThan(1);

  expect(stayed).toEqual({ top: 0, grew: true });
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

/** Each sample of `sample` in each animation frame until `stop`. */
function eachFrame<T>(sample: () => T) {
  const samples: T[] = [];
  let sampling = true;
  const next = () => {
    if (!sampling) return;
    samples.push(sample());
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
  return { samples, stop: () => { sampling = false; } };
}
const answers = () => [...document.querySelectorAll("[data-assistant-current-run] .assistant-answer")];

// Issue 2524, finding 1 (rows A1 to A3): the Server gives the text answer in one field. While the model writes, the
// Run Preview has it; when the Decision is stored and the Run is still `claimed`, the Decision has it; then the Run
// settles. At each frame one copy of the answer shows, the shown text does not start again, and no part goes at the end.
it("shows a text answer one time between the stored Decision and the settlement, and goes on from its place",
  async () => {
    const { workspace, give } = await sendMessage();
    const half = TEXT.slice(0, 120);
    give({ run_preview: { answer_text: half } });
    await expect.poll(() => answers()[0]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(10);
    const sampled = eachFrame(() => ({ copies: answers().length, length: answers()[0]?.textContent?.length ?? 0 }));
    const atDecision = answers()[0]!.textContent!.length;
    give({ status: "claimed", decision: advisory(TEXT), run_preview: undefined });
    await expect.poll(() => answers()[0]?.textContent?.length ?? 0, { interval: 1 })
      .toBeGreaterThan(Math.max(atDecision, 140));
    const stored = { copies: answers().length, busy: answers()[0]!.getAttribute("aria-busy") };
    give(settled(TEXT));
    await expect.poll(() => answers()[0]?.textContent).toBe(VISIBLE);
    for (let frame = 0; frame < 3; frame++) await frameEnd();
    sampled.stop();
    const { samples } = sampled;

    expect({ stored, copies: Math.max(...samples.map((sample) => sample.copies)),
      back: samples.some((sample, at) => at > 0 && sample.length < samples[at - 1]!.length),
      end: samples.at(-1), unexpected: workspace.server.unexpected }).toEqual({
      stored: { copies: 1, busy: "true" }, copies: 1, back: false, end: { copies: 1, length: VISIBLE.length },
      unexpected: [] });
  });

/** A `prose_change` Decision `decisionId` with one opened Proposal of `change`, as the Run read gives it. */
const PROPOSAL = id(0x10b10);
const opened = (decisionId: string, change: string) => {
  const proposal = PROPOSAL;
  return { kind: "prose_change", decision_id: decisionId, selected: true, text: "改了一处。", producer_input: "[]",
    continuation: { kind: "absent" }, authoritative: false, opened_proposal: { kind: "present", proposal_id: proposal },
    locations: [{ chapter_id: CHAPTER, manuscript_block_id: id(0x10b11), base_authoritative_revision_id: id(0x10b12),
      candidate_text: change, explanation: "保持叙述的语气。", current: null, outcome: { kind: "opened",
        proposal_id: proposal, operation_id: id(0x10b13), revision_id: id(0x10b14), validation_receipt_id: id(0x10b15) } }] };
};
/** True while the live line of a change that the model writes is there. */
const writing = () => document.querySelector("[data-assistant-current-run] [data-run-preview-changes]") !== null;
/** The count of the change sentences of the current turn: one for each Proposal, and none of its Decision. */
const proposalSentences = () => [...document.querySelectorAll("[data-assistant-current-run] .assistant-result")]
  .filter((line) => line.textContent?.startsWith("这次修改涉及")).length;
const proposals = () => document.querySelector("[data-assistant-current-run] .proposal-locations") !== null;
/** The Proposal result of the `prose_change` Decision `decision`, as the results of the Run read give it. */
const resultOf = (decision: ReturnType<typeof opened>) => ({ kind: "proposal", decision_id: decision.decision_id,
  proposal_id: decision.opened_proposal.proposal_id, locations: decision.locations });

// Issue 2524, review of pull request 2529, row 7 (rows C1 and C2', S1-working-09 of the live run), and issue 2530: the
// change texts grow in their live line. Their call settles, so the read R3 has its Proposal in the results and no change
// texts, while the Decision of the read is still the function request; then one more request of the Run works. The line
// goes in the frame in which the Proposal shows, and after that frame the line does not come back and the Proposal does
// not go.
it("removes the change texts in the frame in which the Proposal of their call shows", async () => {
  const { workspace, give } = await sendMessage({ proposals: [{ proposalId: PROPOSAL, decisionId: id(0x10b04) }] });
  const change = "林舟把铜铃攥紧，没有回头。";
  const decision = opened(id(0x10b04), change);
  give({ run_preview: { change_texts: [change] } });
  await expect.poll(writing).toBe(true);
  const sampled = eachFrame(() => ({ writing: writing(), proposals: proposals() }));
  give({ status: "claimed", run_preview: undefined, results: [resultOf(decision)],
    decision: { kind: "tool_request", decision_id: id(0x10b04), calls: [] } });
  await expect.poll(proposals).toBe(true);
  // A frame samples this state before the next read.
  await frameEnd();
  give({ decision });
  // The next request of the Run works: the read has no Decision of it yet, and then the Work Note of its call.
  give({ decision: { kind: "absent" } });
  give({ run_preview: { work_notes: ["再读一遍第三章。"] } });
  await expect.poll(() => document.querySelector("[data-assistant-current-run] .work-say")?.textContent?.length ?? 0)
    .toBeGreaterThan(2);
  for (let frame = 0; frame < 3; frame++) await frameEnd();
  sampled.stop();
  const shown = sampled.samples.findIndex((sample) => sample.proposals);

  expect({ before: sampled.samples.slice(0, shown).every((sample) => sample.writing && !sample.proposals),
    after: sampled.samples.slice(shown).every((sample) => !sample.writing && sample.proposals),
    unexpected: workspace.server.unexpected }).toEqual({ before: true, after: true, unexpected: [] });
});

// Issue 2527, cases C and C' of its case table: StoryOS refuses a `propose_edit` call as a whole. The Run read of the
// refusal (R2 for a refusal of the Decision, R3 for a refusal at the open) has no change texts, so the line goes in that
// read and does not come back, also while the next request of the Run writes. With an earlier Proposal (C', a call
// refused `after_proposal`), the test gives the read R4a of the next request: the `prose_change` Decision of the earlier
// Proposal and no change texts, and its Proposal stays. The reads R2 and R3 of C' have no earlier Proposal (issue 2530).
it.each([["with no earlier Proposal", false], ["after an earlier Proposal", true]] as const)(
  "removes the live line of the change texts of a refused call %s", async (_, earlier) => {
    const { workspace, give } = await sendMessage({ proposals: [{ proposalId: PROPOSAL, decisionId: id(0x10b04) }] });
    const decision = earlier ? opened(id(0x10b04), "林舟把铜铃攥紧。") : undefined;
    if (decision !== undefined) {
      give({ status: "claimed", decision, results: [resultOf(decision)] });
      await expect.poll(proposals).toBe(true);
      give({ decision: { kind: "absent" } });
    }
    give({ run_preview: { change_texts: ["船夫没有说话。"] } });
    await expect.poll(writing).toBe(true);
    const sampled = eachFrame(() => writing());
    give({ status: "claimed", decision: decision ?? { kind: "tool_request", decision_id: id(0x10b17), calls: [] },
      run_preview: undefined });
    await expect.poll(writing).toBe(false);
    // A frame samples this state before the next read.
    await frameEnd();
    give({ decision: { kind: "absent" }, run_preview: { answer_text: "这一处没有改成。" } });
    await expect.poll(() => answers()[0]?.textContent?.length ?? 0).toBeGreaterThan(2);
    for (let frame = 0; frame < 3; frame++) await frameEnd();
    sampled.stop();
    const gone = sampled.samples.indexOf(false);

    expect({ back: sampled.samples.slice(gone).some(Boolean), proposals: proposals(),
      unexpected: workspace.server.unexpected }).toEqual({ back: false, proposals: earlier, unexpected: [] });
  });

/** A second Proposal `P2` of the Run, in a later request than the Proposal of `opened`. */
const SECOND_PROPOSAL = id(0x10b20);
const second = (change: string) => {
  const decision = opened(id(0x10b21), change);
  const [location] = decision.locations;
  const outcome = { ...location!.outcome, proposal_id: SECOND_PROPOSAL, operation_id: id(0x10b23) };
  return { ...decision, opened_proposal: { kind: "present", proposal_id: SECOND_PROPOSAL },
    locations: [{ ...location!, manuscript_block_id: id(0x10b22), candidate_text: change, outcome }] };
};
/** A later request of the Run that revises the candidate of `decision`: the Proposal and the Operation stay. */
const revision = (decision: ReturnType<typeof opened>, change: string) => {
  const [location] = decision.locations;
  const outcome = { ...location!.outcome, kind: "revised", revision_id: id(0x10b24),
    prior_revision_id: location!.outcome.revision_id };
  return { ...decision, decision_id: id(0x10b21), locations: [{ ...location!, candidate_text: change, outcome }] };
};
const rows = () => [...document.querySelectorAll("[data-assistant-current-run] [data-proposal-location]")];
const currentText = () => document.querySelector("[data-assistant-current-run]")?.textContent ?? "";
/** A Research Artifact of a settled `submit_research` call of the Run, before its Proposal in the order of the model. */
const ARTIFACT = artifactFixture.artifact.research_artifact_id;
const RESEARCH = { kind: "research_artifact", decision_id: id(0x10b37), research_artifact_id: ARTIFACT };

// Issue 2530, fault 1: a Run opens a Proposal, and later requests of the Run work. The Proposal shows with its rows from
// the read of its result to the end, in each frame, also while a later function request works (its Decision is the
// Decision of the read), and the node of each row that shows stays when the Run settles, also when a Research Artifact
// comes before the Proposal in the results. The live line of the change goes in the frame in which the Proposal shows.
// After a Steering Input, the Run opens a second Proposal or revises the first one, and the two results show.
it.each([
  ["a later function request", "one"],
  ["two later function requests", "two"],
  ["a later propose_edit call that StoryOS refuses", "refused"],
  ["a second Proposal after a Steering Input", "steering"],
  ["a revision of the Proposal after a Steering Input", "revision"],
  ["a Research Artifact before the Proposal", "research"],
] as const)("shows the Proposal with its rows from the read of its result to the end, with %s", async (_, later) => {
  const first = opened(id(0x10b04), "林舟把铜铃攥紧。");
  const next = later === "revision" ? revision(first, "林舟把铜铃攥得更紧。") : second("船夫没有说话。");
  const { workspace, give } = await sendMessage({ proposals: [{ proposalId: PROPOSAL, decisionId: id(0x10b04) },
    { proposalId: SECOND_PROPOSAL, decisionId: id(0x10b21) }] });
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  workspace.server.routes.set(`GET ${P}/research-artifacts/${ARTIFACT}`, () => jsonResponse({ ...artifactFixture,
    project_scope: scope, artifact: { ...artifactFixture.artifact,
      lineage: { ...artifactFixture.artifact.lineage, run_id: RUN, decision_id: RESEARCH.decision_id } } }));
  const errors = vi.spyOn(console, "error");
  errors.mockClear();
  // Each step waits until the page took its read and shows it (`shown`, when the read changes the page), and then for
  // 2 frames, so that the samples have the frames of each read.
  const step = async (fields: object, shown?: () => boolean) => {
    give(fields);
    await expect.poll(() => workspace.server.watch.last.read).toBe(true);
    if (shown !== undefined) await expect.poll(shown).toBe(true);
    for (let frame = 0; frame < 2; frame++) await frameEnd();
  };
  const earlier = later === "research" ? [RESEARCH] : [];
  // The `submit_research` call of an earlier request settled, and the Run goes on.
  if (later === "research") {
    await step({ status: "claimed", results: earlier,
      decision: { kind: "tool_request", decision_id: RESEARCH.decision_id, calls: [] } });
    await step({ decision: { kind: "absent" } });
  }
  await step({ run_preview: { change_texts: ["林舟把铜铃攥紧。"] } }, writing);
  // The node of each row when it shows first.
  const nodes: Element[] = [];
  const sampled = eachFrame(() => {
    const shownRows = rows();
    shownRows.forEach((row, index) => { nodes[index] ??= row; });
    return { writing: writing(), rows: shownRows.map((row) => row.getAttribute("data-proposal-location")).join(" ") };
  });
  for (let frame = 0; frame < 2; frame++) await frameEnd();
  await step({ status: "claimed", run_preview: undefined, results: [...earlier, resultOf(first)],
    decision: { kind: "tool_request", decision_id: id(0x10b04), calls: [] } }, () => rows().length === 1 && !writing());
  // The next attempt has no Decision yet, so the Run read gives the Decision of the Proposal.
  await step({ decision: first });
  const search = async (decisionId: string) => {
    await step({ decision: { kind: "tool_request", decision_id: decisionId,
      calls: [{ kind: "search", query: "渡口", outcome: "pending" }] } });
    await step({ decision: { kind: "tool_request", decision_id: decisionId,
      calls: [{ kind: "search", query: "渡口", outcome: "settled" }] } });
    await step({ decision: first });
  };
  let results = [...earlier, resultOf(first)];
  let decision = first;
  if (later === "one" || later === "two" || later === "research") await search(id(0x10b30));
  if (later === "two") await search(id(0x10b31));
  if (later === "refused") {
    await step({ run_preview: { change_texts: ["船夫没有说话。"] } }, writing);
    await step({ decision: { kind: "tool_request", decision_id: id(0x10b32), calls: [] }, run_preview: undefined },
      () => !writing());
    await step({ decision: first });
  }
  if (later === "steering" || later === "revision") {
    await step({ timeline: [{ kind: "steering_input", steering_input: { steering_input_id: id(0x10b33),
      input_position: "1", author_message: "再改一处。", input_snapshot_id: id(0x10b34),
      model_attempt_id: id(0x10b35) } }] }, () => currentText().includes("再改一处。"));
    await step({ run_preview: { change_texts: [next.locations[0]!.candidate_text] } }, writing);
    results = [...results, resultOf(next)];
    decision = next;
    await step({ results, run_preview: undefined,
      decision: { kind: "tool_request", decision_id: id(0x10b21), calls: [] } }, () => rows().length === 2 && !writing());
    await step({ decision: next });
  }
  const working = { rows: rows().length, sentences: proposalSentences() };
  await step({ status: "completed", decision, run_preview: undefined,
    results: [...results, { kind: "answer", decision_id: id(0x10b36), text: "改好了。" }] },
  () => currentText().includes("改好了。") && (later !== "research"
    || document.querySelector("[data-assistant-current-run] [data-assistant-research-artifact]") !== null));
  sampled.stop();
  const { samples } = sampled;
  const shown = samples.findIndex((sample) => sample.rows !== "");
  const ids = results.flatMap((result) => "locations" in result ? [result.locations[0]!.outcome.operation_id] : []);

  expect({ working, settled: { rows: rows().length, sentences: proposalSentences() },
    same: rows().map((row, index) => row === nodes[index]),
    // Each frame from the first one with the Proposal has its row, and a frame after the second result has the two.
    kept: samples.slice(shown).every((sample) => sample.rows.startsWith(ids[0]!)),
    all: samples.slice(samples.findIndex((sample) => sample.rows === ids.join(" ")))
      .every((sample) => sample.rows === ids.join(" ")),
    end: samples.at(-1)!.rows, writing: [samples[shown - 1]?.writing, samples[shown]?.writing],
    keys: errors.mock.calls.filter((call) => String(call[0]).includes("same key")).length,
    unexpected: workspace.server.unexpected }).toEqual({
    working: { rows: ids.length, sentences: ids.length }, settled: { rows: ids.length, sentences: ids.length },
    same: ids.map(() => true), kept: true, all: true, end: ids.join(" "), writing: [true, false], keys: 0,
    unexpected: [] });
});

// Issue 2527, condition (ii) of the coordinator: the panel keeps no change texts, so the line must not go and come back
// between two slow reads of change texts that grow. Each read comes 400 ms after the text of the read before it shows,
// and at each frame the line has its texts and its text does not get shorter.
it("keeps the change texts that grow in each frame between two slow reads", async () => {
  const { give } = await sendMessage();
  const change = "林舟把铜铃攥紧，没有回头。船夫把船推离了渡口，雾从江面上慢慢退开，对岸的灯一盏一盏亮起来。";
  const shown = () => document.querySelector("[data-assistant-current-run] [data-run-preview-change]")?.textContent
    ?.length ?? -1;
  give({ run_preview: { change_texts: [change.slice(0, 8)] } });
  await expect.poll(shown).toBe(8);
  const sampled = eachFrame(shown);
  for (let read = 2; read <= 4; read++) {
    // Longer than the fade of the last character, so nothing moves before the next read.
    await until(performance.now() + 400);
    give({ run_preview: { change_texts: [change.slice(0, read * 8)] } });
    await expect.poll(shown, { timeout: 5000 }).toBe(read * 8);
  }
  for (let frame = 0; frame < 3; frame++) await frameEnd();
  sampled.stop();
  const { samples } = sampled;

  // The frame count only proves that the sample ran: a host with load gives fewer frames.
  expect({ frames: samples.length > 20, gone: samples.includes(-1),
    shorter: samples.some((length, at) => at > 0 && length < samples[at - 1]!), end: samples.at(-1) })
    .toEqual({ frames: true, gone: false, shorter: false, end: 32 });
});

// Issue 2524, review of pull request 2529, row 1 (row F1): the answer of `finish` is in the Run Preview while the
// Decision of its response is a `tool_request` and the Run is `claimed`, and its result comes at the settlement. One
// copy shows at each frame, and the shown text does not start again.
it("shows the answer of finish one time between the stored Decision and the settlement", async () => {
  const { workspace, give } = await sendMessage();
  give({ run_preview: { answer_text: TEXT.slice(0, 120) } });
  await expect.poll(() => answers()[0]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(10);
  const sampled = eachFrame(() => ({ copies: answers().length, length: answers()[0]?.textContent?.length ?? 0 }));
  give({ status: "claimed", decision: { kind: "tool_request", decision_id: id(0x10b16), calls: [] },
    run_preview: { answer_text: TEXT } });
  await expect.poll(() => answers()[0]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(140);
  give(settled(TEXT));
  await expect.poll(() => answers()[0]?.textContent).toBe(VISIBLE);
  for (let frame = 0; frame < 3; frame++) await frameEnd();
  sampled.stop();
  const { samples } = sampled;

  expect({ copies: Math.max(...samples.map((sample) => sample.copies)),
    back: samples.some((sample, at) => at > 0 && sample.length < samples[at - 1]!.length),
    unexpected: workspace.server.unexpected }).toEqual({ copies: 1, back: false, unexpected: [] });
});

// Issue 2524, review of pull request 2529, row 2 (row S1): a Steering Input comes after a text answer, and the next
// request of the Run writes a new answer. The earlier answer shows until the new text comes, and then only the new text
// shows, from its first character.
it("shows only the new answer after a Steering Input, from its first character", async () => {
  const { workspace, give } = await sendMessage();
  const first = "第一段的节奏可以放慢。";
  const next = "好的，短一点：先写等船，再写铜铃。";
  give({ status: "claimed", decision: advisory(first) });
  await expect.poll(() => answers()[0]?.textContent).toBe(first);
  // A RunStep read the Steering Input, and its request has no Decision and no text yet.
  give({ decision: { kind: "absent" }, timeline: [{ kind: "steering_input", steering_input: {
    steering_input_id: id(0x10b17), input_position: "1", author_message: "短一点。", input_snapshot_id: id(0x10b18),
    model_attempt_id: id(0x10b19) } }] });
  for (let frame = 0; frame < 3; frame++) await frameEnd();
  const kept = answers().map((answer) => answer.textContent);
  const sampled = eachFrame(() => answers().map((answer) => answer.textContent ?? ""));
  give({ run_preview: { answer_text: next } });
  // The end of a text that works waits for more text (ADR 0145), so the wait is for its first 12 characters.
  await expect.poll(() => answers()[0]?.textContent?.length ?? 0).toBeGreaterThanOrEqual(12);
  await frameEnd();
  sampled.stop();
  const shown = sampled.samples.filter((texts) => texts[0] !== first);

  expect({ kept, copies: Math.max(...sampled.samples.map((texts) => texts.length)),
    start: shown[0]![0]!.length < next.length, grows: shown.every((texts) => next.startsWith(texts[0] ?? "")),
    unexpected: workspace.server.unexpected })
    .toEqual({ kept: [first], copies: 1, start: true, grows: true, unexpected: [] });
});

// Issue 2524, review of pull request 2529, row 4 (row A4'): the text of a response goes before all of it showed. Its
// characters that did not show release nothing, so `正在处理…` shows when no other text grows.
it("shows 正在处理… when a text goes before all of it showed", async () => {
  const { workspace, give } = await sendMessage();
  give({ run_preview: { answer_text: TEXT.slice(0, 60) } });
  await expect.poll(() => answers()[0]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(5);
  give({ run_preview: undefined, timeline: [{ kind: "tool_use", tool_call_id: CALL,
    tool_use: { kind: "chapter_read", state: "done", number: 3, chapter_id: CHAPTER, title: "渡口" } }] });
  await expect.poll(() => answers().length, { interval: 1 }).toBe(0);
  const gone = performance.now();
  await expect.poll(processing, { interval: 1 }).toBe(true);

  // 60 characters at the pace take more than one second, so a stale pace would hold the line for longer.
  expect({ wait: performance.now() - gone < 500, unexpected: workspace.server.unexpected })
    .toEqual({ wait: true, unexpected: [] });
});

// Issue 2524, review of pull request 2529, row 4: the next answer of the Run after a text that went does not take the
// pace of that text: it starts at its first character, and it does not show whole at once.
it("starts the next answer of the Run at its first character after a text went", async () => {
  const { workspace, give } = await sendMessage();
  const next = "雾港在海湾最北端，渡口在它的南边。";
  give({ run_preview: { answer_text: TEXT.slice(0, 60) } });
  await expect.poll(() => answers()[0]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(5);
  give({ run_preview: { work_notes: ["先读第三章。"] } });
  await expect.poll(() => answers().length, { interval: 1 }).toBe(0);
  const sampled = eachFrame(() => answers()[0]?.textContent ?? "");
  give({ run_preview: { answer_text: next } });
  // The end of a text that works waits for more text (ADR 0145), so the wait is for its first 12 characters.
  await expect.poll(() => answers()[0]?.textContent?.length ?? 0).toBeGreaterThanOrEqual(12);
  await frameEnd();
  sampled.stop();
  const shown = sampled.samples.filter((text) => text !== "");

  expect({ start: shown[0]!.length < next.length, grows: shown.every((text) => next.startsWith(text)),
    unexpected: workspace.server.unexpected }).toEqual({ start: true, grows: true, unexpected: [] });
});

// Issue 2524, finding 5 (row A4): the text of a response shows while it grows, and goes when a function call of the
// same response starts, because only the `answer` of `finish` can be the answer. No later read brings it back.
it("removes the text of a response when a function call of that response starts", async () => {
  const { workspace, give } = await sendMessage();
  give({ run_preview: { answer_text: "我先看第三章。" } });
  await expect.poll(() => answers()[0]?.textContent).toBe("我先看第三章。");
  give({ run_preview: { work_notes: ["先读第三章。"] } });
  await expect.poll(() => answers().length).toBe(0);
  const sampled = eachFrame(() => answers().length);
  give({ run_preview: undefined, timeline: [{ kind: "tool_use", tool_call_id: CALL,
    tool_use: { kind: "chapter_read", state: "working", number: 3 } }] });
  // The live line of the stored call comes only from the Run Timeline of the last read.
  const live = () => document.querySelector("[data-assistant-current-run] .assistant-steps > button")?.textContent;
  await expect.poll(live).toBe("正在读第 3 章…");
  await frames(2);
  sampled.stop();

  expect({ copies: Math.max(...sampled.samples), unexpected: workspace.server.unexpected })
    .toEqual({ copies: 0, unexpected: [] });
});

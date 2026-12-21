import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { updateReducedMotion } from "../support/browser-command-client.ts";
import { useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { sendMessage, view } from "./assistant-workspace.ts";
import { frameEnd } from "./frames.ts";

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

/** One sample in each animation frame: the answer text, the place of the view, and its distance to the end. */
function sampleFrames() {
  const frames: Array<{ at: number; text: string; top: number; lag: number; busy: boolean; settled: boolean }> = [];
  let sampling = true;
  const sample = (at: number) => {
    if (!sampling) return;
    const panel = view();
    frames.push({ at, text: answer()?.textContent ?? "", top: panel.scrollTop,
      lag: panel.scrollHeight - panel.clientHeight - panel.scrollTop, busy: answer()?.getAttribute("aria-busy") === "true",
      settled: answer()?.hasAttribute("data-assistant-result") === true });
    if (sampling) requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  return { frames, stop: () => { sampling = false; } };
}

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
  for (const read of arrivals(TEXT.length)) {
    await until(start + read.at);
    give({ run_preview: { answer_text: TEXT.slice(0, read.length) } });
  }
  // The Run ends at its last text, as the Server ends it: the settled Run has no preview.
  const endAt = performance.now();
  give(settled(TEXT));
  await expect.poll(() => answer()?.hasAttribute("data-assistant-result") === true
    && answer()!.querySelector(".answer-ink") === null && view().scrollTop >= view().scrollHeight
    - view().clientHeight - 1).toBe(true);
  for (let frame = 0; frame < 10; frame++) await frameEnd();
  sampled.stop();

  const { frames } = sampled;
  const first = frames.findIndex((frame) => frame.text.length > 0);
  const last = frames.findIndex((frame) => frame.text === VISIBLE);
  const stream = frames.slice(first, last + 1);
  const changes = stream.filter((frame, at) => at > 0 && frame.text !== stream[at - 1]!.text).map((frame) => frame.at);
  const gaps = changes.slice(1).map((at, index) => at - changes[index]!);
  // Each frame is in the limits: 3 characters and 40 px for each 25 ms of the frame.
  const pairs = frames.slice(1).map((frame, at) => ({ frame, before: frames[at]!,
    units: Math.max(1, (frame.at - frames[at]!.at) / 25) }));
  const steps = pairs.map(({ frame, before, units }) => (frame.text.length - before.text.length) / units);
  const moves = pairs.map(({ frame, before, units }) => Math.abs(frame.top - before.top) / units);
  const working = frames.filter((frame) => !frame.settled);
  const measure = {
    framesWithNewTextPct: Math.round(100 * changes.length / stream.length),
    gapP90Ms: Math.round(quantile(gaps, 0.9)),
    gapMaxMs: Math.round(Math.max(...gaps)),
    maxCharsFor25Ms: Math.round(Math.max(...steps) * 10) / 10,
    maxViewMoveFor25Ms: Math.round(Math.max(...moves) * 10) / 10,
    framesNotAStartOfTheText: frames.filter((frame) => !VISIBLE.startsWith(frame.text)).length,
    maxLagPx: Math.round(Math.max(...working.map((frame) => frame.lag))),
    // The sampler starts first, so the sample of a frame reads the page that the frame before painted.
    endMs: Math.round(Math.max(0, frames[frames.findIndex((frame) => frame.at >= endAt && frame.text === VISIBLE) - 1]!.at
      - endAt)),
    busy: [working.every((frame) => frame.text === "" || frame.busy), frames.at(-1)!.busy],
    frameMedianMs: Math.round(quantile(pairs.map(({ frame, before }) => frame.at - before.at), 0.5) * 10) / 10,
  };

  expect({ chars: measure.maxCharsFor25Ms <= 3, moves: measure.maxViewMoveFor25Ms <= 40,
    marks: measure.framesNotAStartOfTheText,
    // The free space below the newest line is 56 px, so the newest line is not cut.
    cut: measure.maxLagPx <= 56, end: measure.endMs <= 400, busy: measure.busy, unexpected: workspace.server.unexpected,
    measure }).toEqual({ chars: true, moves: true, marks: 0, cut: true, end: true, busy: [true, false], unexpected: [],
    measure });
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
  for (let read = 1; read <= 6; read++) {
    await until(start + read * 1000);
    give({ run_preview: { answer_text: TEXT.slice(0, read * 12) } });
  }
  await until(start + 6 * 1000 + 900);
  sampling = false;

  expect({ frames: frames > 100, seen, grew: (answer()?.textContent?.length ?? 0) > 48 })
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

import { expect, it } from "vitest";
import "../support/short-poll.ts";
import { P, RUN, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { lastInput, sendMessage, sendSteering } from "./assistant-workspace.ts";
import { frames } from "./frames.ts";

// The text that the model writes beside its calls is the Work Note of the response (ADR 0172), and the text of the response
// that ends the Run is the answer (ADR 0174). Each test gives the reads of the Run Watch in the order of the Server, and takes
// one sample in each animation frame.
useArrivalWorkspace();

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const CALL = id(0x10f01);
const DECISION = id(0x10f02);
const TEXT = "我先读第 3 章，看林舟在渡口等船的那一段，再看船夫的话是不是太多了，然后决定从哪里开始改。";
const ANSWER = "第三章的等船写得太长，船夫的话可以只留两句，林舟的铜铃要早一点出现，这样读者会更快担心他。";
const advisory = { kind: "advisory", decision_id: DECISION, selected: true, text: TEXT, continuation: { kind: "absent" } };

const turn = () => document.querySelector("[data-assistant-current-run]");
const notes = () => [...turn()?.querySelectorAll<HTMLElement>("[data-work-note]") ?? []];
const answers = () => [...turn()?.querySelectorAll<HTMLElement>(".assistant-answer") ?? []];
const length = () => notes()[0]?.textContent?.length ?? 0;
const live = () => turn()?.querySelector(".work-live .work-text")?.textContent ?? null;

/** One sample in each animation frame: the lines of the Work Notes, their texts, the answer texts, and the live line. */
function eachFrame() {
  const samples: Array<{ lines: HTMLElement[]; notes: string[]; answers: string[]; live: string | null }> = [];
  let sampling = true;
  const next = () => {
    if (!sampling) return;
    samples.push({ lines: notes(), notes: notes().map((line) => line.textContent ?? ""),
      answers: answers().map((answer) => answer.textContent ?? ""), live: live() });
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
  return { samples, stop: async () => {
    await frames(3);
    sampling = false;
  } };
}

/** True when a length of `lengths` is less than the one before it. */
const falls = (lengths: readonly number[]) => lengths.some((length, at) => at > 0 && length < lengths[at - 1]!);

// Rows 1 to 3 of issue 2752: the text grows, then a call of the response starts, then the call is stored.
it("keeps one line that only grows from the first character of the text to the stored call", async () => {
  const { workspace, give } = await sendMessage();
  const sampled = eachFrame();
  give({ run_preview: { work_notes: [TEXT.slice(0, 20)] } });
  await expect.poll(length, { interval: 1 }).toBeGreaterThan(3);
  const line = notes()[0]!;
  give({ run_preview: { work_notes: [TEXT.slice(0, 32)], change_texts: ["林舟把"] } });
  await expect.poll(length, { interval: 1 }).toBeGreaterThan(20);
  give({ run_preview: { work_notes: [TEXT], change_texts: ["林舟把铜铃攥紧。"] } });
  await expect.poll(length, { interval: 1 }).toBeGreaterThan(32);
  const atStore = length();
  give({ run_preview: { change_texts: ["林舟把铜铃攥紧。"] }, timeline: [
    { kind: "work_note", tool_call_id: CALL, text: TEXT },
    { kind: "tool_use", tool_call_id: CALL, tool_use: { kind: "chapter_read", state: "working", number: 3 } }] });
  await expect.poll(() => notes()[0]?.getAttribute("aria-busy") ?? null).toBe(null);
  await sampled.stop();
  const shown = sampled.samples.slice(sampled.samples.findIndex((sample) => sample.lines.length > 0));
  const lengths = shown.map((sample) => sample.notes.join("").length);

  expect({ start: lengths[0]! <= 3, atStore: atStore < TEXT.length, falls: falls(lengths),
    lines: shown.every((sample) => sample.lines.length === 1 && sample.lines[0] === line),
    answers: Math.max(...shown.map((sample) => sample.answers.length)), end: shown.at(-1)!.notes,
    unexpected: workspace.server.unexpected })
    .toEqual({ start: true, atStore: true, falls: false, lines: true, answers: 0, end: [TEXT], unexpected: [] });
});

// Issue 2753, row 19: the text of a response with no call can be a complete answer, and until its end it is a Work Note.
it("shows the bold text, the list, and the paragraphs of a note that grows, and none of its marks in a frame", async () => {
  const { workspace, give } = await sendMessage();
  const text = "先看**渡口**那一段。\n\n- 船夫的话**太多**了。\n- 铜铃要早一点出现。\n\n然后决定从哪里改。";
  const blocks = ["P:先看渡口那一段。", "UL:船夫的话太多了。铜铃要早一点出现。", "P:然后决定从哪里改。"];
  const shown = blocks.map((block) => block.slice(block.indexOf(":") + 1)).join("");
  const sampled = eachFrame();
  for (let end = 1; end <= text.length; end += 1) {
    give({ run_preview: { work_notes: [text.slice(0, end)] } });
    await frames(1);
  }
  await expect.poll(() => notes()[0]?.textContent, { timeout: 5000 }).toBe(shown);
  const line = notes()[0]!;
  const grown = [...line.children].map((block) => `${block.tagName}:${block.textContent}`);
  give({ run_preview: undefined, timeline: [
    { kind: "work_note", tool_call_id: CALL, text },
    { kind: "tool_use", tool_call_id: CALL, tool_use: { kind: "chapter_read", state: "working", number: 3 } }] });
  await expect.poll(() => notes()[0]?.getAttribute("aria-busy") ?? null).toBe(null);
  await sampled.stop();
  const texts = sampled.samples.flatMap((sample) => sample.notes);

  expect({ marked: texts.filter((note) => !shown.startsWith(note)), falls: falls(texts.map((note) => note.length)), grown,
    bold: [...line.querySelectorAll("strong")].map((part) => part.textContent), items: line.querySelectorAll("li").length,
    stored: notes().map((note) => [note === line, note.textContent]), unexpected: workspace.server.unexpected })
    .toEqual({ marked: [], falls: false, grown: blocks, bold: ["渡口", "太多"], items: 2, stored: [[true, shown]], unexpected: [] });
});

// Row 7: the response is complete with no call, so its text is the answer. The Server stores the Decision, and then the
// Run settles. In each frame the text shows one time, and it does not start again at the place of the answer.
it("shows a text with no call at the place of the answer, and does not start it again", async () => {
  const { workspace, give } = await sendMessage();
  const sampled = eachFrame();
  give({ run_preview: { work_notes: [TEXT] } });
  await expect.poll(length, { interval: 1 }).toBeGreaterThan(10);
  give({ status: "claimed", decision: advisory, run_preview: undefined });
  await expect.poll(() => answers().length, { interval: 1 }).toBe(1);
  await frames(3);
  give({ status: "completed", results: [{ kind: "answer", decision_id: DECISION, text: TEXT }] });
  await expect.poll(() => turn()?.querySelector("[data-copy-answer]") !== null).toBe(true);
  await sampled.stop();
  const shown = sampled.samples.slice(sampled.samples.findIndex((sample) => sample.lines.length > 0));
  const first = shown.findIndex((sample) => sample.answers.length > 0);

  expect({ one: shown.every((sample) => sample.notes.length + sample.answers.length === 1),
    falls: falls(shown.map((sample) => [...sample.notes, ...sample.answers].join("").length)),
    whole: shown.slice(first).every((sample) => sample.answers[0] === TEXT), live: new Set(shown.map((sample) => sample.live)),
    unexpected: workspace.server.unexpected })
    .toEqual({ one: true, falls: false, whole: true, live: new Set([null]), unexpected: [] });
});

const step = { kind: "tool_use", tool_call_id: id(0x10f04),
  tool_use: { kind: "chapter_read", state: "done", number: 3, chapter_id: id(0x10f03), title: "渡口" } };
const EARLIER = { kind: "work_note", tool_call_id: id(0x10f04), text: "先读一遍。" };
const stored = (text: string) => ({ kind: "work_note", tool_call_id: CALL, text });
const ended = (text: string) => ({ status: "completed", decision: { ...advisory, text }, run_preview: undefined,
  results: [{ kind: "answer", decision_id: DECISION, text }] });

// Issue 2762, rows 1 and 2: the text beside `finish` is the newest Work Note until the Run ends. Then it goes in one frame
// to the place of the answer. No frame has it at the two places or at none of them, and it does not start again.
it("moves the text beside finish in one frame from the newest Work Note to the answer", async () => {
  const { workspace, give } = await sendMessage();
  give({ timeline: [EARLIER, step] });
  await expect.poll(() => notes().length).toBe(1);
  const sampled = eachFrame();
  give({ timeline: [EARLIER, step], run_preview: { work_notes: [ANSWER.slice(0, 20)] } });
  await expect.poll(() => notes()[1]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(3);
  give({ timeline: [EARLIER, step], run_preview: { work_notes: [ANSWER] } });
  await expect.poll(() => notes()[1]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(20);
  give({ timeline: [EARLIER, step, stored(ANSWER)], run_preview: undefined });
  await frames(3);
  give({ timeline: [EARLIER, step], ...ended(ANSWER) });
  await expect.poll(() => turn()?.querySelector("[data-copy-answer]") !== null).toBe(true);
  await sampled.stop();
  const shown = sampled.samples.slice(sampled.samples.findIndex((sample) => sample.notes.length > 1));
  const first = shown.findIndex((sample) => sample.answers.length > 0);
  const places = shown.map((sample) => [...sample.notes.slice(1), ...sample.answers]);

  expect({ earlier: new Set(shown.map((sample) => sample.notes[0])), one: places.every((texts) => texts.length === 1),
    falls: falls(places.map(([text]) => text!.length)), note: first > 0,
    answer: new Set(shown.slice(first).map((sample) => sample.answers[0])), unexpected: workspace.server.unexpected })
    .toEqual({ earlier: new Set([EARLIER.text]), one: true, falls: false, note: true, answer: new Set([ANSWER]), unexpected: [] });
});

// Issue 2762, row 3: `finish` starts and then does not count. Its text stays one Work Note, and only the text of the
// response that ends the Run goes to the place of the answer.
it("keeps the text beside a finish call that does not count as a Work Note in each frame", async () => {
  const { workspace, give } = await sendMessage();
  const sampled = eachFrame();
  give({ run_preview: { work_notes: [TEXT] } });
  await expect.poll(length, { interval: 1 }).toBeGreaterThan(10);
  const line = notes()[0]!;
  give({ timeline: [stored(TEXT)], run_preview: undefined });
  await frames(3);
  give({ timeline: [stored(TEXT), step], run_preview: { work_notes: [ANSWER] } });
  await expect.poll(() => notes()[1]?.textContent?.length ?? 0, { interval: 1 }).toBeGreaterThan(10);
  const kept = notes()[0] === line;
  give({ timeline: [stored(TEXT), step], ...ended(ANSWER) });
  await expect.poll(() => turn()?.querySelector("[data-copy-answer]") !== null).toBe(true);
  await sampled.stop();
  const shown = sampled.samples.slice(sampled.samples.findIndex((sample) => sample.notes.length > 0));

  expect({ kept, falls: falls(shown.map((sample) => sample.notes[0]?.length ?? 0)),
    start: shown.every((sample) => TEXT.startsWith(sample.notes[0]!)),
    answers: new Set(shown.flatMap((sample) => sample.answers)), unexpected: workspace.server.unexpected })
    .toEqual({ kept: true, falls: false, start: true, answers: new Set([ANSWER]), unexpected: [] });
});

// Row 10: the Model Attempt fails while its text grows, and the text of the new attempt comes in one line.
it("shows only the text of the new attempt after an attempt failed", async () => {
  const { workspace, give } = await sendMessage();
  give({ run_preview: { work_notes: [TEXT] } });
  await expect.poll(length, { interval: 1 }).toBeGreaterThan(10);
  const sampled = eachFrame();
  give({ run_preview: { work_notes: [ANSWER.slice(0, 4)] } });
  give({ run_preview: { work_notes: [ANSWER] } });
  // With no end of the text, its last characters show at the least rate.
  await expect.poll(() => notes().map((line) => line.textContent), { timeout: 5000 }).toEqual([ANSWER]);
  await sampled.stop();
  const texts = sampled.samples.map((sample) => sample.notes);
  const later = texts.slice(texts.findIndex(([text]) => text !== undefined && !TEXT.startsWith(text)));

  expect({ lines: texts.every((shown) => shown.length === 1), later: later.every(([text]) => ANSWER.startsWith(text!)),
    unexpected: workspace.server.unexpected }).toEqual({ lines: true, later: true, unexpected: [] });
});

// Row 11: 停止 shows the work as after its end, so the text whose call never came goes at the press.
it("removes the text that grows at the press of 停止", async () => {
  const { workspace, give } = await sendMessage();
  give({ run_preview: { work_notes: [TEXT] } });
  await expect.poll(length, { interval: 1 }).toBeGreaterThan(10);
  workspace.server.hold(`POST ${P}/agent-runs/${RUN}/cancel`);
  document.querySelector<HTMLButtonElement>('[data-writing-assistant] button[aria-label="停止"]')!.click();
  await expect.poll(live).toBe("正在停止…");

  expect({ notes: notes().length, answers: answers().length, unexpected: workspace.server.unexpected })
    .toEqual({ notes: 0, answers: 0, unexpected: [] });
});

// Row 13: the author sends a Steering Input while the text grows. No RunStep read the input, so the line stays above its
// bubble until the call is stored and after that. The text of the RunStep that read the input is below the bubble.
it("keeps the line above a Steering Input that the author sends while the text grows", async () => {
  const { workspace, give } = await sendMessage();
  const parts = () => [...turn()?.querySelector("[data-assistant-work]")?.children ?? []];
  const bubble = () => parts().findIndex((part) => part.matches("[data-steering-input]"));
  give({ run_preview: { work_notes: [TEXT.slice(0, 20)] } });
  await expect.poll(length, { interval: 1 }).toBeGreaterThan(3);
  const line = notes()[0]!;
  const samples: Array<{ line: number; bubble: number; notes: number }> = [];
  let sampling = true;
  const next = () => {
    if (!sampling) return;
    samples.push({ line: parts().indexOf(line), bubble: bubble(), notes: notes().length });
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
  await sendSteering(workspace, "短一点。");
  give({});
  await expect.poll(bubble).not.toBe(-1);
  const { unread, read } = lastInput(workspace);
  give({ run_preview: { work_notes: [TEXT] } });
  await expect.poll(length, { interval: 1 }).toBeGreaterThan(20);
  const call = (state: object) => ({ kind: "tool_use", tool_call_id: CALL, tool_use: { kind: "chapter_read", number: 3, ...state } });
  const note = { kind: "work_note", tool_call_id: CALL, text: TEXT };
  give({ run_preview: undefined, timeline: [note, call({ state: "working" }), unread] });
  await expect.poll(() => notes()[0]?.getAttribute("aria-busy") ?? null).toBe(null);
  await frames(3);
  sampling = false;
  const done = call({ state: "done", chapter_id: id(0x10f03), title: "渡口" });
  give({ timeline: [note, done, unread] });
  const texts = () => parts().map((part) => (part.querySelector(":scope > button") ?? part).textContent);
  await expect.poll(texts).toEqual([TEXT, "读了 1 章", "短一点。", "正在思考…"]);
  give({ timeline: [note, done, read], run_preview: { work_notes: ["好，我只留两句。"] } });
  await expect.poll(texts, { timeout: 5000 }).toEqual([TEXT, "读了 1 章", "短一点。", "好，我只留两句。"]);

  expect({ line: new Set(samples.map((sample) => sample.line)), notes: new Set(samples.map((sample) => sample.notes)),
    bubble: samples.some((sample) => sample.bubble === 1), above: samples.every((sample) => sample.bubble === -1 || sample.bubble > 0),
    unexpected: workspace.server.unexpected })
    .toEqual({ line: new Set([0]), notes: new Set([1]), bubble: true, above: true, unexpected: [] });
});

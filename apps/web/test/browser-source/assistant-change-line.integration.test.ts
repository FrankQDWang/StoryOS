import { afterAll, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import "../support/short-poll.ts";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import { P, RUN, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { sendMessage, view } from "./assistant-workspace.ts";
import { frameEnd, frames } from "./frames.ts";
import { loadWorkspaceStyles } from "./manuscript-editor-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// Issue 2547: a change that the model writes is one live line of the work, closed at first (ADR 0109), and the calls that
// made a Proposal or recorded a Research Artifact are steps of a group. Each test sends a message in the
// workspace, and the Run Watch of the fake Server gives each Run read.
useArrivalWorkspace();
const { width, height } = { width: innerWidth, height: innerHeight };
beforeAll(async () => {
  await page.viewport(1440, 860);
  await loadWorkspaceStyles();
});
afterAll(async () => { await page.viewport(width, height); });

// A text of 50 characters needs more than a second at the pace of the page.
const PACED = { timeout: 10_000 };
const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const WRITING = "正在写修改建议…";
const PROCESSING = "正在处理…";
const CHANGE = "林舟把铜铃攥紧，没有回头。船夫把船推离了渡口，雾从江面上慢慢退开，对岸的灯一盏一盏亮起来。";
const SECOND = "船夫没有说话。";
const PROPOSAL = id(0x10e01);
const DECISION = id(0x10e02);

const use = (key: number, toolUse: object) => ({ kind: "tool_use", tool_call_id: id(key), tool_use: toolUse });
const chapter = (key: number) =>
  use(key, { kind: "chapter_read", state: "done", number: 1, chapter_id: CHAPTER, title: "渡口" });
const change = (key: number) => use(key, { kind: "change_proposal", state: "done" });
const research = (key: number) => use(key, { kind: "research_result", state: "done" });
const note = (key: number, text: string) => ({ kind: "work_note", tool_call_id: id(key), text });
// A Steering Input that no RunStep read has no snapshot and no Model Attempt.
const UNREAD = { steering_input_id: id(0x10e03), input_position: "1", author_message: "再短一点。" };
const unread = { kind: "steering_input", steering_input: UNREAD };
const steering = { kind: "steering_input", steering_input: { ...UNREAD, input_snapshot_id: id(0x10e04),
  model_attempt_id: id(0x10e05) } };
const location = { chapter_id: CHAPTER, manuscript_block_id: id(0x10e06), base_authoritative_revision_id: id(0x10e07),
  candidate_text: CHANGE, explanation: "保持叙述的语气。", current: null, outcome: { kind: "opened",
    proposal_id: PROPOSAL, operation_id: id(0x10e08), revision_id: id(0x10e09), validation_receipt_id: id(0x10e0a) } };
const proposal = { kind: "proposal", decision_id: DECISION, proposal_id: PROPOSAL, locations: [location] };
/** The result of a second call, which revises the candidate of `proposal`. */
const LATER = id(0x10e0c);
const revised = { ...proposal, decision_id: LATER, locations: [{ ...location, candidate_text: SECOND,
  outcome: { ...location.outcome, kind: "revised", revision_id: id(0x10e0d), prior_revision_id: location.outcome.revision_id } }] };
/** The Decision of a Run that made `proposal`, while no function request is its Decision (`public_decision`). */
const changed = { kind: "prose_change", decision_id: DECISION, selected: true, text: "收短了结尾。", producer_input: "[]",
  continuation: { kind: "absent" }, authoritative: false, opened_proposal: { kind: "present", proposal_id: PROPOSAL },
  locations: [location] };
const ARTIFACT = artifactFixture.artifact.research_artifact_id;
const recorded = { kind: "research_artifact", decision_id: id(0x10e0e), research_artifact_id: ARTIFACT };
const answer = { kind: "answer", decision_id: id(0x10e0b), text: "改好了。" };
/** The function request `decisionId`, as the Run read gives it before the Run settles. */
const request = (decisionId = DECISION) => ({ kind: "tool_request", decision_id: decisionId, calls: [] });
// The start time of the Run that the fake Server admitted. Its work ends 42 s after it.
let started = 0;
const endedAt = () => new Date(started + 42_000).toISOString();
const ended = () => ({ status: "completed", run_preview: undefined, ended_at: endedAt(), decision: changed });

const turn = () => document.querySelector("[data-assistant-current-run]")!;
const line = () => turn().querySelector<HTMLButtonElement>("[data-run-preview-notice]");
/** The change texts that show, or `null` when their line is closed or not there. */
const texts = () => {
  const list = turn().querySelector<HTMLElement>("[data-run-preview-changes]");
  return list === null || !list.checkVisibility() ? null
    : [...list.querySelectorAll("[data-run-preview-change]")].map((text) => text.textContent);
};
/** Each part of the work in order: a Work Note, a bubble, `正在处理…`, or the line of a group and its open list. */
const work = () => [...document.querySelector(
  "[data-assistant-current-run] [data-assistant-work]")?.children ?? []].flatMap((part) => {
  if (!part.matches(".assistant-steps")) return [part.textContent];
  const list = part.querySelector<HTMLElement>(":scope > ul")!;
  return [part.querySelector(":scope > button")!.textContent, ...list.hidden ? []
    : [[...list.children].map((item) => item.querySelector(".work-text")?.textContent ?? item.textContent)]];
});
const proposalRows = () => turn().querySelectorAll("[data-proposal-location]").length;
async function sent() {
  const message = await sendMessage({ proposals: [{ proposalId: PROPOSAL, decisionId: DECISION }] });
  started = Date.parse(String(message.workspace.server.run!.started_at));
  return message;
}

/** Runs `sample` at each animation frame until `stop`. */
function eachFrame<T>(sample: () => T) {
  const samples: T[] = [];
  let on = true;
  const next = () => {
    if (!on) return;
    samples.push(sample());
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
  return { samples, stop: () => { on = false; } };
}

it("shows a change that the model writes as one closed live line after its Work Note, which a click or a key opens",
  async () => {
    const { workspace, give } = await sent();
    give({ timeline: [chapter(0x1)], run_preview: { work_notes: ["把结尾收短。"] } });
    await expect.poll(work).toEqual(["读了 1 章", "把结尾收短。"]);
    give({ run_preview: { work_notes: ["把结尾收短。"], change_texts: [CHANGE.slice(0, 20)] } });
    await expect.poll(work).toEqual(["读了 1 章", "把结尾收短。", WRITING]);
    const closed = { texts: texts(), expanded: line()!.getAttribute("aria-expanded"), name: line()!.className };
    // The text goes on while the line is closed: the line stays the only part that shows.
    const sampled = eachFrame(() => `${work().at(-1)}`);
    give({ run_preview: { work_notes: ["把结尾收短。"], change_texts: [CHANGE.slice(0, 30)] } });
    await expect.poll(() => turn().querySelector("[data-run-preview-change]")?.textContent, PACED).toBe(CHANGE.slice(0, 30));
    await frameEnd();
    sampled.stop();
    // The open list shows the text that arrived at once.
    line()!.click();
    await expect.poll(texts).not.toBeNull();
    const opened = texts();
    // Then the new text comes at the pace of the page: it does not show at once.
    const lengths = eachFrame(() => texts()?.[0]?.length ?? -1);
    give({ run_preview: { work_notes: ["把结尾收短。"], change_texts: [CHANGE] } });
    await expect.poll(texts, PACED).toEqual([CHANGE]);
    lengths.stop();
    // The open text has no frame.
    const borders = ["[data-run-preview-changes]", "[data-run-preview-change]"].map((part) =>
      getComputedStyle(turn().querySelector(part)!).border.split(" ").slice(0, 2).join(" "));
    const label = page.getByRole("list", { name: WRITING }).elements().length;
    const expanded = line()!.getAttribute("aria-expanded");
    line()!.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(texts).toBeNull();
    await userEvent.keyboard(" ");
    await expect.poll(texts, PACED).toEqual([CHANGE]);

    expect({ closed, closedLine: [...new Set(sampled.samples)], opened, borders, label, expanded })
      .toEqual({ closed: { texts: null, expanded: "false", name: "work-live" }, borders: ["0px none", "0px none"], closedLine: [WRITING],
        opened: [CHANGE.slice(0, 30)], label: 1, expanded: "true" });
    expect(lengths.samples.filter((length) => length > 30 && length < CHANGE.length).length).toBeGreaterThan(2);
    // The change is not a Proposal: its list has no control.
    expect({ controls: turn().querySelectorAll("[data-run-preview-changes] :is(button, a)").length,
      busy: turn().querySelector("[data-run-preview-change]")!.getAttribute("aria-busy"), rows: proposalRows(),
      unexpected: workspace.server.unexpected }).toEqual({ controls: 0, busy: "true", rows: 0, unexpected: [] });
  });

// The text goes on at its pace while the line is closed, so an open in the middle of the pace shows the start of the text
// that came, and the text grows on.
it("shows a start of the text that came when the author opens the line while the text grows", async () => {
  const { give } = await sent();
  const long = CHANGE.repeat(4);
  give({ run_preview: { change_texts: [long] } });
  const released = () => turn().querySelector("[data-run-preview-change]")?.textContent?.length ?? 0;
  await expect.poll(released, { interval: 1 }).toBeGreaterThan(3);
  const closed = { released: released(), texts: texts() };
  line()!.click();
  await expect.poll(texts, { interval: 1 }).not.toBeNull();
  const opened = texts()![0]!;
  const lengths = eachFrame(() => texts()?.[0] ?? "");
  await expect.poll(texts, PACED).toEqual([long]);
  await frameEnd();
  lengths.stop();
  const { samples } = lengths;

  expect({ closed: closed.texts, start: long.startsWith(opened), empty: opened === "", whole: opened === long,
    kept: opened.length >= closed.released, starts: samples.every((text) => long.startsWith(text)),
    back: samples.some((text, at) => at > 0 && text.length < samples[at - 1]!.length) })
    .toEqual({ closed: null, start: true, empty: false, whole: false, kept: true, starts: true, back: false });
  expect(new Set(samples.map((text) => text.length)).size).toBeGreaterThan(5);
});

// The Decision refuses the second change of one response, so its text goes, and the text of the first one stays.
it("shows the texts of two calls of one response in one line, and keeps the first one until its step", async () => {
  const { give } = await sent();
  give({ run_preview: { change_texts: [CHANGE] } });
  await expect.poll(line).not.toBeNull();
  line()!.click();
  give({ run_preview: { change_texts: [CHANGE, SECOND] } });

  await expect.poll(work, PACED).toEqual([WRITING, [CHANGE, SECOND]]);
  const first = turn().querySelector("[data-run-preview-change]");
  const sampled = eachFrame(() => first!.isConnected && first!.textContent === CHANGE);
  give({ decision: request(), run_preview: { change_texts: [CHANGE] } });
  await expect.poll(work).toEqual([WRITING, [CHANGE]]);
  await frames(3);
  sampled.stop();
  give({ timeline: [change(0x2)], run_preview: undefined, results: [proposal] });

  await expect.poll(work).toEqual(["做了 1 步", PROCESSING]);
  expect([...new Set(sampled.samples)]).toEqual([true]);
});

// The reads of the Worker: the text streams, the Decision is stored (the text stays), and the call settles with its
// Proposal and its step in one read (`agent_run_preview_change_tests.rs`).
it("shows the live line or the done step in each frame, and the Proposal from the frame of the step", async () => {
  const { workspace, give } = await sent();
  give({ timeline: [chapter(0x1)], run_preview: { change_texts: [CHANGE.slice(0, 20)] } });
  await expect.poll(work).toEqual(["读了 1 章", WRITING]);
  line()!.focus();
  const sampled = eachFrame(() => ({ writing: line() !== null, done: work()[0] === "读了 1 章"
    && turn().textContent!.includes("写了修改建议"), processing: work().includes(PROCESSING), rows: proposalRows() }));
  give({ run_preview: { change_texts: [CHANGE] } });
  await expect.poll(() => turn().querySelector("[data-run-preview-change]")?.textContent, PACED).toBe(CHANGE);
  // A frame samples this state before the next read.
  await frameEnd();
  give({ decision: request() });
  await expect.poll(() => workspace.server.watch.last.read).toBe(true);
  await frames(3);
  const stored = work();
  give({ timeline: [chapter(0x1), change(0x2)], run_preview: undefined, results: [proposal] });
  await expect.poll(work).toEqual(["读了 1 章", PROCESSING]);
  await frames(3);
  sampled.stop();
  const { samples } = sampled;
  // The focus of the line that went is on the line of the group that has its step.
  const focus = document.activeElement?.textContent;
  await userEvent.keyboard("{Enter}");
  await expect.poll(work).toEqual(["读了 1 章", ["读了「渡口」", "写了修改建议"], PROCESSING]);

  expect({ stored, focus, one: samples.every((sample) => sample.writing !== sample.done),
    early: samples.some((sample) => sample.writing && sample.processing),
    rows: samples.every((sample) => (sample.rows > 0) === sample.done), unexpected: workspace.server.unexpected })
    .toEqual({ stored: ["读了 1 章", WRITING], focus: "读了 1 章", one: true, early: false, rows: true, unexpected: [] });
});

it("removes the line of a call that StoryOS refuses, with no step, also after an earlier Proposal", async () => {
  const { give } = await sent();
  give({ run_preview: { change_texts: [CHANGE] } });
  await expect.poll(work).toEqual([WRITING]);
  give({ decision: request(id(0x10e0f)), run_preview: undefined });
  await expect.poll(work).toEqual([PROCESSING]);
  give({ decision: request(), timeline: [change(0x2)], results: [proposal] });
  await expect.poll(work).toEqual(["做了 1 步", PROCESSING]);
  // With no Steering Input, StoryOS refuses each later change of the Run.
  give({ decision: changed, run_preview: { change_texts: [SECOND] } });
  await expect.poll(work).toEqual(["做了 1 步", WRITING]);
  const beside = proposalRows();
  give({ decision: request(LATER), run_preview: undefined });
  await expect.poll(work).toEqual(["做了 1 步", PROCESSING]);

  expect([beside, proposalRows()]).toEqual([1, 1]);
});

it("shows a second change after a steering input as a new closed line, and then as a second step", async () => {
  const { give } = await sent();
  give({ run_preview: { change_texts: [CHANGE] } });
  await expect.poll(line).not.toBeNull();
  line()!.click();
  await expect.poll(texts, PACED).toEqual([CHANGE]);
  // No RunStep read the input, so the open line of the change stays above its bubble, and it is one element.
  const written = line();
  const above = eachFrame(() => line() === written && work()[0] === WRITING);
  give({ timeline: [unread] });
  await expect.poll(work).toEqual([WRITING, [CHANGE], "再短一点。"]);
  await frames(3);
  above.stop();
  expect(new Set(above.samples)).toEqual(new Set([true]));
  give({ decision: request(), timeline: [change(0x2), unread], results: [proposal], run_preview: undefined });
  await expect.poll(work).toEqual(["做了 1 步", "再短一点。", PROCESSING]);
  // The first read that the page gets after the settlement already has the text of the second change.
  give({ decision: changed, timeline: [change(0x2), steering], results: [proposal],
    run_preview: { change_texts: [SECOND] } });
  await expect.poll(work).toEqual(["做了 1 步", "再短一点。", WRITING]);
  line()!.click();
  await expect.poll(texts, PACED).toEqual([SECOND]);
  give({ decision: request(LATER), timeline: [change(0x2), steering, change(0x3)], results: [proposal, revised],
    run_preview: undefined });

  await expect.poll(work).toEqual(["做了 1 步", "再短一点。", "做了 1 步", PROCESSING]);
});

it("removes the line and its text with no step when the author cancels the Run", async () => {
  const { give } = await sent();
  give({ timeline: [chapter(0x1)], run_preview: { change_texts: [CHANGE] } });
  await expect.poll(line).not.toBeNull();
  line()!.click();
  await expect.poll(texts, PACED).toEqual([CHANGE]);
  // The Server gives no Run Preview for a settled Run.
  give({ status: "cancelled", run_preview: undefined, ended_at: endedAt() });

  await expect.poll(work).toEqual(["用时 42 秒 · 读了 1 章"]);
  expect(turn().textContent).not.toContain(CHANGE.slice(0, 5));
});

it("shows the line closed after a page load, with the text at once when it opens, and then the new text at the pace",
  async () => {
    const { workspace, give } = await sent();
    give({ run_preview: { change_texts: [CHANGE.slice(0, 30)] } });
    await expect.poll(line).not.toBeNull();
    line()!.click();
    await expect.poll(texts, PACED).toEqual([CHANGE.slice(0, 30)]);
    await workspace.reload();
    await expect.poll(work).toEqual([WRITING]);
    line()!.click();
    await frameEnd();
    const opened = texts();
    await expect.poll(() => workspace.server.watch.open).toBe(1);
    const lengths = eachFrame(() => texts()?.[0]?.length ?? -1);
    give({ run_preview: { change_texts: [CHANGE] } });
    await expect.poll(texts, PACED).toEqual([CHANGE]);
    lengths.stop();

    expect(opened).toEqual([CHANGE.slice(0, 30)]);
    expect(lengths.samples.filter((length) => length > 30 && length < CHANGE.length).length).toBeGreaterThan(2);
  });

it("shows the two steps in their groups while the Run works, after its end, and after a reload", async () => {
  const { workspace, give } = await sent();
  workspace.server.routes.set(`GET ${P}/research-artifacts/${ARTIFACT}`, () => jsonResponse({ ...artifactFixture,
    project_scope: { owner_user_id: OWNER, project_id: PROJECT }, artifact: { ...artifactFixture.artifact,
      lineage: { ...artifactFixture.artifact.lineage, run_id: RUN, decision_id: recorded.decision_id } } }));
  const artifacts = () => turn().querySelectorAll("[data-assistant-research-artifact]").length;
  const first = note(0x1, "先读第一章。");
  const second = note(0x2, "把来源记下来。");
  const third = note(0x3, "改结尾。");
  give({ decision: request(recorded.decision_id), timeline: [first, chapter(0x1), second, research(0x2)],
    results: [recorded] });
  await expect.poll(work).toEqual([first.text, "读了 1 章", second.text, "做了 1 步", PROCESSING]);
  await frames(3);
  const working = artifacts();
  give({ decision: request(), timeline: [first, chapter(0x1), second, research(0x2), third, change(0x3)],
    results: [recorded, proposal] });
  await expect.poll(work)
    .toEqual([first.text, "读了 1 章", second.text, "做了 1 步", third.text, "做了 1 步", PROCESSING]);
  const later = artifacts();
  give({ ...ended(), results: [recorded, proposal, answer] });
  await expect.poll(work).toEqual(["用时 42 秒 · 读了 1 章"]);
  await expect.poll(artifacts).toBe(1);
  await workspace.reload();
  await expect.poll(work).toEqual(["用时 42 秒 · 读了 1 章"]);
  turn().querySelector<HTMLElement>("[data-assistant-steps]")!.click();
  await expect.poll(work).toEqual(["用时 42 秒 · 读了 1 章", [first.text, "读了「渡口」", second.text, "整理了研究结果",
    third.text, "写了修改建议"]]);
  const symbols = [...turn().querySelectorAll("[data-assistant-tool-uses] .work-symbol > svg")]
    .map((symbol) => symbol.getAttribute("width"));

  // The Research Artifact shows only after the end.
  expect({ artifacts: [working, later], symbols, rows: proposalRows(), unexpected: workspace.server.unexpected })
    .toEqual({ artifacts: [0, 0], symbols: ["14", "14", "14"], rows: 1, unexpected: [] });
});

it("shows the folded line with the time after a Run that only wrote a change", async () => {
  const { give } = await sent();
  give({ ...ended(), timeline: [change(0x1)], results: [proposal, answer] });

  await expect.poll(work).toEqual(["用时 42 秒 · 做了 1 步"]);
});

// The open and the close of the line are folds of the author, so they move no view.
it("takes the open and the close of the line as a fold of the author", async () => {
  const { give } = await sent();
  const long = Array(40).fill(CHANGE).join("\n");
  const fill = Array.from({ length: 30 }, (_, at) => `第 ${at + 1} 段：${SECOND}`).join("\n\n");
  give({ run_preview: { answer_text: fill, change_texts: [long] } });
  const lag = () => view().scrollHeight - view().clientHeight - view().scrollTop;
  await expect.poll(() => turn().textContent!.includes("第 30 段") && lag() < 1, { timeout: 15_000 }).toBe(true);
  await expect.poll(() => turn().querySelector("[data-run-preview-change]")?.textContent, { timeout: 15_000 }).toBe(long);
  const top = view().scrollTop;
  line()!.click();
  await expect.poll(() => document.querySelector('button[aria-label="回到底部"]')).not.toBeNull();
  await frames(3);
  const opened = view().scrollTop;
  line()!.click();
  await expect.poll(() => document.querySelector('button[aria-label="回到底部"]')).toBeNull();

  expect({ opened, closed: Math.abs(view().scrollTop - top) < 2 }).toEqual({ opened: top, closed: true });
});

// Issue 2752, row 7, after a Proposal: the Decision of the Run read stays the change, so the Run Preview gives the complete
// text as the answer (`run_preview.rs`). The text shows one time in each frame, and it does not start again.
it("shows a text with no call after a Proposal at the place of the answer, and does not start it again", async () => {
  const { workspace, give } = await sent();
  const made = { decision: changed, timeline: [change(0x2)], results: [proposal] };
  give({ ...made, run_preview: { work_notes: [CHANGE] } });
  const shownNotes = () => [...turn().querySelectorAll("[data-work-note]")].map((part) => part.textContent ?? "");
  const answers = () => [...turn().querySelectorAll(".assistant-answer")].map((part) => part.textContent ?? "");
  await expect.poll(() => shownNotes()[0]?.length ?? 0, { interval: 1 }).toBeGreaterThan(10);
  const sampled = eachFrame(() => ({ notes: shownNotes(), answers: answers(), processing: work().includes(PROCESSING) }));
  give({ run_preview: { answer_text: CHANGE } });
  await expect.poll(() => answers().length, { interval: 1 }).toBe(1);
  await frames(3);
  give({ status: "completed", ended_at: endedAt(), run_preview: undefined, results: [proposal, { ...answer, text: CHANGE }] });
  await expect.poll(() => turn().querySelector("[data-copy-answer]") !== null).toBe(true);
  await frames(3);
  sampled.stop();
  const { samples } = sampled;

  expect({ one: samples.every((sample) => sample.notes.length + sample.answers.length === 1),
    whole: samples.filter((sample) => sample.answers.length > 0).every((sample) => sample.answers[0] === CHANGE),
    processing: samples.some((sample) => sample.processing), unexpected: workspace.server.unexpected })
    .toEqual({ one: true, whole: true, processing: false, unexpected: [] });
});

import { afterAll, beforeAll, expect, it } from "vitest";
import { page } from "vitest/browser";
import { useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { sendMessage, view } from "./assistant-workspace.ts";
import { frameEnd, frames } from "./frames.ts";
import { loadWorkspaceStyles } from "./manuscript-editor-harness.ts";
import { CHAPTER } from "./scenario.ts";

// ADR 0149: the plan is the last part of a turn whose Run works, and while the view follows the end, it has one place on
// the screen (issue 2546). Each test sends a message in the workspace, and the Run Watch gives each Run read.
useArrivalWorkspace();
const { width, height } = { width: innerWidth, height: innerHeight };
const small = Object.assign(document.createElement("style"), {
  textContent: ".assistant-conversation { flex: none; height: 460px; }" });
beforeAll(async () => {
  await page.viewport(1440, 860);
  await loadWorkspaceStyles();
  document.head.append(small);
});
afterAll(async () => {
  small.remove();
  await page.viewport(width, height);
});

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const PLAN = ["通读这一章", "找出节奏的问题", "写出建议"].map((text, at) =>
  ({ text, status: at === 0 ? "completed" : at === 1 ? "in_progress" : "pending" }));
const TEXT = Array.from({ length: 14 }, (_, at) => `第 ${at + 1} 段：船夫把竹篙横过来，任船顺着水走，对岸的灯亮了又灭。`)
  .join("\n\n");
const SEARCH = { kind: "tool_use", tool_call_id: id(0x10d01), tool_use: { kind: "keyword_search", state: "done",
  query: "林舟", matches: 2 } };
const INPUT = { kind: "steering_input", steering_input: { steering_input_id: id(0x10d02), input_position: "1",
  author_message: "再短一点。" } };
const PROPOSAL = id(0x10d03);
const DECISION = id(0x10d04);
const proposal = { kind: "proposal", decision_id: DECISION, proposal_id: PROPOSAL, locations: [{ chapter_id: CHAPTER,
  manuscript_block_id: id(0x10d05), base_authoritative_revision_id: id(0x10d06), candidate_text: "林舟把铜铃攥紧。",
  explanation: "保持叙述的语气。", current: null, outcome: { kind: "opened", proposal_id: PROPOSAL,
    operation_id: id(0x10d07), revision_id: id(0x10d08), validation_receipt_id: id(0x10d09) } }] };

const turn = () => document.querySelector("[data-assistant-current-run]")!;
const plan = () => turn().querySelector("[data-assistant-plan]");
const row = () => turn().querySelector(".answer-actions");
/** The distance from the bottom of the plan to the bottom edge of the view. */
const place = () => view().getBoundingClientRect().bottom - plan()!.getBoundingClientRect().bottom;
const lag = () => view().scrollHeight - view().clientHeight - view().scrollTop;
/** Waits until the view is at the end. The spring can need more than a second for a long way. */
const atEnd = () => expect.poll(() => lag() < 1, { timeout: 10_000 }).toBe(true);
/** The free space below the last part of a conversation: 8 px of the turn and 56 px of the conversation. */
const FREE = 64;

/** Runs `sample` at each animation frame until `stop`. */
function eachFrame(sample: () => void) {
  let on = true;
  const next = () => {
    if (!on) return;
    sample();
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
  return () => { on = false; };
}

it.each([
  ["an answer text", ".assistant-answer", 18, (text: string) => ({ answer_text: text })],
  // The box of the change texts has 8 px and its border of 1 px below its text.
  ["a change text", "[data-run-preview-change]", 27, (text: string) => ({ change_texts: [text] })],
] as const)("keeps the plan at one place below %s that grows, with the text directly above it", async (_, selector, space, preview) => {
  const { give } = await sendMessage({ proposals: [{ proposalId: PROPOSAL, decisionId: DECISION }] });
  // The work with its live line, then the plan.
  give({ plan: PLAN, timeline: [SEARCH], results: [] });
  await expect.poll(() => plan()?.children.length).toBe(3);
  const before = [...turn().children].map((part) => part.className);
  give({ results: [proposal] });
  await expect.poll(() => turn().querySelector(".proposal-locations")).not.toBeNull();

  const text = () => turn().querySelector(selector);
  const places: number[] = [];
  const last: boolean[] = [];
  const stop = eachFrame(() => {
    last.push(turn().lastElementChild === plan());
    // The conversation is longer than the view, and the view follows it.
    if (view().scrollTop > 0) places.push(place());
  });
  for (let length = 60; length < TEXT.length + 60; length += 60) {
    give({ run_preview: preview(TEXT.slice(0, length)) });
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await expect.poll(() => text()?.textContent?.includes("第 14 段") === true && lag() < 1, { timeout: 10_000 }).toBe(true);
  // A steering input goes to its place in the work, and the plan stays the last part.
  give({ timeline: [SEARCH, INPUT] });
  await expect.poll(() => turn().querySelector("[data-steering-input]")).not.toBeNull();
  await frames(3);
  await atEnd();
  stop();
  const top = plan()!.getBoundingClientRect().top;

  expect(before).toEqual(["assistant-author", "assistant-work", "assistant-plan"]);
  expect(last.every(Boolean)).toBe(true);
  expect({ sampled: places.length > 60, moved: places.filter((at) => Math.abs(at - FREE) > 1) })
    .toEqual({ sampled: true, moved: [] });
  // In rest, the text or its box is 18 px above the plan, and the parts are in the order of the ticket.
  expect(Math.round(top - text()!.getBoundingClientRect().bottom)).toBe(space);
  const parts = [".assistant-work", ".proposal-locations", selector, "[data-assistant-plan]"]
    .map((part) => turn().querySelector(part)!.getBoundingClientRect().top);
  expect(parts).toEqual([...parts].sort((a, b) => a - b));
}, 30_000);

it("leaves the plan at the end of the turn when the author scrolled up, and 回到底部 goes to it", async () => {
  const { give } = await sendMessage();
  give({ plan: PLAN, run_preview: { answer_text: TEXT } });
  await expect.poll(() => turn().querySelector(".assistant-answer")?.textContent?.includes("第 14 段") === true && lag() < 1,
    { timeout: 10_000 }).toBe(true);
  view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  view().scrollTop = 0;
  const button = () => document.querySelector<HTMLButtonElement>('button[aria-label="回到底部"]');
  await expect.poll(button).not.toBeNull();
  await frames(2);
  const up = { last: turn().lastElementChild === plan(), below: place() < 0 };
  button()!.click();
  await atEnd();

  expect({ up, place: Math.round(place()) }).toEqual({ up: { last: true, below: true }, place: FREE });
});

it("follows the end of a plan that is higher than the view", async () => {
  const { give } = await sendMessage();
  // The highest plan of `update_plan` (`crates/storyos-core/src/update_plan.rs`): 12 steps of 100 characters.
  give({ plan: Array.from({ length: 12 }, () => ({ text: "长".repeat(100), status: "pending" })),
    run_preview: { answer_text: TEXT.slice(0, 40) } });
  await expect.poll(() => plan()?.children.length).toBe(12);
  await atEnd();
  expect({ higher: plan()!.getBoundingClientRect().height > view().clientHeight, place: Math.round(place()) })
    .toEqual({ higher: true, place: FREE });
});

const answer = { kind: "answer", decision_id: id(0x10d10), text: TEXT };
it.each([
  ["completed", { status: "completed", results: [answer], decision: { kind: "advisory", decision_id: answer.decision_id,
    selected: true, text: TEXT, continuation: { kind: "absent" } } }],
  ["refused", { status: "refused", decision: { kind: "execution_refused", capability: "destination_refused" } }],
  ["cancelled", { status: "cancelled" }],
  ["stopped with no result", { status: "waiting" }],
] as const)("puts the row of the turn in the place of the plan in one render when the Run %s", async (_, end) => {
  const { give } = await sendMessage();
  give({ plan: PLAN, run_preview: { answer_text: TEXT.slice(0, 80) } });
  await expect.poll(plan).not.toBeNull();
  // Each change of the page and each frame gives one state: the plan, or the row.
  const states: string[] = [];
  const record = () => {
    const state = `${plan() === null ? "" : "plan"}${row() === null ? "" : "row"}`;
    if (states.at(-1) !== state) states.push(state);
  };
  const changes = new MutationObserver(record);
  changes.observe(document.body, { childList: true, subtree: true });
  const stop = eachFrame(record);
  await frameEnd();
  give({ run_preview: undefined, ended_at: "2026-11-10T03:01:12.000Z", ...end });
  await expect.poll(row).not.toBeNull();
  await frames(10);
  stop();
  changes.disconnect();

  expect(states).toEqual(["plan", "row"]);
});

import { afterAll, beforeAll, expect, it } from "vitest";
import { page } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import { updateReducedMotion } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { seedProseRequest } from "./assistant-panel-harness.ts";
import { openWorkspace, P, RUN, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { lastInput, send, sendMessage, view } from "./assistant-workspace.ts";
import { frameEnd, frames } from "./frames.ts";
import { loadWorkspaceStyles } from "./manuscript-editor-harness.ts";
import { CHAPTER, OWNER, PROJECT } from "./scenario.ts";

// The plan is the last part of a turn whose Run works, and while the view follows the end, it has one place on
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

const answer = { kind: "answer", decision_id: id(0x10d10), text: TEXT };

const turn = () => document.querySelector("[data-assistant-current-run]")!;
const plan = () => turn().querySelector("[data-assistant-plan]");
const row = () => turn().querySelector(".answer-actions");
/** The parts of the turn, with the parts of its end element in the place of that element. */
const parts = () => [...turn().children].flatMap((part) => part.matches(".assistant-turn-end") ? [...part.children] : [part]);
const end = () => turn().querySelector(".assistant-turn-end");
/** The place above the composer where the free space of the conversation ends. The view goes behind the composer below it. */
const viewEnd = () => view().getBoundingClientRect().bottom - parseFloat(getComputedStyle(view()).scrollPaddingBottom || "0");
/** The distance from the bottom of the plan to that place. */
const place = () => viewEnd() - plan()!.getBoundingClientRect().bottom;
const lag = () => view().scrollHeight - view().clientHeight - view().scrollTop;
/** Waits until the view is at the end. The spring can need more than a second for a long way. */
const atEnd = () => expect.poll(() => lag() < 1, { timeout: 10_000 }).toBe(true);
/** The free space from the last part of a conversation to the composer dock, which has 8 px more. The same space is above the plan, so the spring of the follow has the same room for the text with a plan and with no plan. */
const FREE = 64;

const toEnd = () => document.querySelector<HTMLButtonElement>('button[aria-label="回到底部"]');
/** Moves the view to the start of the conversation, as the wheel of the author does. */
async function scrollUp() {
  view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  view().scrollTop = 0;
  await expect.poll(toEnd).not.toBeNull();
  await frames(2);
}

/** True when a press on the newest part of `text` that shows above the plan goes to the text. */
function takesPress(text: Element) {
  const box = text.getBoundingClientRect();
  const y = Math.min(box.bottom, plan()!.getBoundingClientRect().top) - 2;
  const target = document.elementFromPoint(box.left + 4, y);
  return target !== null && (text.contains(target) || target.contains(text));
}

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
  ["an answer text", ".text-blocks", (text: string) => ({ answer_text: text })],
  // The change texts are in the work. The author opens their line.
  ["an open change text", "[data-run-preview-change]", (text: string) => ({ change_texts: [text] })],
] as const)("keeps the plan at one place below %s that grows, with the text directly above it", async (_, selector, preview) => {
  const { give } = await sendMessage({ proposals: [{ proposalId: PROPOSAL, decisionId: DECISION }] });
  // The work with its live line, then the plan.
  give({ plan: PLAN, timeline: [SEARCH], results: [] });
  await expect.poll(() => plan()?.children.length).toBe(3);
  const before = parts().map((part) => part.className);
  const line = turn().querySelector(".assistant-work")!.lastElementChild!.getBoundingClientRect().bottom;
  const room = Math.round(plan()!.getBoundingClientRect().top - line);
  const change = selector === "[data-run-preview-change]";
  if (change) {
    give({ run_preview: preview(TEXT.slice(0, 20)) });
    await expect.poll(() => turn().querySelector("[data-run-preview-notice]")).not.toBeNull();
    turn().querySelector<HTMLElement>("[data-run-preview-notice]")!.click();
  } else {
    give({ results: [proposal] });
    await expect.poll(() => turn().querySelector(".proposal-locations")).not.toBeNull();
  }

  const text = () => turn().querySelector(selector);
  const places: number[] = [];
  const last: boolean[] = [];
  const pressed: boolean[] = [];
  const stop = eachFrame(() => {
    last.push(parts().at(-1) === plan());
    // The conversation is longer than the view, and the view follows it.
    if (view().scrollTop > 0) places.push(place());
    // The first frames of a text have no character yet.
    if (view().scrollTop > 0 && text()?.textContent) pressed.push(takesPress(text()!));
  });
  for (let length = 60; length < TEXT.length + 60; length += 60) {
    give({ run_preview: preview(TEXT.slice(0, length)) });
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await expect.poll(() => text()?.textContent?.includes("第 14 段") === true && lag() < 1, { timeout: 10_000 }).toBe(true);
  // A frame samples this state before the next read.
  await frameEnd();
  // A steering input goes to its place in the work, and the plan stays the last part.
  give({ timeline: [SEARCH, INPUT] });
  await expect.poll(() => turn().querySelector("[data-steering-input]")).not.toBeNull();
  await frames(3);
  await atEnd();
  await frameEnd();
  stop();
  const top = plan()!.getBoundingClientRect().top;

  expect({ before, room }).toEqual({ before: ["assistant-author", "assistant-work", "assistant-plan"], room: FREE });
  expect(last.every(Boolean)).toBe(true);
  expect({ sampled: places.length > 0, moved: places.filter((at) => Math.abs(at - FREE) > 1) })
    .toEqual({ sampled: true, moved: [] });
  // The plan takes no press from the text that shows, and a screen reader reads one list.
  expect({ sampled: pressed.length > 0, free: pressed.every(Boolean) }).toEqual({ sampled: true, free: true });
  expect(page.getByRole("list").elements().filter((list) => list.textContent === PLAN.map((step) => step.text).join("")))
    .toEqual([plan()]);
  // In rest, the last part above the plan has the free space of the end of the conversation, and the parts are in the
  // order of the ticket. No RunStep read the input, so its bubble is below the text.
  const above = "[data-steering-input]";
  expect(Math.round(top - turn().querySelector(above)!.getBoundingClientRect().bottom)).toBe(FREE);
  const tops = [".assistant-work", ...change ? [] : [".proposal-locations"], selector, above, "[data-assistant-plan]"]
    .map((part) => turn().querySelector(part)!.getBoundingClientRect().top);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
}, 30_000);

it("leaves the plan at the end of the turn when the author scrolled up, and 回到底部 goes to it", async () => {
  const { give } = await sendMessage();
  give({ plan: PLAN, run_preview: { answer_text: TEXT } });
  await expect.poll(() => turn().querySelector(".text-blocks")?.textContent?.includes("第 14 段") === true && lag() < 1,
    { timeout: 10_000 }).toBe(true);
  await scrollUp();
  const up = { last: parts().at(-1) === plan(), below: place() < 0, position: getComputedStyle(end()!).position };
  toEnd()!.click();
  await atEnd();

  expect({ up, place: Math.round(place()) }).toEqual({ up: { last: true, below: true, position: "static" }, place: FREE });
});

it("moves the plan down below a text that grows until the turn fills the view, with no part of a line behind it", async () => {
  const { give } = await sendMessage();
  give({ plan: PLAN });
  await expect.poll(plan).not.toBeNull();
  const text = () => turn().querySelector(".text-blocks");
  const rooms: number[] = [];
  const places: number[] = [];
  const stop = eachFrame(() => {
    if (view().scrollHeight > view().clientHeight || !text()?.textContent) return;
    rooms.push(Math.round(plan()!.getBoundingClientRect().top - text()!.getBoundingClientRect().bottom));
    places.push(place());
  });
  for (let length = 20; view().scrollHeight === view().clientHeight; length += 20) {
    give({ run_preview: { answer_text: TEXT.slice(0, length) } });
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await atEnd();
  await frameEnd();
  stop();

  expect({ rooms: [...new Set(rooms)], down: places.at(-1)! < places[0]!,
    up: places.filter((at, index) => index > 0 && at > places[index - 1]! + 0.5),
    above: places.every((at) => at >= FREE - 1), place: Math.round(place()) })
    .toEqual({ rooms: [FREE], down: true, up: [], above: true, place: FREE });
}, 30_000);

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

it("hides no part of a line behind the plan with reduced motion", async () => {
  await updateReducedMotion({ reducedMotion: "reduce" });
  try {
    const { give } = await sendMessage();
    give({ plan: PLAN });
    await expect.poll(plan).not.toBeNull();
    const spaces: number[] = [];
    const stop = eachFrame(() => {
      const text = turn().querySelector(".text-blocks");
      if (text !== null) spaces.push(Math.round(plan()!.getBoundingClientRect().top - text.getBoundingClientRect().bottom));
    });
    for (let length = 60; length < TEXT.length + 60; length += 60) {
      give({ run_preview: { answer_text: TEXT.slice(0, length) } });
      await frames(4);
    }
    await expect.poll(() => turn().querySelector(".text-blocks")?.textContent?.includes("第 14 段")).toBe(true);
    await frames(3);
    stop();
    expect({ scrolled: view().scrollTop > 0, spaces: [...new Set(spaces)] }).toEqual({ scrolled: true, spaces: [FREE] });
  } finally {
    await updateReducedMotion({ reducedMotion: "no-preference" });
  }
});

it("moves a Steering Input to 10 px below the top, with the plan at the end of the turn", async () => {
  const { workspace, give } = await sendMessage();
  give({ plan: PLAN, timeline: [SEARCH] });
  // The RunStep that read the input writes a long text before the reply to the input comes.
  const steer = `POST ${P}/agent-runs/${RUN}/steering-inputs`;
  workspace.server.holdAnswer(steer);
  await send("再短一点。");
  await expect.poll(() => workspace.server.isHeld(steer)).toBe(true);
  give({ timeline: [SEARCH, lastInput(workspace).read], run_preview: { answer_text: TEXT } });
  const bubble = () => turn().querySelector("[data-steering-input]");
  await expect.poll(() => turn().querySelector(".text-blocks")?.textContent?.includes("第 14 段") === true && lag() < 1,
    { timeout: 10_000 }).toBe(true);
  workspace.server.release(steer);
  await expect.poll(() => Math.round(bubble()!.getBoundingClientRect().top - view().getBoundingClientRect().top)).toBe(10);
  await frames(3);

  expect({ last: parts().at(-1) === plan(), position: getComputedStyle(end()!).position, below: place() < 0 })
    .toEqual({ last: true, position: "static", below: true });
});

// After 重新生成, the row of the turn shows its counter while the new Run works (docs/design/ui-standards.md).
it("keeps the plan directly above the row of a turn with two versions, and the two at one place", async () => {
  const [FIRST, SECOND] = [id(0x10d20), id(0x10d21)];
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  const { server } = await openWorkspace((fake) => {
    fake.assistance = true;
    fake.run = { ...agentRunFixture, project_scope: scope, run_id: SECOND, status: "claimed", decision: { kind: "absent" } };
    seedProseRequest({ scope, chapterId: CHAPTER, conversationId: agentRunFixture.conversation_id, message: "这一章的节奏对吗？",
      correlationId: id(0x10d22), idempotencyKey: id(0x10d23), runId: SECOND,
      versions: [FIRST, SECOND], history: [] });
  });
  await expect.poll(() => server.watch.open).toBe(1);
  const give = (fields: object) => {
    server.run = { ...server.run!, ...fields };
    server.watch.last.send(server.run);
  };
  give({ plan: PLAN });
  await expect.poll(plan).not.toBeNull();
  const places: number[][] = [];
  const stop = eachFrame(() => {
    if (view().scrollTop > 0) places.push([place(), viewEnd() - row()!.getBoundingClientRect().bottom]);
  });
  for (let length = 60; length < TEXT.length + 60; length += 60) {
    give({ run_preview: { answer_text: TEXT.slice(0, length) } });
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await expect.poll(() => turn().querySelector(".text-blocks")?.textContent?.includes("第 14 段") === true && lag() < 1,
    { timeout: 10_000 }).toBe(true);
  await frameEnd();
  stop();
  const order = plan()!.nextElementSibling === row() && parts().at(-1) === row();
  const counter = row()!.querySelector("[data-version-counter]")?.textContent;
  // The spring of 回到底部 moves the text behind the plan, the row, and the free space below them.
  await scrollUp();
  const text = turn().querySelector(".text-blocks")!;
  const behind: boolean[] = [];
  const shows: number[] = [];
  const stopCover = eachFrame(() => {
    const end = view().getBoundingClientRect().bottom;
    const top = plan()!.getBoundingClientRect().bottom;
    if (!view().hasAttribute("data-follows-end")) return;
    behind.push(text.getBoundingClientRect().bottom > end);
    for (let y = top + 1; y < end; y += 4) {
      if (text.contains(document.elementFromPoint(text.getBoundingClientRect().left + 4, y))) shows.push(end - y);
    }
  });
  toEnd()!.click();
  await atEnd();
  await frameEnd();
  stopCover();

  // The row is 28 px high, and it is 6 px below the plan.
  expect({ order, counter, sampled: places.length > 0,
    moved: places.filter(([list, line]) => Math.abs(list! - FREE - 34) > 1 || Math.abs(line! - FREE) > 1) })
    .toEqual({ order: true, counter: "2/2", sampled: true, moved: [] });
  expect({ behind: behind.some(Boolean), shows }).toEqual({ behind: true, shows: [] });

  // The end of the Run removes the plan and keeps the element of the row: a new or a moved element loses its focus. The
  // buttons of the row are disabled while the Run works, so the test puts the focus on the row. With no plan, the end
  // element has no look.
  const look = () => {
    const { position, backgroundColor } = getComputedStyle(end()!);
    return { position, background: backgroundColor !== "rgba(0, 0, 0, 0)", cover: getComputedStyle(end()!, "::after").content !== "none" };
  };
  const element = turn().querySelector<HTMLElement>(".answer-actions")!;
  element.tabIndex = -1;
  element.focus();
  const working = look();
  give({ run_preview: undefined, status: "completed", plan: PLAN, results: [answer], decision: { kind: "advisory",
    decision_id: answer.decision_id, selected: true, text: TEXT, continuation: { kind: "absent" } },
    ended_at: "2026-11-10T03:01:12.000Z" });
  await expect.poll(() => row()?.querySelector("[data-copy-answer]")).not.toBeNull();
  await frames(3);
  expect({ working, settled: look(), follows: view().hasAttribute("data-follows-end"), plan: plan(), same: row() === element,
    focus: document.activeElement === element }).toEqual({ working: { position: "sticky", background: true, cover: true },
    settled: { position: "static", background: false, cover: false }, follows: true, plan: null, same: true, focus: true });
}, 30_000);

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
  // The actions of the row in each frame.
  const actions: string[] = [];
  const recordFrame = () => {
    record();
    if (row() === null) return;
    const shown = [...row()!.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")).join(" ");
    if (actions.at(-1) !== shown) actions.push(shown);
  };
  const changes = new MutationObserver(record);
  changes.observe(document.body, { childList: true, subtree: true });
  const stop = eachFrame(recordFrame);
  await frameEnd();
  // The Server gives a waiting Run no end time.
  give({ run_preview: undefined, ...end.status === "waiting" ? {} : { ended_at: "2026-11-10T03:01:12.000Z" }, ...end });
  await expect.poll(row).not.toBeNull();
  await frames(10);
  stop();
  changes.disconnect();

  expect({ states, actions }).toEqual({ states: ["plan", "row"], actions: [end.status === "completed"
    ? "复制 重新生成 从这里分出新对话" : "重新生成"] });
});

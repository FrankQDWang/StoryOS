import { act, createElement } from "react";
import { expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// The question at the top of the conversation (docs/design/ui-standards.md, "Writing assistant").
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const id = (suffix: string) => `018f0000-0000-7001-8000-000000011${suffix}`;
const [EARLIER, RUN, STEERING] = [id("901"), id("902"), id("903")];
const PREFIX = `/api/v1/projects/${PROJECT}`;
const LONG_ANSWER = Array.from({ length: 30 }, (_, index) => `第 ${index + 1} 段：雨还在下，他没有走。`).join("\n\n");
const QUESTION = "这一章的节奏太快了吗？";
const EARLIER_QUESTION = "开头够稳吗？";

/** A Run with a long answer and the fields of `fields`. */
function run(runId: string, fields: object = {}) {
  return { ...agentRunFixture, project_scope: scope, run_id: runId, status: "completed",
    decision: { kind: "advisory", decision_id: id("904"), text: LONG_ANSWER, selected: true, producer_input: "[]",
      continuation: { kind: "absent" }, authoritative: false }, ...fields };
}

/**
 * The panel of `width` px in a host of 480 px, with the newest Run `current`, and an earlier exchange with a long answer
 * when `earlier` is true. `send` gives the Run Watch the next read of the newest Run.
 */
async function openPanel(current: object, { width = 390, message = QUESTION, earlier = false } = {}) {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  const earlierRun = run(EARLIER);
  seedProseRequest({ scope, chapterId: CHAPTER, conversationId: agentRunFixture.conversation_id, message,
    correlationId: id("905"), idempotencyKey: id("906"), snapshotId: id("907"), runId: RUN,
    history: earlier ? [{ requestId: id("908"), chapterId: CHAPTER, conversationId: agentRunFixture.conversation_id,
      runId: EARLIER, run: earlierRun, message: EARLIER_QUESTION, status: "completed", result: LONG_ANSWER }] : [] });
  const watch = runWatchFake();
  const routes: Record<string, (init: RequestInit | undefined) => Promise<Response>> = {
    [`GET ${PREFIX}/assistance`]: async () => jsonResponse({ ...assistanceFixture, project_scope: scope }),
    [`GET ${PREFIX}/skills`]: async () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }),
    [`GET ${PREFIX}/agent-runs/${RUN}`]: async () => jsonResponse(current),
    [`GET ${PREFIX}/agent-runs/${RUN}/watch`]: async (init) => watch.answer(init),
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/research-sources")) return jsonResponse({ code: "not_found" }, 404);
    const route = routes[`${init?.method ?? "GET"} ${path}`];
    if (route === undefined) throw new Error(`Unexpected request ${path}`);
    return route(init);
  };
  const panel = openPanelHost();
  Object.assign(panel.host.style, { width: `${width}px`, height: "480px" });
  await act(async () => {
    panel.root.render(createElement(WritingAssistantPanel, { collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto } }));
  });
  const view = () => panel.host.querySelector<HTMLElement>(".assistant-conversation")!;
  const pin = () => panel.host.querySelector<HTMLElement>("[data-question-pin]")!;
  const top = () => view().getBoundingClientRect().top;
  return {
    view, pin, watch,
    bubbles: () => [...panel.host.querySelectorAll<HTMLElement>("[data-question]")],
    /** Puts the top of `element` at `offset` px below the top of the view, and waits for the scroll event. */
    place: async (element: Element, offset: number) => {
      // A place that the view already has sends no scroll event.
      const scrolled = new Promise((resolve) => {
        view().addEventListener("scroll", resolve, { once: true });
        setTimeout(resolve, 500);
      });
      view().scrollTop += element.getBoundingClientRect().top - top() - offset;
      await scrolled;
    },
    /** The pin: its text, its place from the top of the view, and its parts. */
    shown: () => {
      const bubble = pin().querySelector("p")!;
      const band = pin().firstElementChild!.getBoundingClientRect();
      return { hidden: pin().hidden, text: bubble.textContent, label: pin().getAttribute("aria-hidden"),
        bubbleTop: bubble.getBoundingClientRect().top - top(), bubbleHeight: bubble.getBoundingClientRect().height,
        cut: bubble.scrollHeight > bubble.clientHeight, bandBottom: band.bottom - top() };
    },
    /** The place of `element` from the top of the view. */
    at: (element: Element) => element.getBoundingClientRect().top - top(),
    close: async () => {
      await panel.close();
      styles.remove();
    },
  };
}

/** The texts of the page that a screen reader reads: each text that no `aria-hidden` part has. */
function readTexts(text: string) {
  return [...document.querySelectorAll("p")].filter((line) => line.textContent === text
    && line.closest("[aria-hidden=true]") === null).length;
}

it("shows the question when its bubble goes above the pin, and keeps it while its answer scrolls under it", async () => {
  const panel = await openPanel(run(RUN), { earlier: true });
  try {
    await expect.poll(() => panel.bubbles().length).toBe(2);
    await expect.poll(() => panel.view().querySelectorAll(".assistant-answer").length).toBe(2);
    const [earlierBubble, bubble] = panel.bubbles();
    // At the top of the conversation, the first bubble is in the view, and no pin shows.
    await panel.place(earlierBubble!, 11);
    const before = panel.shown().hidden;
    // The pin shows when the top of the bubble is 1 px above its place, on that bubble, and its edge ends before the
    // first line of the answer.
    await panel.place(earlierBubble!, 9);
    const first = { ...panel.shown(), bubble: panel.at(earlierBubble!),
      answer: panel.at(panel.view().querySelector(".assistant-answer")!) };
    // In the answer, the pin stays at the top.
    await panel.place(earlierBubble!, -300);
    const middle = panel.shown();
    // The end of the earlier exchange pushes the pin up.
    const end = panel.view().querySelector<HTMLElement>("[data-assistant-history-run]")!;
    await panel.place(end, 30 - end.getBoundingClientRect().height);
    const pushed = { ...panel.shown(), end: panel.at(end) + end.getBoundingClientRect().height };
    // The next question shows when its own bubble goes above the pin.
    await panel.place(bubble!, 5);
    const next = panel.shown();
    expect({ before, first: { hidden: first.hidden, text: first.text, label: first.label,
      covers: Math.abs(first.bubbleTop - first.bubble) <= 1, free: first.bandBottom + 4 <= first.answer },
    middle: [middle.hidden, middle.text, Math.round(middle.bubbleTop)],
    pushed: [pushed.hidden, pushed.bandBottom <= pushed.end + 1, pushed.bubbleTop < 10],
    next: [next.hidden, next.text], read: [readTexts(EARLIER_QUESTION), readTexts(QUESTION)] }).toEqual({
      before: true, first: { hidden: false, text: EARLIER_QUESTION, label: "true", covers: true, free: true },
      middle: [false, EARLIER_QUESTION, 10], pushed: [false, true, true], next: [false, QUESTION], read: [1, 1],
    });
  } finally {
    await panel.close();
  }
});

it("shows a steering input at the top after its bubble goes above the pin, and a screen reader reads it once",
  async () => {
    const steered = run(RUN, { steering_inputs: [{ steering_input_id: STEERING, input_position: "1",
      author_message: "更短一些。", input_snapshot_id: null, model_attempt_id: null }] });
    const panel = await openPanel(steered);
    try {
      await expect.poll(() => panel.bubbles().length).toBe(2);
      const [, steering] = panel.bubbles();
      await panel.place(steering!, 20);
      const question = panel.shown();
      await panel.place(steering!, 9);
      const shown = panel.shown();
      expect({ question: [question.hidden, question.text], steering: [shown.hidden, shown.text],
        covers: Math.abs(shown.bubbleTop - panel.at(steering!)) <= 1, read: [readTexts(QUESTION), readTexts("更短一些。")] })
        .toEqual({ question: [false, QUESTION], steering: [false, "更短一些。"], covers: true, read: [1, 1] });
    } finally {
      await panel.close();
    }
  });

it("cuts a long question at 3 lines in a panel of the smallest width, and keeps the first line of the answer free",
  async () => {
    const long = "这一段写得太满，".repeat(30);
    const panel = await openPanel(run(RUN), { width: 340, message: long });
    try {
      await expect.poll(() => panel.view().querySelector(".assistant-answer")).not.toBeNull();
      const [bubble] = panel.bubbles();
      await panel.place(bubble!, 9);
      const first = { ...panel.shown(), answer: panel.at(panel.view().querySelector(".assistant-answer")!) };
      await panel.place(bubble!, -bubble!.getBoundingClientRect().height);
      const later = panel.shown();
      expect({ first: [first.hidden, first.text === long, first.bandBottom + 4 <= first.answer],
        later: [later.hidden, later.cut, later.bubbleHeight] })
        .toEqual({ first: [false, true, true], later: [false, true, 3 * 22 + 16] });
    } finally {
      await panel.close();
    }
  });

it("keeps the question at the top while the answer streams in, at the end of the conversation", async () => {
  const preview = (count: number) => run(RUN, { status: "claimed", decision: { kind: "absent" },
    run_preview: { answer_text: LONG_ANSWER.split("\n\n").slice(0, count).join("\n\n"), change_texts: [] } });
  const panel = await openPanel(preview(4));
  try {
    await expect.poll(() => panel.watch.watches.length).toBe(1);
    const short = panel.shown().hidden;
    await act(async () => { panel.watch.last.send(preview(30)); });
    await expect.poll(() => panel.view().querySelector(".assistant-run-preview-answer")?.textContent?.includes("第 30 段"))
      .toBe(true);
    // The view follows the end of the answer, and the question stays at the top.
    await expect.poll(() => {
      const view = panel.view();
      return [view.scrollHeight - view.scrollTop - view.clientHeight < 2, panel.shown().hidden, panel.shown().text];
    }).toEqual([true, false, QUESTION]);
    expect({ short, read: readTexts(QUESTION) }).toEqual({ short: true, read: 1 });
  } finally {
    await panel.close();
  }
});

it("keeps the line 做了 N 步 at its place when the author opens it at the end of the conversation", async () => {
  const uses = Array.from({ length: 6 }, (_, index) => ({ kind: "keyword_search", state: "done", query: `雨${index}`,
    matches: 1 }));
  // The short answer fits in the view, and the open list does not, so the view is at its end at the click.
  const short = run(RUN, { tool_uses: uses, decision: { ...run(RUN).decision, text: "雨还在下。" } });
  const panel = await openPanel(short);
  try {
    await expect.poll(() => panel.view().querySelector("[data-assistant-steps]")).not.toBeNull();
    const view = panel.view();
    const line = view.querySelector<HTMLButtonElement>("[data-assistant-steps]")!;
    const before = { at: panel.at(line), scrolls: view.scrollHeight > view.clientHeight };
    await act(async () => line.click());
    await new Promise(requestAnimationFrame);
    expect({ before: before.scrolls, open: line.getAttribute("aria-expanded"), moved: panel.at(line) - before.at,
      scrolls: view.scrollHeight > view.clientHeight }).toEqual({ before: false, open: "true", moved: 0, scrolls: true });
  } finally {
    await panel.close();
  }
});

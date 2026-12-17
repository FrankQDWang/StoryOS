import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import { PIN_TOP } from "../../src/question-pin.tsx";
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
const STEER_TEXT = "更短一些。";
/** A question of more than 3 lines in each panel width of the tests. */
const LONG_QUESTION = "这一段写得太满，".repeat(30);
/** The edge below the band of the copy. */
const EDGE = 4;

/** A Run with a long answer and the fields of `fields`. */
function run(runId: string, fields: object = {}) {
  return { ...agentRunFixture, project_scope: scope, run_id: runId, status: "completed",
    decision: { kind: "advisory", decision_id: id("904"), text: LONG_ANSWER, selected: true, producer_input: "[]",
      continuation: { kind: "absent" }, authoritative: false }, ...fields };
}

/** A completed Run with one steering input. */
const steered = () => run(RUN, { steering_inputs: [{ steering_input_id: STEERING, input_position: "1",
  author_message: STEER_TEXT, input_snapshot_id: null, model_attempt_id: null }] });

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
});

/**
 * The panel of `width` px in a host of 480 px, with the newest Run `current`, and an earlier exchange with a long answer
 * when `earlier` is true. `labels` gives the steering input its labels. The fake serves only the exact routes of the
 * test and records each other request; the record is empty at the end.
 */
async function openPanel(current: object, { width = 390, message = QUESTION, earlier = false, labels = false } = {}) {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  const earlierRun = run(EARLIER);
  seedProseRequest({ scope, chapterId: CHAPTER, conversationId: agentRunFixture.conversation_id, message,
    correlationId: id("905"), idempotencyKey: id("906"), snapshotId: id("907"), runId: RUN,
    guidance: labels ? [{ steeringInputId: STEERING, labels: ["第一章 · 第 2 段"], references: [] }] : undefined,
    history: earlier ? [{ requestId: id("908"), chapterId: CHAPTER, conversationId: agentRunFixture.conversation_id,
      runId: EARLIER, run: earlierRun, message: EARLIER_QUESTION, status: "completed", result: LONG_ANSWER }] : [] });
  const watch = runWatchFake();
  const sources = (runId: string) => async () => jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: runId,
    snapshots: [], gaps: [], unknown_calls: [] });
  const routes: Record<string, (init: RequestInit | undefined) => Promise<Response>> = {
    [`GET ${PREFIX}/assistance`]: async () => jsonResponse({ ...assistanceFixture, project_scope: scope }),
    [`GET ${PREFIX}/skills`]: async () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }),
    [`GET ${PREFIX}/agent-runs/${RUN}`]: async () => jsonResponse(current),
    [`GET ${PREFIX}/agent-runs/${RUN}/watch`]: async (init) => watch.answer(init),
    [`GET ${PREFIX}/agent-runs/${RUN}/research-sources`]: sources(RUN),
    [`GET ${PREFIX}/agent-runs/${EARLIER}/research-sources`]: sources(EARLIER),
  };
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const answer = routes[route];
    if (answer === undefined) {
      unexpected.push(route);
      throw new TypeError(`unexpected request ${route}`);
    }
    return answer(init);
  };
  const panel = openPanelHost();
  Object.assign(panel.host.style, { width: `${width}px`, height: "480px" });
  closers.push(async () => {
    await panel.close();
    styles.remove();
    expect({ unexpected, open: watch.open }).toEqual({ unexpected: [], open: 0 });
  });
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
    authors: () => [...panel.host.querySelectorAll<HTMLElement>(".assistant-author")],
    /** Puts the top of `element` at `offset` px below the top of the view, and waits for the scroll event. */
    place: async (element: Element, offset: number) => {
      const before = view().scrollTop;
      const scrolled = new Promise((resolve) => { view().addEventListener("scroll", resolve, { once: true }); });
      view().scrollTop += element.getBoundingClientRect().top - top() - offset;
      // A place that the view already has sends no scroll event.
      if (view().scrollTop !== before) await scrolled;
    },
    /** The copy: its text, its place from the top of the view, and its parts. */
    shown: () => {
      const bubble = pin().querySelector("p")!;
      const text = bubble.querySelector("span")!;
      const band = pin().firstElementChild!.getBoundingClientRect();
      return { hidden: pin().hidden, text: bubble.textContent, label: pin().getAttribute("aria-hidden"),
        bubbleTop: bubble.getBoundingClientRect().top - top(), bubbleHeight: bubble.getBoundingClientRect().height,
        bubbleBottom: bubble.getBoundingClientRect().bottom - top(),
        textBottom: text.getBoundingClientRect().bottom - top(),
        cut: text.scrollHeight > text.clientHeight, bandBottom: band.bottom - top(),
        bandMiddle: [band.left + band.width / 2, band.top + band.height / 2] as const };
    },
    /** The place of `element` from the top of the view. */
    at: (element: Element) => element.getBoundingClientRect().top - top(),
  };
}

/** The texts of the page that a screen reader reads: each text that no `aria-hidden` part has. */
function readTexts(text: string) {
  return [...document.querySelectorAll("p")].filter((line) => line.textContent === text
    && line.closest("[aria-hidden=true]") === null).length;
}

it("shows the question when its bubble goes above the copy, keeps it while its answer scrolls under it, and has no text when hidden",
  async () => {
    const panel = await openPanel(run(RUN), { earlier: true });
    await expect.poll(() => panel.view().querySelectorAll(".assistant-answer").length).toBe(2);
    const [earlierBubble, bubble] = panel.bubbles();
    // At the top of the conversation, the first bubble is in the view, and no copy shows.
    await panel.place(earlierBubble!, PIN_TOP + 1);
    const before = panel.shown();
    // The copy shows when the top of the bubble is 1 px above its place, on that bubble, and its edge ends before the
    // first line of the answer.
    await panel.place(earlierBubble!, PIN_TOP - 1);
    const first = { ...panel.shown(), bubble: panel.at(earlierBubble!),
      answer: panel.at(panel.view().querySelector(".assistant-answer")!) };
    // In the answer, the copy stays at the top.
    await panel.place(earlierBubble!, -300);
    const middle = panel.shown();
    // The end of the earlier exchange pushes the copy up.
    const end = panel.view().querySelector<HTMLElement>("[data-assistant-history-run]")!;
    await panel.place(end, 30 - end.getBoundingClientRect().height);
    const pushed = { ...panel.shown(), end: panel.at(end) + end.getBoundingClientRect().height };
    // The next question shows when its own bubble goes above the copy.
    await panel.place(bubble!, 5);
    const next = panel.shown();
    // Back at the top, the hidden copy has no text.
    await panel.place(earlierBubble!, PIN_TOP + 1);
    const back = panel.shown();
    expect({ before: [before.hidden, before.text], first: { hidden: first.hidden, text: first.text, label: first.label,
      covers: Math.abs(first.bubbleTop - first.bubble) <= 1, free: first.bandBottom + EDGE <= first.answer },
    middle: [middle.hidden, middle.text, Math.round(middle.bubbleTop)],
    pushed: [pushed.hidden, pushed.bandBottom + EDGE <= pushed.end + 1, pushed.bubbleTop < PIN_TOP],
    next: [next.hidden, next.text], back: [back.hidden, back.text],
    read: [readTexts(EARLIER_QUESTION), readTexts(QUESTION)] }).toEqual({
      before: [true, ""], first: { hidden: false, text: EARLIER_QUESTION, label: "true", covers: true, free: true },
      middle: [false, EARLIER_QUESTION, PIN_TOP], pushed: [false, true, true], next: [false, QUESTION],
      back: [true, ""], read: [1, 1],
    });
  });

it.each([
  ["no labels", false],
  ["labels", true],
] as const)("keeps a steering input with %s free at the place of its reveal, and then shows it at the same place",
  async (_, labels) => {
    const panel = await openPanel(steered(), { labels });
    await expect.poll(() => panel.view().querySelector(".assistant-answer")).not.toBeNull();
    const [, steering] = panel.authors();
    const steeringBubble = steering!.querySelector("[data-question]")!;
    // The panel puts a steering input that comes in at the place of the copy (`reveal`).
    await panel.place(steering!, PIN_TOP);
    const revealed = { ...panel.shown(), author: panel.at(steering!), bubble: panel.at(steeringBubble) };
    // 1 px later, the copy of the steering input covers its bubble, so the text does not move.
    await panel.place(steeringBubble, PIN_TOP - 1);
    const shown = panel.shown();
    expect({ question: [revealed.text, revealed.bandBottom + EDGE <= revealed.author + 1],
      steering: [shown.hidden, shown.text, Math.abs(shown.bubbleTop - panel.at(steeringBubble)) <= 1],
      read: [readTexts(QUESTION), readTexts(STEER_TEXT)] })
      .toEqual({ question: [QUESTION, true], steering: [false, STEER_TEXT, true], read: [1, 1] });
  });

it("pushes a question of 3 lines up at a short steering input, and keeps the first line of the answer free", async () => {
  const panel = await openPanel(steered(), { message: LONG_QUESTION });
  await expect.poll(() => panel.view().querySelector(".assistant-answer")).not.toBeNull();
  const [question, steering] = panel.authors();
  // The long question is at the top, and the steering input comes up to it.
  await panel.place(question!.querySelector("[data-question]")!, PIN_TOP - 1);
  const long = panel.shown();
  await panel.place(steering!, long.bandBottom + 2);
  const pushed = { ...panel.shown(), steering: panel.at(steering!) };
  // The short steering input at the top keeps the first line of the answer free.
  const steeringBubble = steering!.querySelector("[data-question]")!;
  await panel.place(steeringBubble, PIN_TOP - 1);
  const short = { ...panel.shown(), answer: panel.at(panel.view().querySelector(".assistant-answer")!) };
  expect({ long: [long.text === LONG_QUESTION, long.cut],
    pushed: [pushed.text === LONG_QUESTION, pushed.bandBottom + EDGE <= pushed.steering + 1],
    short: [short.text, short.bandBottom + EDGE <= short.answer + 1] })
    .toEqual({ long: [true, true], pushed: [true, true], short: [STEER_TEXT, true] });
});

it("cuts a long question at 3 lines in a panel of the smallest width, with no fourth line in its padding", async () => {
  const panel = await openPanel(run(RUN), { width: 340, message: LONG_QUESTION });
  await expect.poll(() => panel.view().querySelector(".assistant-answer")).not.toBeNull();
  const [bubble] = panel.bubbles();
  await panel.place(bubble!, PIN_TOP - 1);
  const first = { ...panel.shown(), answer: panel.at(panel.view().querySelector(".assistant-answer")!) };
  await panel.place(bubble!, -bubble!.getBoundingClientRect().height);
  const later = panel.shown();
  // The text of 3 lines ends where the padding of the bubble starts.
  expect({ first: [first.hidden, first.text === LONG_QUESTION, first.bandBottom + EDGE <= first.answer],
    later: [later.hidden, later.cut, later.bubbleHeight, Math.round(later.bubbleBottom - later.textBottom)] })
    .toEqual({ first: [false, true, true], later: [false, true, 3 * 22 + 16, 8] });
});

it("takes a press on the band, so no control under it gets one, and the wheel still scrolls the conversation",
  async () => {
    const panel = await openPanel(run(RUN));
    await expect.poll(() => panel.view().querySelector(".assistant-answer")).not.toBeNull();
    await panel.place(panel.bubbles()[0]!, -200);
    const [x, y] = panel.shown().bandMiddle;
    const target = document.elementFromPoint(x, y);
    expect({ shown: panel.shown().hidden, inPin: panel.pin().contains(target), inView: panel.view().contains(target) })
      .toEqual({ shown: false, inPin: true, inView: true });
  });

it("keeps the question at the top while the answer streams in, at the end of the conversation", async () => {
  const preview = (count: number) => run(RUN, { status: "claimed", decision: { kind: "absent" },
    run_preview: { answer_text: LONG_ANSWER.split("\n\n").slice(0, count).join("\n\n"), change_texts: [] } });
  const panel = await openPanel(preview(4));
  await expect.poll(() => panel.watch.watches.length).toBe(1);
  const short = panel.shown().hidden;
  await act(async () => { panel.watch.last.send(preview(30)); });
  // The view follows the end of the answer, and the question stays at the top.
  await expect.poll(() => {
    const view = panel.view();
    return [view.querySelector(".assistant-run-preview-answer")?.textContent?.includes("第 30 段"),
      view.scrollHeight - view.scrollTop - view.clientHeight < 2, panel.shown().hidden, panel.shown().text];
  }).toEqual([true, true, false, QUESTION]);
  expect({ short, read: readTexts(QUESTION) }).toEqual({ short: true, read: 1 });
  await act(async () => { panel.watch.last.end(); });
});

it("places the copy and the edge above the composer again when an open fold makes the content higher", async () => {
  const uses = Array.from({ length: 12 }, (_, index) => ({ kind: "keyword_search", state: "done", query: `雨${index}`,
    matches: 1 }));
  // The short answer fits in the view, and the open list does not.
  const short = run(RUN, { tool_uses: uses, decision: { ...run(RUN).decision, text: "雨还在下。" } });
  const panel = await openPanel(short);
  await expect.poll(() => panel.view().querySelector("[data-assistant-steps]")).not.toBeNull();
  const view = panel.view();
  const more = () => view.closest("[data-conversation-more]")?.getAttribute("data-conversation-more") === "true";
  const line = view.querySelector<HTMLButtonElement>("[data-assistant-steps]")!;
  const before = { at: panel.at(line), scrolls: view.scrollHeight > view.clientHeight, more: more() };
  await act(async () => line.click());
  // The open fold does not move the view, and the edge above the composer shows, as more content is below the view.
  await expect.poll(more).toBe(true);
  const moved = Math.round(panel.at(line) - before.at);
  // A scroll then shows the copy of the question.
  await panel.place(panel.bubbles()[0]!, PIN_TOP - 1);
  expect({ before, open: line.getAttribute("aria-expanded"), moved,
    scrolls: view.scrollHeight > view.clientHeight, pin: [panel.shown().hidden, panel.shown().text] })
    .toEqual({ before: { at: before.at, scrolls: false, more: false }, open: "true", moved: 0, scrolls: true,
      pin: [false, QUESTION] });
});

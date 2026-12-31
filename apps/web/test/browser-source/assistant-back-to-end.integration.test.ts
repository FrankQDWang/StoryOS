import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { updateReducedMotion } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { RUN, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { messageField as field, send, sendMessage, view } from "./assistant-workspace.ts";
import { frameEnd, frames } from "./frames.ts";

// The follow is on only while the view is at the end of the conversation or a move to the end runs. The
// button 回到底部 shows while the follow is off and the end is 2 px or more below the view.
useArrivalWorkspace();
const WIDTH = 1440;
const HEIGHT = 860;
const { width, height } = { width: innerWidth, height: innerHeight };
beforeAll(async () => { await page.viewport(WIDTH, HEIGHT); });
afterAll(async () => { await page.viewport(width, height); });
// The workspace of the harness has no styles. The follow needs the size and the free space of the panel. The style
// `viewSize` sets the height of the view for a test that needs a content of nearly the height of the view.
const viewSize = document.createElement("style");
let loopErrors: string[] = [];
const recordLoop = (event: ErrorEvent) => {
  if (event.message.includes("ResizeObserver loop")) loopErrors.push(event.message);
};
beforeEach(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  viewSize.textContent = "";
  document.head.append(styles, viewSize);
  await loaded;
  loopErrors = [];
  addEventListener("error", recordLoop);
  return () => {
    removeEventListener("error", recordLoop);
    styles.remove();
    viewSize.remove();
  };
});
afterEach(async () => { await page.viewport(WIDTH, HEIGHT); });

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const NEXT_RUN = id(0x10c01);
const PARAGRAPHS = 40;
const TEXT = Array.from({ length: PARAGRAPHS }, (_, at) => `第 ${at + 1} 段：船夫把竹篙横过来，任船顺着水走，对岸的灯亮了又灭。`)
  .join("\n\n");
/** The first `count` paragraphs of TEXT. */
const paragraphs = (count: number) => TEXT.split("\n\n").slice(0, count).join("\n\n");
const preview = (text: string) => ({ run_preview: { answer_text: text } });
const answer = { kind: "answer", decision_id: id(0x10c02), text: TEXT };
const settled = { status: "completed", run_preview: undefined, results: [answer], decision: { kind: "advisory",
  decision_id: answer.decision_id, selected: true, text: TEXT, continuation: { kind: "absent" } } };
// Six done searches of one RunStep: one group with six lines when it is open.
// One done web search with four search results: a step with sources.
const SEARCH = { timeline: [{ kind: "tool_use", tool_call_id: id(0x10c20), tool_use: { kind: "web_search", state: "done",
  query: "宋代渡船", sources: [1, 2, 3, 4].map((at) => ({ url: `https://example.com/${at}`, title: `渡船 ${at}` })) } }] };
const WORK = { timeline: [1, 2, 3, 4, 5, 6].map((key) => ({ kind: "tool_use", tool_call_id: id(0x10c10 + key),
  tool_use: { kind: "keyword_search", state: "done", query: "林舟", matches: key } })) };

const button = () => document.querySelector<HTMLButtonElement>('button[aria-label="回到底部"]');
const shown = () => button()?.checkVisibility() === true;
const toEnd = () => view().scrollHeight - view().clientHeight - view().scrollTop;
/** The 复制 button of the answer of the current turn. */
const copy = () => document.querySelector<HTMLButtonElement>("[data-assistant-current-run] [data-copy-answer]");
/** The group line of the work of the current turn. */
const groupLine = () => document.querySelector<HTMLButtonElement>("[data-assistant-current-run] .assistant-steps > button")!;

/** Records each frame in which the button shows, until `stop`. */
function sampleButton() {
  let seen = false;
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    seen ||= shown();
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  return () => {
    sampling = false;
    return seen;
  };
}

/** True when the panel shows the whole of the first `count` paragraphs. */
const showsAll = (count: number) => view().textContent!.includes(TEXT.split("\n\n")[count - 1]!);

/** Waits until the content of the view has had no change for 300 ms: the paced text changes it after its last letter. */
async function quiet() {
  let last = performance.now();
  const changed = new MutationObserver(() => { last = performance.now(); });
  changed.observe(view(), { childList: true, subtree: true, characterData: true, attributes: true });
  await expect.poll(() => performance.now() - last > 300, { timeout: 5000 }).toBe(true);
  changed.disconnect();
}

/** Gives the first `count` paragraphs and waits until the panel shows them all with the view at the end. */
async function showParagraphs(give: (fields: object) => void, count: number, fields: object = {}) {
  give({ ...fields, ...preview(paragraphs(count)) });
  await expect.poll(() => showsAll(count) && toEnd() < 1, { timeout: 15_000 }).toBe(true);
  await quiet();
}

/** A move of the author up to the top of the view, and the button that shows after it. */
async function moveUp() {
  view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  view().scrollTop = 0;
  await expect.poll(shown).toBe(true);
}

/** Sets the height of the view to the height of its content and `more` px. */
async function fitView(more: number) {
  viewSize.textContent = ".assistant-conversation { flex: none; height: 1px; }";
  const content = view().scrollHeight;
  viewSize.textContent = `.assistant-conversation { flex: none; height: ${content + more}px; }`;
  await expect.poll(() => view().clientHeight).toBe(content + more);
  // The observer of the size gives the new size of the view before a later change of the test.
  await frames(2);
}

it("shows no button while the view follows a growing text, and shows it after a move up until the end", async () => {
  const { give } = await sendMessage();
  const sampled = sampleButton();
  // The view follows a text that grows, also while the spring is behind the end.
  for (const count of [6, 14, 24]) await showParagraphs(give, count);
  const seen = sampled();
  await moveUp();
  // The text grows below the view, and the button stays.
  give(preview(TEXT));
  await expect.poll(() => showsAll(PARAGRAPHS), { timeout: 15_000 }).toBe(true);
  const stays = shown();
  // A move of the author back to the end starts the follow, and the button goes.
  view().scrollTop = view().scrollHeight;
  await expect.poll(shown).toBe(false);

  expect({ seen, stays, loopErrors }).toEqual({ seen: false, stays: true, loopErrors: [] });
});

it("moves the view to the end smoothly at a click and follows the next text", async () => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  await moveUp();
  const places: number[] = [];
  button()!.click();
  const sampled = sampleButton();
  for (let frame = 0; frame < 40 && toEnd() >= 1; frame++) {
    await frameEnd();
    places.push(Math.round(view().scrollTop));
  }
  const height = view().scrollHeight;
  await showParagraphs(give, PARAGRAPHS);

  // The spring passes places between the top and the end, and the view follows the text that the click did not show.
  expect({ steps: places.filter((top) => top > 0).length > 2, grew: view().scrollHeight > height, seen: sampled(),
    loopErrors }).toEqual({ steps: true, grew: true, seen: false, loopErrors: [] });
});

it("moves the view to the end at once with reduced motion", async () => {
  await updateReducedMotion({ reducedMotion: "reduce" });
  try {
    const { give } = await sendMessage();
    await showParagraphs(give, 24);
    await moveUp();
    button()!.click();

    expect(Math.round(toEnd())).toBe(0);
  } finally {
    await updateReducedMotion({ reducedMotion: "no-preference" });
  }
});

it.each(["{Enter}", " "])("has a name, comes before the composer for the keyboard, and gives the focus to the message field"
  + " after the key %s", async (key) => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  await moveUp();
  field().focus();
  await userEvent.tab({ shift: true });
  const reached = document.activeElement === page.getByRole("button", { name: "回到底部" }).query();
  await userEvent.keyboard(key);
  await expect.poll(() => toEnd()).toBeLessThan(2);
  await expect.poll(shown).toBe(false);

  expect({ reached, focus: document.activeElement === field(), loopErrors })
    .toEqual({ reached: true, focus: true, loopErrors: [] });
});

it("gives the focus to the message field when the button goes at a move of the author to the end", async () => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  await moveUp();
  button()!.focus();
  view().scrollTop = view().scrollHeight;
  await expect.poll(shown).toBe(false);

  expect(document.activeElement === field()).toBe(true);
});

it.each([
  ["a taller window that shows the end, with the view at the top", "taller", true],
  ["a shorter window, with the follow on", "shorter", false],
  ["a composer that grows, with the follow on", "composer", false],
  ["a shorter window, with the view at the top", "shorter", true],
  ["a composer that grows, with the view at the top", "composer", true],
] as const)("reads the rule again at %s", async (_, change, up) => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  if (up) await moveUp();
  const before = view().offsetHeight;
  if (change === "taller") {
    await page.viewport(WIDTH, HEIGHT + view().scrollHeight - view().clientHeight + 40);
  } else if (change === "shorter") {
    await page.viewport(WIDTH, HEIGHT - 160);
  } else {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), "一\n二\n三\n四\n五\n六");
    field().dispatchEvent(new Event("input", { bubbles: true }));
  }
  await expect.poll(() => view().offsetHeight).not.toBe(before);
  // With the follow on, the view goes to the end at once. With the follow off, the view does not move, and the button
  // shows while the end is below.
  const below = up && change !== "taller";
  await expect.poll(() => ({ shown: shown(), end: toEnd() < 2 })).toEqual({ shown: below, end: !below });
  await frames(3);

  expect({ shown: shown(), end: toEnd() < 2, top: up ? view().scrollTop : 0, loopErrors })
    .toEqual({ shown: below, end: !below, top: 0, loopErrors: [] });
});

it.each([
  ["a group that opens, with the follow on", "opens", 2, false],
  ["a group that closes and shows the end, with the view at the top", "closes", 2, true],
  ["a group that opens, with the view at the top", "opens", 24, true],
  ["a group that closes, with the end below the view at the top", "closes", 24, true],
] as const)("reads the rule again at %s", async (_, change, count, up) => {
  const { give } = await sendMessage();
  await showParagraphs(give, count, WORK);
  // With 2 paragraphs, the content fills the view with the group closed, and is higher than the view with the group
  // open.
  if (count === 2) await fitView(4);
  if (change === "closes") {
    groupLine().click();
    await expect.poll(() => groupLine().getAttribute("aria-expanded")).toBe("true");
  }
  if (up) {
    view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    view().scrollTop = 0;
    await frames(2);
  }
  const before = { shown: shown(), top: view().scrollTop };
  groupLine().click();
  // The fold moves no view. The follow goes off when the end goes below, and on when the end comes into the view.
  const below = !(change === "closes" && count === 2);
  await expect.poll(() => groupLine().getAttribute("aria-expanded") === String(change === "opens") && shown() === below)
    .toBe(true);
  await frames(3);

  expect({ before, shown: shown(), top: view().scrollTop, loopErrors })
    .toEqual({ before: { shown: up, top: before.top }, shown: below, top: before.top, loopErrors: [] });
});

it("closes a group with the follow on, and the view stays at the end with no button", async () => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24, WORK);
  groupLine().click();
  await expect.poll(shown).toBe(true);
  button()!.click();
  await expect.poll(() => !shown() && toEnd() < 1).toBe(true);
  groupLine().click();
  await expect.poll(() => groupLine().getAttribute("aria-expanded")).toBe("false");
  await frames(3);

  expect({ shown: shown(), end: toEnd() < 2, loopErrors }).toEqual({ shown: false, end: true, loopErrors: [] });
});

it("turns the follow off at a step with sources that opens, with the follow on", async () => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24, SEARCH);
  groupLine().click();
  await expect.poll(shown).toBe(true);
  button()!.click();
  await expect.poll(() => !shown() && toEnd() < 1).toBe(true);
  const step = document.querySelector<HTMLButtonElement>("[data-assistant-current-run] .work-step-opens > button")!;
  const top = view().scrollTop;
  step.click();
  await expect.poll(shown).toBe(true);
  await frames(3);

  expect({ top: view().scrollTop, shown: shown(), loopErrors }).toEqual({ top, shown: true, loopErrors: [] });
});

// #2523: a group that opens while a move to the end runs stops the move: the view stays, and the next text grows below.
it("turns the follow off at a group that opens while the text grows, and the view stays", async () => {
  const { give } = await sendMessage();
  await showParagraphs(give, 8, WORK);
  const places: number[] = [];
  let top = -1;
  for (let count = 9; count <= 24; count++) {
    give({ ...WORK, ...preview(paragraphs(count)) });
    for (let frame = 0; frame < 8; frame++) {
      await frameEnd();
      places.push(view().scrollTop);
    }
    if (count === 14) {
      groupLine().click();
      top = view().scrollTop;
    }
  }
  await expect.poll(() => showsAll(24), { timeout: 15_000 }).toBe(true);
  await quiet();
  const before = places.slice(0, 6 * 8);

  // The view moved with the text before the click, and stayed at the place of the click after it.
  expect({ moved: before.at(-1)! > before[0]!, top: view().scrollTop, shown: shown(), loopErrors })
    .toEqual({ moved: true, top, shown: true, loopErrors: [] });
});

it("moves the view to the end when the answer and its actions show at the end of a Run", async () => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  const top = view().scrollTop;
  give({ ...settled, decision: { ...settled.decision, text: paragraphs(24) }, results: [{ ...answer, text: paragraphs(24) }] });
  await expect.poll(() => copy() !== null && toEnd() < 1).toBe(true);

  expect({ moved: view().scrollTop > top, shown: shown(), loopErrors }).toEqual({ moved: true, shown: false, loopErrors: [] });
});

// #2523: the groups that a Work Note split join at the end of a Run, and the joined group shows open when the author
// opened its second part. That change of `hidden` comes with no click: it is a change of the content, not a fold.
it("moves the view to the end at the end of a Run whose groups join, after the author opened the second group",
  async () => {
    const { give } = await sendMessage();
    const [first, second] = [0x10c30, 0x10c31].map((key, at) => ({ kind: "work_note", tool_call_id: id(key),
      text: at === 0 ? "我先找一处。" : "再找一处。" }));
    const timeline = [first, WORK.timeline[0], second, WORK.timeline[1]];
    await showParagraphs(give, 24, { timeline });
    const lines = () => document.querySelectorAll<HTMLButtonElement>("[data-assistant-current-run] .assistant-steps > button");
    lines()[1]!.click();
    await expect.poll(shown).toBe(true);
    button()!.click();
    await expect.poll(() => !shown() && toEnd() < 1).toBe(true);
    give({ ...settled, timeline, decision: { ...settled.decision, text: paragraphs(24) },
      results: [{ ...answer, text: paragraphs(24) }] });
    await expect.poll(() => copy() !== null && lines().length === 1 && toEnd() < 1).toBe(true);
    await frames(3);

    expect({ open: lines()[0]!.getAttribute("aria-expanded"), shown: shown(), end: toEnd() < 2, loopErrors })
      .toEqual({ open: "true", shown: false, end: true, loopErrors: [] });
  });

// A copy that the browser refuses shows a sentence below the answer: a change of the content.
it.each([
  ["the follow on", false],
  ["the view at the top", true],
] as const)("reads the rule at the sentence of a refused copy, with %s", async (_, up) => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  give({ ...settled, decision: { ...settled.decision, text: paragraphs(24) }, results: [{ ...answer, text: paragraphs(24) }] });
  await expect.poll(() => copy() !== null && toEnd() < 1).toBe(true);
  if (up) await moveUp();
  const top = view().scrollTop;
  const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("refused"));
  try {
    copy()!.click();
    await expect.poll(() => document.querySelector("[data-copy-refused]") !== null).toBe(true);
  } finally {
    write.mockRestore();
  }
  // With the follow on, the view goes to the end of the sentence. With the follow off, the view stays.
  await expect.poll(() => up ? shown() : toEnd() < 1).toBe(true);
  await frames(3);

  expect({ shown: shown(), top: up ? view().scrollTop : top, end: toEnd() < 2, loopErrors })
    .toEqual({ shown: up, top, end: !up, loopErrors: [] });
});

it("shows no button in a collapsed panel, and shows it again when the panel opens", async () => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  await moveUp();
  document.querySelector<HTMLButtonElement>('button[aria-label="收起写作助手"]')!.click();
  await expect.poll(shown).toBe(false);
  document.querySelector<HTMLButtonElement>('button[aria-label="展开写作助手"]')!.click();
  await expect.poll(shown).toBe(true);

  expect(loopErrors).toEqual([]);
});

it("goes at a new message of the author after a move up, and the view shows the new message at the end", async () => {
  const { give } = await sendMessage({ runIds: [RUN, NEXT_RUN] });
  give(settled);
  await expect.poll(() => showsAll(PARAGRAPHS), { timeout: 15_000 }).toBe(true);
  await moveUp();
  await send("再短一点。");
  await expect.poll(shown).toBe(false);

  expect({ end: toEnd() < 2, loopErrors }).toEqual({ end: true, loopErrors: [] });
});

it("goes at the start of a new Conversation", async () => {
  const { give } = await sendMessage();
  give(settled);
  await expect.poll(() => showsAll(PARAGRAPHS), { timeout: 15_000 }).toBe(true);
  await moveUp();
  document.querySelector<HTMLButtonElement>('button[aria-label="新对话"]')!.click();
  await expect.poll(shown).toBe(false);

  expect({ text: view().textContent!.includes("第 1 段"), loopErrors }).toEqual({ text: false, loopErrors: [] });
});

it.each([
  ["of a Run that ended below the view", settled, "result"],
  ["of a Run that failed below the view", { status: "refused", run_preview: undefined }, "result"],
  ["at rest for a Run that the author stopped", { status: "cancelled", run_preview: undefined }, "rest"],
] as const)("shows the new result %s, and only until the author is at the end", async (_, end, work) => {
  const { give } = await sendMessage();
  // The turn is taller than the view, also with no answer.
  viewSize.textContent = ".assistant-conversation { flex: none; height: 40px; }";
  await showParagraphs(give, 6);
  await moveUp();
  give(end);
  await expect.poll(() => document.querySelector("[data-assistant-dispatch]")!.getAttribute("data-assistant-dispatch"))
    .toBe(end.status);
  await frames(2);
  const ended = button()?.dataset.work;
  view().scrollTop = view().scrollHeight;
  await expect.poll(shown).toBe(false);
  await moveUp();

  expect({ ended, later: button()!.dataset.work }).toEqual({ ended: work, later: "rest" });
});

/** One search of the keyword tool as a step of the Run Timeline. */
const search = (state: "working" | "done") => ({ kind: "tool_use", tool_call_id: id(0x10c40),
  tool_use: { kind: "keyword_search", state, query: "林舟", ...state === "done" ? { matches: 1 } : {} } });
/** Records each new work of the button that shows, and the number of the periods of each motion. */
function recordWork() {
  const works: (string | undefined)[] = [];
  const periods: Record<string, number> = {};
  const changed = new MutationObserver(() => { works.push(button()?.dataset.work); });
  changed.observe(button()!, { attributes: true, attributeFilter: ["data-work"] });
  const count = ({ animationName }: AnimationEvent) => {
    if (["to-end-thinks", "to-end-searches"].includes(animationName)) periods[animationName] = (periods[animationName] ?? 0) + 1;
  };
  // Two dots have the motion of a thought, and the period of the first one counts.
  button()!.querySelector('[data-form="thinks"] > circle')!.addEventListener("animationiteration", count as EventListener);
  button()!.querySelector('[data-form="searches"]')!.addEventListener("animationiteration", count as EventListener);
  return { works, periods };
}

// Issue 2753: a step takes less time than the motion that shows before it.
it.each([
  ["takes less than one period", ["working", "done"]],
  ["comes to the page already done", ["done"]],
] as const)("shows the motion of a new step that %s for one period, and then the present work", async (_, states) => {
  const { give } = await sendMessage();
  viewSize.textContent = ".assistant-conversation { flex: none; height: 40px; }";
  await showParagraphs(give, 6);
  await moveUp();
  // A read with no new text: no text grows.
  give(preview(paragraphs(6)));
  await expect.poll(() => button()!.dataset.work, { timeout: 5000 }).toBe("thinks");
  const { works, periods } = recordWork();
  for (const state of states) {
    give({ ...preview(paragraphs(6)), timeline: [search(state)] });
    await frames(3);
  }
  await expect.poll(() => works, { timeout: 5000 }).toEqual(["searches", "thinks"]);
  expect(periods["to-end-searches"]).toBe(1);
});

it("shows only the newest of the new steps that wait", async () => {
  const { give } = await sendMessage();
  viewSize.textContent = ".assistant-conversation { flex: none; height: 40px; }";
  await showParagraphs(give, 6);
  await moveUp();
  give(preview(paragraphs(6)));
  await expect.poll(() => button()!.dataset.work, { timeout: 5000 }).toBe("thinks");
  const { works } = recordWork();
  const chapter = { kind: "tool_use", tool_call_id: id(0x10c41),
    tool_use: { kind: "chapter_read", state: "done", number: 3, chapter_id: id(0x10c42), title: "渡口" } };
  give({ ...preview(paragraphs(6)), timeline: [chapter] });
  await frames(3);
  give({ ...preview(paragraphs(6)), timeline: [chapter, search("done")] });
  await expect.poll(() => works, { timeout: 5000 }).toEqual(["searches", "thinks"]);
});

it("does not show the step before a refused call again when the call leaves the Run Timeline", async () => {
  const { give } = await sendMessage();
  viewSize.textContent = ".assistant-conversation { flex: none; height: 40px; }";
  const chapter = { kind: "tool_use", tool_call_id: id(0x10c41),
    tool_use: { kind: "chapter_read", state: "done", number: 3, chapter_id: id(0x10c42), title: "渡口" } };
  await showParagraphs(give, 6, { timeline: [chapter] });
  await moveUp();
  give({ ...preview(paragraphs(6)), timeline: [chapter] });
  await expect.poll(() => button()!.dataset.work, { timeout: 5000 }).toBe("thinks");
  const { works, periods } = recordWork();
  give({ ...preview(paragraphs(6)), timeline: [chapter, search("working")] });
  await expect.poll(() => works, { timeout: 5000 }).toEqual(["searches"]);
  give({ ...preview(paragraphs(6)), timeline: [chapter] });
  await expect.poll(() => works, { timeout: 5000 }).toEqual(["searches", "thinks"]);
  const before = periods["to-end-thinks"] ?? 0;
  await expect.poll(() => (periods["to-end-thinks"] ?? 0) - before, { timeout: 5000 }).toBe(2);
  expect(works).toEqual(["searches", "thinks"]);
});

it("shows no motion for the steps from before a page load", async () => {
  const { workspace, give } = await sendMessage();
  viewSize.textContent = ".assistant-conversation { flex: none; height: 20px; }";
  give(WORK);
  await expect.poll(groupLine).not.toBeNull();
  await workspace.reload();
  await expect.poll(groupLine).not.toBeNull();
  await moveUp();
  const first = button()!.dataset.work;
  const { works, periods } = recordWork();
  await expect.poll(() => periods["to-end-thinks"] ?? 0, { timeout: 8000 }).toBe(2);
  expect({ first, works }).toEqual({ first: "thinks", works: [] });
});

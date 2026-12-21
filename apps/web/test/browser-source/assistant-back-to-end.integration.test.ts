import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { updateReducedMotion } from "../support/browser-command-client.ts";
import { RUN, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";

// ADR 0148: the button 回到底部 shows while the end of the conversation is 2 px or more below the view and no move of
// the follow to the end runs. A click moves the view to the end and starts the follow again.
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
const WORK = { timeline: [1, 2, 3, 4, 5, 6].map((key) => ({ kind: "tool_use", tool_call_id: id(0x10c10 + key),
  tool_use: { kind: "keyword_search", state: "done", query: "林舟", matches: key } })) };

const view = () => document.querySelector<HTMLElement>(".assistant-conversation")!;
const button = () => document.querySelector<HTMLButtonElement>('button[aria-label="回到底部"]');
const shown = () => button() !== null;
const field = () => document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
const toEnd = () => view().scrollHeight - view().clientHeight - view().scrollTop;
const frameEnd = () => new Promise((resolve) => requestAnimationFrame(resolve));
const frames = async (count: number) => {
  for (let at = 0; at < count; at++) await frameEnd();
};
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

async function send(text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
  field().dispatchEvent(new Event("input", { bubbles: true }));
  field().focus();
  await userEvent.keyboard("{Enter}");
}

/** Opens the workspace, sends one message, and gives each later Run read through the Run Watch. */
async function sendMessage(runIds = [RUN]) {
  const workspace = await openWorkspace((server) => {
    server.assistance = true;
    server.acceptEdits = true;
    server.sessionBases = true;
    server.acceptRuns = true;
    server.admitRuns = true;
    server.runIds = runIds;
  });
  await send("这一章的节奏对吗？");
  await expect.poll(() => workspace.server.watch.open).toBe(1);
  const give = (fields: object) => {
    const read = { ...workspace.server.run!, ...fields };
    workspace.server.run = read;
    workspace.server.watch.last.send(read);
  };
  return { workspace, give };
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
}

it("shows the button only while the view does not follow and the end is below it", async () => {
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

it("has a name, comes before the composer for the keyboard, and gives the focus to the message field", async () => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  await moveUp();
  field().focus();
  await userEvent.tab({ shift: true });
  const reached = document.activeElement === page.getByRole("button", { name: "回到底部" }).query();
  await userEvent.keyboard("{Enter}");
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
  ["a taller window, with the view at the top", "taller"],
  ["a shorter window, with the follow on", "shorter"],
  ["a composer that grows, with the follow on", "composer"],
] as const)("reads the rule again at %s", async (_, change) => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  if (change === "taller") {
    await moveUp();
    await page.viewport(WIDTH, HEIGHT + view().scrollHeight - view().clientHeight + 40);
  } else if (change === "shorter") {
    await page.viewport(WIDTH, HEIGHT - 160);
  } else {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), "一\n二\n三\n四\n五\n六");
    field().dispatchEvent(new Event("input", { bubbles: true }));
  }
  await expect.poll(shown).toBe(change !== "taller");

  expect({ end: toEnd() >= 2, loopErrors }).toEqual({ end: change !== "taller", loopErrors: [] });
});

it.each([
  ["a group that opens, with the follow on", "opens"],
  ["a group that closes, with the view at the top", "closes"],
] as const)("reads the rule again at %s", async (_, change) => {
  const { give } = await sendMessage();
  await showParagraphs(give, 2, WORK);
  // The content fills the view with the group closed, and is higher than the view with the group open.
  await fitView(4);
  if (change === "closes") {
    groupLine().click();
    await expect.poll(shown).toBe(true);
    view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    view().scrollTop = 0;
    await frames(2);
  }
  const before = shown();
  groupLine().click();
  await expect.poll(shown).toBe(change === "opens");

  expect({ before, loopErrors }).toEqual({ before: change === "closes", loopErrors: [] });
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

it("gives no ResizeObserver loop message when the panel closes and opens with the copy of the question shown", async () => {
  const { give } = await sendMessage();
  await showParagraphs(give, 24);
  view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  view().scrollTop = view().scrollHeight / 2;
  await expect.poll(() => document.querySelector<HTMLElement>("[data-question-pin]")?.hidden).toBe(false);
  for (let round = 0; round < 3; round++) {
    document.querySelector<HTMLButtonElement>('button[aria-label="收起写作助手"]')!.click();
    await frames(3);
    document.querySelector<HTMLButtonElement>('button[aria-label="展开写作助手"]')!.click();
    await frames(3);
  }

  expect(loopErrors).toEqual([]);
});

it("goes at a new message of the author after a move up, and the view shows the new message at the end", async () => {
  const { give } = await sendMessage([RUN, NEXT_RUN]);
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

import { afterAll, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import "../support/short-poll.ts";
import { addDraftReferences, clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import { messageField, send, sendMessage, view } from "./assistant-workspace.ts";
import { useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { loadWorkspaceStyles } from "./manuscript-editor-harness.ts";
import { pixelsOf } from "./screenshot-pixels.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION } from "./scenario.ts";

// The conversation goes behind the composer, and nothing covers its text above the composer (docs/design/ui-standards.md,
// "Scroll" and "Writing assistant").
useArrivalWorkspace();
const { width, height } = { width: innerWidth, height: innerHeight };
beforeAll(async () => {
  // A picture of a window of at most 1280 x 720 px has the size of the page.
  await page.viewport(1200, 700);
  await loadWorkspaceStyles();
});
afterAll(async () => { await page.viewport(width, height); });

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const QUESTION = "这一章的节奏对吗？";
const LINKS = Array.from({ length: 40 }, (_, at) => `第 ${at + 1} 段：[对岸的灯](https://example.com/${at + 1})亮了又灭。`).join("\n\n");
/** The free space from the last line of the conversation to the composer. */
const FREE = 72;

const composer = () => document.querySelector<HTMLElement>(".composer")!;
const answer = () => document.querySelector<HTMLElement>("[data-assistant-current-run] .assistant-answer")!;
const box = (element: Element) => element.getBoundingClientRect();
const lag = () => view().scrollHeight - view().clientHeight - view().scrollTop;
const button = () => document.querySelector<HTMLButtonElement>('button[aria-label="回到底部"]');
/** True when the last line of the answer has its free space above the composer. The scroll has a place of a whole pixel. */
const free = () => Math.abs(box(composer()).top - box(answer()).bottom - FREE) <= 1;

/** Opens the workspace with a Run that works and shows `LINKS` whole, with the view at the end. */
async function showAnswer(fields: object = {}) {
  const shown = await sendMessage({ message: QUESTION, firstText: LINKS });
  shown.give({ ...fields, run_preview: { answer_text: LINKS } });
  await expect.poll(() => answer()?.querySelectorAll("a").length === 40 && lag() < 1, { timeout: 15_000 }).toBe(true);
  return shown;
}

/** Moves the view to `top`, as the author does. */
async function moveTo(top: number) {
  view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  view().scrollTop = top;
  await expect.poll(button).not.toBeNull();
  await frames(2);
}

/** True when a press at the point goes to the text of the answer. */
const inAnswer = (x: number, y: number) => answer().contains(document.elementFromPoint(x, y));

function write(text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(messageField(), text);
  messageField().dispatchEvent(new Event("input", { bubbles: true }));
}

it("scrolls the question away with the text, with no copy at the top", async () => {
  await showAnswer();
  await moveTo(400);
  const bubble = document.querySelector("[data-assistant-current-run] .assistant-author-message")!;
  const top = box(view()).top;
  const rows = Array.from({ length: 60 }, (_, at) => top + 1 + at);

  expect({ above: box(bubble).bottom < top, free: rows.every((y) => inAnswer(box(answer()).right - 40, y)),
    copies: view().textContent!.split(QUESTION).length - 1 }).toEqual({ above: true, free: true, copies: 1 });
});

it("shows the text whole from the top of the view to the border of the composer, also at its round corners, and shows no"
  + " text below the composer", async () => {
  await showAnswer();
  await moveTo(400);
  // The answer is one red area over the width of the panel, so each other colour is a part that covers it.
  answer().style.cssText = "margin: 0 -28px; background: rgb(255, 0, 0); color: transparent;";
  answer().querySelectorAll("a").forEach((link) => { link.style.cssText = "color: transparent; text-decoration: none;"; });
  await frames(2);
  const panel = document.querySelector<HTMLElement>(".assistant-body")!;
  const pixel = await pixelsOf(panel);
  const [frame, view_, field] = [box(panel), box(view()), box(composer())];
  // The low shadow of the composer and the shadow of 回到底部 make the red a little darker, but not lighter.
  const red = (x: number, y: number) => {
    const [r, g, b] = pixel(x - frame.left, y - frame.top);
    return r > 200 && g < 25 && b < 25;
  };
  const column = [];
  for (let y = Math.ceil(view_.top); y < Math.floor(field.top) - 1; y++) if (!red(view_.left + 60, y)) column.push(field.top - y);
  const corners = [field.left + 1.5, field.right - 2.5].map((x) => red(x, field.top + 1.5));
  const below = [];
  for (let y = Math.ceil(field.bottom) + 1; y < frame.bottom; y++) if (red(field.left + 60, y)) below.push(y);

  expect({ column, corners, below }).toEqual({ column: [], corners: [true, true], below: [] });
});

it("keeps the place of the last line, of 回到底部, and of a text in the middle while the composer grows and gets smaller",
  async () => {
    await showAnswer();
    const scope = { owner_user_id: OWNER, project_id: PROJECT };
    const chip = (at: number): ChapterTextReference => ({ kind: "chapter_text", chapter_id: CHAPTER,
      base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
      start: { manuscript_block_id: BLOCK, offset: at }, end: { manuscript_block_id: BLOCK, offset: at + 1 } });
    const steps = [() => write("一\n二\n三\n四\n五\n六\n七\n八\n九\n十"),
      () => addDraftReferences(scope, [0, 1].map((at) => ({ reference: chip(at), moved: false,
        label: { chapter: "第一章", part: { kind: "paragraphs" as const, first: at + 1, last: at + 1 } } }))),
      () => { clearDraftReferences(scope, draftEntries(scope).map(({ key }) => key)); write(""); }];
    const change = async (measure: () => object) => {
      const seen = [];
      for (const step of steps) {
        const before = box(composer()).height;
        step();
        await expect.poll(() => box(composer()).height).not.toBe(before);
        await frames(3);
        seen.push(measure());
      }
      return seen;
    };
    const end = await change(() => ({ free: free(), button: button() }));
    await moveTo(400);
    const line = answer().querySelectorAll("a")[10]!;
    const place = Math.round(box(line).top);
    const middle = await change(() => ({ place: Math.round(box(line).top), top: view().scrollTop,
      button: Math.round(box(composer()).top - box(button()!).bottom) }));

    expect({ end, middle }).toEqual({ end: Array(3).fill({ free: true, button: null }),
      middle: Array(3).fill({ place, top: 400, button: 24 }) });
  });

it("shows a link whole above the composer at a move of the keyboard to it and at a jump to it", async () => {
  await showAnswer();
  await moveTo(0);
  const links = [...answer().querySelectorAll("a")];
  const hidden: string[] = [];
  const look = (link: Element) => {
    const { left, bottom } = box(link);
    if (bottom > box(composer()).top || document.elementFromPoint(left + 4, bottom - 2) !== link) hidden.push(link.getAttribute("href")!);
  };
  links[0]!.focus();
  for (const link of links.slice(1)) {
    await userEvent.tab();
    expect(document.activeElement).toBe(link);
    look(link);
  }
  await moveTo(0);
  // The list of the memory line comes into view in this way (memory-line.tsx).
  const behind = links.find((link) => box(link).bottom > box(composer()).top)!;
  behind.scrollIntoView({ block: "nearest" });
  look(behind);

  expect(hidden).toEqual([]);
});

it("gives a press and a wheel at a visible text to the conversation, and on the composer to the composer", async () => {
  await showAnswer();
  await moveTo(400);
  answer().style.margin = "0 -28px";
  const field = box(composer());
  const at = (x: number, y: number) => {
    const target = document.elementFromPoint(x, y);
    return composer().contains(target) ? "composer" : view().contains(target) ? "conversation" : "other";
  };
  const targets = { above: at(field.left + 60, field.top - 2), corner: at(field.left + 1, field.top + 1),
    composer: at(field.left + 60, field.top + 2), foot: at(field.left + 60, field.bottom - 2),
    // The scrollbar is at the right edge of the view, and nothing covers its end.
    scrollbar: at(box(view()).right - 2, box(view()).bottom - 2) };
  await userEvent.wheel(composer().querySelector(".composer-controls")!, { delta: { y: 100 } });
  await frames(3);
  const onComposer = view().scrollTop;
  await userEvent.wheel(answer(), { delta: { y: 100 } });
  await expect.poll(() => view().scrollTop).not.toBe(400);

  expect({ targets, onComposer }).toEqual({ targets: { above: "conversation", corner: "conversation",
    composer: "composer", foot: "composer", scrollbar: "conversation" }, onComposer: 400 });
});

it("moves no text and covers none while the author is above the end and the text grows", async () => {
  const { give } = await showAnswer();
  await moveTo(400);
  const line = answer().querySelectorAll("a")[10]!;
  const place = box(line).top;
  const seen: number[] = [];
  for (const more of ["雨停了。", "雨停了。\n\n船到了对岸。", "雨停了。\n\n船到了对岸。\n\n灯灭了。"]) {
    give({ run_preview: { answer_text: `${LINKS}\n\n${more}` } });
    await expect.poll(() => answer().textContent!.endsWith(more.split("\n\n").at(-1)!), { timeout: 5000 }).toBe(true);
    seen.push(box(line).top);
  }
  const covered = [];
  for (let y = Math.ceil(box(view()).top); y < box(composer()).top - 1; y += 2) if (!inAnswer(box(answer()).left + 4, y)) covered.push(y);

  expect({ seen, covered }).toEqual({ seen: [place, place, place], covered: [] });
});

const search = (at: number) => ({ kind: "tool_use", tool_call_id: id(0x10e10 + at), tool_use: { kind: "keyword_search",
  state: "done", query: "林舟", matches: at } });
const note = (at: number) => ({ kind: "work_note", tool_call_id: id(0x10e20 + at), text: "我再找一处。" });
const result = { kind: "answer", decision_id: id(0x10e01), text: LINKS };
const ENDED = { status: "completed", run_preview: undefined, results: [result], decision: { kind: "advisory",
  decision_id: result.decision_id, selected: true, text: LINKS, continuation: { kind: "absent" } } };
const live = () => document.querySelector("[data-assistant-current-run] .work-live");
const group = () => document.querySelector<HTMLButtonElement>("[data-assistant-current-run] .assistant-steps > button")!;

it("keeps the line that the author reads at its place while the parts above it change", async () => {
  const { give } = await showAnswer({ timeline: [search(1), search(2), search(3)] });
  await moveTo(400);
  const place = () => Math.round(box(answer().querySelectorAll("a")[14]!).top);
  const start = place();
  const heights = [view().scrollHeight];
  const seen: Record<string, number> = {};
  const step = async (name: string, change: () => void, done: () => boolean) => {
    change();
    await expect.poll(done, { timeout: 5000 }).toBe(true);
    await frames(4);
    // The scroll has a place of a whole pixel.
    seen[name] = Math.max(0, Math.abs(place() - start) - 1);
    heights.push(view().scrollHeight);
  };
  await step("the live line goes", () => give({ run_preview: { answer_text: `${LINKS}雨` } }), () => live() === null);
  await step("the live line comes", () => give({}), () => live() !== null);
  await step("a Work Note comes", () => give({ timeline: [search(1), search(2), search(3), note(1), search(4)] }),
    () => view().textContent!.includes("我再找一处。"));
  await step("a fold opens", () => group().click(), () => group().getAttribute("aria-expanded") === "true");
  await step("a fold closes", () => group().click(), () => group().getAttribute("aria-expanded") === "false");

  expect({ seen, changed: heights.every((height, at) => height !== heights[at - 1]), button: button() !== null })
    .toEqual({ seen: { "the live line goes": 0, "the live line comes": 0, "a Work Note comes": 0, "a fold opens": 0,
      "a fold closes": 0 }, changed: true, button: true });
});

it("keeps the follow off when a part above comes while the author is a little above the end", async () => {
  const { give } = await showAnswer();
  give({ run_preview: { answer_text: `${LINKS}雨` } });
  await expect.poll(() => live() === null && lag() < 1).toBe(true);
  await moveTo(view().scrollTop - 12);
  const before = { top: Math.round(box(answer()).bottom), lag: Math.round(lag()), height: view().scrollHeight };
  give({});
  await expect.poll(live).not.toBeNull();
  await frames(20);

  expect({ top: Math.round(box(answer()).bottom), lag: Math.round(lag()), button: button() !== null,
    grew: view().scrollHeight > before.height }).toEqual({ top: before.top, lag: before.lag, button: true, grew: true });
});

it("keeps a steering input at its place when a part of the work comes above it", async () => {
  const { give } = await showAnswer({ timeline: [search(1)] });
  await send("再短一点。");
  const bubble = () => document.querySelector<HTMLElement>("[data-steering-input]")!;
  const place = () => Math.round(box(bubble()).top - box(view()).top);
  await expect.poll(() => bubble() !== null && place() === 10).toBe(true);
  const input = { kind: "steering_input", steering_input: { steering_input_id: bubble().dataset.steeringInput,
    input_position: "1", author_message: "再短一点。" } };
  give({ timeline: [search(1), note(1), search(2), input] });
  await expect.poll(() => view().textContent!.includes("我再找一处。")).toBe(true);
  await frames(4);

  expect(place()).toBe(10);
});

// The cover of the plan (assistant.css) ends where the view ends, behind the composer.
it("shows no text between a plan and the composer while the view goes to the end, and shows the last line at the end of the"
  + " Run",
  async () => {
    const plan = () => document.querySelector("[data-assistant-plan]")!;
    const { give } = await showAnswer({ plan: [{ text: "通读这一章", status: "in_progress" }] });
    await expect.poll(plan).not.toBeNull();
    await expect.poll(lag).toBeLessThan(1);
    const rest = Math.round(box(composer()).top - box(plan()).bottom);
    await moveTo(0);
    const places: number[] = [];
    const shows: number[] = [];
    button()!.click();
    while (lag() >= 1) {
      await frames(1);
      if (!view().hasAttribute("data-follows-end")) continue;
      places.push(Math.round(box(composer()).top - box(plan()).bottom));
      for (let y = box(plan()).bottom + 1; y < box(view()).bottom; y += 4) if (inAnswer(box(answer()).left + 4, y)) shows.push(y);
    }
    give(ENDED);
    await expect.poll(() => document.querySelector("[data-assistant-current-run] [data-copy-answer]")).not.toBeNull();
    await frames(10);

    expect({ rest, sampled: places.length > 0, places: [...new Set(places)], shows, end: lag() < 1,
      visible: box(answer()).bottom < box(composer()).top }).toEqual({ rest: FREE, sampled: true, places: [FREE], shows: [],
      end: true, visible: true });
  });

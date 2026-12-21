import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { updateReducedMotion } from "../support/browser-command-client.ts";
import { RUN, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";

// ADR 0148: while the view does not follow the end of the conversation and the end is below it, a button above the
// composer moves the view to the end and starts the follow again.
useArrivalWorkspace();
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

const TEXT = Array.from({ length: 12 }, (_, at) => `第 ${at + 1} 段：船夫把竹篙横过来，任船顺着水走，对岸的灯亮了又灭。`)
  .join("\n\n");
const view = () => document.querySelector<HTMLElement>(".assistant-conversation")!;
const button = () => document.querySelector<HTMLButtonElement>('button[aria-label="回到底部"]');
const toEnd = () => view().scrollHeight - view().clientHeight - view().scrollTop;
const frameEnd = () => new Promise((resolve) => requestAnimationFrame(resolve));
const frames = async (count: number) => {
  for (let at = 0; at < count; at++) await frameEnd();
};

/** Opens the workspace, sends one message, and gives a Run read with `length` characters of TEXT. */
async function sendMessage() {
  const workspace = await openWorkspace((server) => {
    server.assistance = true;
    server.acceptEdits = true;
    server.sessionBases = true;
    server.acceptRuns = true;
    server.admitRuns = true;
    server.runIds = [RUN];
  });
  const message = document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, "这一章的节奏对吗？");
  message.dispatchEvent(new Event("input", { bubbles: true }));
  message.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => workspace.server.watch.open).toBe(1);
  const give = (length: number) => {
    const read = { ...workspace.server.run!, run_preview: { answer_text: TEXT.slice(0, length) } };
    workspace.server.run = read;
    workspace.server.watch.last.send(read);
  };
  return { workspace, give };
}

/** Gives a text that is higher than the view, and waits until the view follows it 100 px or more down. */
async function growPast(give: (length: number) => void) {
  give(400);
  await expect.poll(() => view().scrollTop > 100 && toEnd() < 1, { timeout: 5000 }).toBe(true);
}

/** A move of the author up to the top of the view. */
async function moveUp() {
  view().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  view().scrollTop = 0;
  await frames(2);
}

it("shows the button only while the view does not follow and the end is below it", async () => {
  const { give } = await sendMessage();
  let seen = false;
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    seen ||= button() !== null;
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  // The view follows a text that grows, also while the spring is behind the end.
  for (const length of [120, 260, 400]) {
    give(length);
    await expect.poll(() => view().scrollHeight).toBeGreaterThan(view().clientHeight);
    await frames(6);
  }
  sampling = false;
  await moveUp();
  const shown = button() !== null;
  // The text grows below the view, and the button stays.
  give(TEXT.length);
  await frames(30);
  const stays = button() !== null;
  // A move of the author back to the end starts the follow, and the button goes.
  view().scrollTop = view().scrollHeight;
  await frames(2);

  expect({ seen, shown, stays, after: button() !== null }).toEqual({ seen: false, shown: true, stays: true, after: false });
});

it("moves the view to the end smoothly at a click and follows the text again", async () => {
  const { give } = await sendMessage();
  await growPast(give);
  await moveUp();
  const places: number[] = [];
  button()!.click();
  for (let frame = 0; frame < 40 && toEnd() >= 1; frame++) {
    await frameEnd();
    places.push(Math.round(view().scrollTop));
  }
  const gone = button() === null;
  give(TEXT.length);
  await expect.poll(() => view().textContent?.includes("第 12 段")).toBe(true);
  await expect.poll(() => toEnd()).toBeLessThan(1);

  // The spring passes places between the top and the end.
  expect({ steps: places.filter((top) => top > 0).length > 2, gone }).toEqual({ steps: true, gone: true });
});

it("moves the view to the end at once with reduced motion", async () => {
  await updateReducedMotion({ reducedMotion: "reduce" });
  try {
    const { give } = await sendMessage();
    await growPast(give);
    await moveUp();
    button()!.click();

    expect(Math.round(toEnd())).toBe(0);
  } finally {
    await updateReducedMotion({ reducedMotion: "no-preference" });
  }
});

it("has a name, takes the keyboard, and gives the focus to the message field", async () => {
  const { give } = await sendMessage();
  await growPast(give);
  await moveUp();
  // The button is before the composer in the order of the keyboard.
  document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!.focus();
  await userEvent.tab({ shift: true });
  const reached = document.activeElement === page.getByRole("button", { name: "回到底部" }).query();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => toEnd()).toBeLessThan(1);

  expect({ reached, focus: document.activeElement?.getAttribute("name") })
    .toEqual({ reached: true, focus: "assistant-message" });
});

it("shows no button in a collapsed panel, and shows it again when the panel opens", async () => {
  const { give } = await sendMessage();
  await growPast(give);
  await moveUp();
  const shown = button() !== null;
  document.querySelector<HTMLButtonElement>('button[aria-label="收起写作助手"]')!.click();
  await frames(2);
  const collapsed = button() !== null && button()!.getClientRects().length > 0;
  document.querySelector<HTMLButtonElement>('button[aria-label="展开写作助手"]')!.click();
  await frames(2);

  expect({ shown, collapsed, opened: button() !== null }).toEqual({ shown: true, collapsed: false, opened: true });
});
